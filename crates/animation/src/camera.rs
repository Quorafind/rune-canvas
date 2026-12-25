use crate::{Point, Spring};

/// 无限画布相机。offset 是世界原点对应的屏幕坐标，所有手势参数使用逻辑像素。
#[derive(Clone, Debug)]
pub struct Camera {
    offset: Point,
    zoom: f64,
    log_zoom: Spring,
    anchor: Point,
    velocity: Point,
    panning: bool,
    idle_secs: f64,
}

impl Default for Camera {
    fn default() -> Self {
        Self::new(Point::ZERO, 1.0)
    }
}

impl Camera {
    pub const MIN_ZOOM: f64 = 1.0 / 64.0;
    pub const MAX_ZOOM: f64 = 64.0;
    const FRICTION: f64 = 7.5;
    const MAX_SPEED: f64 = 5_000.0;
    const MIN_SPEED: f64 = 0.5;
    const RELEASE_TIMEOUT: f64 = 0.08;

    pub fn new(offset: Point, zoom: f64) -> Self {
        let zoom = if zoom.is_finite() {
            zoom.clamp(Self::MIN_ZOOM, Self::MAX_ZOOM)
        } else {
            1.0
        };
        Self {
            offset: if offset.is_finite() {
                offset
            } else {
                Point::ZERO
            },
            zoom,
            log_zoom: Spring::with_rate(zoom.ln(), 32.0),
            anchor: Point::ZERO,
            velocity: Point::ZERO,
            panning: false,
            idle_secs: 0.0,
        }
    }

    pub fn offset(&self) -> Point {
        self.offset
    }

    pub fn zoom(&self) -> f64 {
        self.zoom
    }

    pub fn target_zoom(&self) -> f64 {
        self.log_zoom
            .target()
            .exp()
            .clamp(Self::MIN_ZOOM, Self::MAX_ZOOM)
    }

    /// 停止惯性并将指定世界坐标立即居中到视口中心。
    pub fn center_on(&mut self, world: Point, viewport: Point) {
        if !world.is_finite() || !viewport.is_finite() {
            return;
        }
        self.stop();
        self.offset = viewport * 0.5 - world * self.zoom;
    }

    pub fn world_to_screen(&self, world: Point) -> Point {
        world * self.zoom + self.offset
    }

    pub fn screen_to_world(&self, screen: Point) -> Point {
        (screen - self.offset) / self.zoom
    }

    /// 对目标倍率连续累乘，避免在一帧内收到多次滚轮事件时丢失输入。
    pub fn zoom_at(&mut self, anchor_screen: Point, factor: f64) {
        if !anchor_screen.is_finite() || !factor.is_finite() || factor <= 0.0 {
            return;
        }
        self.anchor = anchor_screen;
        self.velocity = Point::ZERO;
        let target = self.log_zoom.target() + factor.ln();
        self.log_zoom
            .set_target(target.clamp(Self::MIN_ZOOM.ln(), Self::MAX_ZOOM.ln()));
    }

    pub fn begin_pan(&mut self) {
        self.stop();
        self.panning = true;
    }

    /// 直接跟手位移，按事件间隔估计释放速度。dt 不可用时仍保留位移。
    pub fn pan_by(&mut self, delta_screen: Point, dt: f64) {
        if !delta_screen.is_finite() {
            return;
        }
        if !self.panning {
            self.begin_pan();
        }
        self.offset += delta_screen;
        self.anchor += delta_screen;
        self.idle_secs = 0.0;
        if !dt.is_finite() || dt <= 0.0 || dt > 0.2 {
            self.velocity = Point::ZERO;
            return;
        }
        // 用低通滤波避免最后一个鼠标事件的噪声决定整段惯性轨迹。
        let dt = dt.max(0.0001);
        let mut sample = delta_screen / dt;
        let speed = sample.length();
        if speed > Self::MAX_SPEED {
            sample = delta_screen * (Self::MAX_SPEED / delta_screen.length());
        }
        let weight = -(-dt / 0.025).exp_m1();
        self.velocity += (sample - self.velocity) * weight;
    }

    pub fn end_pan(&mut self) {
        self.panning = false;
        if self.velocity.length() < Self::MIN_SPEED {
            self.velocity = Point::ZERO;
        }
    }

    /// 原地中断相机运动，供节点拖动、编辑和点击定位使用。
    pub fn stop(&mut self) {
        self.panning = false;
        self.velocity = Point::ZERO;
        self.log_zoom.snap(self.log_zoom.value());
    }

    /// 保持当前缩放比，若目标世界矩形超出视口安全区，则将视口平滑对准其中心。
    pub fn focus_rect(&mut self, rect: crate::Rect, viewport: Point, pad: f64) {
        if !viewport.is_finite() || viewport.x <= 0.0 || viewport.y <= 0.0 {
            return;
        }
        self.stop();
        let left = rect.x * self.zoom + self.offset.x;
        let top = rect.y * self.zoom + self.offset.y;
        let right = (rect.x + rect.width) * self.zoom + self.offset.x;
        let bottom = (rect.y + rect.height) * self.zoom + self.offset.y;
        let mx = pad.min(viewport.x * 0.25);
        let my = pad.min(viewport.y * 0.25);
        if left >= mx && right <= viewport.x - mx && top >= my && bottom <= viewport.y - my {
            return;
        }
        let center = rect.center();
        self.offset = viewport * 0.5 - center * self.zoom;
    }

    pub fn is_animating(&self) -> bool {
        self.velocity != Point::ZERO || self.log_zoom.is_animating()
    }

    /// 推进 dt 秒，返回当前帧完成后是否还需继续刷新。
    pub fn tick(&mut self, dt: f64) -> bool {
        if !dt.is_finite() || dt <= 0.0 {
            return self.is_animating();
        }
        if self.log_zoom.is_animating() {
            self.log_zoom.tick(dt);
            if (self.log_zoom.value() - self.log_zoom.target()).abs() < 4e-4
                && self.log_zoom.velocity().abs() < 0.012
            {
                self.log_zoom.snap(self.log_zoom.target());
            }
            let scale = self
                .log_zoom
                .value()
                .exp()
                .clamp(Self::MIN_ZOOM, Self::MAX_ZOOM);
            // 每一帧都保持锚点下的世界坐标不变，切换锚点时无需重置弹簧。
            self.offset = self.anchor + (self.offset - self.anchor) * (scale / self.zoom);
            self.zoom = scale;
        }
        if self.panning {
            self.idle_secs += dt;
            if self.idle_secs >= Self::RELEASE_TIMEOUT {
                self.velocity = Point::ZERO;
            }
        } else if self.velocity != Point::ZERO {
            // 对 v(t) = v₀ exp(-kt) 精确积分，60 Hz 与 120 Hz 得到相同位移。
            let decay = (-Self::FRICTION * dt).exp();
            let next = self.velocity * decay;
            let remaining = if next.length() < Self::MIN_SPEED {
                Point::ZERO
            } else {
                next
            };
            self.offset += (self.velocity - remaining) / Self::FRICTION;
            self.velocity = remaining;
        }
        self.is_animating()
    }
}
