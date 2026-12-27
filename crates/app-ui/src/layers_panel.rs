//! 桌面端左侧画布图层与分层面板：树状群组嵌套、眼睛一键隐藏/显示、群组持久化折叠、筛选、定位与层级微调。

use std::collections::HashMap;

use animation::Rect;
use canvas_schema::{Node, NodeKind};
use rune::{
    Color, Cursor, El, Icon, ScrollSpec, TextStyle, col, el, icon, row, text, text_input,
};

use super::{Layout, State};
use crate::{
    icons,
    paint::tint_with,
    state::LayerFilter,
    themes::ThemeColors,
};

pub(super) const WIDTH: f32 = 276.;

#[derive(Clone)]
enum LayerKind {
    Node(usize),
    Ink(Vec<usize>),
}

#[derive(Clone)]
struct LayerItem {
    key_id: String,
    kind: LayerKind,
    order: usize,
    is_group: bool,
    icon_glyph: &'static Icon,
    title: String,
    color: Option<Color>,
    folded: bool,
    own_hidden: bool,
    effective_hidden: bool,
    hidden_by_ancestor: bool,
    depth: usize,
    descendant_count: usize,
    can_move_up: bool,
    can_move_down: bool,
    children: Vec<LayerItem>,
}

fn node_rect(n: &Node) -> Rect {
    Rect::new(n.x as f64, n.y as f64, n.width as f64, n.height as f64)
}

fn node_icon(s: &State, i: usize, n: &Node) -> &'static Icon {
    match &n.kind {
        NodeKind::Group { .. } => &icons::GROUP,
        NodeKind::Link { .. } => &icons::LINK,
        NodeKind::File { .. } => {
            if s.nested_file(i).is_some() {
                &icons::LAYERS
            } else {
                &icons::FILE
            }
        }
        NodeKind::Text { .. } => {
            if exchange::embed(n).is_some() {
                &icons::FLOW_RIGHT
            } else if n.extra.contains_key("excalidraw") {
                &icons::RECTANGLE
            } else {
                &icons::TYPE
            }
        }
    }
}

