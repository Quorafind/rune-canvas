//! PDF 原生坐标和屏幕归一化矩形间的双向换算。页框偏移先于旋转。

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Viewport {
    /// 原始 PDF 坐标中的可见页框，顺序为 [左、下、右、上]。
    pub bounds: [f64; 4],
    /// 顺时针角度，支持 0、90、180、270。
    pub rotation: u16,
}

const UNIT: [f64; 4] = [0., 0., 1., 1.];

fn intersect(a: [f64; 4], b: [f64; 4]) -> Option<[f64; 4]> {
    if !a.into_iter().chain(b).all(f64::is_finite) {
        return None;
    }
    let rect = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    (rect[0] < rect[2] && rect[1] < rect[3]).then_some(rect)
}

fn rotate([x0, y0, x1, y1]: [f64; 4], degrees: u16) -> Option<[f64; 4]> {
    match degrees {
        0 => Some([x0, y0, x1, y1]),
        90 => Some([1. - y1, x0, 1. - y0, x1]),
        180 => Some([1. - x1, 1. - y1, 1. - x0, 1. - y0]),
        270 => Some([y0, 1. - x1, y1, 1. - x0]),
        _ => None,
    }
}

impl Viewport {
    pub fn new([width, height]: [f64; 2]) -> Self {
        Self {
            bounds: [0., 0., width, height],
            rotation: 0,
        }
    }

    fn clipped(self, crop: Option<[f64; 4]>) -> Option<[f64; 4]> {
        intersect(self.bounds, crop.unwrap_or(self.bounds))
    }

    /// 当前区域旋转后的宽高（点）。不传 crop 时表示整页。
    pub fn display_points(self, crop: Option<[f64; 4]>) -> Option<[f64; 2]> {
        let [left, bottom, right, top] = self.clipped(crop)?;
        let (width, height) = (right - left, top - bottom);
        match self.rotation {
            0 | 180 => Some([width, height]),
            90 | 270 => Some([height, width]),
            _ => None,
        }
    }

    /// 从当前裁剪显示区左上角出发，将归一化 [左、上、右、下] 转回 PDF 原始坐标。
    pub fn selection(self, crop: Option<[f64; 4]>, normalized: [f64; 4]) -> Option<[f64; 4]> {
        let [left, bottom, right, top] = self.clipped(crop)?;
        let inverse = 360u16.checked_sub(self.rotation)? % 360;
        let [x0, y0, x1, y1] = rotate(intersect(UNIT, normalized)?, inverse)?;
        let (w, h) = (right - left, top - bottom);
        Some([left + x0 * w, top - y1 * h, left + x1 * w, top - y0 * h])
    }

    /// 将原始 PDF 选区在当前裁剪显示区中投影成归一化 [左、上、右、下]。
    pub fn normalized(self, crop: Option<[f64; 4]>, rect: [f64; 4]) -> Option<[f64; 4]> {
        let area = self.clipped(crop)?;
        let [x0, y0, x1, y1] = intersect(area, rect)?;
        let [left, bottom, right, top] = area;
        let (w, h) = (right - left, top - bottom);
        rotate(
            [
                (x0 - left) / w,
                (top - y1) / h,
                (x1 - left) / w,
                (top - y0) / h,
            ],
            self.rotation,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_coordinates_round_trip_all_rotations_with_offsets() {
        for rotation in [0, 90, 180, 270] {
            let viewport = Viewport {
                bounds: [100., 30., 500., 330.],
                rotation,
            };
            let crop = Some([120., 50., 480., 320.]);
            let selection = [0.05, 0.15, 0.85, 0.94];
            let rect = viewport.selection(crop, selection).unwrap();
            let back = viewport.normalized(crop, rect).unwrap();
            for (a, b) in selection.into_iter().zip(back) {
                assert!((a - b).abs() < 1e-10);
            }
            assert!(viewport.selection(crop, [1., 0., 1.5, 1.]).is_none());
            assert!(viewport.normalized(crop, [0., 0., 5., 5.]).is_none());
        }
    }
}
