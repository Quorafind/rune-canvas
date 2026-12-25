//! 世界坐标均匀网格空间索引，用于加速大画布的高频指针悬停命中与矩形框选。
use std::collections::HashMap;

use animation::Rect;

const CELL_SIZE: f64 = 512.0;
const MAX_CELLS_PER_ITEM: i64 = 256;

#[derive(Default)]
pub(crate) struct SpatialGrid {
    cells: HashMap<(i32, i32), Vec<usize>>,
    large: Vec<usize>,
    stamps: Vec<u32>,
    stamp: u32,
    count: usize,
}

impl SpatialGrid {
    pub fn rebuild(&mut self, len: usize, mut bounds_of: impl FnMut(usize) -> Option<Rect>) {
        self.cells.clear();
        self.large.clear();
        self.stamps.resize(len, 0);
        self.count = len;
        let inv = 1.0 / CELL_SIZE;
        for i in 0..len {
            let Some(r) = bounds_of(i) else { continue };
            if !(r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite())
            {
                continue;
            }
            let min_x = (r.x * inv).floor() as i64;
            let min_y = (r.y * inv).floor() as i64;
            let max_x = ((r.x + r.width.max(0.0)) * inv).floor() as i64;
            let max_y = ((r.y + r.height.max(0.0)) * inv).floor() as i64;
            let span_x = max_x - min_x + 1;
            let span_y = max_y - min_y + 1;
            if span_x <= 0
                || span_y <= 0
                || span_x.saturating_mul(span_y) > MAX_CELLS_PER_ITEM
                || min_x < i32::MIN as i64
                || max_x > i32::MAX as i64
                || min_y < i32::MIN as i64
                || max_y > i32::MAX as i64
            {
                self.large.push(i);
                continue;
            }
            for gx in min_x as i32..=max_x as i32 {
                for gy in min_y as i32..=max_y as i32 {
                    self.cells.entry((gx, gy)).or_default().push(i);
                }
            }
        }
    }

    fn next_stamp(&mut self) -> u32 {
        self.stamp = self.stamp.wrapping_add(1);
        if self.stamp == 0 {
            self.stamps.fill(0);
            self.stamp = 1;
        }
        self.stamp
    }

    /// 收集覆盖点 `(x, y)`（含扩展容差 `pad`）的所有候选索引，并按倒序（顶层优先）返回。
    pub fn query_point(&mut self, x: f64, y: f64, pad: f64, out: &mut Vec<usize>) {
        out.clear();
        if self.count == 0 {
            return;
        }
        let inv = 1.0 / CELL_SIZE;
        let p = pad.max(0.0);
        let min_x = ((x - p) * inv).floor() as i64;
        let max_x = ((x + p) * inv).floor() as i64;
        let min_y = ((y - p) * inv).floor() as i64;
        let max_y = ((y + p) * inv).floor() as i64;
        let token = self.next_stamp();

        for &idx in &self.large {
            if self.stamps[idx] != token {
                self.stamps[idx] = token;
                out.push(idx);
            }
        }
        if min_x >= i32::MIN as i64
            && max_x <= i32::MAX as i64
            && min_y >= i32::MIN as i64
            && max_y <= i32::MAX as i64
            && (max_x - min_x + 1).saturating_mul(max_y - min_y + 1) <= MAX_CELLS_PER_ITEM
        {
            for gx in min_x as i32..=max_x as i32 {
                for gy in min_y as i32..=max_y as i32 {
                    if let Some(bucket) = self.cells.get(&(gx, gy)) {
                        for &idx in bucket {
                            if self.stamps[idx] != token {
                                self.stamps[idx] = token;
                                out.push(idx);
                            }
                        }
                    }
                }
            }
        } else {
            out.clear();
            out.extend(0..self.count);
        }
        out.sort_unstable_by(|a, b| b.cmp(a));
    }

    /// 收集与矩形 `area` 相交的所有候选索引（去重）。
    pub fn query_rect(&mut self, area: Rect, out: &mut Vec<usize>) {
        out.clear();
        if self.count == 0 {
            return;
        }
        let inv = 1.0 / CELL_SIZE;
        let min_x = (area.x * inv).floor() as i64;
        let min_y = (area.y * inv).floor() as i64;
        let max_x = ((area.x + area.width.max(0.0)) * inv).floor() as i64;
        let max_y = ((area.y + area.height.max(0.0)) * inv).floor() as i64;
        let span_x = max_x - min_x + 1;
        let span_y = max_y - min_y + 1;
        if span_x <= 0
            || span_y <= 0
            || span_x.saturating_mul(span_y) > MAX_CELLS_PER_ITEM
            || min_x < i32::MIN as i64
            || max_x > i32::MAX as i64
            || min_y < i32::MIN as i64
            || max_y > i32::MAX as i64
        {
            out.extend(0..self.count);
            return;
        }
        let token = self.next_stamp();
        for &idx in &self.large {
            if self.stamps[idx] != token {
                self.stamps[idx] = token;
                out.push(idx);
            }
        }
        for gx in min_x as i32..=max_x as i32 {
            for gy in min_y as i32..=max_y as i32 {
                if let Some(bucket) = self.cells.get(&(gx, gy)) {
                    for &idx in bucket {
                        if self.stamps[idx] != token {
                            self.stamps[idx] = token;
                            out.push(idx);
                        }
                    }
                }
            }
        }
    }
}