fn build_tree(s: &State, th: &ThemeColors) -> (Vec<LayerItem>, usize, usize) {
    let nodes = s.scene.canvas.nodes();
    let groups: Vec<(usize, Rect, f64)> = nodes
        .iter()
        .enumerate()
        .filter_map(|(i, n)| {
            if !matches!(n.kind, NodeKind::Group { .. }) {
                return None;
            }
            let r = node_rect(n);
            Some((i, r, r.width.max(0.) * r.height.max(0.)))
        })
        .collect();

    let parent_group_of = |rect: Rect, exclude: Option<usize>| -> Option<usize> {
        let mut best: Option<usize> = None;
        let mut best_area = f64::INFINITY;
        for &(gi, gr, area) in &groups {
            if exclude == Some(gi) || !gr.contains_rect(rect) {
                continue;
            }
            if area <= best_area {
                best_area = area;
                best = Some(gi);
            }
        }
        best
    };

    let mut parent_map: HashMap<usize, usize> = HashMap::new();
    for (i, n) in nodes.iter().enumerate() {
        if let Some(pid) = parent_group_of(node_rect(n), Some(i)) {
            parent_map.insert(i, pid);
        }
    }
    // 防止重叠几何成环
    for &(gi, _, _) in &groups {
        let mut seen = vec![gi];
        let mut cur = parent_map.get(&gi).copied();
        while let Some(p) = cur {
            if seen.contains(&p) {
                parent_map.remove(&gi);
                break;
            }
            seen.push(p);
            cur = parent_map.get(&p).copied();
        }
    }

    let mut children_map: HashMap<usize, Vec<LayerItem>> = HashMap::new();
    let mut roots: Vec<LayerItem> = Vec::new();
    let mut push_item = |pid: Option<usize>, item: LayerItem| {
        if let Some(p) = pid {
            children_map.entry(p).or_default().push(item);
        } else {
            roots.push(item);
        }
    };

    for (i, n) in nodes.iter().enumerate() {
        let is_group = matches!(n.kind, NodeKind::Group { .. });
        let item = LayerItem {
            key_id: n.id.clone(),
            kind: LayerKind::Node(i),
            order: i,
            is_group,
            icon_glyph: node_icon(s, i, n),
            title: canvas_kit::fold::card_title(n),
            color: n
                .color
                .as_ref()
                .map(|c| tint_with(Some(c), &th.palette, th.accent())),
            folded: is_group && s.scene.collapsed(i),
            own_hidden: s.scene.node_own_hidden(i),
            effective_hidden: false,
            hidden_by_ancestor: false,
            depth: 0,
            descendant_count: 0,
            can_move_up: false,
            can_move_down: false,
            children: Vec::new(),
        };
        push_item(parent_map.get(&i).copied(), item);
    }

    // 自由画笔按 groupId 聚合
    let mut group_buckets: HashMap<String, usize> = HashMap::new();
    let mut ink_entries: Vec<(String, Vec<usize>, usize)> = Vec::new();
    for (i, st) in s.ink.strokes().iter().enumerate() {
        if let Some(gid) = &st.group_id {
            if let Some(&pos) = group_buckets.get(gid) {
                ink_entries[pos].1.push(i);
                ink_entries[pos].2 = i;
            } else {
                let pos = ink_entries.len();
                group_buckets.insert(gid.clone(), pos);
                ink_entries.push((gid.clone(), vec![i], i));
            }
        } else {
            ink_entries.push((st.id.clone(), vec![i], i));
        }
    }

    for (key_id, indices, last_order) in ink_entries {
        let mut bx = f64::INFINITY;
        let mut by = f64::INFINITY;
        let mut br = f64::NEG_INFINITY;
        let mut bb = f64::NEG_INFINITY;
        for &si in &indices {
            let r = s.ink.strokes()[si].bounds();
            bx = bx.min(r.x);
            by = by.min(r.y);
            br = br.max(r.x + r.width);
            bb = bb.max(r.y + r.height);
        }
        let pid = if bx.is_finite() {
            parent_group_of(Rect::new(bx, by, br - bx, bb - by), None)
        } else {
            None
        };
        let first = &s.ink.strokes()[indices[0]];
        let own_hidden = indices.iter().all(|&si| s.ink.strokes()[si].hidden);
        let title = if indices.len() > 1 && first.group_id.is_some() {
            format!("手绘图形 ({} 笔)", indices.len())
        } else {
            match first.brush {
                ink::Brush::Pen => "钢笔笔迹".into(),
                ink::Brush::Pencil => "铅笔笔迹".into(),
                ink::Brush::Highlighter => "荧光笔迹".into(),
            }
        };
        let color = rune::hex(&first.color);
        let item = LayerItem {
            key_id,
            kind: LayerKind::Ink(indices),
            order: nodes.len() + last_order,
            is_group: false,
            icon_glyph: &icons::PEN,
            title,
            color,
            folded: false,
            own_hidden,
            effective_hidden: false,
            hidden_by_ancestor: false,
            depth: 0,
            descendant_count: 0,
            can_move_up: false,
            can_move_down: false,
            children: Vec::new(),
        };
        push_item(pid, item);
    }

    let mut total = 0usize;
    let mut hidden_total = 0usize;
    fn finalize(
        list: &mut [LayerItem],
        children_map: &mut HashMap<usize, Vec<LayerItem>>,
        depth: usize,
        ancestor_hidden: bool,
        total: &mut usize,
        hidden_total: &mut usize,
    ) -> usize {
        list.sort_by_key(|a| std::cmp::Reverse(a.order));
        let len = list.len();
        let mut subtotal = 0usize;
        for (idx, item) in list.iter_mut().enumerate() {
            item.depth = depth;
            item.hidden_by_ancestor = ancestor_hidden;
            item.effective_hidden = item.own_hidden || ancestor_hidden;
            item.can_move_up = idx > 0;
            item.can_move_down = idx + 1 < len;
            *total += 1;
            if item.own_hidden {
                *hidden_total += 1;
            }
            if let LayerKind::Node(ni) = item.kind
                && let Some(mut kids) = children_map.remove(&ni)
            {
                let sub = finalize(
                    &mut kids,
                    children_map,
                    depth + 1,
                    item.effective_hidden,
                    total,
                    hidden_total,
                );
                item.descendant_count = sub;
                item.children = kids;
            }
            subtotal += 1 + item.descendant_count;
        }
        subtotal
    }
    finalize(
        &mut roots,
        &mut children_map,
        0,
        false,
        &mut total,
        &mut hidden_total,
    );
    (roots, total, hidden_total)
}

