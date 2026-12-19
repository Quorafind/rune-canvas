use crate::{Demand, Frame, MediaKind, decode, video};
use crossbeam_channel::{Receiver, Sender, TrySendError, bounded, unbounded};
use crossbeam_queue::ArrayQueue;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock, Weak};
use std::thread;
use std::time::{Duration, Instant};

const VIDEO_WORKERS: usize = 6;
const SETTLE: Duration = Duration::from_millis(200);
const LEVELS: [u32; 10] = [64, 128, 256, 512, 768, 1024, 1536, 1920, 2560, 4096];
type Wake = Arc<dyn Fn() + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Profile {
    pub side: u32,
    pub fps: u32,
    pub sliced: bool,
}

impl Profile {
    /// 不考虑总预算时应选的最小长边档。输入仍在同档时不用重建调度计划。
    pub fn level(size: u32) -> u32 {
        let index = LEVELS.partition_point(|&n| n < size);
        LEVELS[index.min(LEVELS.len() - 1)]
    }

    /// size 是屏幕长边的物理像素，videos 和 visible 分别是可见视频数和媒体总数。
    pub fn for_view(kind: MediaKind, size: u32, videos: usize, visible: usize) -> Self {
        // 以最坏的方形图估计峰值，优先缩小可见源，绝不把尺寸降到零。
        let budget = (48 * 1024 * 1024usize / visible.max(1)).isqrt() as u32;
        let limit = match kind {
            MediaKind::Image => budget,
            MediaKind::Video => budget.min(match videos {
                0..=2 => 1920,
                3..=4 => 1024,
                5..=6 => 768,
                _ => 512,
            }),
        };
        let ceiling = LEVELS.partition_point(|&n| n <= limit).saturating_sub(1);
        let side = Self::level(size).min(LEVELS[ceiling]);
        let fps = match kind {
            MediaKind::Image => 0,
            MediaKind::Video if videos > 4 || side <= 256 => 15,
            MediaKind::Video if videos > 2 || side <= 768 => 30,
            MediaKind::Video => 60,
        };
        Self {
            side,
            fps,
            sliced: fps > 0 && videos > VIDEO_WORKERS,
        }
    }
}

enum Notice {
    Frame(Weak<Job>),
    Finished(Weak<Job>, Result<(), String>),
}

pub(super) struct Job {
    pub path: PathBuf,
    pub profile: Profile,
    pub info: Arc<OnceLock<video::Info>>,
    pub start: f64,
    cancelled: AtomicBool,
    latest: ArrayQueue<(Frame, Option<f64>)>,
    notices: Sender<Notice>,
    wake: Option<Wake>,
}

impl Job {
    pub fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }

    fn notify(&self, event: Notice) {
        if self.notices.send(event).is_ok()
            && let Some(wake) = &self.wake
        {
            wake();
        }
    }

    pub fn publish(self: &Arc<Self>, frame: Frame, position: Option<f64>) -> Option<Vec<u8>> {
        // 一个来源最多一帧待上传，仅从空变为非空时唤醒 UI。
        if self.cancelled() {
            return None;
        }
        if let Some((dropped, _)) = self.latest.force_push((frame, position)) {
            // 同一任务的帧尺寸固定，落后的缓冲可直接接收下一帧。
            return Some(dropped.rgba);
        }
        self.notify(Notice::Frame(Arc::downgrade(self)));
        None
    }
}

struct Track {
    job: Arc<Job>,
    pending: Option<(Profile, Instant)>,
    position: Option<f64>,
    busy: bool,
    error: Option<String>,
}

impl Drop for Track {
    fn drop(&mut self) {
        self.job.cancelled.store(true, Ordering::Relaxed);
    }
}

// 图片和持续占用解码器的视频分开排队，后台进程阻塞不能饿死图片。
struct Workers {
    queue: VecDeque<Arc<Job>>,
    send: Sender<Arc<Job>>,
}

impl Workers {
    fn new(count: usize) -> Self {
        let (send, recv) = bounded::<Arc<Job>>(count);
        for _ in 0..count {
            let recv = recv.clone();
            thread::spawn(move || {
                for job in recv {
                    if job.cancelled() {
                        continue;
                    }
                    let result = decode::run(&job);
                    if !job.cancelled() {
                        job.notify(Notice::Finished(Arc::downgrade(&job), result));
                    }
                }
            });
        }
        Self {
            queue: VecDeque::new(),
            send,
        }
    }

    fn flush(&mut self) {
        while let Some(job) = self.queue.pop_front() {
            if job.cancelled() {
                continue;
            }
            match self.send.try_send(job) {
                Ok(()) => {}
                Err(TrySendError::Full(job)) => {
                    self.queue.push_front(job);
                    break;
                }
                Err(TrySendError::Disconnected(job)) => job.notify(Notice::Finished(
                    Arc::downgrade(&job),
                    Err("媒体工作线程已退出".into()),
                )),
            }
        }
    }
}

