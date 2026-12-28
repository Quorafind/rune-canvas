use animation::{Bezier, Point, Side};
use canvas_schema::{BackgroundStyle, Color as CanvasColor, NodeKind};
use media_engine::MediaKind;
use rune::{
    Color, El, LineCap, Path, Pixels, PixelsWrap, Shape, StrokeStyle, TextStyle, canvas, col, el,
    icon, row, text,
};

use crate::{icons, input, notes, state::State};

pub fn ink() -> Color {
    Color::srgb(0x213130)
}
pub fn accent() -> Color {
    Color::srgb(0x22675e)
}
pub fn muted() -> Color {
    Color::srgb(0x6c7976)
}
pub fn outline() -> Color {
    Color::srgb(0xdadfdb)
}
pub fn paper() -> Color {
    Color::srgb(0xf6f7f4)
}

pub(crate) fn tint(c: Option<&CanvasColor>, fallback: Color) -> Color {
    tint_with(c, &crate::themes::DEFAULT_PALETTE, fallback)
}

pub(crate) fn tint_with(c: Option<&CanvasColor>, palette: &[u32; 6], fallback: Color) -> Color {
    match c {
        Some(c) if let Some(i) = c.preset() => Color::srgb(palette[(i - 1) as usize]),
        Some(c) if let Some([r, g, b, a]) = c.rgba8() => Color::srgba_u8(r, g, b, a),
        _ => fallback,
    }
}

/// 生成 5 种画布背景网格平铺纹理（Dots / Lines / Blueprint 副线 / Cross / Ruled）。
pub fn grid_tile(style: crate::preferences::GridStyle, rgb: u32) -> Pixels {
    let r = ((rgb >> 16) & 0xff) as u8;
    let g = ((rgb >> 8) & 0xff) as u8;
    let b = (rgb & 0xff) as u8;
    let size = 48usize;
    let mut bytes = Vec::with_capacity(size * size * 4);
    for y in 0..size {
        for x in 0..size {
            let alpha: u8 = match style {
                crate::preferences::GridStyle::Dots => {
                    let d = (x as f32 - 23.5).hypot(y as f32 - 23.5);
                    (175. * (2.8 - d).clamp(0., 1.)) as u8
                }
                crate::preferences::GridStyle::Lines => {
                    if x == 0 || y == 0 {
                        88
                    } else if x == 1 || y == 1 {
                        36
                    } else {
                        0
                    }
                }
                crate::preferences::GridStyle::Blueprint => {
                    if x == 0 || y == 0 {
                        58
                    } else {
                        0
                    }
                }
                crate::preferences::GridStyle::Cross => {
                    let dx = (x as f32 - 23.5).abs();
                    let dy = (y as f32 - 23.5).abs();
                    let on_h = dy <= 0.9 && dx <= 4.5;
                    let on_v = dx <= 0.9 && dy <= 4.5;
                    if on_h || on_v { 138 } else { 0 }
                }
                crate::preferences::GridStyle::Ruled => {
                    if y == 0 {
                        92
                    } else if y == 1 {
                        36
                    } else {
                        0
                    }
                }
            };
            bytes.extend([r, g, b, alpha]);
        }
    }
    Pixels::from_rgba(size as u32, size as u32, bytes)
}

/// 双级工程方格（Blueprint）的 5× 主网格线纹理。
pub fn blueprint_major_tile(rgb: u32) -> Pixels {
    let r = ((rgb >> 16) & 0xff) as u8;
    let g = ((rgb >> 8) & 0xff) as u8;
    let b = (rgb & 0xff) as u8;
    let size = 48usize;
    let mut bytes = Vec::with_capacity(size * size * 4);
    for y in 0..size {
        for x in 0..size {
            let alpha = if x == 0 || y == 0 {
                138
            } else if x == 1 || y == 1 {
                54
            } else {
                0
            };
            bytes.extend([r, g, b, alpha]);
        }
    }
    Pixels::from_rgba(size as u32, size as u32, bytes)
}

fn grid(s: &State) -> El {
    if !s.grid_visible {
        return el().key("grid").size(0., 0.);
    }
    let q = s.camera.offset();
    let mut step = s.camera.zoom() * s.scene.snap.grid_size.clamp(4, 160) as f64;
    while step < 15. {
        step *= 2.;
    }
    let centered = matches!(
        s.grid_style,
        crate::preferences::GridStyle::Dots | crate::preferences::GridStyle::Cross
    );
    let phase = |x: f64, period: f64, center: bool| {
        if center {
            (x.rem_euclid(period) - 0.5 * period) as f32
        } else {
            x.rem_euclid(period) as f32
        }
    };
    let mut layer = el()
        .key("grid")
        .absolute(0., 0.)
        .w_full()
        .h_full()
        .pixels_wrap(
            &s.grid,
            [
                phase(q.x, step, centered),
                phase(q.y, step, centered),
                step as f32,
                step as f32,
            ],
            PixelsWrap::Repeat,
        );
    if s.grid_style == crate::preferences::GridStyle::Blueprint {
        let major = step * 5.;
        layer = layer.child(
            el().key("grid-major")
                .absolute(0., 0.)
                .w_full()
                .h_full()
                .pixels_wrap(
                    &s.grid_major,
                    [
                        phase(q.x, major, false),
                        phase(q.y, major, false),
                        major as f32,
                        major as f32,
                    ],
                    PixelsWrap::Repeat,
                ),
        );
    }
    layer
}

fn xy(p: Point) -> [f32; 2] {
    [p.x as f32, p.y as f32]
}

fn arrow(shape: Shape, tip: Point, normal: Point, size: f64, color: Color) -> Shape {
    let base = tip + normal * size;
    let offset = Point::new(normal.y, -normal.x) * (size * 0.48);
    shape.fill_path(
        &Path::new()
            .move_to(xy(tip))
            .line_to(xy(base + offset))
            .line_to(xy(base - offset))
            .close(),
        color,
    )
}

