use std::cmp::Reverse;

use crate::{
    Item, Mode, Options, Order, Update,
    geometry::{Rect, TITLE, bounds},
    index::{Members, group_parents},
    layout,
};

fn diff(items: &[Item], output: &[Rect]) -> Result<Vec<Update>, String> {
    let mut updates = Vec::new();
    for (i, (&rect, item)) in output.iter().zip(items).enumerate() {
        if rect != Rect::from_item(item) {
            updates.push(rect.update(i)?);
        }
    }
    Ok(updates)
}

fn follow(items: &[Item], members: &Members, output: &mut [Rect]) {
    for (i, &entry) in members.owner.iter().enumerate() {
        let Some(root) = entry else { continue };
        if root == i || members.pinned[root] {
            continue;
        }
        let dx = output[root].x - i128::from(items[root].x);
        let dy = output[root].y - i128::from(items[root].y);
        output[i].shift(dx, dy);
    }
}

/// 平移选择集，组整体移动；用于桌面、Web 和插件对比同一批几何差量。
pub fn translate(items: &[Item], dx: i64, dy: i64) -> Result<Vec<Update>, String> {
    if (dx, dy) == (0, 0) {
        return Ok(Vec::new());
    }
    let rects = bounds(items)?;
    let members = Members::collect(items, &rects, None);
    let mut output: Vec<_> = items.iter().map(Rect::from_item).collect();
    for (i, owner) in members.owner.iter().enumerate() {
        if owner.is_some_and(|root| !members.pinned[root]) {
            output[i].shift(dx.into(), dy.into());
        }
    }
    diff(items, &output)
}

fn fit_groups(
    items: &[Item],
    rects: &[Rect],
    padding: i128,
    output: &mut [Rect],
) -> Result<(), String> {
    let groups: Vec<_> = items
        .iter()
        .map(|item| item.selected && item.group)
        .collect();
    if !groups.iter().any(|&g| g) {
        return Ok(());
    }
    let parents = group_parents(items, rects, &groups);
    let mut contents: Vec<Option<Rect>> = vec![None; items.len()];
    let mut order: Vec<_> = (0..items.len()).collect();
    // 先收紧最内层，按新尺寸逐层累计。相同矩形先处理卡片和较高层的子组。
    order.sort_unstable_by_key(|&i| (rects[i].area(), items[i].group, Reverse(i)));
    for i in order {
        if let Some(inner) = contents[i]
            && groups[i]
            && !items[i].locked
            && !items[i].fixed
        {
            output[i] = inner.padded(padding);
            // 在向上层传播投影之前检查溢出，防止深层旋转容器逐层放大。
            output[i].update(i)?;
        }
        if let Some(p) = parents[i] {
            let rect = output[i].projected(items[i].angle);
            contents[p] = Some(contents[p].map_or(rect, |previous| previous.union(rect)));
        }
    }
    Ok(())
}

fn ordered(items: &[Item], rects: &[Rect], members: &Members, options: Options) -> Vec<usize> {
    let mut order: Vec<_> = members
        .roots
        .iter()
        .copied()
        .filter(|&i| !members.pinned[i])
        .collect();
    if options.order == Order::Layer
        || matches!(
            options.mode,
            Mode::Left
                | Mode::CenterX
                | Mode::Right
                | Mode::Top
                | Mode::CenterY
                | Mode::Bottom
                | Mode::SameWidth
                | Mode::SameHeight
                | Mode::SameSize
                | Mode::JustifyX
                | Mode::JustifyY
        )
    {
        return order;
    }
    let by_x = matches!(options.mode, Mode::Row | Mode::DistributeX);
    let distribute = matches!(options.mode, Mode::DistributeX | Mode::DistributeY);
    order.sort_unstable_by_key(|&i| {
        let r = rects[i];
        let a = if by_x { r.x } else { r.y };
        let b = if by_x { r.y } else { r.x };
        let size = if by_x { r.w } else { r.h };
        let key = if distribute { 2 * a + size } else { a };
        (key, b, !items[i].group, i)
    });
    if options.order == Order::Reverse {
        order.reverse();
    }
    order
}

fn remap_links(links: &[[usize; 2]], members: &Members, order: &[usize]) -> Vec<[usize; 2]> {
    let mut ids = vec![None; members.owner.len()];
    for (i, &root) in order.iter().enumerate() {
        ids[root] = Some(i);
    }
    let compact = |i: usize| ids[members.owner.get(i).copied().flatten()?];
    links
        .iter()
        .filter_map(|&[a, b]| {
            let (from, to) = (compact(a)?, compact(b)?);
            (from != to).then_some([from, to])
        })
        .collect()
}

