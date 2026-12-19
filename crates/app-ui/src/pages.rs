//! PDF 视图的缓存和调度。后台任务只处理本地附件，视图只持有已完成的 Rune 纹理。
use std::{
    collections::{HashMap, hash_map::Entry},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use media_engine::{MediaKind, Profile};
use pdf_engine::Viewport;
use rune::{Color, El, Image, ImageCache, SurfaceFit, TextStyle, Waker, el, text};

const WORKERS: usize = 2;
const CACHE_BYTES: usize = 192 * 1024 * 1024;
const CACHE_PAGES: usize = 96;
const SETTLE: Duration = Duration::from_millis(120);

#[derive(Clone, Debug)]
pub struct Request {
    pub id: String,
    pub path: PathBuf,
    /// 从 1 开始。
    pub page: u32,
    /// 未旋转的 PDF 用户空间坐标，按左、下、右、上排列，保留 CropBox 原点。
    pub rect: Option<[f64; 4]>,
    /// 目标长边的物理像素数。
    pub side: u32,
}

/// 同文件同页的同一区域只渲染一次。保留坐标位模式，避免浮点取整造成错用裁剪图。
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct Key {
    path: PathBuf,
    page: u32,
    rect: Option<[u64; 4]>,
}

struct Sheet {
    image: Image,
    side: u32,
    pages: u32,
    points: [f64; 2],
    viewport: Viewport,
    bytes: usize,
}

struct Slot {
    side: u32,
    changed: Instant,
    used: u64,
    sheet: Option<Sheet>,
    error: Option<String>,
}

type Render = Arc<dyn Fn(&Key, u32) -> Result<pdf_engine::Page, String> + Send + Sync>;

struct Job {
    key: Key,
    side: u32,
    cancelled: Arc<AtomicBool>,
    images: Arc<ImageCache>,
    wake: Waker,
}

impl Job {
    fn run(&self, render: &Render) -> Result<Sheet, String> {
        if self.cancelled.load(Ordering::Relaxed) {
            return Err("页面已离开视口".into());
        }
        let page = render(&self.key, self.side)?;
        // 系统 PDF 调用可能已经开始，返回后再次检查，避免为过期页构造 GPU 资源。
        if self.cancelled.load(Ordering::Relaxed) {
            return Err("页面已离开视口".into());
        }
        let bytes = page.rgba.len();
        // 转换、内容哈希、mip 生成及等待均在后台，预热 GPU 后再交还给视图。
        let image = self.images.rgba(page.width, page.height, page.rgba);
        image.warm();
        image
            .wait()
            .map_err(|e| format!("生成 PDF 纹理失败，{e}"))?;
        Ok(Sheet {
            image,
            side: self.side,
            pages: page.pages,
            points: page.points,
            viewport: page.viewport,
            bytes: bytes + bytes / 3,
        })
    }
}

struct Reply {
    key: Key,
    side: u32,
    result: Result<Sheet, String>,
}

struct Pool {
    jobs: mpsc::Sender<Job>,
    replies: mpsc::Receiver<Reply>,
    count: usize,
}

impl Pool {
    fn start(render: Render) -> Self {
        let (jobs, inbox) = mpsc::channel::<Job>();
        let inbox = Arc::new(Mutex::new(inbox));
        let (outbox, replies) = mpsc::channel();
        let mut count = 0;
        for index in 0..WORKERS {
            let inbox = inbox.clone();
            let outbox = outbox.clone();
            let render = render.clone();
            let worker = thread::Builder::new()
                .name(format!("pdf-{index}"))
                .spawn(move || {
                    loop {
                        // 只在工作线程之间共享接收端。渲染期间不持锁，UI 不等待退出。
                        let Ok(job) = inbox.lock().unwrap().recv() else {
                            break;
                        };
                        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            job.run(&render)
                        }))
                        .unwrap_or_else(|_| Err("PDF 渲染器异常退出".into()));
                        let reply = Reply {
                            key: job.key,
                            side: job.side,
                            result,
                        };
                        if outbox.send(reply).is_err() {
                            break;
                        }
                        (job.wake)();
                    }
                });
            count += usize::from(worker.is_ok());
        }
        Self {
            jobs,
            replies,
            count,
        }
    }
}

