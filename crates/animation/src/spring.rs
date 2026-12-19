//! 可中途重定向的临界阻尼弹簧，用于缩放、选中态、阴影和吸附等连续属性。

#[derive(Clone, Copy, Debug)]
pub struct Spring {
    value: f64,
    velocity: f64,
    target: f64,
    rate: f64,
}

impl Spring {
    const DEFAULT_RATE: f64 = 28.0;
    const EPSILON: f64 = 1e-6;

    pub fn new(value: f64) -> Self {
        Self::with_rate(value, Self::DEFAULT_RATE)
    }

    /// rate 为角频率（弧度/秒），值越大，响应越快。
    pub fn with_rate(value: f64, rate: f64) -> Self {
        let value = if value.is_finite() { value } else { 0.0 };
        let rate = if rate.is_finite() && rate > 0.0 {
            rate
        } else {
            Self::DEFAULT_RATE
        };
        Self {
            value,
            velocity: 0.0,
            target: value,
            rate,
        }
    }

    pub fn value(&self) -> f64 {
        self.value
    }

    pub fn target(&self) -> f64 {
        self.target
    }

    pub fn velocity(&self) -> f64 {
        self.velocity
    }

    /// 只重定向平衡点，保留当前位置与速度，保证反向接管时轨迹连续。
    pub fn set_target(&mut self, target: f64) {
        if target.is_finite() {
            self.target = target;
        }
    }

    pub fn snap(&mut self, value: f64) {
        if value.is_finite() {
            self.value = value;
            self.target = value;
            self.velocity = 0.0;
        }
    }

    pub fn is_animating(&self) -> bool {
        self.value != self.target || self.velocity != 0.0
    }

    /// 推进 dt 秒，返回是否需要下一帧。当前帧始终应使用更新后的值。
    pub fn tick(&mut self, dt: f64) -> bool {
        if !self.is_animating() || !dt.is_finite() || dt <= 0.0 {
            return self.is_animating();
        }
        let t = self.rate * dt;
        if t >= 50.0 {
            self.snap(self.target);
            return false;
        }

        // 对位移 x 使用解析解 (x₀ + (v₀ + ωx₀)t)e^(-ωt)，避免变帧率下积分漂移。
        let displacement = self.value - self.target;
        let impulse = self.velocity + self.rate * displacement;
        let decay = (-t).exp();
        let next = (displacement + impulse * dt) * decay;
        self.velocity = (self.velocity - impulse * t) * decay;
        self.value = self.target + next;
        if !self.value.is_finite()
            || !self.velocity.is_finite()
            || (next.abs() < Self::EPSILON && self.velocity.abs() < Self::EPSILON * self.rate)
        {
            self.snap(self.target);
        }
        self.is_animating()
    }
}
