use crate::Preview;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};

type Wake = Arc<dyn Fn() + Send + Sync>;

struct Request {
    id: String,
    source: Arc<str>,
    active: Option<usize>,
}

#[derive(Default)]
struct State {
    next: u64,
    latest: HashMap<String, u64>,
    pending: BTreeMap<u64, Request>,
    ready: BTreeMap<u64, Preview>,
    wake: Option<Wake>,
    closed: bool,
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    available: Condvar,
}

/// 按节点合并尚未处理的请求。解析全部在后台执行，即使旧版本后完成也不会覆盖新版本。
pub struct PreviewPool {
    shared: Arc<Shared>,
    workers: Vec<JoinHandle<()>>,
}

impl PreviewPool {
    /// 工作者数量限制在 1 和系统可用并行度之间。
    pub fn new(workers: usize) -> Self {
        let mut pool = Self {
            shared: Arc::default(),
            workers: Vec::new(),
        };
        let max = thread::available_parallelism().map_or(1, usize::from);
        for i in 0..workers.clamp(1, max) {
            let shared = pool.shared.clone();
            pool.workers.push(
                thread::Builder::new()
                    .name(format!("markdown-{i}"))
                    .spawn(move || worker(&shared))
                    .expect("无法启动 Markdown 工作线程"),
            );
        }
        pool
    }

    /// 工作线程在释放队列锁后调用，用于唤醒 Rune 事件循环。
    pub fn set_waker(&self, wake: impl Fn() + Send + Sync + 'static) {
        let wake: Wake = Arc::new(wake);
        let mut state = self.shared.state.lock().unwrap();
        let old = state.wake.replace(wake.clone());
        let ready = !state.ready.is_empty();
        drop(state);
        drop(old);
        if ready {
            wake();
        }
    }

    /// 返回本次修改的版本号。active_line 为从 0 开始的源码行号，None 表示只读预览。
    pub fn submit(
        &self,
        id: impl Into<String>,
        source: impl Into<Arc<str>>,
        active_line: Option<usize>,
    ) -> u64 {
        let request = Request {
            id: id.into(),
            source: source.into(),
            active: active_line,
        };
        let mut state = self.shared.state.lock().unwrap();
        state.next += 1;
        let revision = state.next;
        let old = state.latest.insert(request.id.clone(), revision);
        let old_job = old.and_then(|rev| state.pending.remove(&rev));
        let old_preview = old.and_then(|rev| state.ready.remove(&rev));
        state.pending.insert(revision, request);
        drop(state);
        self.shared.available.notify_one();
        // 旧文档可能有大量行和文本区间，释放内存时不阻塞其他工作线程。
        drop((old_job, old_preview));
        revision
    }

    /// 包括尚未领取的新结果。未安装唤醒回调时可用于按需请求下一帧。
    pub fn is_busy(&self) -> bool {
        !self
            .shared
            .state
            .try_lock()
            .is_ok_and(|s| s.latest.is_empty())
    }

    pub fn try_recv(&self) -> Option<Preview> {
        let mut state = self.shared.state.try_lock().ok()?;
        let (_, preview) = state.ready.pop_first()?;
        state.latest.remove(&preview.id);
        Some(preview)
    }
}

fn worker(shared: &Shared) {
    loop {
        let mut state = shared.state.lock().unwrap();
        let (revision, request) = loop {
            if state.closed {
                return;
            }
            if let Some(job) = state.pending.pop_first() {
                break job;
            }
            state = shared.available.wait(state).unwrap();
        };
        drop(state);

        let preview = Preview::parse(request.id, revision, request.source, request.active);
        let mut state = shared.state.lock().unwrap();
        if state.closed || state.latest.get(&preview.id) != Some(&revision) {
            continue;
        }
        state.ready.insert(revision, preview);
        let wake = state.wake.clone();
        drop(state);
        if let Some(wake) = wake {
            wake();
        }
    }
}

impl Drop for PreviewPool {
    fn drop(&mut self) {
        self.shared.state.lock().unwrap().closed = true;
        self.shared.available.notify_all();
        for worker in self.workers.drain(..) {
            let _ = worker.join();
        }
    }
}
