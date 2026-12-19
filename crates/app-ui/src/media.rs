//! 把解码器接入 Rune。纹理池只保存已有画面的句柄，正在准备的替代品单独管理。
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use canvas_schema::BackgroundStyle;
use media_engine::{Demand, Frame, MediaEngine, MediaKind, Profile, TexturePool};
use rune::{
    El, Image, ImageCache, ImageLimits, MediaSource, Pixels, Player, PlayerState, SurfaceFit,
    Waker, el, text,
};

const TEXTURE_BUDGET: usize = 384 * 1024 * 1024;
const IMAGE_SETTLE: Duration = Duration::from_millis(140);
const MAX_LOADING: usize = 96;
const MAX_REPLACEMENTS: usize = MAX_LOADING / 2;

struct StillRequest {
    path: PathBuf,
    target: u32,
    not_before: Instant,
}

struct Loading {
    request: StillRequest,
    image: Image,
    side: u32,
}

enum Texture {
    Still { image: Image, side: u32 },
    Native(Player),
    Stream { pixels: Pixels, seconds: f64 },
}

impl Texture {
    fn seconds(&self) -> f64 {
        match self {
            Self::Native(player) => player.time(),
            Self::Stream { seconds, .. } => *seconds,
            Self::Still { .. } => 0.0,
        }
    }
}

pub struct Media {
    engine: MediaEngine,
    pool: TexturePool<Texture>,
    images: ImageCache,
    previous: Vec<Demand>,
    image_cap: u32,
    waiting: VecDeque<StillRequest>,
    loading: Vec<Loading>,
    starting: HashMap<PathBuf, (Player, Instant)>,
    playing: HashSet<PathBuf>,
    rune_failed: HashSet<PathBuf>,
    stream_failed: HashSet<PathBuf>,
    retry_native: bool,
    wake: Waker,
    zoom: f32,
}

fn image_cache(wake: Waker) -> ImageCache {
    let limits = ImageLimits::new()
        .with_first_frame_only(true)
        .with_mips(true)
        .with_gpu_only(true);
    ImageCache::new(wake).with_default_limits(limits)
}

impl Default for Media {
    fn default() -> Self {
        let wake: Waker = Arc::new(|| {});
        Self {
            engine: MediaEngine::new(),
            pool: TexturePool::new(TEXTURE_BUDGET),
            images: image_cache(wake.clone()),
            previous: Vec::new(),
            image_cap: u32::MAX,
            waiting: VecDeque::new(),
            loading: Vec::new(),
            starting: HashMap::new(),
            playing: HashSet::new(),
            rune_failed: HashSet::new(),
            stream_failed: HashSet::new(),
            retry_native: false,
            wake,
            zoom: 1.0,
        }
    }
}

/// Windows Media Foundation 只接收普通盘符路径。只对已校验的本地盘符去掉扩展前缀。
fn player_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    if let Some(std::path::Component::Prefix(prefix)) = path.components().next()
        && matches!(prefix.kind(), std::path::Prefix::VerbatimDisk(_))
        && let Some(plain) = path.to_str().and_then(|s| s.strip_prefix(r"\\?\"))
    {
        return PathBuf::from(plain);
    }
    path.to_owned()
}

/// 用不同的进入和退出阈值，避免在缩放临界点反复启动播放器。
fn prefer_native(size: u32, videos: usize, active: bool) -> bool {
    if active {
        size >= 256 && videos <= 6
    } else {
        size >= 384 && videos <= 4
    }
}

type Visible<'a> = HashMap<&'a Path, (MediaKind, u32)>;

fn demands_by_path(demands: &[Demand]) -> Visible<'_> {
    let mut merged = HashMap::with_capacity(demands.len());
    for d in demands {
        if let Some(kind) = MediaKind::of(&d.path) {
            let side = &mut merged.entry(d.path.as_path()).or_insert((kind, 0)).1;
            *side = (*side).max(d.width).max(d.height);
        }
    }
    merged
}