pub struct Pages {
    render: Render,
    pool: Option<Pool>,
    images: Arc<ImageCache>,
    wake: Waker,
    running: HashMap<Key, Arc<AtomicBool>>,
    slots: HashMap<Key, Slot>,
    visible: HashMap<String, (Key, u32)>,
    /// 翻页和变更裁剪时，保留原来的可见纹理直至新页就绪。
    shown: HashMap<String, Key>,
    tick: u64,
    waiting: bool,
}

impl Default for Pages {
    fn default() -> Self {
        Self::new(Arc::new(|key, side| {
            pdf_engine::render(
                &key.path,
                key.page,
                key.rect.map(|r| r.map(f64::from_bits)),
                side,
            )
        }))
    }
}

impl Pages {
    fn new(render: Render) -> Self {
        let wake: Waker = Arc::new(|| {});
        Self {
            render,
            pool: None,
            images: Arc::new(ImageCache::new(wake.clone())),
            wake,
            running: HashMap::new(),
            slots: HashMap::new(),
            visible: HashMap::new(),
            shown: HashMap::new(),
            tick: 0,
            waiting: false,
        }
    }

    pub fn set_waker(&mut self, wake: Waker) {
        self.images = Arc::new(ImageCache::new(wake.clone()));
        self.wake = wake;
    }

    pub fn busy(&self) -> bool {
        self.waiting || !self.running.is_empty()
    }

    fn sheet(&self, id: &str) -> Option<&Sheet> {
        self.slots.get(self.shown.get(id)?)?.sheet.as_ref()
    }

    pub fn info(&self, id: &str) -> Option<(u32, [f64; 2])> {
        let sheet = self.sheet(id)?;
        Some((sheet.pages, sheet.points))
    }

    /// 与屏幕上的纹理同时切换，保留对应页面的旋转和裁剪框偏移。
    pub fn viewport(&self, id: &str) -> Option<Viewport> {
        Some(self.sheet(id)?.viewport)
    }

    /// 翻页期间返回屏幕上实际显示的页码，避免在旧画面上选区却裁剪新页面。
    pub fn current_page(&self, id: &str) -> Option<u32> {
        self.shown.get(id).map(|key| key.page)
    }

    pub fn error(&self, id: &str) -> Option<&str> {
        self.slots.get(&self.visible.get(id)?.0)?.error.as_deref()
    }

    fn plan(&mut self, jobs: Vec<Request>, now: Instant) -> HashMap<Key, u32> {
        self.visible.clear();
        for Request {
            id,
            path,
            page,
            rect,
            side,
        } in jobs
        {
            let key = Key {
                path,
                page,
                rect: rect.map(|r| r.map(f64::to_bits)),
            };
            match self.visible.entry(id) {
                Entry::Occupied(mut e) if e.get().0 == key => {
                    e.get_mut().1 = e.get().1.max(side);
                }
                entry => {
                    entry.insert_entry((key, side));
                }
            }
        }
        let mut wanted = HashMap::<Key, u32>::new();
        for (key, size) in self.visible.values() {
            let side = wanted.entry(key.clone()).or_default();
            *side = (*side).max(*size);
        }
        let count = wanted.len();
        for (key, size) in &mut wanted {
            *size = Profile::for_view(MediaKind::Image, *size, 0, count).side;
            let slot = self.slots.entry(key.clone()).or_insert_with(|| Slot {
                side: *size,
                changed: now,
                used: self.tick,
                sheet: None,
                error: None,
            });
            if slot.side != *size {
                slot.side = *size;
                slot.changed = now;
                slot.error = None;
            }
            slot.used = self.tick;
        }
        wanted
    }