fn matches_filter(item: &LayerItem, query: &str, filter: LayerFilter) -> bool {
    let self_ok = (query.is_empty() || item.title.to_lowercase().contains(query))
        && match filter {
            LayerFilter::All => true,
            LayerFilter::Groups => item.is_group,
            LayerFilter::Hidden => item.own_hidden || item.effective_hidden,
        };
    self_ok || item.children.iter().any(|c| matches_filter(c, query, filter))
}

/// 左上角文档栏正下方独立的紧凑图层开关按钮（收起态显示）。
pub(super) fn trigger(s: &State, ui: Layout) -> El {
    let th = s.theme();
    let hidden = s.hidden_layer_count();
    let label = if hidden > 0 {
        format!("打开图层与分层面板（{hidden} 已隐藏）  Alt+L")
    } else {
        "打开图层与分层面板  Alt+L".into()
    };
    let top = crate::tabs::TAB_BAR_H + 10. + ui.height() + 8.;
    let mut rail = ui
        .rail("layers-trigger", "图层面板开关")
        .absolute(ui.margin, top)
        .child(
            ui.cell("layers-toggle", "图层与分层  Alt+L", Some(s.layers_open))
                .label(label)
                .expanded(s.layers_open)
                .on_press(|s: &mut State| {
                    s.layers_open = !s.layers_open;
                })
                .child(icon(&icons::LAYERS, 18.).color(if s.layers_open {
                    Color::WHITE
                } else {
                    th.ink()
                })),
        );
    if hidden > 0 {
        rail = rail.child(
            el().h(18.)
                .px(6.)
                .radius(9.)
                .fill(th.accent().alpha(0.14))
                .center()
                .child(
                    text(format!("{hidden}"))
                        .font(TextStyle::new(11., 620.))
                        .color(th.accent()),
                ),
        );
    }
    rail
}

struct RowPaintCtx<'a> {
    s: &'a State,
    query: &'a str,
    filter: LayerFilter,
    th: &'a ThemeColors,
    limit: usize,
    matched_total: usize,
}