fn styled_edge(
    s: &State,
    shape: Shape,
    b: Bezier,
    edge: &canvas_schema::Edge,
    color: Color,
) -> (Shape, Point) {
    let style = scene::EdgeStyle::of(edge);
    if style.is_default() {
        return crate::shapes::edge(s, shape, b, edge, color);
    }
    let map = |p| s.camera.world_to_screen(p);
    let route = s.scene.native_route(edge, b);
    let screen_pts: Vec<[f32; 2]> = if let Some(ref pts) = route {
        pts.iter().copied().map(|pt| xy(map(pt))).collect()
    } else {
        (0..=40)
            .map(|k| xy(map(b.sample(k as f64 / 40.0))))
            .collect()
    };
    if screen_pts.len() < 2 {
        return (shape, map(b.sample(0.5)));
    }
    let zoom = s.camera.zoom().sqrt().clamp(0.55, 2.);
    let mult = style.thickness.width_scale();
    let width = 1.85 * zoom as f32 * mult;
    let dash_style = match style.dash {
        scene::EdgeDash::Solid => None,
        scene::EdgeDash::Dashed => {
            Some(StrokeStyle::new().with_dash_array([10. * zoom as f32, 6. * zoom as f32]))
        }
        scene::EdgeDash::DashedRound => {
            Some(StrokeStyle::new().with_dash_array([15. * zoom as f32, 9. * zoom as f32]))
        }
        scene::EdgeDash::Dotted => {
            Some(StrokeStyle::new().with_dash_array([1.4 * zoom as f32, 5. * zoom as f32]))
        }
        scene::EdgeDash::DottedLine => Some(StrokeStyle::new().with_dash_array([
            18. * zoom as f32,
            5. * zoom as f32,
            3. * zoom as f32,
            5. * zoom as f32,
        ])),
    };
    let mut out = if let Some(ds) = dash_style {
        shape.stroke_styled(screen_pts.clone(), false, width, ds, color)
    } else {
        shape.stroke_with(screen_pts.clone(), false, width, LineCap::Round, color)
    };
    let start_on = edge.from_end() == canvas_schema::End::Arrow;
    let end_on = edge.to_end() == canvas_schema::End::Arrow;
    let p_scr = map(b.start);
    let q_scr = map(b.end);
    let (start_dir, end_dir) = if let Some(ref pts) = route
        && pts.len() >= 2
        && style.shape != scene::EdgeShape::Wavy
    {
        let a = (pts[1] - pts[0]).normalized();
        let last = pts.len() - 1;
        let c = (pts[last - 1] - pts[last]).normalized();
        (
            if a.length() > 1e-4 { a } else { b.from_side.normal() },
            if c.length() > 1e-4 { c } else { b.to_side.normal() },
        )
    } else {
        (b.from_side.normal(), b.to_side.normal())
    };
    let arrow_sz = 10. * zoom * (1.0 + (f64::from(mult) - 1.0) * 0.28).min(1.6);
    if start_on {
        out = arrow(out, p_scr, start_dir, arrow_sz, color);
    }
    if end_on {
        out = arrow(out, q_scr, end_dir, arrow_sz, color);
    }
    let mid_world = if let Some(ref pts) = route
        && style.shape != scene::EdgeShape::Wavy
    {
        scene::polyline_midpoint(pts)
    } else {
        b.sample(0.5)
    };
    (out, map(mid_world))
}

pub(crate) fn curve(
    s: &State,
    shape: Shape,
    b: Bezier,
    start: bool,
    end: bool,
    color: Color,
) -> Shape {
    let map = |p| s.camera.world_to_screen(p);
    let p = map(b.start);
    let q = map(b.end);
    let a = map(b.control1);
    let c = map(b.control2);
    let hull = [p, q, a, c];
    if hull.iter().all(|p| p.x < -16.)
        || hull.iter().all(|p| p.x > s.viewport.x + 16.)
        || hull.iter().all(|p| p.y < -16.)
        || hull.iter().all(|p| p.y > s.viewport.y + 16.)
    {
        return shape;
    }
    let path = Path::new().move_to(xy(p)).cubic_to(xy(a), xy(c), xy(q));
    let zoom = s.camera.zoom().sqrt().clamp(0.55, 2.);
    let mut shape = shape.stroke_path(&path, 1.85 * zoom as f32, LineCap::Round, color);
    if start {
        shape = arrow(shape, p, b.from_side.normal(), 10. * zoom, color);
    }
    if end {
        shape = arrow(shape, q, b.to_side.normal(), 10. * zoom, color);
    }
    shape
}