    fn collect(&mut self, wanted: &HashMap<Key, u32>) -> bool {
        let Some(pool) = &self.pool else { return false };
        let mut changed = false;
        for (key, cancelled) in &self.running {
            if !wanted.contains_key(key) {
                cancelled.store(true, Ordering::Relaxed);
            }
        }
        while let Ok(reply) = pool.replies.try_recv() {
            if self
                .running
                .remove(&reply.key)
                .is_some_and(|c| c.load(Ordering::Relaxed))
            {
                continue;
            }
            // 任务开始后可能翻过多页。过期结果不能盖住当前页或降级已有画面。
            let Some(&side) = wanted.get(&reply.key) else {
                continue;
            };
            let slot = self.slots.get_mut(&reply.key).unwrap();
            if side != reply.side && (slot.sheet.is_some() || reply.result.is_err()) {
                continue;
            }
            match reply.result {
                Ok(sheet) => {
                    slot.sheet = Some(sheet);
                    slot.error = None;
                }
                Err(error) => slot.error = Some(error),
            }
            changed = true;
        }
        changed
    }

    fn dispatch(&mut self, wanted: &HashMap<Key, u32>, now: Instant) -> bool {
        self.waiting = false;
        if wanted.is_empty() {
            return false;
        }
        let pool = self
            .pool
            .get_or_insert_with(|| Pool::start(self.render.clone()));
        let mut changed = false;
        // 待办仅来自最新视口。空闲线程优先处理没有首帧的页面，再按稳定后的尺寸重渲染。
        for first in [true, false] {
            for (key, &side) in wanted {
                let slot = self.slots.get_mut(key).unwrap();
                if slot.sheet.is_none() != first
                    || slot.error.is_some()
                    || slot.sheet.as_ref().is_some_and(|sheet| sheet.side == side)
                    || self.running.contains_key(key)
                {
                    continue;
                }
                if !first && now.duration_since(slot.changed) < SETTLE {
                    self.waiting = true;
                    continue;
                }
                if pool.count > 0 && self.running.len() >= pool.count {
                    return changed;
                }
                let cancelled = Arc::new(AtomicBool::new(false));
                let job = Job {
                    key: key.clone(),
                    side,
                    cancelled: cancelled.clone(),
                    wake: self.wake.clone(),
                    images: self.images.clone(),
                };
                if pool.jobs.send(job).is_ok() {
                    self.running.insert(key.clone(), cancelled);
                } else {
                    slot.error = Some("无法启动 PDF 渲染线程".into());
                    changed = true;
                }
            }
        }
        changed
    }

    /// jobs 必须包含所有可见 PDF 引用，空列表表示全部离开视口。
    pub fn update(&mut self, jobs: Vec<Request>) -> bool {
        let now = Instant::now();
        self.tick = self.tick.wrapping_add(1);
        let wanted = self.plan(jobs, now);
        let mut changed = self.collect(&wanted);
        changed |= self.dispatch(&wanted, now);
        // 复用节点 ID 时不能把旧文件的内容展示在新附件上。
        let previous = self.shown.len();
        self.shown.retain(|id, key| {
            self.visible
                .get(id)
                .is_some_and(|(next, _)| next.path == key.path)
        });
        changed |= previous != self.shown.len();
        for (id, (key, _)) in &self.visible {
            if self.slots[key].sheet.is_some() && self.shown.get(id) != Some(key) {
                self.shown.insert(id.clone(), key.clone());
                changed = true;
            }
        }
        for key in self.shown.values() {
            if let Some(slot) = self.slots.get_mut(key) {
                slot.used = self.tick;
            }
        }
        self.trim();
        changed
    }

    fn trim(&mut self) {
        let mut bytes = 0;
        self.slots.retain(|_, slot| {
            // 失败只在当前可见期间记忆，重新进入视口时允许重试。
            if slot.used != self.tick {
                slot.error = None;
            }
            if let Some(sheet) = &slot.sheet {
                bytes += sheet.bytes;
            }
            slot.used == self.tick || slot.sheet.is_some()
        });
        if bytes <= CACHE_BYTES && self.slots.len() <= CACHE_PAGES {
            return;
        }
        let mut cold: Vec<_> = self
            .slots
            .iter()
            .filter(|(_, slot)| slot.used != self.tick)
            .map(|(key, slot)| (slot.used, key.clone()))
            .collect();
        cold.sort_unstable_by_key(|(age, _)| *age);
        for (_, key) in cold {
            if bytes <= CACHE_BYTES && self.slots.len() <= CACHE_PAGES {
                break;
            }
            if let Some(sheet) = self.slots.remove(&key).and_then(|s| s.sheet) {
                bytes -= sheet.bytes;
            }
        }
    }