// 不依赖易碰撞的场景摘要。平移和同档缩放只顺序比较路径及请求档位。
fn same_plan<'a>(
    old: &[Demand],
    mut next: impl Iterator<Item = (&'a Path, u32, u32)>,
    image_cap: u32,
) -> bool {
    for previous in old {
        let Some((path, width, height)) = next.next() else {
            return false;
        };
        if previous.path.as_os_str() != path.as_os_str() {
            return false;
        }
        let before = previous.width.max(previous.height);
        let after = width.max(height);
        if before == after {
            continue;
        }
        let (a_level, b_level) = (Profile::level(before), Profile::level(after));
        // 同一档内仍可能跨过系统播放器的进出阈值。
        if a_level == b_level
            && prefer_native(before, 1, true) == prefer_native(after, 1, true)
            && prefer_native(before, 1, false) == prefer_native(after, 1, false)
        {
            continue;
        }
        if a_level.min(image_cap) != b_level.min(image_cap)
            || MediaKind::of(path) != Some(MediaKind::Image)
        {
            return false;
        }
    }
    // 新增的置顶或子画布引用可能恰好在旧序列末尾，不能仅检查公共前缀。
    next.next().is_none()
}

// 原纹理已包含相邻 mip，预算允许时直接缩小取样。超预算时仍按目标降级释放显存。
fn still_needed(pool: &TexturePool<Texture>, path: &Path, target: u32) -> bool {
    let Some(Texture::Still { image, side }) = pool.get(path) else {
        return true;
    };
    if *side == target {
        return false;
    }
    let extent = image.size().map_or(*side, |[w, h]| w.max(h));
    if target > *side {
        let vector = path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"));
        return vector
            || (extent >= *side
                && image
                    .intrinsic_size()
                    .is_none_or(|[w, h]| w.max(h) > *side as f32));
    }
    extent > target && (extent > 2 * target || pool.used_bytes() > TEXTURE_BUDGET)
}

impl StillRequest {
    fn refresh(
        &mut self,
        visible: &mut Visible<'_>,
        cap: u32,
        now: Instant,
        pool: &TexturePool<Texture>,
    ) -> bool {
        let path = self.path.as_path();
        let Some((_, size)) = visible.remove(path) else {
            return false;
        };
        let target = Profile::level(size).min(cap);
        if target != self.target {
            self.target = target;
            if !still_needed(pool, path, target) {
                return false;
            }
            if pool.get(path).is_some() {
                self.not_before = now + IMAGE_SETTLE;
            }
        }
        true
    }
}

impl Media {
    pub fn set_waker(&mut self, wake: Waker) {
        self.images = image_cache(wake.clone());
        self.wake = wake.clone();
        self.engine.set_waker(move || wake());
    }

    pub fn set_zoom(&mut self, zoom: f64) {
        self.zoom = zoom as f32;
    }

    pub fn busy(&self) -> bool {
        !self.waiting.is_empty()
            || !self.loading.is_empty()
            || !self.starting.is_empty()
            || self.engine.is_busy()
    }

    pub fn needs_plan(&self) -> bool {
        self.retry_native || self.engine.needs_update()
            || self.playing.iter().any(|p| !self.rune_failed.contains(p) &&
                matches!(self.pool.get(p), Some(Texture::Native(player)) if matches!(player.state(), PlayerState::Failed(_))))
    }