fn edges(s: &State) -> El {
    let th = s.theme();
    let mut wires = Shape::new();
    let mut tags = Vec::new();
    let sel_ids: Vec<String> = if s.highlight_connected && s.scene.selected_edge().is_none() {
        s.scene
            .selected_indices()
            .map(|i| s.scene.canvas.nodes()[i].id.clone())
            .collect()
    } else {
        Vec::new()
    };
    let conn = if sel_ids.is_empty() {
        canvas_kit::links::ConnectedSubgraph::default()
    } else {
        canvas_kit::links::connected_subgraph(&s.scene.canvas, &sel_ids)
    };
    let has_focus = !conn.outgoing_edges.is_empty() || !conn.incoming_edges.is_empty();
    let search_edge_id = s
        .search_hits
        .get(s.search_index)
        .filter(|h| s.search_open && h.kind == "edge")
        .map(|h| h.id.as_str());
    let wire_default = th.dim().mix(th.line(), 0.25);
    let edge_count = s.scene.canvas.edges().len();
    let z_f64 = s.camera.zoom();
    let fast_far_edges = edge_count > 1500 && z_f64 < 0.12;
    let show_labels = z_f64 >= 0.28;
    let zoom_unit = z_f64.sqrt().clamp(0.55, 2.) as f32;
    let flipping_edge = s.drag_link.mindmap_flip.as_ref().map(|f| f.edge_idx);
    for (i, edge) in s.scene.canvas.edges().iter().enumerate() {
        if flipping_edge == Some(i) {
            continue;
        }
        let Some(b) = s.scene.edge(i) else { continue };
        let selected = s.scene.selected_edge() == Some(i);
        let focused = search_edge_id == Some(edge.id.as_str())
            || (has_focus
                && (conn.outgoing_edges.iter().any(|id| id == &edge.id)
                    || conn.incoming_edges.iter().any(|id| id == &edge.id)));
        if fast_far_edges && !selected && !focused && scene::EdgeStyle::of(edge).is_default() {
            let sp = s.camera.world_to_screen(b.start);
            let sq = s.camera.world_to_screen(b.end);
            let pad = 28.0;
            if sp.x.max(sq.x) < -pad
                || sp.x.min(sq.x) > s.viewport.x + pad
                || sp.y.max(sq.y) < -pad
                || sp.y.min(sq.y) > s.viewport.y + pad
            {
                continue;
            }
            let span = (sq.x - sp.x).hypot(sq.y - sp.y);
            if span < 2.0 {
                continue;
            }
            if span < 36.0 {
                let dimmed = has_focus;
                let base_color = tint_with(edge.color.as_ref(), &th.palette, wire_default);
                let color = if dimmed {
                    base_color.alpha(0.22)
                } else {
                    base_color
                };
                wires = wires.line(
                    xy(sp),
                    xy(sq),
                    (zoom_unit * 1.35).max(0.75),
                    LineCap::Round,
                    color,
                );
                continue;
            }
        }
        let route = s.scene.native_route(edge, b);
        let pad = 28.0;
        let visible_edge = if let Some(ref pts) = route {
            let (mut min_x, mut min_y, mut max_x, mut max_y) =
                (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
            for &pt in pts {
                let sp = s.camera.world_to_screen(pt);
                min_x = min_x.min(sp.x);
                min_y = min_y.min(sp.y);
                max_x = max_x.max(sp.x);
                max_y = max_y.max(sp.y);
            }
            max_x >= -pad
                && min_x <= s.viewport.x + pad
                && max_y >= -pad
                && min_y <= s.viewport.y + pad
        } else {
            let hull = [
                s.camera.world_to_screen(b.start),
                s.camera.world_to_screen(b.end),
                s.camera.world_to_screen(b.control1),
                s.camera.world_to_screen(b.control2),
            ];
            !(hull.iter().all(|p| p.x < -pad)
                || hull.iter().all(|p| p.x > s.viewport.x + pad)
                || hull.iter().all(|p| p.y < -pad)
                || hull.iter().all(|p| p.y > s.viewport.y + pad))
        };
        if !visible_edge {
            continue;
        }
        let dimmed = has_focus && !selected && !focused;
        let base_color = if selected || focused {
            th.accent()
        } else {
            tint_with(edge.color.as_ref(), &th.palette, wire_default)
        };
        let color = if dimmed {
            base_color.alpha(0.22)
        } else {
            base_color
        };
        if selected || focused {
            let q = |pt| xy(s.camera.world_to_screen(pt));
            let glow = if selected { 10. } else { 6. };
            if let Some(route) = s.scene.native_route(edge, b) {
                wires = wires.stroke(
                    route.into_iter().map(q).collect::<Vec<_>>(),
                    glow,
                    th.accent().alpha(if selected { 0.16 } else { 0.11 }),
                );
            } else {
                let path = Path::new().move_to(q(b.start)).cubic_to(
                    q(b.control1),
                    q(b.control2),
                    q(b.end),
                );
                wires = wires.stroke_path(
                    &path,
                    glow,
                    LineCap::Round,
                    th.accent().alpha(if selected { 0.16 } else { 0.11 }),
                );
            }
        }
        let (next, pt) = styled_edge(s, wires, b, edge, color);
        wires = next;
        let editing_this_edge = s.editing_edge.as_ref().is_some_and(|e| e.index == i);
        if show_labels
            && let Some(label) = &edge.label
            && !editing_this_edge
        {
            let compact = s.compact_edge_labels
                && !selected
                && !focused
                && label.chars().count() > 14;
            let shown: String = if compact {
                let prefix: String = label.chars().take(13).collect();
                format!("{prefix}…")
            } else {
                label.clone()
            };
            let z = s.camera.zoom() as f32;
            let w = (shown.chars().count() as f32 * 12. + 18.) * z;
            tags.push(
                el().absolute(pt.x as f32 - w / 2., pt.y as f32 - 11. * z)
                    .size(w, 22. * z)
                    .center()
                    .radius(8. * z)
                    .fill(th.paper())
                    .border(1., color.alpha(0.32))
                    .child(
                        text(shown)
                            .font(TextStyle::new(11.5 * z, 550.))
                            .color(th.ink().mix(color, 0.55)),
                    ),
            );
        }
    }
    let mut layer = canvas(wires)
        .key("wires")
        .absolute(0., 0.)
        .w_full()
        .h_full();
    for label in tags {
        layer = layer.child(label);
    }
    layer
}

fn node(s: &State, i: usize) -> El {
    let th = s.theme();
    let n = &s.scene.canvas.nodes()[i];
    let rect = s.screen_rect(i);
    let (w, h) = (rect.width as f32, rect.height as f32);
    let z = s.camera.zoom() as f32;
    let group = matches!(n.kind, NodeKind::Group { .. });
    if matches!(n.kind, NodeKind::File { .. })
        && let Some(path) = s.attachment(i)
        && crate::storage::is_draw_file(path)
    {
        return drawing_card(
            s.drawings.get(path).map(|item| item.as_ref()),
            s.markdown.get(path).map(String::as_str),
            w,
            h,
        )
        .absolute(rect.x as f32, rect.y as f32)
        .key(format!("node-{}", n.id));
    }
    let editing_this_shape = s.editing_shape.as_ref().is_some_and(|e| e.index == i);
    if s.editing.index != Some(i)
        && !crate::embeds::special(n)
        && let Some(rendered) =
            crate::shapes::draw_with_palette_opts(n, w, h, z, &th.palette, editing_this_shape)
    {
        return rendered
            .absolute(rect.x as f32, rect.y as f32)
            .key(format!("node-{}", n.id));
    }
    let color = tint_with(
        n.color.as_ref(),
        &th.palette,
        if group { th.accent() } else { th.line() },
    );
    let hover = s.input.hover.get(&i).map_or(0., |x| x.value()) as f32;
    let edit = s.editing.emphasis.get(&i).map_or(0., |x| x.value()) as f32;
    let active = s.scene.emphasis(i) as f32;
    let normal = if group {
        color.alpha(0.45)
    } else {
        color.mix(th.line(), 0.55)
    };
    let radius = if group { 19. * z } else { 14. * z };
    let mut frame = el()
        .key(format!("node-{}", n.id))
        .absolute(rect.x as f32, rect.y as f32)
        .size(w, h)
        .radius(radius)
        .fill(if group {
            color.alpha(0.075)
        } else if n.color.is_some() {
            th.card().mix(color, 0.077)
        } else {
            th.card()
        });
    // 不透明的 PDF 页面和媒体可能覆盖底层描边。最后独立合成四边，不缩放或裁掉内容。
    let search_current = s.search_open
        && s.search_hits
            .get(s.search_index)
            .is_some_and(|h| h.kind == "node" && h.id == n.id);
    let search_hit = s.search_open
        && s.search_hits
            .iter()
            .any(|h| h.kind == "node" && h.id == n.id);
    let portal_hint = s.nesting.portal_hint_for(&n.id);
    let border_color = if search_current || portal_hint || s.scene.mindmap_collapsed(i) {
        th.accent()
    } else if search_hit {
        Color::srgb(0xbf713d)
    } else {
        normal.mix(th.accent(), (active + hover * 0.34).min(1.))
    };
    let border = el().absolute(0., 0.).size(w, h).radius(radius).border(
        1. + active
            + edit * 0.5
            + if search_current || portal_hint {
                1.6
            } else if search_hit || s.scene.mindmap_collapsed(i) {
                0.8
            } else {
                0.
            },
        border_color,
    );
    if !group {
        frame = frame.shadow(
            3. + hover * 4.,
            10. + hover * 10.,
            th.ink().alpha(0.09 + hover * 0.06),
        );
    }
    let inset = |content: El| el().size(w, h).clip_rounded(radius).child(content);
    if !group && canvas_kit::fold::is_card_folded(n) {
        let title = canvas_kit::fold::card_title(n);
        let glyph = match &n.kind {
            NodeKind::Link { .. } => &icons::LINK,
            NodeKind::File { .. } => &icons::FILE,
            _ => &icons::TYPE,
        };
        let bar = row()
            .size(w, h)
            .px(12. * z)
            .gap(7. * z)
            .items_center()
            .child(icon(glyph, 15. * z).color(th.accent()))
            .child(
                text(title)
                    .max_w((w - 34. * z).max(20.))
                    .truncate()
                    .font(TextStyle::new(13.5 * z, 580.))
                    .color(th.ink()),
            );
        return frame.child(inset(bar)).child(border);
    }
    if crate::embeds::special(n) {
        let frame = frame
            .child(inset(crate::embeds::view(s, i, w, h, z)))
            .child(border);
        return match crate::embeds::page_badge(s, i, rect) {
            Some(badge) => frame.child(badge),
            None => frame,
        };
    }
    if let Some(file) = s.nested_file(i) {
        return frame
            .child(inset(crate::nested::card(s, i, file, w, h, z)))
            .child(border);
    }
    match &n.kind {
        NodeKind::Group {
            label,
            background_style,
            ..
        } => {
            if let Some(path) = s.attachment(i) {
                frame = frame.child(
                    inset(s.media.view(
                        path,
                        w,
                        h,
                        Some(background_style.unwrap_or(BackgroundStyle::Cover)),
                    ))
                    .absolute(0., 0.),
                );
            }
            let title = label.as_deref().unwrap_or("分组");
            let folded = s.scene.collapsed(i);
            let chevron = if folded {
                &icons::RIGHT
            } else {
                &icons::DOWN
            };
            let mut header = row()
                .absolute(14. * z, 9. * z)
                .h(27. * z)
                .gap(7. * z)
                .items_center()
                .child(icon(chevron, 16. * z).color(color))
                .child(
                    text(title.to_owned())
                        .font(TextStyle::new(14.5 * z, 600.))
                        .color(th.ink().mix(color, 0.5)),
                );
            if folded {
                let count = s.scene.group_folded_count(i);
                if count > 0 {
                    header = header.child(
                        el().h(18. * z)
                            .px(6. * z)
                            .radius(9. * z)
                            .fill(th.accent().alpha(0.14))
                            .center()
                            .child(
                                text(format!("{count} 项"))
                                    .font(TextStyle::new(11. * z, 600.))
                                    .color(th.accent()),
                            ),
                    );
                }
            }
            frame.child(header)
        }
        NodeKind::Text { .. } | NodeKind::File { .. } if s.source(i).is_some() => {
            let mut body = notes::note(s, i, w, h, z);
            if s.attachment(i).is_some_and(crate::storage::is_base) && w > 165. * z {
                body = body.child(
                    el().absolute(w - 61. * z, 22. * z)
                        .size(49. * z, 22. * z)
                        .radius(6. * z)
                        .center()
                        .fill(th.paper())
                        .child(
                            text("YAML")
                                .font(TextStyle::new(11. * z, 550.).mono())
                                .color(th.accent()),
                        ),
                );
            }
            if !matches!(n.kind, NodeKind::File { .. }) && n.color.is_some() {
                body = body.child(
                    el().absolute(0., 21. * z)
                        .size(3.5 * z, 28. * z)
                        .fill(color)
                        .radius(2. * z),
                );
            }
            frame.child(inset(body))
        }
        NodeKind::Link { url } => {
            let domain = url
                .split_once("://")
                .map_or(url.as_str(), |(_, tail)| tail)
                .split('/')
                .next()
                .unwrap_or(url);
            let body = row()
                .size(w, h)
                .padding(18. * z)
                .gap(13. * z)
                .items_center()
                .child(
                    el().size(39. * z, 39. * z)
                        .radius(11. * z)
                        .fill(th.hover())
                        .center()
                        .child(icon(&icons::LINK, 22. * z).color(th.accent())),
                )
                .child(
                    col()
                        .gap(6. * z)
                        .grow(1.)
                        .min_w(0.)
                        .child(
                            text(domain.to_owned())
                                .font(TextStyle::new(16. * z, 600.))
                                .color(th.ink())
                                .truncate(),
                        )
                        .child(
                            text(url.clone())
                                .font(TextStyle::new(12. * z, 400.))
                                .color(th.dim())
                                .truncate_middle(),
                        ),
                );
            frame.child(inset(body))
        }
        NodeKind::File { file, .. } => {
            if let Some(path) = s.attachment(i)
                && recorder::is_audio(path)
            {
                return frame.child(inset(crate::sound::card(s, path, w, h, z)));
            }
            if let Some(path) = s.attachment(i)
                && let Some(kind) = MediaKind::of(path)
            {
                if let Some(image) = crate::shapes::image(s, n, path, w, h) {
                    return image
                        .absolute(rect.x as f32, rect.y as f32)
                        .key(format!("node-{}", n.id));
                }
                let mut content = inset(s.media.view(path, w, h, None));
                if kind == MediaKind::Video {
                    content = content.child(
                        row()
                            .absolute(12. * z, 12. * z)
                            .gap(5. * z)
                            .items_center()
                            .px(8. * z)
                            .h(23. * z)
                            .radius(7. * z)
                            .fill(ink().alpha(0.73))
                            .child(icon(&icons::MOVIE, 13. * z).color(Color::WHITE))
                            .child(
                                text("视频")
                                    .font(TextStyle::new(11. * z, 500.))
                                    .color(Color::WHITE),
                            ),
                    );
                }
                frame.child(content)
            } else {
                frame.child(inset(
                    col()
                        .size(w, h)
                        .center()
                        .gap(9. * z)
                        .child(icon(&icons::FILE, 24. * z).color(muted()))
                        .child(
                            text(file.clone())
                                .color(ink())
                                .font(TextStyle::new(14. * z, 500.))
                                .truncate_middle(),
                        ),
                ))
            }
        }
        NodeKind::Text { .. } => unreachable!(),
    }
    .child(border)
}

pub(crate) fn drawing_card(
    drawing: Option<&crate::draw_file::Drawing>,
    source: Option<&str>,
    w: f32,
    h: f32,
) -> El {
    let content = if let Some(drawing) = drawing {
        drawing.view(w, h)
    } else if let Some(raw) = source {
        crate::draw_file::view(raw, w, h)
    } else {
        el().size(w, h)
            .center()
            .child(text("笔迹附件不可用").color(muted()))
    };
    content.clip_soft(0.).inert()
}

fn overlay(s: &State, visible_indices: &[usize]) -> El {
    let mut layer = Shape::new();
    let zoom = s.camera.zoom();
    let active = s.theme().accent();
    if let Some(rect) = s.scene.marquee() {
        let p = s.camera.world_to_screen(Point::new(rect.x, rect.y));
        let q = p + Point::new(rect.width, rect.height) * zoom;
        let outline_pts = vec![
            xy(p),
            [q.x as f32, p.y as f32],
            xy(q),
            [p.x as f32, q.y as f32],
            xy(p),
        ];
        layer = layer.rect(
            [
                p.x as f32,
                p.y as f32,
                (q.x - p.x) as f32,
                (q.y - p.y) as f32,
            ],
            active.alpha(0.09),
        );
        layer = if s.scene.marquee_intersect() {
            layer.stroke_styled(
                outline_pts,
                false,
                1.4,
                StrokeStyle::new().with_dash_array([6., 4.]),
                active,
            )
        } else {
            layer.stroke(outline_pts, 1.3, active)
        };
    }
    let region_preview = s.input.region_box.map(|(a, b)| {
        animation::Rect::new(
            a.x.min(b.x),
            a.y.min(b.y),
            (b.x - a.x).abs(),
            (b.y - a.y).abs(),
        )
    }).or(s.pending_region);
    if let Some(rect) = region_preview {
        let p = s.camera.world_to_screen(Point::new(rect.x, rect.y));
        let q = p + Point::new(rect.width, rect.height) * zoom;
        layer = layer
            .rect(
                [
                    p.x as f32,
                    p.y as f32,
                    (q.x - p.x) as f32,
                    (q.y - p.y) as f32,
                ],
                active.alpha(0.11),
            )
            .stroke_styled(
                vec![
                    xy(p),
                    [q.x as f32, p.y as f32],
                    xy(q),
                    [p.x as f32, q.y as f32],
                    xy(p),
                ],
                false,
                1.8,
                StrokeStyle::new().with_dash_array([6., 4.]),
                active,
            );
    }
    for guide in s.scene.guides_detailed() {
        let screen = |v| {
            xy(s.camera.world_to_screen(if guide.vertical {
                Point::new(guide.axis, v)
            } else {
                Point::new(v, guide.axis)
            }))
        };
        let color = match guide.kind {
            scene::GuideKind::Center => Color::srgb(0x2898e0).alpha(0.95),
            scene::GuideKind::Edge => Color::srgb(0x9971ce).alpha(0.9),
            scene::GuideKind::Grid => active.alpha(0.85),
        };
        layer = layer.line(
            screen(guide.start - 7. / zoom),
            screen(guide.end + 7. / zoom),
            if guide.kind == scene::GuideKind::Center {
                1.6
            } else {
                1.3
            },
            LineCap::Round,
            color,
        );
        if guide.kind == scene::GuideKind::Center
            && let Some(focus) = s.scene.moving_focus_index()
        {
            let c = s.scene.rect(focus).center();
            let pt = xy(s.camera.world_to_screen(if guide.vertical {
                Point::new(guide.axis, c.y)
            } else {
                Point::new(c.x, guide.axis)
            }));
            layer = layer
                .line(pt, pt, 7.5, LineCap::Round, color)
                .line(pt, pt, 4.0, LineCap::Round, Color::WHITE);
        }
    }
    let danger = Color::srgb(0xae4e42);
    let cut_edges: &[usize] = if let Some(al) = &s.drag_link.auto_link {
        &al.replace_edges
    } else {
        &s.drag_link.detach_edges
    };
    for &ei in cut_edges {
        if let Some(b) = s.scene.edge(ei) {
            layer = curve(s, layer, b, false, true, danger);
        }
    }
    let mut drag_badge: Option<(String, Color, Point)> = None;
    if s.drag_duplicate {
        if let Some(moving) = s.scene.moving_node_indices() {
            for i in moving {
                if let Some(orig) = s.scene.moving_initial_rect(i) {
                    let p = s.camera.world_to_screen(Point::new(orig.x, orig.y));
                    let q = p + Point::new(orig.width, orig.height) * zoom;
                    layer = layer
                        .rect(
                            [
                                p.x as f32,
                                p.y as f32,
                                (q.x - p.x) as f32,
                                (q.y - p.y) as f32,
                            ],
                            active.alpha(0.06),
                        )
                        .stroke_styled(
                            vec![
                                xy(p),
                                [q.x as f32, p.y as f32],
                                xy(q),
                                [p.x as f32, q.y as f32],
                                xy(p),
                            ],
                            false,
                            1.4,
                            StrokeStyle::new().with_dash_array([5., 4.]),
                            active.alpha(0.7),
                        );
                }
            }
            if let Some(focus) = s.scene.moving_focus_index() {
                let dr = s.scene.rect(focus);
                let top = s
                    .camera
                    .world_to_screen(Point::new(dr.x + dr.width * 0.5, dr.y));
                let label = if s.shift_down {
                    "松手正交复制到此处".into()
                } else {
                    "松手复制到此处".into()
                };
                drag_badge = Some((label, active, top));
            }
        } else if s.ink.moving_strokes()
            && let Some(frame) = crate::drawing::selection_screen(s)
        {
            let top = Point::new(frame.x + frame.width * 0.5, frame.y);
            let label = if s.shift_down {
                "松手正交复制笔迹".into()
            } else {
                "松手复制笔迹".into()
            };
            drag_badge = Some((label, active, top));
        }
    } else if let Some(al) = &s.drag_link.auto_link
        && al.target_idx < s.scene.canvas.nodes().len()
        && al.moving_idx < s.scene.canvas.nodes().len()
    {
        let sr = s.scene.rect(al.target_idx);
        let dr = s.scene.rect(al.moving_idx);
        let b = Bezier::between(sr, Some(al.from_side), dr, Some(al.to_side));
        let tr = s.screen_rect(al.target_idx);
        layer = layer
            .rect(
                [tr.x as f32, tr.y as f32, tr.width as f32, tr.height as f32],
                active.alpha(0.11),
            )
            .stroke(
                vec![
                    [tr.x as f32, tr.y as f32],
                    [(tr.x + tr.width) as f32, tr.y as f32],
                    [(tr.x + tr.width) as f32, (tr.y + tr.height) as f32],
                    [tr.x as f32, (tr.y + tr.height) as f32],
                    [tr.x as f32, tr.y as f32],
                ],
                2.0,
                active,
            );
        layer = curve(s, layer, b, false, true, active);
        let label = if al.switch_side {
            if al.from_side == Side::Left {
                "松手切换至左侧".into()
            } else {
                "松手切换至右侧".into()
            }
        } else if al.replace_edges.is_empty() {
            format!("松手连接到 {}", al.title)
        } else {
            format!("松手改接到 {}", al.title)
        };
        let top = s
            .camera
            .world_to_screen(Point::new(dr.x + dr.width * 0.5, dr.y));
        drag_badge = Some((label, active, top));
    } else if let Some(flip) = &s.drag_link.mindmap_flip
        && flip.parent_idx < s.scene.canvas.nodes().len()
        && flip.moving_idx < s.scene.canvas.nodes().len()
    {
        let sr = s.scene.rect(flip.parent_idx);
        let dr = s.scene.rect(flip.moving_idx);
        let b = Bezier::between(sr, Some(flip.from_side), dr, Some(flip.to_side));
        layer = curve(s, layer, b, false, false, active);
        let p_scr = xy(s.camera.world_to_screen(b.start));
        let q_scr = xy(s.camera.world_to_screen(b.end));
        layer = layer
            .line(p_scr, p_scr, 9.0, LineCap::Round, active)
            .line(p_scr, p_scr, 4.5, LineCap::Round, Color::WHITE)
            .line(q_scr, q_scr, 9.0, LineCap::Round, active)
            .line(q_scr, q_scr, 4.5, LineCap::Round, Color::WHITE);
        let label = if flip.from_side == Side::Left {
            "松手移至左侧".into()
        } else {
            "松手移至右侧".into()
        };
        let top = s
            .camera
            .world_to_screen(Point::new(dr.x + dr.width * 0.5, dr.y));
        drag_badge = Some((label, active, top));
    } else if !s.drag_link.detach_edges.is_empty()
        && let Some(focus) = s.scene.moving_focus_index()
    {
        let dr = s.scene.rect(focus);
        let label = if s.drag_link.detach_mindmap {
            "松手脱离父节点".into()
        } else {
            format!("松手断开 {} 条连线", s.drag_link.detach_edges.len())
        };
        let top = s
            .camera
            .world_to_screen(Point::new(dr.x + dr.width * 0.5, dr.y));
        drag_badge = Some((label, danger, top));
    }
    let draft = s.scene.preview();
    if let Some(b) = draft {
        layer = curve(s, layer, b, false, true, active);
    } else if let Some(pw) = s.pending_wire.as_ref()
        && let Some(idx) = s.scene.index_of(&pw.from_id)
    {
        let to_side = |side: canvas_schema::Side| match side {
            canvas_schema::Side::Left => Side::Left,
            canvas_schema::Side::Right => Side::Right,
            canvas_schema::Side::Top => Side::Top,
            canvas_schema::Side::Bottom => Side::Bottom,
        };
        let b = Bezier::between(
            s.scene.rect(idx),
            Some(to_side(pw.from_side)),
            animation::Rect::new(pw.world.x, pw.world.y, 0., 0.),
            Some(to_side(pw.to_side)),
        );
        layer = curve(s, layer, b, false, true, active);
        let tip = xy(s.camera.world_to_screen(pw.world));
        layer = layer
            .line(tip, tip, 11., LineCap::Round, active)
            .line(tip, tip, 6.5, LineCap::Round, Color::WHITE);
    }
    let show_hover_ports = s.input.tool == crate::state::Tool::Select
        && !s.input.space
        && !s.scene.dragging()
        && draft.is_none();
    for &i in visible_indices {
        if s.editing.index == Some(i) {
            continue;
        }
        let highlight = s.scene.emphasis(i) as f32;
        let hovered_only = show_hover_ports && highlight <= 0. && s.input.hovered == Some(i);
        if highlight <= 0. && draft.is_none() && !hovered_only {
            continue;
        }
        let rect = s.screen_rect(i);
        let amplitude = if draft.is_some() || hovered_only {
            1.
        } else {
            highlight
        };
        let stroke_color = if hovered_only {
            active.alpha(0.82)
        } else {
            active
        };
        for side in Side::ALL {
            let p = xy(rect.anchor(side));
            let magnet = s.scene.anchor_emphasis(i, side) as f32;
            let size = (9. + 7. * magnet) * amplitude;
            if magnet > 0. {
                layer = layer.line(
                    p,
                    p,
                    size + 12.,
                    LineCap::Round,
                    active.alpha(0.15 * magnet),
                );
            }
            layer = layer
                .line(p, p, size + 2.5 * amplitude, LineCap::Round, stroke_color)
                .line(
                    p,
                    p,
                    size - 1.5 * amplitude,
                    LineCap::Round,
                    Color::WHITE.mix(active, magnet),
                );
        }
        let node = &s.scene.canvas.nodes()[i];
        let can_resize = highlight > 0.
            && !s.scene.collapsed(i)
            && !canvas_kit::fold::is_card_folded(node);
        if can_resize {
            let x0 = rect.x as f32;
            let y0 = rect.y as f32;
            let x1 = (rect.x + rect.width) as f32;
            let y1 = (rect.y + rect.height) as f32;
            if s.scene.resize_mode == scene::ResizeMode::All
                && rect.width.min(rect.height) >= 28.
            {
                let sd = 8. * highlight;
                for (cx, cy) in [(x0, y0), (x1, y0), (x0, y1)] {
                    layer = layer
                        .rounded_rect([cx - sd / 2., cy - sd / 2., sd, sd], 2., Color::WHITE)
                        .rounded_rect(
                            [cx - (sd - 2.) / 2., cy - (sd - 2.) / 2., (sd - 2.).max(1.), (sd - 2.).max(1.)],
                            1.5,
                            active.alpha(0.85),
                        );
                }
            }
            let d = 10. * highlight;
            layer = layer.rounded_rect([x1 - d / 2., y1 - d / 2., d, d], 2., active);
        }
    }
    let mut overlay_el = canvas(layer)
        .absolute(0., 0.)
        .key("handles")
        .w_full()
        .h_full();
    if let Some((label, color, top)) = drag_badge {
        let w = (label.chars().count() as f32 * 12. + 22.).max(118.);
        overlay_el = overlay_el.child(
            el().key("drag-link-badge")
                .absolute((top.x as f32 - w * 0.5).max(8.), (top.y as f32 - 32.).max(8.))
                .size(w, 24.)
                .radius(8.)
                .fill(color)
                .center()
                .child(
                    text(label)
                        .font(TextStyle::new(12., 600.))
                        .color(Color::WHITE)
                        .truncate(),
                ),
        );
    }
    overlay_el
}

fn rect_border_shape(
    shape: Shape,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    bw: f32,
    color: Color,
) -> Shape {
    let t = bw.min(w * 0.5).min(h * 0.5).max(0.5);
    let inner_h = (h - t * 2.).max(0.);
    let mut s = shape
        .rect([x, y, w, t], color)
        .rect([x, y + h - t, w, t], color);
    if inner_h > 0. {
        s = s
            .rect([x, y + t, t, inner_h], color)
            .rect([x + w - t, y + t, t, inner_h], color);
    }
    s
}

/// 远景缩略卡片是否可合批绘制到单一矢量 Shape（免去构建数万棵富文本/阴影/圆角裁剪 El 子树）。
fn can_far_lod(s: &State, i: usize, rect: animation::Rect, z: f64, large_board: bool) -> bool {
    if !large_board && z >= 0.18 {
        return false;
    }
    if z >= 0.22 && rect.width >= 48.0 && rect.height >= 28.0 {
        return false;
    }
    if s.editing.index == Some(i) {
        return false;
    }
    let n = &s.scene.canvas.nodes()[i];
    if crate::embeds::special(n) || s.nested_file(i).is_some() || n.extra.contains_key("excalidraw")
    {
        return false;
    }
    match &n.kind {
        NodeKind::Group { background, .. } => background.is_none(),
        NodeKind::Text { .. } | NodeKind::Link { .. } => true,
        NodeKind::File { .. } => s.source(i).is_some(),
    }
}

fn push_far_lod(s: &State, shape: Shape, i: usize, rect: animation::Rect, z: f32) -> Shape {
    let th = s.theme();
    let n = &s.scene.canvas.nodes()[i];
    let group = matches!(n.kind, NodeKind::Group { .. });
    let x = rect.x as f32;
    let y = rect.y as f32;
    let w = (rect.width as f32).max(1.0);
    let h = (rect.height as f32).max(1.0);
    let color = tint_with(
        n.color.as_ref(),
        &th.palette,
        if group { th.accent() } else { th.line() },
    );
    let selected = s.scene.selected(i);
    let fill = if group {
        color.alpha(0.08)
    } else if n.color.is_some() {
        th.card().mix(color, 0.08)
    } else {
        th.card()
    };
    let border = if selected || s.scene.mindmap_collapsed(i) {
        th.accent()
    } else if group {
        color.alpha(0.45)
    } else {
        color.mix(th.line(), 0.55)
    };
    if w < 6.0 || h < 5.0 {
        let flat = if selected {
            th.accent()
        } else if group {
            border.alpha(0.22)
        } else {
            fill
        };
        return shape.rect([x, y, w.max(1.2), h.max(1.0)], flat);
    }
    let bw = if selected { 1.6 } else { z.clamp(0.6, 1.1) };
    let mut out = if group {
        let filled = shape.rect([x, y, w, h], fill);
        rect_border_shape(filled, x, y, w, h, bw, border)
    } else {
        let mut s = shape.rect([x, y, w, h], border);
        if w > bw * 2. && h > bw * 2. {
            s = s.rect([x + bw, y + bw, w - bw * 2., h - bw * 2.], fill);
        }
        s
    };
    if !group && !matches!(n.kind, NodeKind::File { .. }) && n.color.is_some() && h > 12.0 && w > 8.0
    {
        let sw = (3.5 * z).clamp(1.2, 3.0).min(w * 0.25);
        let sh = (28.0 * z).min((h - 3.0).max(1.0));
        out = out.rect([x + bw, y + (4.0 * z).max(1.5), sw, sh], color);
    }
    out
}

pub fn viewport(s: &State, active: bool) -> El {
    let th = s.theme();
    let mut stage = el()
        .key("viewport")
        .w_full()
        .h_full()
        .clip_soft(0.)
        .fill(th.paper())
        .child(grid(s))
        .child(edges(s));
    let mut vis = Vec::new();
    s.scene
        .query_visible_indices(s.world_viewport(), &mut vis);
    let large_board = s.scene.canvas.nodes().len() > 128;
    let z = s.camera.zoom();
    let z_f32 = z as f32;
    let mut far_batch = Shape::new();
    let mut far_batch_idx = 0usize;
    // 遵循文档原始 z 顺序。远景超大规模卡片合批绘制到单一 Shape，近景和媒体/嵌套卡保持完整 El。
    for &i in &vis {
        let rect = s.screen_rect(i);
        if can_far_lod(s, i, rect, z, large_board) {
            far_batch = push_far_lod(s, far_batch, i, rect, z_f32);
            continue;
        }
        if !far_batch.is_empty() {
            let flushed = std::mem::replace(&mut far_batch, Shape::new());
            stage = stage.child(
                canvas(flushed)
                    .key(format!("far-cards-{far_batch_idx}"))
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .inert(),
            );
            far_batch_idx += 1;
        }
        stage = stage.child(node(s, i));
    }
    if !far_batch.is_empty() {
        stage = stage.child(
            canvas(far_batch)
                .key(format!("far-cards-{far_batch_idx}"))
                .absolute(0., 0.)
                .w_full()
                .h_full()
                .inert(),
        );
    }
    if let Some(node) = s.draft_node() {
        let p = s
            .camera
            .world_to_screen(Point::new(node.x as f64, node.y as f64));
        let z = s.camera.zoom() as f32;
        if let Some(shape) = crate::shapes::draw_with_palette(
            &node,
            node.width as f32 * z,
            node.height as f32 * z,
            z,
            &th.palette,
        ) {
            stage = stage.child(shape.absolute(p.x as f32, p.y as f32).opacity(0.8));
        }
    }
    let mut stage = stage
        .child(crate::drawing::layer(s))
        .child(overlay(s, &vis))
        .child(mindmap_toggles(s, &vis));
    if let Some(hl) = alt_hover_overlay(s) {
        stage = stage.child(hl);
    }
    if let Some(target_hl) = inject_target_overlay(s) {
        stage = stage.child(target_hl);
    }
    if let Some(ghost) = extract_ghost(s) {
        stage = stage.child(ghost);
    }
    if !active {
        return stage.inert();
    }
    s.nesting.composite(input::bind(stage, s), s.viewport)
}

fn alt_hover_overlay(s: &State) -> Option<El> {
    let hl = s.alt_hover.as_ref()?;
    if s.extracting.is_some() {
        return None;
    }
    let color = if hl.copy {
        Color::srgb(0xbf713d)
    } else {
        accent()
    };
    let rx = hl.screen_rect.x as f32;
    let ry = hl.screen_rect.y as f32;
    let rw = (hl.screen_rect.width as f32).max(12.);
    let rh = (hl.screen_rect.height as f32).max(12.);
    let label = if hl.copy {
        format!("Ctrl+Alt+Shift 复制 · {}", hl.title)
    } else {
        format!("Ctrl+Alt 拖动移出 · {}", hl.title)
    };
    Some(
        el().key("alt-hover-highlight")
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .inert()
            .child(
                el().absolute(rx, ry)
                    .size(rw, rh)
                    .radius((rw.min(rh) * 0.18).min(12.))
                    .fill(color.alpha(0.14))
                    .border(2.2, color),
            )
            .child(
                el().absolute((rx + rw * 0.5 - 88.).max(8.), (ry - 26.).max(8.))
                    .h(22.)
                    .px(9.)
                    .radius(7.)
                    .fill(color)
                    .center()
                    .child(
                        text(label)
                            .font(TextStyle::new(11.5, 600.))
                            .color(Color::WHITE)
                            .truncate(),
                    ),
            ),
    )
}

fn inject_target_overlay(s: &State) -> Option<El> {
    let target = s.inject_target.as_ref()?;
    let tl = s
        .camera
        .world_to_screen(Point::new(target.target_rect.x, target.target_rect.y));
    let z = s.camera.zoom();
    let rw = (target.target_rect.width * z).max(40.) as f32;
    let rh = (target.target_rect.height * z).max(32.) as f32;
    let rx = tl.x as f32;
    let ry = tl.y as f32;
    let color = if target.copy {
        Color::srgb(0xbf713d)
    } else {
        accent()
    };
    let count = target.member_indices.len() + target.stroke_indices.len();
    let label = if target.copy {
        format!("松手复制到子画布（{count} 项） · {}", target.title)
    } else {
        format!("松手移入子画布（{count} 项） · {}", target.title)
    };
    Some(
        el().key("inject-target-highlight")
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .inert()
            .child(
                el().absolute(rx, ry)
                    .size(rw, rh)
                    .radius(14.)
                    .fill(color.alpha(0.14))
                    .border(2.6, color),
            )
            .child(
                el().absolute((rx + rw * 0.5 - 110.).max(8.), (ry - 30.).max(8.))
                    .h(24.)
                    .px(10.)
                    .radius(8.)
                    .fill(color)
                    .center()
                    .child(
                        text(label)
                            .font(TextStyle::new(12., 600.))
                            .color(Color::WHITE)
                            .truncate(),
                    ),
            ),
    )
}

fn extract_ghost(s: &State) -> Option<El> {
    let drag = s.extracting.as_ref()?;
    let z = s.camera.zoom();
    let gw = (drag.scaled_box.width * z).max(40.) as f32;
    let gh = (drag.scaled_box.height * z).max(28.) as f32;
    let center = s.camera.world_to_screen(drag.cursor_world);
    let gx = center.x as f32 - gw * 0.5;
    let gy = center.y as f32 - gh * 0.5;
    let color = if drag.outside {
        accent()
    } else {
        Color::srgb(0xbf713d)
    };
    let count = drag.nodes.len() + drag.strokes.len();
    let badge_text = if !drag.outside {
        "拖出子画布边界以释放".into()
    } else if drag.copy {
        format!("复制到当前画布（{count} 项）")
    } else {
        format!("移出到当前画布（{count} 项）")
    };
    Some(
        el().key("extract-ghost")
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .inert()
            .child(
                el().absolute(gx, gy)
                    .size(gw, gh)
                    .radius(14.)
                    .fill(if drag.outside {
                        Color::WHITE.alpha(0.86)
                    } else {
                        paper().alpha(0.66)
                    })
                    .border(2., color)
                    .padding(12.)
                    .child(
                        text(drag.title.clone())
                            .font(TextStyle::new(13.5, 600.))
                            .color(ink())
                            .truncate(),
                    ),
            )
            .child(
                el().absolute((center.x as f32 - 96.).max(8.), (gy - 30.).max(8.))
                    .h(24.)
                    .px(10.)
                    .radius(8.)
                    .center()
                    .fill(color)
                    .child(
                        text(badge_text)
                            .font(TextStyle::new(12., 600.))
                            .color(Color::WHITE),
                    ),
            ),
    )
}

const MM_TOGGLE_GAP: f32 = 4.;
const MM_TOGGLE_H: f32 = 20.;
const MM_TOGGLE_HOVER_PAD: f32 = 6.;

fn mindmap_toggle_label(s: &State, i: usize) -> String {
    if s.scene.mindmap_collapsed(i) {
        let count = s.scene.mindmap_hidden_count(i);
        if count > 0 {
            format!("+{count}")
        } else {
            "+".into()
        }
    } else {
        "−".into()
    }
}

fn mindmap_toggle_visible(s: &State, i: usize) -> bool {
    if s.camera.zoom() < 0.22
        || i >= s.scene.canvas.nodes().len()
        || s.scene.hidden(i)
        || s.editing.index == Some(i)
    {
        return false;
    }
    if s.scene.mindmap_parent_sides(i).is_empty() {
        return false;
    }
    s.mindmap_config().enabled
        || s.scene.mindmap_collapsed(i)
        || s.scene.selected(i)
        || s.input.hovered == Some(i)
}

/// 返回节点 `i` 所有脑图子树折叠按钮的屏幕逻辑坐标矩形 `[x, y, w, h]`。
pub(crate) fn mindmap_toggle_rects(s: &State, i: usize) -> Vec<(canvas_schema::Side, [f32; 4])> {
    let sides = s.scene.mindmap_parent_sides(i);
    if sides.is_empty() || s.camera.zoom() < 0.22 {
        return Vec::new();
    }
    let rect = s.screen_rect(i);
    let label = mindmap_toggle_label(s, i);
    let pill_w = match label.chars().count() {
        0 | 1 => 20.,
        2 => 24.,
        _ => 28.,
    };
    let pill_h = MM_TOGGLE_H;
    sides
        .iter()
        .map(|&side| {
            let (bx, by) = match side {
                canvas_schema::Side::Right => (
                    rect.x as f32 + rect.width as f32 + MM_TOGGLE_GAP,
                    rect.y as f32 + rect.height as f32 * 0.5 - pill_h * 0.5,
                ),
                canvas_schema::Side::Left => (
                    rect.x as f32 - pill_w - MM_TOGGLE_GAP,
                    rect.y as f32 + rect.height as f32 * 0.5 - pill_h * 0.5,
                ),
                canvas_schema::Side::Bottom => (
                    rect.x as f32 + rect.width as f32 * 0.5 - pill_w * 0.5,
                    rect.y as f32 + rect.height as f32 + MM_TOGGLE_GAP,
                ),
                canvas_schema::Side::Top => (
                    rect.x as f32 + rect.width as f32 * 0.5 - pill_w * 0.5,
                    rect.y as f32 - pill_h - MM_TOGGLE_GAP,
                ),
            };
            (side, [bx, by, pill_w, pill_h])
        })
        .collect()
}

/// 判定屏幕坐标 `screen` 是否位于节点 `i` 的任一折叠按钮或其与节点边缘的过渡走廊内。
pub(crate) fn mindmap_toggle_hover_contains(s: &State, i: usize, screen: Point) -> bool {
    if !mindmap_toggle_visible(s, i) {
        return false;
    }
    let rect = s.screen_rect(i);
    let rx0 = rect.x as f32;
    let ry0 = rect.y as f32;
    let rx1 = (rect.x + rect.width) as f32;
    let ry1 = (rect.y + rect.height) as f32;
    let px = screen.x as f32;
    let py = screen.y as f32;
    let pad = MM_TOGGLE_HOVER_PAD;
    mindmap_toggle_rects(s, i).into_iter().any(|(side, [bx, by, bw, bh])| {
        let (x0, y0, x1, y1) = match side {
            canvas_schema::Side::Right => (rx1.min(bx) - pad, by - pad, bx + bw + pad, by + bh + pad),
            canvas_schema::Side::Left => (bx - pad, by - pad, rx0.max(bx + bw) + pad, by + bh + pad),
            canvas_schema::Side::Bottom => (bx - pad, ry1.min(by) - pad, bx + bw + pad, by + bh + pad),
            canvas_schema::Side::Top => (bx - pad, by - pad, bx + bw + pad, ry0.max(by + bh) + pad),
        };
        px >= x0 && px <= x1 && py >= y0 && py <= y1
    })
}

/// 命中当前屏幕上可见的脑图子树折叠按钮（按 Z-order 逆序优先命中顶层节点）。
pub(crate) fn mindmap_toggle_at(s: &State, screen: Point) -> Option<usize> {
    if s.camera.zoom() < 0.22 {
        return None;
    }
    let px = screen.x as f32;
    let py = screen.y as f32;
    let len = s.scene.canvas.nodes().len();
    for i in (0..len).rev() {
        if !mindmap_toggle_visible(s, i) {
            continue;
        }
        if mindmap_toggle_rects(s, i)
            .into_iter()
            .any(|(_, [bx, by, bw, bh])| px >= bx && px <= bx + bw && py >= by && py <= by + bh)
        {
            return Some(i);
        }
    }
    None
}

fn mindmap_toggles(s: &State, visible_indices: &[usize]) -> El {
    let mut layer = el()
        .key("mindmap-toggles")
        .absolute(0., 0.)
        .w_full()
        .h_full();
    if s.camera.zoom() < 0.22 {
        return layer;
    }
    let nodes = s.scene.canvas.nodes();
    for &i in visible_indices {
        if !mindmap_toggle_visible(s, i) {
            continue;
        }
        let node = &nodes[i];
        let collapsed = s.scene.mindmap_collapsed(i);
        let label = mindmap_toggle_label(s, i);
        let th = s.theme();
        for (side, [bx, by, pill_w, pill_h]) in mindmap_toggle_rects(s, i) {
            layer = layer.child(
                el().key(format!("mm-toggle-{}-{:?}", node.id, side))
                    .role("button")
                    .label(if collapsed {
                        "展开子树  Ctrl+/"
                    } else {
                        "折叠子树  Ctrl+/"
                    })
                    .absolute(bx, by)
                    .size(pill_w, pill_h)
                    .radius(10.)
                    .center()
                    .cursor(rune::Cursor::Pointer)
                    .fill(if collapsed { th.accent() } else { th.card() })
                    .hover(if collapsed {
                        th.accent_hover()
                    } else {
                        th.hover()
                    })
                    .border(1.4, th.accent())
                    .on_press(move |s: &mut State| s.mindmap_toggle_collapse_at(i))
                    .child(
                        text(label.clone())
                            .font(TextStyle::new(11., 700.))
                            .color(if collapsed { Color::WHITE } else { th.accent() }),
                    ),
            );
        }
    }
    layer
}