fn resize(items: &[Item], output: &mut [Rect], order: &[usize], span: Rect, mode: Mode) {
    // 组是刚体，固定笔迹只能随动。统一尺寸保持位置，拉伸则对齐整个选区的两端。
    let adjustable = || {
        order
            .iter()
            .copied()
            .filter(|&i| !items[i].fixed && !items[i].group)
    };
    let w = adjustable().map(|i| items[i].width).max().unwrap_or(0);
    let h = adjustable().map(|i| items[i].height).max().unwrap_or(0);
    for i in adjustable() {
        let rect = &mut output[i];
        match mode {
            Mode::SameWidth => rect.w = w.into(),
            Mode::SameHeight => rect.h = h.into(),
            Mode::SameSize => (rect.w, rect.h) = (w.into(), h.into()),
            Mode::JustifyX => (rect.x, rect.w) = (span.x, span.w),
            Mode::JustifyY => (rect.y, rect.h) = (span.y, span.h),
            _ => unreachable!(),
        }
    }
}

fn place(cells: &mut [Rect], anchor: (i128, i128), locked: Option<Rect>, options: Options) {
    let Some(hull) = cells.iter().copied().reduce(Rect::union) else {
        return;
    };
    let (mut dx, mut dy) = if options.mode == Mode::Circle {
        anchor
    } else {
        (anchor.0 - hull.x, anchor.1 - hull.y)
    };
    if let Some(pin) = locked {
        let gap = i128::from(options.gap.max(0));
        // 保持锁定区域不动；发生冲突时整体让位，避免对每张卡逐一做两两碰撞检测。
        let intersects = |r: &Rect| {
            r.x + dx < pin.right() + gap
                && r.right() + dx + gap > pin.x
                && r.y + dy < pin.bottom() + gap
                && r.bottom() + dy + gap > pin.y
        };
        if cells.iter().any(intersects) {
            let right = pin.right() + gap - hull.x - dx;
            let down = pin.bottom() + gap - hull.y - dy;
            if options.mode == Mode::Row || (options.mode != Mode::Column && right < down) {
                dx += right;
            } else {
                dy += down;
            }
        }
    }
    for cell in cells {
        cell.shift(dx, dy);
    }
}

pub(super) fn plan(
    items: &[Item],
    links: &[[usize; 2]],
    options: Options,
) -> Result<Vec<Update>, String> {
    let mut selection = items
        .iter()
        .enumerate()
        .filter(|(_, item)| item.selected)
        .map(|(i, _)| i);
    let Some(first) = selection.next() else {
        return Ok(Vec::new());
    };
    let outer = if selection.next().is_none() {
        if !items[first].group || items[first].locked {
            return Ok(Vec::new());
        }
        Some(first)
    } else {
        None
    };
    let padding = i128::from(options.padding.max(0));
    let rects = bounds(items)?;
    let mut output: Vec<_> = items.iter().map(Rect::from_item).collect();
    if options.mode == Mode::Fit {
        fit_groups(items, &rects, padding, &mut output)?;
        return diff(items, &output);
    }
    let members = Members::collect(items, &rects, outer);
    let Some(span) = members.roots.iter().map(|&i| rects[i]).reduce(Rect::union) else {
        return Ok(Vec::new());
    };
    let order = ordered(items, &rects, &members, options);
    use Mode::*;
    if matches!(
        options.mode,
        SameWidth | SameHeight | SameSize | JustifyX | JustifyY
    ) {
        resize(items, &mut output, &order, span, options.mode);
    } else if !order.is_empty() {
        let mut cells: Vec<_> = order.iter().map(|&i| rects[i]).collect();
        if matches!(
            options.mode,
            Left | CenterX | Right | Top | CenterY | Bottom | DistributeX | DistributeY
        ) {
            layout::align(&mut cells, span, options.mode);
        } else {
            let edges = if matches!(options.mode, FlowRight | FlowDown) {
                remap_links(links, &members, &order)
            } else {
                Vec::new()
            };
            layout::pack(&mut cells, &edges, options)?;
            let locked = members
                .roots
                .iter()
                .filter(|&&i| members.pinned[i])
                .map(|&i| rects[i])
                .reduce(Rect::union);
            let anchor = if options.mode == Circle {
                let r = outer.map_or(span, |i| rects[i]);
                (r.x + r.w / 2, r.y + r.h / 2)
            } else {
                outer.map_or((span.x, span.y), |g| {
                    (rects[g].x + padding, rects[g].y + padding + TITLE)
                })
            };
            place(&mut cells, anchor, locked, options);
        }
        for (&i, cell) in order.iter().zip(cells) {
            output[i].shift(cell.x - rects[i].x, cell.y - rects[i].y);
        }
    }
    follow(items, &members, &mut output);
    if let Some(g) = outer
        && options.fit
        && !items[g].fixed
        && let Some(content) = output
            .iter()
            .enumerate()
            .filter(|(i, _)| members.owner[*i].is_some())
            .map(|(i, r)| r.projected(items[i].angle))
            .reduce(Rect::union)
    {
        output[g] = content.padded(padding);
    }
    diff(items, &output)
}