/// UI 线程提交需求和取出最新帧都无需等待解码。移出视口或销毁引擎只发出取消信号，
/// 子进程的等待和回收都由工作线程完成。
pub struct MediaEngine {
    tracks: HashMap<PathBuf, Track>,
    images: Workers,
    videos: Workers,
    notices: Sender<Notice>,
    recv: Receiver<Notice>,
    wake: Option<Wake>,
    running: usize,
    next_update: Option<Instant>,
    failures: Vec<PathBuf>,
}

impl Default for MediaEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaEngine {
    pub fn new() -> Self {
        let (notices, recv) = unbounded();
        Self {
            tracks: HashMap::new(),
            images: Workers::new(2),
            videos: Workers::new(VIDEO_WORKERS),
            notices,
            recv,
            wake: None,
            running: 0,
            next_update: None,
            failures: Vec::new(),
        }
    }

    /// 在第一次 update 前注册。回调运行于后台线程，应只请求 UI 唤醒。
    pub fn set_waker(&mut self, wake: impl Fn() + Send + Sync + 'static) {
        self.wake = Some(Arc::new(wake));
    }

    pub fn error(&self, path: &Path) -> Option<&str> {
        self.tracks.get(path)?.error.as_deref()
    }

    pub fn is_busy(&self) -> bool {
        self.running > 0 || self.next_update.is_some()
    }

    /// 仅在分级稳定期结束时需要重新规划，普通视频帧不改变可见需求。
    pub fn needs_update(&self) -> bool {
        self.next_update
            .is_some_and(|deadline| Instant::now() >= deadline)
    }