fn paint_rows(ctx: &mut RowPaintCtx<'_>, items: &[LayerItem], out: &mut Vec<El>) {
    let (s, query, filter, th, limit) = (ctx.s, ctx.query, ctx.filter, ctx.th, ctx.limit);
    for item in items {
        if !matches_filter(item, query, filter) {
            continue;
        }
        ctx.matched_total += 1;
        if out.len() < limit {
            let selected = match &item.kind {
                LayerKind::Node(ni) => s.scene.selected(*ni),
                LayerKind::Ink(ids) => !ids.is_empty() && ids.iter().all(|&si| s.ink.selected(si)),
            };
            let indent = (item.depth as f32 * 13.).min(52.);
            let mut line = row()
                .key(format!("layer-row-{}", item.key_id))
                .w_full()
                .h(28.)
                .pl(4. + indent)
                .pr(4.)
                .gap(3.)
                .items_center()
                .radius(7.)
                .fill(if selected {
                    th.accent().alpha(0.14)
                } else {
                    Color::TRANSPARENT
                })
                .hover(if selected {
                    th.accent().alpha(0.18)
                } else {
                    th.paper()
                });

            // 折叠三角（仅群组）或等宽占位
            if let LayerKind::Node(ni) = item.kind
                && item.is_group
            {
                line = line.child(
                    el().key(format!("layer-fold-{}", item.key_id))
                        .role("button")
                        .focusable(true)
                        .label(if item.folded { "展开群组" } else { "折叠群组" })
                        .help(if item.folded {
                            "展开群组并显示内部卡片"
                        } else {
                            "折叠群组并隐藏内部卡片"
                        })
                        .size(20., 20.)
                        .radius(5.)
                        .center()
                        .hover(th.hover())
                        .cursor(Cursor::Pointer)
                        .on_press(move |s: &mut State| s.toggle_group_fold(ni))
                        .child(
                            icon(
                                if item.folded {
                                    &icons::RIGHT
                                } else {
                                    &icons::DOWN
                                },
                                13.,
                            )
                            .color(if item.folded { th.accent() } else { th.dim() }),
                        ),
                );
            } else {
                line = line.child(el().size(18., 20.));
            }

            // 标题点击区（选中/居中定位）
            let kind_for_click = item.kind.clone();
            let mut main_btn = row()
                .key(format!("layer-select-{}", item.key_id))
                .role("button")
                .focusable(true)
            .label(item.title.clone())
            .help("点击选中图层（Alt+点击居中定位）")
            .grow(1.)
            .min_w(0.)
            .h(24.)
            .px(3.)
            .gap(5.)
            .items_center()
            .radius(5.)
            .cursor(Cursor::Pointer)
            .on_press(move |s: &mut State| {
                let focus = s.alt_down;
                let additive = s.shift_down;
                match &kind_for_click {
                    LayerKind::Node(ni) => {
                        if focus {
                            s.focus_layer_node(*ni);
                        } else if !s.scene.hidden(*ni) {
                            if !additive {
                                s.scene.clear_selection();
                                s.ink.clear_selection();
                                s.scene.select(*ni);
                            } else {
                                s.scene.toggle_select(*ni);
                            }
                        }
                    }
                    LayerKind::Ink(ids) => {
                        if focus {
                            s.focus_layer_ink(ids);
                        } else if ids.iter().all(|&si| !s.stroke_hidden(si)) {
                            if !additive {
                                s.scene.clear_selection();
                                s.ink.clear_selection();
                            }
                            if let Some(&first) = ids.first() {
                                s.ink.select(first, additive);
                            }
                        }
                    }
                }
            })
            .child(icon(item.icon_glyph, 13.).color(if selected || item.folded {
                th.accent()
            } else {
                th.dim()
            }));
        if let Some(c) = item.color {
            main_btn = main_btn.child(el().size(6.5, 6.5).radius(3.5).fill(c));
        }
        main_btn = main_btn.child(
            text(item.title.clone())
                .font(TextStyle::new(12., if selected { 600. } else { 490. }))
                .color(if item.effective_hidden {
                    th.dim()
                } else {
                    th.ink()
                })
                .truncate()
                .grow(1.),
        );
        if item.is_group && item.descendant_count > 0 {
            main_btn = main_btn.child(
                el().h(16.)
                    .px(5.)
                    .radius(8.)
                    .fill(if item.folded {
                        th.accent().alpha(0.16)
                    } else {
                        th.paper()
                    })
                    .center()
                    .child(
                        text(item.descendant_count.to_string())
                            .font(TextStyle::new(10., 600.))
                            .color(if item.folded { th.accent() } else { th.dim() }),
                    ),
            );
        }
        line = line.child(main_btn);

        // 上移 / 下移层级按钮
        if item.can_move_up {
            let kind_up = item.kind.clone();
            line = line.child(
                el().key(format!("layer-up-{}", item.key_id))
                    .role("button")
                    .focusable(true)
                    .label("上移一层")
                    .help("上移一层")
                    .size(19., 19.)
                    .radius(5.)
                    .center()
                    .hover(th.hover())
                    .cursor(Cursor::Pointer)
                    .on_press(move |s: &mut State| match &kind_up {
                        LayerKind::Node(ni) => s.step_node_order(*ni, 1),
                        LayerKind::Ink(ids) => {
                            if s.ink.move_indices_order(ids, 1) {
                                s.commit(false, true);
                            }
                        }
                    })
                    .child(icon(&icons::UP, 11.).color(th.dim())),
            );
        }
        if item.can_move_down {
            let kind_dn = item.kind.clone();
            line = line.child(
                el().key(format!("layer-down-{}", item.key_id))
                    .role("button")
                    .focusable(true)
                    .label("下移一层")
                    .help("下移一层")
                    .size(19., 19.)
                    .radius(5.)
                    .center()
                    .hover(th.hover())
                    .cursor(Cursor::Pointer)
                    .on_press(move |s: &mut State| match &kind_dn {
                        LayerKind::Node(ni) => s.step_node_order(*ni, -1),
                        LayerKind::Ink(ids) => {
                            if s.ink.move_indices_order(ids, -1) {
                                s.commit(false, true);
                            }
                        }
                    })
                    .child(icon(&icons::DOWN, 11.).color(th.dim())),
            );
        }

        // 眼睛隐藏/显示按钮
        let kind_hide = item.kind.clone();
        let hide_label = if item.own_hidden {
            "显示该图层"
        } else if item.is_group {
            "隐藏该群组及内部卡片"
        } else {
            "隐藏该图层"
        };
        line = line.child(
            el().key(format!("layer-hide-{}", item.key_id))
                .role("button")
                .checked(item.own_hidden)
                .focusable(true)
                .label(hide_label)
                .help(hide_label)
                .size(21., 21.)
                .radius(5.)
                .center()
                .hover(th.hover())
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State| match &kind_hide {
                    LayerKind::Node(ni) => {
                        s.toggle_node_hidden(&[*ni], None);
                    }
                    LayerKind::Ink(ids) => {
                        s.toggle_ink_hidden(ids, None);
                    }
                })
                .child(
                    icon(
                        if item.effective_hidden {
                            &icons::EYE_OFF
                        } else {
                            &icons::EYE
                        },
                        13.5,
                    )
                    .color(if item.own_hidden {
                        th.accent()
                    } else if item.hidden_by_ancestor {
                        th.dim().alpha(0.55)
                    } else {
                        th.dim()
                    }),
                ),
        );
        out.push(line);
        }

        let show_kids = !item.children.is_empty()
            && (!item.folded || !query.is_empty() || filter == LayerFilter::Hidden);
        if show_kids {
            paint_rows(ctx, &item.children, out);
        }
    }
}

