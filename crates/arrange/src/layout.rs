//! 位置算法只看可见投影尺寸。调用方负责将位移分发给组内成员。

use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::f64::consts::{FRAC_PI_2, PI, TAU};

use crate::{Mode, Options, flow, geometry::Rect};

fn distribute(cells: &mut [Rect], span: Rect, horizontal: bool) {
    if cells.len() < 2 {
        return;
    }
    let size = |r: Rect| if horizontal { r.w } else { r.h };
    let start = |r: Rect| if horizontal { r.x } else { r.y };
    let center2 = |r: Rect| 2 * start(r) + size(r);
    let steps = (cells.len() - 1) as i128;
    let space = size(span) - cells.iter().map(|&r| size(r)).sum::<i128>();
    let low = cells.iter().map(|&r| center2(r)).min().unwrap();
    let high = cells.iter().map(|&r| center2(r)).max().unwrap();
    let mut cursor = start(span);
    for (i, cell) in cells.iter_mut().enumerate() {
        // 整数余量按累计距离舍入，末项没有误差。空间不足时均分中心而非制造负空隙。
        let at = if space >= 0 {
            cursor + (space * i as i128 + steps / 2) / steps
        } else {
            ((low - size(*cell)) * steps + (high - low) * i as i128 + steps).div_euclid(2 * steps)
        };
        cursor += size(*cell);
        if horizontal {
            cell.x = at;
        } else {
            cell.y = at;
        }
    }
}

pub(super) fn align(cells: &mut [Rect], span: Rect, mode: Mode) {
    if matches!(mode, Mode::DistributeX | Mode::DistributeY) {
        distribute(cells, span, mode == Mode::DistributeX);
        return;
    }
    for cell in cells {
        match mode {
            Mode::Left => cell.x = span.x,
            Mode::CenterX => cell.x = span.x + (span.w - cell.w) / 2,
            Mode::Right => cell.x = span.right() - cell.w,
            Mode::Top => cell.y = span.y,
            Mode::CenterY => cell.y = span.y + (span.h - cell.h) / 2,
            Mode::Bottom => cell.y = span.bottom() - cell.h,
            _ => unreachable!(),
        }
    }
}

fn grid(cells: &mut [Rect], cols: usize, gap: i128) {
    let mut xs = vec![0; cols];
    let mut ys = vec![0; cells.len().div_ceil(cols)];
    for (i, r) in cells.iter().enumerate() {
        xs[i % cols] = xs[i % cols].max(r.w);
        ys[i / cols] = ys[i / cols].max(r.h);
    }
    for axis in [&mut xs, &mut ys] {
        let mut cursor = 0;
        for size in axis {
            let step = *size + gap;
            *size = cursor;
            cursor += step;
        }
    }
    for (i, r) in cells.iter_mut().enumerate() {
        r.x = xs[i % cols];
        r.y = ys[i / cols];
    }
}

fn masonry(cells: &mut [Rect], cols: usize, gap: i128) {
    let stride = cells.iter().map(|c| c.w).max().unwrap() + gap;
    // 短列优先，相同高度优先左列。即使列数接近节点数也不逐列扫描。
    let mut heap: BinaryHeap<_> = (0..cols).map(|i| Reverse((0, i))).collect();
    for r in cells {
        let mut top = heap.peek_mut().unwrap();
        let Reverse((height, col)) = *top;
        r.x = col as i128 * stride;
        r.y = height;
        *top = Reverse((height + r.h.max(1) + gap, col));
    }
}

fn circle(cells: &mut [Rect], gap: i128) -> Result<(), String> {
    let n = cells.len() as f64;
    let diameter = cells
        .iter()
        .map(|r| (r.w as f64).hypot(r.h as f64))
        .fold(0., f64::max);
    // 相邻圆心的弦长至少为最大外接圆直径加间距，额外覆盖整数舍入。
    let radius = if n <= 1. {
        0.
    } else {
        (diameter + gap as f64 + 2.) / (2. * (PI / n).sin())
    };
    if radius > i64::MAX as f64 * 2.0 {
        return Err("环形排列超出坐标范围".into());
    }
    for (i, cell) in cells.iter_mut().enumerate() {
        let (sin, cos) = (TAU * i as f64 / n - FRAC_PI_2).sin_cos();
        cell.x = (radius * cos - cell.w as f64 / 2.).round() as i128;
        cell.y = (radius * sin - cell.h as f64 / 2.).round() as i128;
    }
    Ok(())
}

fn layered(cells: &mut [Rect], links: &[[usize; 2]], gap: i128, right: bool) {
    let layers = flow::layers(cells.len(), links);
    let cross = |r: Rect| if right { r.h } else { r.w };
    let main = |r: Rect| if right { r.w } else { r.h };
    let lengths: Vec<_> = layers
        .iter()
        .map(|layer| {
            layer.iter().map(|&i| cross(cells[i])).sum::<i128>()
                + (layer.len().saturating_sub(1) as i128) * gap
        })
        .collect();
    let max_length = lengths.iter().copied().max().unwrap();
    let mut advance = 0;
    for (layer, length) in layers.into_iter().zip(lengths) {
        let mut cursor = (max_length - length) / 2;
        let mut width = 0;
        for index in layer {
            let r = &mut cells[index];
            (r.x, r.y) = if right {
                (advance, cursor)
            } else {
                (cursor, advance)
            };
            width = width.max(main(*r));
            cursor += cross(*r) + gap;
        }
        advance += width + gap;
    }
}

pub(super) fn pack(
    cells: &mut [Rect],
    links: &[[usize; 2]],
    options: Options,
) -> Result<(), String> {
    let n = cells.len();
    if n == 0 {
        return Ok(());
    }
    let gap = i128::from(options.gap.max(0));
    let cols = if options.columns == 0 {
        (n as f64).sqrt().ceil() as usize
    } else {
        options.columns.min(n)
    };
    match options.mode {
        Mode::Grid => grid(cells, cols, gap),
        Mode::Row => grid(cells, n, gap),
        Mode::Column => grid(cells, 1, gap),
        Mode::Masonry => masonry(cells, cols, gap),
        Mode::Circle => circle(cells, gap)?,
        Mode::FlowRight | Mode::FlowDown => {
            layered(cells, links, gap, options.mode == Mode::FlowRight)
        }
        _ => unreachable!(),
    }
    Ok(())
}
