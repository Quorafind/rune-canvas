use crate::Point;

/// 无限画布相机。offset 是世界原点对应的屏幕坐标，所有手势参数使用逻辑像素。
#[derive(Clone, Debug)]
pub struct Camera {
    offset: Point,
    zoom: f64,
    log_zoom: f64,
    target_log_zoom: f64,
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
    /// 一阶指数收敛速率（1/s）：60Hz 单帧到位约 52%，50ms 到位约 89%，无过冲且反向即掉头。
    const ZOOM_RATE: f64 = 44.0;
    const ZOOM_SNAP_EPS: f64 = 4e-4;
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
        let log_zoom = zoom.ln();
        Self {
            offset: if offset.is_finite() {
                offset
            } else {
                Point::ZERO
            },
            zoom,
            log_zoom,
            target_log_zoom: log_zoom,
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
        self.target_log_zoom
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

    /// 对目标倍率连续累乘（一阶高响应平滑收敛），避免在一帧内收到多次滚轮事件时丢失输入。
    pub fn zoom_at(&mut self, anchor_screen: Point, factor: f64) {
        if !anchor_screen.is_finite() || !factor.is_finite() || factor <= 0.0 {
            return;
        }
        self.anchor = anchor_screen;
        self.velocity = Point::ZERO;
        let target = self.target_log_zoom + factor.ln();
        self.target_log_zoom = target.clamp(Self::MIN_ZOOM.ln(), Self::MAX_ZOOM.ln());
    }

    /// 零延迟即时缩放（适用于触控板捏合与高精度连续手势），严格锁定锚点下的世界坐标。
    pub fn zoom_at_immediate(&mut self, anchor_screen: Point, factor: f64) {
        if !anchor_screen.is_finite() || !factor.is_finite() || factor <= 0.0 {
            return;
        }
        self.anchor = anchor_screen;
        self.velocity = Point::ZERO;
        let target =
            (self.target_log_zoom + factor.ln()).clamp(Self::MIN_ZOOM.ln(), Self::MAX_ZOOM.ln());
        self.log_zoom = target;
        self.target_log_zoom = target;
        let scale = target.exp().clamp(Self::MIN_ZOOM, Self::MAX_ZOOM);
        self.offset = self.anchor + (self.offset - self.anchor) * (scale / self.zoom);
        self.zoom = scale;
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
        self.target_log_zoom = self.log_zoom;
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
        self.velocity != Point::ZERO || (self.target_log_zoom - self.log_zoom).abs() > 0.0
    }

    /// 推进 dt 秒，返回当前帧完成后是否还需继续刷新。
    pub fn tick(&mut self, dt: f64) -> bool {
        if !dt.is_finite() || dt <= 0.0 {
            return self.is_animating();
        }
        let diff = self.target_log_zoom - self.log_zoom;
        if diff.abs() > 0.0 {
            let remain = diff * (-Self::ZOOM_RATE * dt).exp();
            self.log_zoom = if remain.abs() < Self::ZOOM_SNAP_EPS {
                self.target_log_zoom
            } else {
                self.target_log_zoom - remain
            };
            let scale = self.log_zoom.exp().clamp(Self::MIN_ZOOM, Self::MAX_ZOOM);
            // 每一帧都保持锚点下的世界坐标不变，切换锚点时无需重置状态。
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_first_order_response_and_immediate_anchor() {
        let mut cam = Camera::new(Point::new(120.0, 80.0), 1.0);
        let anchor = Point::new(400.0, 300.0);
        let world_before = cam.screen_to_world(anchor);

        cam.zoom_at(anchor, 2.0);
        // 60Hz 首帧应直接推进超过 45% 的对数缩放行程（旧二阶弹簧仅 ~10%）
        cam.tick(1.0 / 60.0);
        let first_frame_progress = cam.zoom().ln() / 2.0_f64.ln();
        assert!(
            first_frame_progress > 0.45,
            "首帧响应不足: {first_frame_progress}"
        );
        assert!(cam.world_to_screen(world_before).distance(anchor) < 1e-6);

        // 反向滚轮应当帧立刻掉头，无惯性过冲
        let peak = cam.zoom();
        cam.zoom_at(anchor, 0.25);
        cam.tick(1.0 / 60.0);
        assert!(cam.zoom() < peak, "反向缩放应立即回落而非过冲");

        // 即时缩放直通：零延迟一步到位并严格锁定锚点
        let mut pinch = Camera::new(Point::new(50.0, -30.0), 1.5);
        let world_pinch = pinch.screen_to_world(anchor);
        pinch.zoom_at_immediate(anchor, 1.6);
        assert!((pinch.zoom() - 2.4).abs() < 1e-9);
        assert!(!pinch.is_animating());
        assert!(pinch.world_to_screen(world_pinch).distance(anchor) < 1e-9);
    }
}