pub(super) fn view(s: &State, (_w, h): (f32, f32), ui: Layout) -> El {
    let th = s.theme();
    let top = crate::tabs::TAB_BAR_H + 10. + ui.height() + 8.;
    let panel_h = (h - top - ui.margin - ui.height() - 12.).max(180.);
    let (roots, total, hidden_count) = build_tree(s, th);
    let query = s.layers_query.text.trim().to_lowercase();
    let mut rows = Vec::new();
    let limit = s.layers_limit.max(50);
    let mut ctx = RowPaintCtx {
        s,
        query: &query,
        filter: s.layers_filter,
        th,
        limit,
        matched_total: 0,
    };
    paint_rows(&mut ctx, &roots, &mut rows);
    let matched_total = ctx.matched_total;

    let mut head = row()
        .w_full()
        .h(28.)
        .items_center()
        .gap(6.)
        .child(icon(&icons::LAYERS, 16.).color(th.accent()))
        .child(
            text(if hidden_count > 0 {
                format!("图层 · {total}（{hidden_count} 隐）")
            } else {
                format!("图层 · {total}")
            })
            .font(TextStyle::new(13., 620.))
            .color(th.ink())
            .truncate()
            .grow(1.),
        );
    if hidden_count > 0 {
        head = head.child(
            el().key("layers-show-all")
                .role("button")
                .focusable(true)
                .label("全部显示")
                .help("恢复显示全部已隐藏图层")
                .h(22.)
                .px(7.)
                .radius(6.)
                .fill(th.accent().alpha(0.14))
                .hover(th.accent().alpha(0.22))
                .cursor(Cursor::Pointer)
                .center()
                .on_press(|s: &mut State| s.show_all_hidden())
                .child(
                    text("全部显示")
                        .font(TextStyle::new(11., 580.))
                        .color(th.accent()),
                ),
        );
    }
    head = head.child(
        el().key("layers-close")
            .role("button")
            .focusable(true)
            .label("关闭图层面板")
            .help("关闭图层面板  Alt+L")
            .size(24., 24.)
            .radius(6.)
            .center()
            .hover(th.paper())
            .cursor(Cursor::Pointer)
            .on_press(|s: &mut State| s.layers_open = false)
            .child(icon(&icons::CLOSE, 15.).color(th.dim())),
    );

    let search_input = text_input(&s.layers_query, TextStyle::new(12., 480.).lh(20.))
        .single_line()
        .key("layers-search")
        .label("筛选图层")
        .placeholder("筛选卡片、分组或笔迹…", th.dim())
        .color(th.ink())
        .caret(th.accent(), th.accent().alpha(0.18))
        .grow(1.)
        .h(20.)
        .on_edit(|s: &mut State| &mut s.layers_query);

    let mut filters = row().w_full().gap(4.);
    for (f, key, label) in [
        (LayerFilter::All, "layers-filter-all", "全部"),
        (LayerFilter::Groups, "layers-filter-groups", "分组"),
        (LayerFilter::Hidden, "layers-filter-hidden", "已隐藏"),
    ] {
        let on = s.layers_filter == f;
        filters = filters.child(
            el().key(key)
                .role("button")
                .checked(on)
                .focusable(true)
                .label(label)
                .grow(1.)
                .h(22.)
                .radius(6.)
                .center()
                .fill(if on {
                    th.accent().alpha(0.14)
                } else {
                    Color::TRANSPARENT
                })
                .hover(th.paper())
                .border(1., if on { th.accent() } else { th.line() })
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State| s.layers_filter = f)
                .child(
                    text(label)
                        .font(TextStyle::new(11., if on { 600. } else { 500. }))
                        .color(if on { th.accent() } else { th.dim() }),
                ),
        );
    }

    let mut list = col().w_full().gap(2.);
    if rows.is_empty() {
        let empty = if total == 0 {
            "当前画布暂无图层"
        } else if s.layers_filter == LayerFilter::Hidden {
            "当前没有已隐藏的图层"
        } else {
            "未找到匹配的图层"
        };
        list = list.child(
            el().w_full()
                .padding(18.)
                .center()
                .child(text(empty).font(TextStyle::new(12., 450.)).color(th.dim())),
        );
    } else {
        let shown = rows.len();
        for r in rows {
            list = list.child(r);
        }
        if matched_total > shown {
            list = list.child(
                el().key("layers-load-more")
                    .role("button")
                    .focusable(true)
                    .w_full()
                    .h(28.)
                    .radius(7.)
                    .center()
                    .fill(th.paper())
                    .hover(th.hover())
                    .border(1., th.line())
                    .cursor(Cursor::Pointer)
                    .on_press(|s: &mut State| {
                        s.layers_limit = s.layers_limit.saturating_add(250);
                    })
                    .child(
                        text(format!("加载更多（已显示 {shown} / {matched_total} 项）"))
                            .font(TextStyle::new(11.5, 550.))
                            .color(th.accent()),
                    ),
            );
        }
    }

    let body_h = (panel_h - 114.).max(72.);
    col()
        .key("layers-panel")
        .role("region")
        .label("图层与分层面板")
        .absolute(ui.margin, top)
        .w(WIDTH)
        .h(panel_h)
        .padding(10.)
        .gap(7.)
        .radius(16.)
        .fill(th.card())
        .border(1., th.line())
        .shadow(8., 26., th.ink().alpha(0.16))
        .hit()
        .on_press(|_: &mut State| {})
        .child(head)
        .child(
            row()
                .w_full()
                .h(28.)
                .px(8.)
                .gap(6.)
                .items_center()
                .radius(8.)
                .fill(th.paper())
                .border(1., th.line())
                .child(icon(&icons::SEARCH, 13.).color(th.dim()))
                .child(search_input),
        )
        .child(filters)
        .child(
            el().key("layers-scroll")
                .w_full()
                .h(body_h)
                .scroll(ScrollSpec::default())
                .child(list),
        )
}
