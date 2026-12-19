use std::ops::{Add, AddAssign, Div, Mul, Neg, Sub, SubAssign};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub const ZERO: Self = Self::new(0.0, 0.0);

    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }

    pub fn length(self) -> f64 {
        self.x.hypot(self.y)
    }

    pub fn distance(self, other: Self) -> f64 {
        (other - self).length()
    }

    pub fn normalized(self) -> Self {
        let length = self.length();
        if length > 0.0 && length.is_finite() {
            self / length
        } else {
            Self::ZERO
        }
    }

    pub fn dot(self, other: Self) -> f64 {
        self.x * other.x + self.y * other.y
    }
}

impl Add for Point {
    type Output = Self;

    fn add(self, rhs: Self) -> Self {
        Self::new(self.x + rhs.x, self.y + rhs.y)
    }
}

impl AddAssign for Point {
    fn add_assign(&mut self, rhs: Self) {
        *self = *self + rhs;
    }
}

impl Sub for Point {
    type Output = Self;

    fn sub(self, rhs: Self) -> Self {
        Self::new(self.x - rhs.x, self.y - rhs.y)
    }
}

impl SubAssign for Point {
    fn sub_assign(&mut self, rhs: Self) {
        *self = *self - rhs;
    }
}

impl Neg for Point {
    type Output = Self;

    fn neg(self) -> Self {
        Self::new(-self.x, -self.y)
    }
}

impl Mul<f64> for Point {
    type Output = Self;

    fn mul(self, rhs: f64) -> Self {
        Self::new(self.x * rhs, self.y * rhs)
    }
}

impl Div<f64> for Point {
    type Output = Self;

    fn div(self, rhs: f64) -> Self {
        Self::new(self.x / rhs, self.y / rhs)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    /// 将反向框选生成的负尺寸归一化为左上角与非负宽高。
    pub fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x: x + width.min(0.0),
            y: y + height.min(0.0),
            width: width.abs(),
            height: height.abs(),
        }
    }

    pub fn center(self) -> Point {
        Point::new(self.x + self.width / 2.0, self.y + self.height / 2.0)
    }

    pub fn contains(self, point: Point) -> bool {
        point.x >= self.x
            && point.x <= self.x + self.width
            && point.y >= self.y
            && point.y <= self.y + self.height
    }

    pub fn contains_rect(self, other: Self) -> bool {
        other.x >= self.x
            && other.x + other.width <= self.x + self.width
            && other.y >= self.y
            && other.y + other.height <= self.y + self.height
    }

    pub fn intersects(self, other: Self) -> bool {
        self.x <= other.x + other.width
            && self.x + self.width >= other.x
            && self.y <= other.y + other.height
            && self.y + self.height >= other.y
    }

    pub fn anchor(self, side: Side) -> Point {
        let normal = side.normal();
        self.center() + Point::new(normal.x * self.width, normal.y * self.height) * 0.5
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Side {
    Top,
    Right,
    Bottom,
    Left,
}

impl Side {
    pub const ALL: [Self; 4] = [Self::Top, Self::Right, Self::Bottom, Self::Left];

    /// 屏幕与画布的 Y 轴均向下。
    pub const fn normal(self) -> Point {
        match self {
            Self::Top => Point::new(0.0, -1.0),
            Self::Right => Point::new(1.0, 0.0),
            Self::Bottom => Point::new(0.0, 1.0),
            Self::Left => Point::new(-1.0, 0.0),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bezier {
    pub start: Point,
    pub control1: Point,
    pub control2: Point,
    pub end: Point,
    pub from_side: Side,
    pub to_side: Side,
}

impl Bezier {
    pub fn between(from: Rect, from_side: Option<Side>, to: Rect, to_side: Option<Side>) -> Self {
        let delta = to.center() - from.center();
        // 比较矩形边缘的间距，宽扁卡片上下排列时也能选到相向的端口。
        let horizontal = delta.x.abs() - (from.width + to.width) * 0.5;
        let vertical = delta.y.abs() - (from.height + to.height) * 0.5;
        let (outgoing, incoming) = if delta == Point::ZERO {
            // 两个独立节点可能完全重叠，未指定端口时使用相对的两侧。
            let opposite = |side| match side {
                Side::Top => Side::Bottom,
                Side::Right => Side::Left,
                Side::Bottom => Side::Top,
                Side::Left => Side::Right,
            };
            let out = from_side.unwrap_or_else(|| to_side.map_or(Side::Right, opposite));
            (out, opposite(out))
        } else if horizontal >= vertical {
            if delta.x >= 0.0 {
                (Side::Right, Side::Left)
            } else {
                (Side::Left, Side::Right)
            }
        } else if delta.y >= 0.0 {
            (Side::Bottom, Side::Top)
        } else {
            (Side::Top, Side::Bottom)
        };
        let from_side = from_side.unwrap_or(outgoing);
        let to_side = to_side.unwrap_or(incoming);
        Self::new(
            from.anchor(from_side),
            from_side,
            to.anchor(to_side),
            to_side,
        )
    }

    pub fn new(start: Point, from_side: Side, end: Point, to_side: Side) -> Self {
        let span = end - start;
        let distance = span.length();
        let length = distance * 0.45;
        // 短边限制控制柄长度，两个锚点重合时三个控制段同时收敛到零。
        let handle = |side: Side, delta: Point| {
            let normal = side.normal();
            if normal.dot(delta) > 0.0 {
                normal * length
            } else {
                normal * length.max(24.0).min(distance)
            }
        };
        Self {
            start,
            control1: start + handle(from_side, span),
            control2: end + handle(to_side, -span),
            end,
            from_side,
            to_side,
        }
    }

    pub fn sample(self, t: f64) -> Point {
        let t = t.clamp(0.0, 1.0);
        let u = 1.0 - t;
        self.start * (u * u * u)
            + self.control1 * (3.0 * u * u * t)
            + self.control2 * (3.0 * u * t * t)
            + self.end * (t * t * t)
    }

    /// 曲线导数，终点箭头朝 tangent(1)，起点箭头朝 -tangent(0)。
    pub fn tangent(self, t: f64) -> Point {
        let t = t.clamp(0.0, 1.0);
        let u = 1.0 - t;
        (self.control1 - self.start) * (3.0 * u * u)
            + (self.control2 - self.control1) * (6.0 * u * t)
            + (self.end - self.control2) * (3.0 * t * t)
    }
}

/// 各轴独立吸附，spacing 与 threshold 均与 point 使用同一坐标系。
pub fn snap_to_grid(point: Point, spacing: f64, threshold: f64) -> Point {
    if !spacing.is_finite() || spacing <= 0.0 || threshold < 0.0 {
        return point;
    }
    let snap = |value: f64| {
        let grid = (value / spacing).round() * spacing;
        if (value - grid).abs() <= threshold {
            grid
        } else {
            value
        }
    };
    Point::new(snap(point.x), snap(point.y))
}

/// 只返回磁吸半径内距离最短的端口，等距时按 Side::ALL 的顺序选择。
pub fn nearest_anchor(rect: Rect, point: Point, radius: f64) -> Option<Side> {
    Side::ALL
        .into_iter()
        .map(|side| (side, rect.anchor(side).distance(point)))
        .filter(|(_, distance)| *distance <= radius)
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(side, _)| side)
}