    /// 只交付新失败。普通视频帧无需遍历所有图片轨道查询错误。
    pub fn take_failures(&mut self) -> impl Iterator<Item = PathBuf> + '_ {
        self.failures.drain(..)
    }

    /// 最后取出的帧对应的估计播放时间（秒）。
    pub fn position(&self, path: &Path) -> Option<f64> {
        self.tracks.get(path)?.position
    }

    pub fn update(&mut self, visible: impl IntoIterator<Item = Demand>) {
        let mut wanted = HashMap::new();
        for demand in visible {
            let Some(kind) = MediaKind::of(&demand.path) else {
                continue;
            };
            let size = demand.width.max(demand.height);
            let entry = wanted
                .entry(demand.path)
                .or_insert((kind, size, demand.start));
            entry.1 = size.max(entry.1);
        }
        self.tracks.retain(|path, track| {
            let keep = wanted.contains_key(path);
            if !keep && track.busy {
                self.running -= 1;
            }
            keep
        });
        let videos = wanted.values().filter(|e| e.0 == MediaKind::Video).count();
        let visible = wanted.len();
        let now = Instant::now();
        self.next_update = None;
        for (path, (kind, size, start)) in wanted {
            let profile = Profile::for_view(kind, size, videos, visible);
            if let Some(track) = self.tracks.get_mut(&path) {
                if track.job.profile == profile {
                    track.pending = None;
                    continue;
                }
                // 避免滚轮在两个尺寸档之间来回抖动时不断重启 FFmpeg。
                let since = match track.pending {
                    Some((next, since)) if next == profile => since,
                    _ => now,
                };
                let deadline = since + SETTLE;
                if now < deadline {
                    track.pending = Some((profile, since));
                    self.next_update = Some(self.next_update.map_or(deadline, |t| t.min(deadline)));
                    continue;
                }
            }
            self.schedule(path, profile, start);
        }
        self.images.queue.retain(|job| !job.cancelled());
        self.videos.queue.retain(|job| !job.cancelled());
        self.failures
            .retain(|path| self.tracks.get(path).is_some_and(|t| t.error.is_some()));
        self.images.flush();
        self.videos.flush();
    }

    fn schedule(&mut self, path: PathBuf, profile: Profile, start: f64) {
        let old = self.tracks.get(&path);
        if !old.is_some_and(|t| t.busy) {
            self.running += 1;
        }
        let position = old.and_then(|t| t.position);
        let job = Arc::new(Job {
            path: path.clone(),
            profile,
            info: old.map(|t| t.job.info.clone()).unwrap_or_default(),
            start: position.unwrap_or(start),
            cancelled: AtomicBool::new(false),
            latest: ArrayQueue::new(1),
            notices: self.notices.clone(),
            wake: self.wake.clone(),
        });
        let workers = if profile.fps == 0 {
            &mut self.images
        } else {
            &mut self.videos
        };
        workers.queue.push_back(job.clone());
        self.tracks.insert(
            path,
            Track {
                job,
                pending: None,
                position,
                busy: true,
                error: None,
            },
        );
    }

    pub fn try_recv(&mut self) -> Option<Frame> {
        while let Ok(notice) = self.recv.try_recv() {
            let weak = match &notice {
                Notice::Frame(weak) | Notice::Finished(weak, _) => weak,
            };
            // 已取消任务的通知既不持有像素，也不能覆盖新一代帧。
            let Some(job) = weak.upgrade() else { continue };
            if job.cancelled() {
                continue;
            }
            let track = self.tracks.get_mut(&job.path)?;
            match notice {
                Notice::Frame(_) => {
                    if let Some((frame, position)) = job.latest.pop() {
                        track.position = position;
                        return Some(frame);
                    }
                }
                Notice::Finished(_, result) => {
                    self.running -= 1;
                    track.busy = false;
                    track.error = result.err();
                    if track.error.is_some() {
                        self.failures.push(job.path.clone());
                    }
                    if job.profile.sliced && track.error.is_none() {
                        // 并发超额时轮流解码短片段，其他视频仍保留最后的真实帧。
                        let pending = track.pending;
                        self.schedule(job.path.clone(), job.profile, job.start);
                        self.tracks.get_mut(&job.path)?.pending = pending;
                    }
                    self.images.flush();
                    self.videos.flush();
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visible_pixels_and_concurrency_both_limit_work() {
        let profile = |size, count| Profile::for_view(MediaKind::Video, size, count, count);
        let close = profile(1500, 1);
        let far = profile(14, 1);
        let crowded = profile(1500, 30);
        assert_eq!(close.fps, 60);
        assert_eq!(far.fps, 15);
        assert!(far.side < close.side);
        assert!(crowded.sliced);
        assert!(crowded.side < close.side);
        assert!(profile(0, usize::MAX).side > 0);
        assert_eq!(profile(u32::MAX, 2).side, 1920);
    }

    #[test]
    fn slow_consumer_gets_latest_frame_and_not_stale_generation() {
        let mut engine = MediaEngine::new();
        let path = PathBuf::from("video.mp4");
        let profile = Profile::for_view(MediaKind::Video, 400, 1, 1);
        engine.schedule(path.clone(), profile, 0.0);
        let job = engine.tracks[&path].job.clone();
        let frame = |v| Frame {
            path: path.clone(),
            width: 1,
            height: 1,
            rgba: vec![v; 4],
        };
        for x in 1..=30 {
            let recycled = job.publish(frame(x), Some(f64::from(x)));
            assert_eq!(recycled, (x > 1).then(|| vec![x - 1; 4]));
        }
        assert_eq!(engine.recv.len(), 1);
        assert_eq!(engine.try_recv().unwrap().rgba, vec![30; 4]);
        assert_eq!(engine.position(&path), Some(30.0));
        job.publish(frame(31), Some(31.0));
        engine.schedule(path.clone(), profile, 0.0);
        assert!(job.cancelled());
        assert!(engine.try_recv().is_none());
        assert_eq!(engine.tracks[&path].job.start, 30.0);
        assert_eq!(engine.running, 1);
        engine.update([]);
        assert!(!engine.is_busy());
    }

    #[test]
    fn png_round_trip_coalesces_and_wakes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("测试.png");
        let rgba = image::Rgba([20u8, 10, 30, 50]);
        image::RgbaImage::from_pixel(180, 90, rgba)
            .save(&path)
            .unwrap();
        let mut engine = MediaEngine::new();
        let (wake, recv) = bounded(1);
        engine.set_waker(move || {
            let _ = wake.try_send(());
        });
        engine.update([Demand::new(&path, 10, 10), Demand::new(&path, 180, 90)]);
        assert_eq!(engine.tracks.len(), 1);
        recv.recv_timeout(Duration::from_secs(3)).unwrap();
        let frame = engine.try_recv().unwrap();
        assert_eq!((frame.width, frame.height), (180, 90));
        assert_eq!(frame.rgba[..4], rgba.0);
        assert_eq!(frame.path, path);
        engine.update([]);
        assert!(!engine.is_busy());
    }

    #[test]
    fn remote_sources_generate_an_error_without_loading() {
        let mut engine = MediaEngine::new();
        let (wake, recv) = bounded(1);
        engine.set_waker(move || {
            let _ = wake.try_send(());
        });
        let path = Path::new("https://example.invalid/movie.mp4");
        engine.update([Demand::new(path, 128, 128)]);
        recv.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(engine.try_recv().is_none());
        assert!(engine.error(path).is_some());
        assert_eq!(
            engine.take_failures().collect::<Vec<_>>(),
            [path.to_owned()]
        );
        assert!(engine.take_failures().next().is_none());
        assert!(!engine.is_busy());
    }

    #[test]
    fn returning_to_current_level_cancels_the_scheduled_switch() {
        let mut engine = MediaEngine::new();
        let path = Path::new("missing-thumbnail.jpg");
        engine.update([Demand::new(path, 110, 80)]);
        let original = engine.tracks[path].job.clone();
        engine.update([Demand::new(path, 350, 250)]);
        assert!(engine.next_update.is_some());
        engine.update([Demand::new(path, 120, 90)]);
        assert!(engine.next_update.is_none());
        assert!(Arc::ptr_eq(&original, &engine.tracks[path].job));
        engine.update([]);
        assert!(!engine.is_busy());
    }

    #[test]
    fn extension_matching_is_ascii_case_insensitive_and_bounded() {
        for (file, expected) in [
            ("图.JpEg", Some(MediaKind::Image)),
            ("片段.WEBM", Some(MediaKind::Video)),
            ("文本.markdown", None),
            ("无扩展名", None),
        ] {
            assert_eq!(MediaKind::of(Path::new(file)), expected);
        }
    }
}