    pub fn view(&self, id: &str, w: f32, h: f32) -> El {
        let panel = el().size(w, h).fill(Color::WHITE).clip_soft(0.);
        let error = self.error(id);
        let caption = |message: &str| {
            text(message.to_owned())
                .font(TextStyle::new(12., 500.))
                .color(Color::srgb(if error.is_some() {
                    0xb34b37
                } else {
                    0x6c7976
                }))
                .truncate()
        };
        if let Some(sheet) = self.sheet(id) {
            let page = panel.pixels_fit(sheet.image.pixels(), SurfaceFit::Fit);
            if let Some(message) = error {
                page.child(
                    el().absolute(0., 0.)
                        .size(w, 26.)
                        .center()
                        .fill(Color::WHITE.alpha(0.94))
                        .child(caption(message)),
                )
            } else {
                page
            }
        } else {
            panel
                .center()
                .child(caption(error.unwrap_or("正在读取 PDF…")))
        }
    }
}

impl Drop for Pages {
    fn drop(&mut self) {
        // 关闭窗口不会等待系统解码器返回。后台线程收到取消信号后跳过后续上传。
        for cancelled in self.running.values() {
            cancelled.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(id: &str, page: u32, side: u32) -> Request {
        Request {
            id: id.into(),
            path: "paper.pdf".into(),
            page,
            rect: None,
            side,
        }
    }

    fn sample(page: u32) -> pdf_engine::Page {
        let points = [595., 840. + f64::from(page)];
        pdf_engine::Page {
            width: 4,
            height: 2,
            rgba: vec![255; 32],
            pages: 9,
            points,
            viewport: Viewport::new(points),
        }
    }

    fn finish(pages: &mut Pages, jobs: &[Request]) {
        let deadline = Instant::now() + Duration::from_secs(5);
        pages.update(jobs.to_vec());
        while pages.busy() {
            assert!(Instant::now() < deadline, "后台 PDF 渲染超时");
            thread::sleep(Duration::from_millis(3));
            pages.update(jobs.to_vec());
        }
    }

    #[test]
    fn shared_page_uses_largest_request_and_stays_cached_offscreen() {
        let (tx, rx) = mpsc::channel();
        let ui_thread = thread::current().id();
        let mut pages = Pages::new(Arc::new(move |key, side| {
            assert_ne!(ui_thread, thread::current().id());
            tx.send(side).unwrap();
            Ok(sample(key.page))
        }));
        let (wake, wakes) = mpsc::sync_channel(1);
        pages.set_waker(Arc::new(move || {
            let _ = wake.try_send(());
        }));
        let jobs = [
            request("a", 2, 200),
            request("b", 2, 830),
            request("a", 2, 120),
        ];
        finish(&mut pages, &jobs);
        assert_eq!(pages.info("a"), Some((9, [595., 842.])));
        assert_eq!(pages.current_page("a"), Some(2));
        assert_eq!(pages.info("a"), pages.info("b"));
        assert_eq!(rx.try_recv().unwrap(), 1024);
        wakes.recv_timeout(Duration::from_secs(1)).unwrap();
        pages.update(Vec::new());
        assert!(pages.info("a").is_none());
        assert!(pages.viewport("a").is_none());
        assert!(pages.update(jobs.to_vec()));
        assert!(!pages.busy());
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn memory_pressure_never_discards_visible_pages() {
        let mut pages = Pages::new(Arc::new(|key, _| Ok(sample(key.page))));
        let jobs = [request("a", 1, 300), request("b", 2, 300)];
        finish(&mut pages, &jobs);
        for slot in pages.slots.values_mut() {
            slot.sheet.as_mut().unwrap().bytes = CACHE_BYTES;
        }
        pages.update(jobs.to_vec());
        assert_eq!(pages.slots.len(), 2);
        pages.update(vec![jobs[1].clone()]);
        assert_eq!(pages.slots.len(), 1);
        assert_eq!(pages.info("b"), Some((9, [595., 842.])));
    }

    #[test]
    fn viewport_follows_the_visible_sheet_including_rotation_and_crop_origin() {
        let crop = [120., 140., 520., 340.];
        let mut pages = Pages::new(Arc::new(move |key, _| {
            let mut page = sample(key.page);
            if key.page == 1 {
                assert_eq!(key.rect.map(|r| r.map(f64::from_bits)), Some(crop));
                page.viewport = Viewport {
                    bounds: [20., 40., 620., 440.],
                    rotation: 90,
                };
                page.points = [400., 600.];
                [page.width, page.height] = [2, 4];
            }
            Ok(page)
        }));
        let mut job = request("card", 1, 300);
        job.rect = Some(crop);
        finish(&mut pages, std::slice::from_ref(&job));
        let next = request("card", 2, 300);
        pages.update(vec![next.clone()]);
        assert_eq!(pages.current_page("card"), Some(1));
        assert_eq!(pages.info("card"), Some((9, [400., 600.])));
        let shown = pages.viewport("card").unwrap();
        assert_eq!(shown.display_points(Some(crop)), Some([200., 400.]));
        assert_eq!(
            shown.selection(Some(crop), [0., 0., 0.5, 0.5]),
            Some([120., 140., 320., 240.])
        );
        finish(&mut pages, &[next]);
        assert_eq!(pages.current_page("card"), Some(2));
        assert_eq!(pages.viewport("card").unwrap().bounds, [0., 0., 595., 842.]);
        assert_eq!(pages.viewport("card").unwrap().rotation, 0);
    }

    #[test]
    fn navigation_skips_obsolete_requests_and_rejects_late_replies() {
        let (tx, rx) = mpsc::channel();
        let release = Arc::new(AtomicBool::new(false));
        let gate = release.clone();
        let mut pages = Pages::new(Arc::new(move |key, _| {
            tx.send(key.page).unwrap();
            let limit = Instant::now() + Duration::from_secs(3);
            while !gate.load(Ordering::Acquire) && Instant::now() < limit {
                thread::sleep(Duration::from_millis(2));
            }
            Ok(sample(key.page))
        }));
        for page in [1, 2] {
            pages.update(vec![request("card", page, 300)]);
            assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), page);
        }
        pages.update(vec![request("card", 3, 300)]);
        pages.update(vec![request("card", 4, 300)]);
        release.store(true, Ordering::Release);
        finish(&mut pages, &[request("card", 4, 300)]);
        assert_eq!(rx.try_recv().unwrap(), 4);
        assert!(rx.try_recv().is_err());
        assert_eq!(pages.info("card"), Some((9, [595., 844.])));
        assert_eq!(pages.current_page("card"), Some(4));
        assert_eq!(pages.slots.len(), 1);
    }

    #[test]
    fn previous_pixels_survive_resize_and_failed_crop_but_never_cross_files() {
        let mut pages = Pages::new(Arc::new(|key, _| {
            if key.rect.is_some() {
                return Err("裁剪区域超出页面".into());
            }
            Ok(sample(key.page))
        }));
        let mut job = request("card", 1, 100);
        finish(&mut pages, std::slice::from_ref(&job));
        job.side = 801;
        pages.update(vec![job.clone()]);
        assert!(pages.busy());
        assert_eq!(pages.sheet("card").unwrap().side, 128);
        finish(&mut pages, std::slice::from_ref(&job));
        assert_eq!(pages.sheet("card").unwrap().side, 1024);
        job.rect = Some([700., 700., 701., 702.]);
        finish(&mut pages, std::slice::from_ref(&job));
        assert_eq!(pages.error("card"), Some("裁剪区域超出页面"));
        assert!(pages.sheet("card").is_some());
        job.path = "another.pdf".into();
        pages.update(vec![job]);
        assert!(pages.sheet("card").is_none());
    }
}
