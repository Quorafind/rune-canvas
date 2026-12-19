use crate::{Item, Update};

pub(super) const TITLE: i128 = 32;

// 世界坐标运算全程保留整数精度。i128 可容纳 i64 位置之差、边界和间距累加。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Rect {
    pub x: i128,
    pub y: i128,
    pub w: i128,
    pub h: i128,
}

impl Rect {
    pub fn from_item(item: &Item) -> Self {
        Self {
            x: item.x.into(),
            y: item.y.into(),
            w: item.width.into(),
            h: item.height.into(),
        }
    }

    pub fn projected(self, angle: f64) -> Self {
        if angle == 0.0 {
            return self;
        }
        let (sin, cos) = angle.sin_cos();
        let (sin, cos) = (sin.abs(), cos.abs());
        if sin < 1e-14 {
            return self;
        }
        let (w, h) = (self.w as f64, self.h as f64);
        // 只对相对尺寸做三角运算。整圈及直角附近移除浮点舍入噪声。
        let pad = |v: f64| {
            if (v - v.round()).abs() < 1e-8 {
                v.round() as i128
            } else {
                v.ceil() as i128
            }
        };
        let (dx, dy) = if cos < 1e-14 {
            (
                (self.h - self.w + 1).div_euclid(2),
                (self.w - self.h + 1).div_euclid(2),
            )
        } else {
            (
                pad((w * cos + h * sin - w) * 0.5).max(-(self.w / 2)),
                pad((h * cos + w * sin - h) * 0.5).max(-(self.h / 2)),
            )
        };
        Self {
            x: self.x - dx,
            y: self.y - dy,
            w: self.w + 2 * dx,
            h: self.h + 2 * dy,
        }
    }

    pub fn area(self) -> u128 {
        (self.w.max(1) as u128) * (self.h.max(1) as u128)
    }

    pub fn right(self) -> i128 {
        self.x + self.w
    }
    pub fn bottom(self) -> i128 {
        self.y + self.h
    }

    pub fn contains(self, other: Self) -> bool {
        self.x <= other.x
            && self.y <= other.y
            && self.right() >= other.right()
            && self.bottom() >= other.bottom()
    }

    pub fn union(self, other: Self) -> Self {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        Self {
            x,
            y,
            w: self.right().max(other.right()) - x,
            h: self.bottom().max(other.bottom()) - y,
        }
    }

    pub fn padded(self, p: i128) -> Self {
        Self {
            x: self.x - p,
            y: self.y - p - TITLE,
            w: self.w + 2 * p,
            h: self.h + 2 * p + TITLE,
        }
    }

    pub fn shift(&mut self, dx: i128, dy: i128) {
        self.x += dx;
        self.y += dy;
    }

    pub fn update(self, index: usize) -> Result<Update, String> {
        let [Ok(x), Ok(y), Ok(width), Ok(height)] =
            [self.x, self.y, self.w, self.h].map(i64::try_from)
        else {
            return Err(format!("第 {} 个图元超出坐标范围", index + 1));
        };
        Ok(Update {
            index,
            x,
            y,
            width,
            height,
        })
    }
}

pub(super) fn bounds(items: &[Item]) -> Result<Vec<Rect>, String> {
    items
        .iter()
        .enumerate()
        .map(|(i, item)| {
            if item.width < 0 || item.height < 0 || !item.angle.is_finite() {
                return Err(format!("第 {} 个图元尺寸或角度无效", i + 1));
            }
            Ok(Rect::from_item(item).projected(item.angle))
        })
        .collect()
}
