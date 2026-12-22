use animation::{Bezier, Point, Side};
use canvas_schema::{BackgroundStyle, Color as CanvasColor, NodeKind};
use media_engine::MediaKind;
use rune::{
    Color, El, LineCap, Path, Pixels, PixelsWrap, Shape, TextStyle, canvas, col, el, icon, row,
    text,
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
    match c {
        Some(c) if let Some(i) = c.preset() => Color::srgb(
            [0xd45151, 0xdc8746, 0xc69b29, 0x43916c, 0x348eaf, 0x8a64c1][(i - 1) as usize],
        ),
        Some(c) if let Some([r, g, b, a]) = c.rgba8() => Color::srgba_u8(r, g, b, a),
        _ => fallback,
    }
}

pub fn dot() -> Pixels {
    // 一个小透明纹理重复采样，平移只改变相位，无需每帧分配几千个圆。
    let mut bytes = Vec::with_capacity(48 * 48 * 4);
    for y in 0..48 {
        for x in 0..48 {
            let d = (x as f32 - 23.5).hypot(y as f32 - 23.5);
            bytes.extend([155, 169, 164, (175. * (2.8 - d).clamp(0., 1.)) as u8]);
        }
    }
    Pixels::from_rgba(48, 48, bytes)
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
    let phase = |x: f64| (x.rem_euclid(step) - 0.5 * step) as f32;
    el().key("grid")
        .absolute(0., 0.)
        .w_full()
        .h_full()
        .pixels_wrap(
            &s.grid,
            [phase(q.x), phase(q.y), step as f32, step as f32],
            PixelsWrap::Repeat,
        )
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
    for (i, edge) in s.scene.canvas.edges().iter().enumerate() {
        let Some(b) = s.scene.edge(i) else { continue };
        let selected = s.scene.selected_edge() == Some(i);
        let focused = search_edge_id == Some(edge.id.as_str())
            || (has_focus
                && (conn.outgoing_edges.iter().any(|id| id == &edge.id)
                    || conn.incoming_edges.iter().any(|id| id == &edge.id)));
        let dimmed = has_focus && !selected && !focused;
        let base_color = if selected || focused {
            accent()
        } else {
            tint(edge.color.as_ref(), Color::srgb(0x899d99))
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
                    accent().alpha(if selected { 0.16 } else { 0.11 }),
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
                    accent().alpha(if selected { 0.16 } else { 0.11 }),
                );
            }
        }
        let (next, pt) = crate::shapes::edge(s, wires, b, edge, color);
        wires = next;
        if let Some(label) = &edge.label {
            let z = s.camera.zoom() as f32;
            let w = (label.chars().count() as f32 * 12. + 18.) * z;
            tags.push(
                el().absolute(pt.x as f32 - w / 2., pt.y as f32 - 11. * z)
                    .size(w, 22. * z)
                    .center()
                    .radius(8. * z)
                    .fill(paper())
                    .border(1., color.alpha(0.32))
                    .child(
                        text(label.clone())
                            .font(TextStyle::new(11.5 * z, 550.))
                            .color(ink().mix(color, 0.55)),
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
    if s.editing.index != Some(i)
        && !crate::embeds::special(n)
        && let Some(rendered) = crate::shapes::draw(n, w, h, z)
    {
        return rendered
            .absolute(rect.x as f32, rect.y as f32)
            .key(format!("node-{}", n.id));
    }
    let color = tint(n.color.as_ref(), if group { accent() } else { outline() });
    let hover = s.input.hover.get(&i).map_or(0., |x| x.value()) as f32;
    let edit = s.editing.emphasis.get(&i).map_or(0., |x| x.value()) as f32;
    let active = s.scene.emphasis(i) as f32;
    let normal = if group {
        color.alpha(0.45)
    } else {
        color.mix(outline(), 0.55)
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
            Color::WHITE.mix(color, 0.077)
        } else {
            Color::WHITE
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
    let border_color = if search_current || s.scene.mindmap_collapsed(i) {
        accent()
    } else if search_hit {
        Color::srgb(0xbf713d)
    } else {
        normal.mix(accent(), (active + hover * 0.34).min(1.))
    };
    let border = el().absolute(0., 0.).size(w, h).radius(radius).border(
        1. + active
            + edit * 0.5
            + if search_current {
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
            ink().alpha(0.09 + hover * 0.06),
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
            .child(icon(glyph, 15. * z).color(accent()))
            .child(
                text(title)
                    .max_w((w - 34. * z).max(20.))
                    .truncate()
                    .font(TextStyle::new(13.5 * z, 580.))
                    .color(ink()),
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
            let chevron = if s.scene.collapsed(i) {
                &icons::RIGHT
            } else {
                &icons::DOWN
            };
            let header = row()
                .absolute(14. * z, 9. * z)
                .h(27. * z)
                .gap(7. * z)
                .items_center()
                .child(icon(chevron, 16. * z).color(color))
                .child(
                    text(title.to_owned())
                        .font(TextStyle::new(14.5 * z, 600.))
                        .color(ink().mix(color, 0.5)),
                );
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
                        .fill(paper())
                        .child(
                            text("YAML")
                                .font(TextStyle::new(11. * z, 550.).mono())
                                .color(accent()),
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
                        .fill(Color::srgb(0xe5efec))
                        .center()
                        .child(icon(&icons::LINK, 22. * z).color(accent())),
                )
                .child(
                    col()
                        .gap(6. * z)
                        .grow(1.)
                        .min_w(0.)
                        .child(
                            text(domain.to_owned())
                                .font(TextStyle::new(16. * z, 600.))
                                .color(ink())
                                .truncate(),
                        )
                        .child(
                            text(url.clone())
                                .font(TextStyle::new(12. * z, 400.))
                                .color(muted())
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

fn overlay(s: &State) -> El {
    let mut layer = Shape::new();
    let zoom = s.camera.zoom();
    let active = accent();
    if let Some(rect) = s.scene.marquee() {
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
                active.alpha(0.09),
            )
            .stroke(
                vec![
                    xy(p),
                    [q.x as f32, p.y as f32],
                    xy(q),
                    [p.x as f32, q.y as f32],
                    xy(p),
                ],
                1.3,
                active,
            );
    }
    for (vertical, axis, from, to) in s.scene.guides() {
        let screen = |v| {
            xy(s.camera.world_to_screen(if vertical {
                Point::new(axis, v)
            } else {
                Point::new(v, axis)
            }))
        };
        layer = layer.line(
            screen(from - 7. / zoom),
            screen(to + 7. / zoom),
            1.3,
            LineCap::Round,
            Color::srgb(0x9971ce).alpha(0.9),
        );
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
    for i in 0..s.scene.canvas.nodes().len() {
        if !s.visible(i) || s.editing.index == Some(i) {
            continue;
        }
        let highlight = s.scene.emphasis(i) as f32;
        if highlight <= 0. && draft.is_none() {
            continue;
        }
        let rect = s.screen_rect(i);
        let amplitude = if draft.is_some() { 1. } else { highlight };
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
                .line(p, p, size + 2.5 * amplitude, LineCap::Round, active)
                .line(
                    p,
                    p,
                    size - 1.5 * amplitude,
                    LineCap::Round,
                    Color::WHITE.mix(active, magnet),
                );
        }
        if highlight > 0. && !s.scene.collapsed(i) {
            let x = (rect.x + rect.width) as f32;
            let y = (rect.y + rect.height) as f32;
            let d = 10. * highlight;
            layer = layer.rounded_rect([x - d / 2., y - d / 2., d, d], 2., active);
        }
    }
    canvas(layer)
        .absolute(0., 0.)
        .key("handles")
        .w_full()
        .h_full()
}

pub fn viewport(s: &State, active: bool) -> El {
    let mut stage = el()
        .key("viewport")
        .w_full()
        .h_full()
        .clip_soft(0.)
        .fill(paper())
        .child(grid(s))
        .child(edges(s));
    // 遵循文档原始 z 顺序。媒体和普通节点只按视口相交性判断，不因投影尺寸小而剔除。
    for i in 0..s.scene.canvas.nodes().len() {
        if s.visible(i) {
            stage = stage.child(node(s, i));
        }
    }
    if let Some(node) = s.draft_node() {
        let p = s
            .camera
            .world_to_screen(Point::new(node.x as f64, node.y as f64));
        let z = s.camera.zoom() as f32;
        if let Some(shape) =
            crate::shapes::draw(&node, node.width as f32 * z, node.height as f32 * z, z)
        {
            stage = stage.child(shape.absolute(p.x as f32, p.y as f32).opacity(0.8));
        }
    }
    let mut stage = stage
        .child(crate::drawing::layer(s))
        .child(overlay(s))
        .child(mindmap_toggles(s));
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
        format!("Alt+Shift 复制 · {}", hl.title)
    } else {
        format!("Alt 拖动移出 · {}", hl.title)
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

fn mindmap_toggles(s: &State) -> El {
    let mut layer = el()
        .key("mindmap-toggles")
        .absolute(0., 0.)
        .w_full()
        .h_full();
    let mm_on = s.mindmap_config().enabled;
    for (i, node) in s.scene.canvas.nodes().iter().enumerate() {
        if !s.visible(i) || s.editing.index == Some(i) {
            continue;
        }
        let sides = s.scene.mindmap_parent_sides(i);
        if sides.is_empty() {
            continue;
        }
        let collapsed = s.scene.mindmap_collapsed(i);
        let hovered_or_selected =
            mm_on || collapsed || s.scene.selected(i) || s.input.hovered == Some(i);
        if !hovered_or_selected {
            continue;
        }
        let rect = s.screen_rect(i);
        let count = s.scene.mindmap_hidden_count(i);
        let label = if collapsed {
            if count > 0 {
                format!("+{count}")
            } else {
                "+".into()
            }
        } else {
            "−".into()
        };
        let pill_w = if label.len() > 2 { 28. } else { 20. };
        let pill_h = 20.;
        for &side in sides {
            let (bx, by) = match side {
                canvas_schema::Side::Right => (
                    rect.x as f32 + rect.width as f32 + 2.,
                    rect.y as f32 + rect.height as f32 * 0.5 - pill_h * 0.5,
                ),
                canvas_schema::Side::Left => (
                    rect.x as f32 - pill_w - 2.,
                    rect.y as f32 + rect.height as f32 * 0.5 - pill_h * 0.5,
                ),
                canvas_schema::Side::Bottom => (
                    rect.x as f32 + rect.width as f32 * 0.5 - pill_w * 0.5,
                    rect.y as f32 + rect.height as f32 + 2.,
                ),
                canvas_schema::Side::Top => (
                    rect.x as f32 + rect.width as f32 * 0.5 - pill_w * 0.5,
                    rect.y as f32 - pill_h - 2.,
                ),
            };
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
                    .fill(if collapsed { accent() } else { Color::WHITE })
                    .border(1.4, accent())
                    .on_press(move |s: &mut State| s.mindmap_toggle_collapse_at(i))
                    .child(
                        text(label.clone())
                            .font(TextStyle::new(11., 700.))
                            .color(if collapsed { Color::WHITE } else { accent() }),
                    ),
            );
        }
    }
    layer
}