    pub fn matches<'a>(&self, next: impl Iterator<Item = (&'a Path, u32, u32)>) -> bool {
        same_plan(&self.previous, next, self.image_cap)
    }

    /// 只有元素树需要改绑时返回 true。原生播放和同尺寸流帧由 Rune 直接唤醒绘制。
    pub fn update(&mut self, demands: Vec<Demand>) -> bool {
        self.retry_native = false;
        let mut visible = demands_by_path(&demands);
        self.playing.retain(|path| {
            if visible.contains_key(path.as_path()) {
                return true;
            }
            if let Some(Texture::Native(player)) = self.pool.get(path) {
                player.pause();
            }
            false
        });
        self.pool.set_visible(visible.keys().copied());
        self.starting
            .retain(|path, _| visible.contains_key(path.as_path()));
        self.rune_failed
            .retain(|path| visible.contains_key(path.as_path()));
        self.stream_failed
            .retain(|path| visible.contains_key(path.as_path()));

        let videos = visible
            .values()
            .filter(|(kind, _)| *kind == MediaKind::Video)
            .count();
        let cap = Profile::for_view(MediaKind::Image, u32::MAX, videos, visible.len()).side;
        self.image_cap = cap;
        let now = Instant::now();
        // 同源的排队/在途请求直接改目标，首张图片完成前不反复取消重解码。
        self.loading
            .retain_mut(|job| job.request.refresh(&mut visible, cap, now, &self.pool));
        self.waiting
            .retain_mut(|req| req.refresh(&mut visible, cap, now, &self.pool));
        let mut streams = Vec::new();
        let mut changed = false;
        for (path, (kind, side)) in visible {
            if kind == MediaKind::Image && !self.rune_failed.contains(path) {
                let target = Profile::level(side).min(cap);
                if still_needed(&self.pool, path, target) {
                    let mut request = StillRequest {
                        path: path.to_owned(),
                        target,
                        not_before: now,
                    };
                    if self.pool.get(path).is_some() {
                        request.not_before += IMAGE_SETTLE;
                        self.waiting.push_back(request);
                    } else {
                        self.waiting.push_front(request);
                    }
                }
                continue;
            }
            if kind == MediaKind::Video && cfg!(any(windows, target_os = "macos")) {
                let active = matches!(self.pool.get(path), Some(Texture::Native(_)))
                    || self.starting.contains_key(path);
                if !self.rune_failed.contains(path)
                    && (prefer_native(side, videos, active) || self.stream_failed.contains(path))
                {
                    changed |= self.native(path);
                    if !self.rune_failed.contains(path) {
                        continue;
                    }
                } else {
                    changed |= self.starting.remove(path).is_some();
                }
            }
            let start = self.pool.get(path).map_or(0.0, Texture::seconds);
            let side = if kind == MediaKind::Image {
                side.min(cap)
            } else {
                side
            };
            streams.push(Demand::new(path, side, side).start_at(start));
        }
        self.previous = demands;
        self.engine.update(streams);
        changed | self.receive()
    }

    /// 相机与几何不变时只消费新帧，不再遍历节点或重新分配路径映射。
    pub fn receive(&mut self) -> bool {
        let mut changed = self.poll_stills(Instant::now());
        // 首帧到达后只接管对应播放器，无需重新收集整张画布的图片需求。
        self.starting.retain(|path, (player, started)| {
            if matches!(player.state(), PlayerState::Failed(_))
                || started.elapsed() > Duration::from_secs(8)
            {
                self.rune_failed.insert(path.clone());
                self.retry_native = true;
                (self.wake)();
            } else if player.presented_time().is_some() {
                let (w, h) = player.natural_size().unwrap_or((1920, 1080));
                self.playing.insert(path.clone());
                self.pool.insert(
                    path.clone(),
                    Texture::Native(player.clone()),
                    w as usize * h as usize * 4,
                );
            } else {
                return true;
            }
            changed = true;
            false
        });
        // 单次轮询设置上限，避免同时完成的解码任务长时间占据 UI 线程。
        const BATCH: usize = 16;
        for n in 1..=BATCH {
            let Some(frame) = self.engine.try_recv() else {
                break;
            };
            changed |= self.publish(frame);
            if n == BATCH {
                (self.wake)();
            }
        }
        for path in self.engine.take_failures() {
            if self.stream_failed.insert(path) {
                // FFmpeg 不可用时，下次调度尝试系统播放器，保留仍可用的旧画面。
                changed = true;
                self.retry_native = true;
                (self.wake)();
            }
        }
        changed
    }

    fn poll_stills(&mut self, now: Instant) -> bool {
        let mut changed = false;
        let mut i = 0;
        while i < self.loading.len() {
            let job = &self.loading[i];
            let path = job.request.path.as_path();
            // 已有 GPU 纹理时保留原图，直至替代纹理完成后台上传。
            if !job.image.is_ready()
                || (job.side == job.request.target
                    && job.image.error().is_none()
                    && !job.image.is_resident()
                    && matches!(self.pool.get(path), Some(Texture::Still {image: old,..}) if old.is_resident()))
            {
                i += 1;
                continue;
            }
            let Loading {
                image,
                side,
                mut request,
            } = self.loading.swap_remove(i);
            let Some([w, h]) = image.size() else {
                if side != request.target {
                    self.waiting.push_back(request);
                    continue;
                }
                self.rune_failed.insert(request.path);
                self.retry_native = true;
                (self.wake)();
                continue;
            };
            let bytes = w as usize * h as usize * 4;
            if side == request.target {
                changed = true;
                self.pool.insert(
                    request.path,
                    Texture::Still { image, side },
                    bytes + bytes / 3,
                );
            } else {
                // 视口在解码中已变化。只在尚无画面时接收过渡帧。
                if self.pool.get(&request.path).is_none() {
                    changed = true;
                    self.pool.insert(
                        request.path.clone(),
                        Texture::Still { image, side },
                        bytes + bytes / 3,
                    );
                }
                if still_needed(&self.pool, &request.path, request.target) {
                    request.not_before = now + IMAGE_SETTLE;
                    self.waiting.push_back(request);
                }
            }
        }
        // 限制每次交给 Rune 的请求数。让初次显示优先于替换已有纹理。
        let available = MAX_LOADING - self.loading.len();
        for _ in 0..available.min(self.waiting.len()) {
            let request = self.waiting.pop_front().expect("排队长度已检查");
            // 为新进入视口的首帧保留槽位，避免未完成的显存替换阻塞所有新图。
            if request.not_before > now
                || (self.loading.len() >= MAX_REPLACEMENTS
                    && self.pool.get(&request.path).is_some())
            {
                self.waiting.push_back(request);
                continue;
            }
            let side = request.target;
            let image =
                self.images
                    .file_resized(&request.path, [side as f32; 2], 1.0, SurfaceFit::Fit);
            image.warm();
            self.loading.push(Loading {
                request,
                image,
                side,
            });
        }
        changed
    }

    fn native(&mut self, path: &Path) -> bool {
        if let Some(Texture::Native(player)) = self.pool.get(path) {
            if matches!(player.state(), PlayerState::Failed(_)) {
                return self.rune_failed.insert(path.to_owned());
            }
            if !self.playing.contains(path) {
                self.playing.insert(path.to_owned());
                player.play();
            }
            return false;
        }
        if self.starting.contains_key(path) {
            return false;
        }
        let player = Player::video_only(MediaSource::File(player_path(path)));
        player.set_looping(true);
        player.set_waker(self.wake.clone());
        if let Some(texture) = self.pool.get(path) {
            player.seek(texture.seconds());
        }
        player.preload();
        player.play();
        self.starting
            .insert(path.to_owned(), (player, Instant::now()));
        true
    }

    fn publish(&mut self, frame: Frame) -> bool {
        let Frame {
            path,
            width,
            height,
            rgba,
        } = frame;
        let bytes = rgba.len();
        let seconds = self.engine.position(&path).unwrap_or_default();
        self.stream_failed.remove(&path);
        if let Some(Texture::Stream {
            pixels,
            seconds: previous,
        }) = self.pool.get_mut(&path)
            && pixels.size() == (width, height)
        {
            *previous = seconds;
            // 移交 Vec 所有权，复用图集槽。多次更新由 Rune 合并为一次上传。
            pixels.set(width, height, rgba);
            return false;
        }
        let pixels = Pixels::from_rgba(width, height, rgba);
        self.playing.remove(&path);
        self.pool
            .insert(path, Texture::Stream { pixels, seconds }, bytes);
        true
    }

    pub fn view(&self, path: &Path, w: f32, h: f32, style: Option<BackgroundStyle>) -> El {
        let fit = if style == Some(BackgroundStyle::Cover) {
            SurfaceFit::Fill
        } else {
            SurfaceFit::Fit
        };
        let base = el().size(w, h).clip_soft(0.0);
        let picture = |pixels: &Pixels, original: Option<[f32; 2]>| {
            if style == Some(BackgroundStyle::Repeat) {
                let (pw, ph) = pixels.size();
                let tile = original.unwrap_or([pw as f32, ph as f32]);
                base.pixels_tile(pixels, tile.map(|n| n * self.zoom))
            } else {
                base.pixels_fit(pixels, fit)
            }
        };
        let content = match self.pool.get(path) {
            Some(Texture::Still { image, .. }) => picture(image.pixels(), image.intrinsic_size()),
            Some(Texture::Stream { pixels, .. }) => picture(pixels, None),
            Some(Texture::Native(player)) => return el().size(w, h).video(player, fit),
            None if self.stream_failed.contains(path) && !self.starting.contains_key(path) => {
                return el().size(w, h).center().child(text("媒体加载失败"));
            }
            None => el().size(w, h),
        };
        // 原生播放器须实际进入 Rune 绘制链才会提交首帧，切换期间仍在下层显示旧纹理。
        if let Some((player, _)) = self.starting.get(path) {
            content.child(el().absolute(0.0, 0.0).size(w, h).video(player, fit))
        } else {
            content
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_references_use_largest_visible_extent() {
        let demands = vec![
            Demand::new("v.mp4", 120, 80),
            Demand::new("v.mp4", 640, 800),
        ];
        let merged = demands_by_path(&demands);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[Path::new("v.mp4")], (MediaKind::Video, 800));
    }

    #[test]
    fn video_route_has_hysteresis() {
        assert!(prefer_native(400, 2, false));
        assert!(prefer_native(320, 5, true));
        assert!(!prefer_native(320, 5, false));
        assert!(!prefer_native(200, 2, true));
        assert!(!prefer_native(1920, 7, true));
    }

    #[test]
    fn mixed_requests_only_replan_at_meaningful_thresholds() {
        let view = |img, clip| {
            [
                Demand::new("a.jpg", img, 20),
                Demand::new("b.mp4", clip, 10),
            ]
        };
        let next = |img, clip| {
            [
                (Path::new("a.jpg"), img, 20),
                (Path::new("b.mp4"), clip, 10),
            ]
            .into_iter()
        };
        assert!(same_plan(&view(130, 400), next(148, 510), 1024));
        assert!(same_plan(&view(130, 400), next(555, 510), 128));
        assert!(!same_plan(&view(130, 400), next(555, 510), 1024));
        assert!(!same_plan(&view(130, 255), next(130, 256), 64));
        assert!(!same_plan(&view(130, 383), next(130, 384), 64));
        assert!(!same_plan(&view(130, 512), next(130, 513), 64));
    }

    #[test]
    fn borrowed_plan_detects_tail_changes_replacement_and_reordering() {
        let old = [Demand::new("a.jpg", 130, 20), Demand::new("b.mp4", 400, 10)];
        let a = (Path::new("a.jpg"), 130, 20);
        let b = (Path::new("b.mp4"), 400, 10);
        let c = (Path::new("c.mp4"), 400, 10);
        assert!(same_plan(&old, [a, b].into_iter(), 128));
        assert!(!same_plan(&old, [a].into_iter(), 128));
        assert!(!same_plan(&old, [a, b, a].into_iter(), 128));
        assert!(!same_plan(&old, [a, c].into_iter(), 128));
        assert!(!same_plan(&old, [b, a].into_iter(), 128));
        assert!(!same_plan(&[], [a].into_iter(), 128));
        assert!(same_plan(&[], std::iter::empty(), 128));
    }

    #[test]
    fn zoom_reversal_reuses_existing_mips_and_cancels_delayed_decode() {
        let mut media = Media::default();
        let path = PathBuf::from("in-memory.png");
        let image = media.images.rgba(128, 64, vec![200; 128 * 64 * 4]);
        image.wait().unwrap();
        let id = image.id();
        media.pool.insert(
            path.clone(),
            Texture::Still { image, side: 128 },
            128 * 64 * 4,
        );
        let view = |side| vec![Demand::new(&path, side, 30)];
        media.update(view(60));
        assert!(!media.busy(), "可从现有 mip 直接取样");
        media.update(view(240));
        assert!(!media.busy(), "原图已经达到固有尺寸");
        assert!(
            matches!(media.pool.get(&path), Some(Texture::Still { image, .. }) if image.id() == id)
        );

        // SVG 可继续重栅格化。模拟已持有一份可见的位图，取消前不发生文件 I/O。
        let vector = PathBuf::from("in-memory.svg");
        let image = media.images.rgba(128, 64, vec![100; 128 * 64 * 4]);
        image.wait().unwrap();
        let id = image.id();
        media.pool.insert(
            vector.clone(),
            Texture::Still { image, side: 128 },
            128 * 64 * 4,
        );
        let view = |side| vec![Demand::new(&vector, side, 30)];
        media.update(view(256));
        assert_eq!(media.waiting.len(), 1);
        assert!(media.loading.is_empty());
        media.update(view(80));
        assert!(media.waiting.is_empty());
        assert!(media.loading.is_empty());
        assert!(
            matches!(media.pool.get(&vector), Some(Texture::Still { image, .. }) if image.id() == id)
        );
    }

    #[test]
    fn streaming_updates_reuse_the_handle_bound_to_the_view() {
        let mut media = Media::default();
        let path = PathBuf::from("clip.mp4");
        let frame = |r| Frame {
            path: path.clone(),
            width: 1,
            height: 1,
            rgba: vec![r, 2, 3, 255],
        };
        assert!(media.publish(frame(1)));
        let Some(Texture::Stream { pixels, .. }) = media.pool.get(&path) else {
            panic!("缺少首帧")
        };
        let bound = pixels.clone();
        assert!(!media.publish(frame(4)));
        assert_eq!(bound.to_rgba(), Some((1, 1, vec![4, 2, 3, 255])));
    }

    #[test]
    fn new_image_does_not_replace_visible_pixels_before_it_is_ready() {
        let mut media = Media::default();
        let path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../examples/media/summit.png");
        let visible = || vec![Demand::new(&path, 220, 130)];
        media.publish(Frame {
            path: path.clone(),
            width: 1,
            height: 1,
            rgba: vec![4, 2, 3, 255],
        });
        media.update(visible());
        assert!(matches!(
            media.pool.get(&path),
            Some(Texture::Stream { .. })
        ));
        let deadline = Instant::now() + Duration::from_secs(10);
        while media.busy() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
            media.update(visible());
        }
        let Some(Texture::Still { image, .. }) = media.pool.get(&path) else {
            panic!("Rune 未能加载示例图片")
        };
        let [width, height] = image.size().expect("应保留图像尺寸");
        assert!(width.max(height) <= 256);
        assert!(
            image
                .intrinsic_size()
                .is_some_and(|[w, h]| w.max(h) > 256.0)
        );
    }

    #[cfg(windows)]
    #[test]
    fn only_plain_verbatim_drives_are_converted_for_media_foundation() {
        assert_eq!(
            player_path(Path::new(r"\\?\F:\项目\v.mp4")),
            Path::new(r"F:\项目\v.mp4")
        );
        let unc = Path::new(r"\\?\UNC\share\v.mp4");
        assert_eq!(player_path(unc), unc);
    }
}
