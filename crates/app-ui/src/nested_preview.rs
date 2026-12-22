//! 只读子画布。已有的解析结果和 GPU 资源由父视图提供，绘制时不读文件。
use crate::{
    embeds, icons,
    nested::{self, Board},
    notes,
    paint::{self, accent, ink, muted},
    shapes,
    state::State,
};
use animation::{Point, Rect};
use canvas_schema::{BackgroundStyle, End, NodeKind};
use media_engine::MediaKind;
use rune::{Color, El, LineCap, Path, Shape, TextStyle, canvas, col, el, icon, row, text};
use std::path::Path as FilePath;

/// 先减去世界坐标原点再缩放，以免远离原点的画布丢掉细小笔迹。
struct Projection {
    origin: Point,
    offset: Point,
    scale: f64,
}

impl Projection {
    fn new(bounds: Rect, w: f32, h: f32, scale: f64) -> Self {
        Self {
            origin: Point::new(bounds.x, bounds.y),
            offset: (Point::new(w.into(), h.into())
                - Point::new(bounds.width, bounds.height) * scale)
                * 0.5,
            scale,
        }
    }

    fn screen(&self, p: Point) -> Point {
        (p - self.origin) * self.scale + self.offset
    }
    fn world(&self, p: Point) -> Point {
        (p - self.offset) / self.scale + self.origin
    }
    fn xy(&self, p: Point) -> [f32; 2] {
        xy(self.screen(p))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewHit {
    Node(usize),
    Stroke(usize),
}

/// 命中子画布预览内笔迹或卡片，同时返回其在预览容器内的局部投影矩形与预览缩放比。
pub fn hit_preview_with_rect(
    board: &Board,
    w: f32,
    h: f32,
    local: Point,
) -> Option<(PreviewHit, Rect, f64)> {
    let scale = board.scale(w, h);
    if !(scale > 0. && scale.is_finite() && w > 0. && h > 0.) {
        return None;
    }
    let proj = Projection::new(board.bounds, w, h, scale);
    let world = proj.world(local);
    let (hit, r) = if let Some(si) = board.document.ink.hit(world, 8. / scale) {
        (PreviewHit::Stroke(si), board.document.ink.strokes()[si].bounds())
    } else {
        let idx = board.scene.hit_at(world, scale)?;
        (PreviewHit::Node(idx), board.scene.rect(idx))
    };
    let tl = proj.screen(Point::new(r.x, r.y));
    let br = proj.screen(Point::new(r.x + r.width, r.y + r.height));
    let local_rect = Rect::new(
        tl.x,
        tl.y,
        (br.x - tl.x).max(4.),
        (br.y - tl.y).max(4.),
    );
    Some((hit, local_rect, scale))
}

/// 将预览容器内局部坐标转换为子画布世界坐标，并返回当前预览缩放比。
pub fn screen_to_child_world(board: &Board, w: f32, h: f32, local: Point) -> Option<(Point, f64)> {
    let scale = board.scale(w, h);
    if !(scale > 0. && scale.is_finite() && w > 0. && h > 0.) {
        return None;
    }
    let proj = Projection::new(board.bounds, w, h, scale);
    let clamped = Point::new(
        local.x.clamp(0., f64::from(w)),
        local.y.clamp(0., f64::from(h)),
    );
    Some((proj.world(clamped), scale))
}

fn xy(p: Point) -> [f32; 2] {
    [p.x as f32, p.y as f32]
}

fn arrow(shape: Shape, tip: Point, normal: Point, size: f64, color: Color) -> Shape {
    let base = tip + normal * size;
    let wing = Point::new(normal.y, -normal.x) * (size * 0.48);
    shape.fill(vec![xy(tip), xy(base + wing), xy(base - wing)], color)
}

fn edges(board: &Board, p: &Projection, w: f32, h: f32) -> El {
    let mut wires = Shape::with_capacity(board.scene.canvas.edges().len());
    let mut labels = Vec::new();
    let z = p.scale as f32;
    for (i, e) in board.scene.canvas.edges().iter().enumerate() {
        let Some(b) = board.scene.edge(i) else {
            continue;
        };
        let color = paint::tint(e.color.as_ref(), Color::srgb(0x899d99));
        let mut path = Path::new().move_to(p.xy(b.start));
        let (mut from, mut to) = (b.from_side.normal(), b.to_side.normal());
        if let Some(route) = board.scene.native_route(e, b)
            && route.len() >= 2
        {
            from = (route[1] - route[0]).normalized();
            to = (route[route.len() - 2] - route[route.len() - 1]).normalized();
            for q in route.iter().skip(1) {
                path = path.line_to(p.xy(*q));
            }
        } else {
            path = path.cubic_to(p.xy(b.control1), p.xy(b.control2), p.xy(b.end));
        }
        wires = wires.stroke_path(&path, (1.85 * z).max(0.7), LineCap::Round, color);
        let size = (10. * p.scale).max(2.);
        if e.from_end() == End::Arrow {
            wires = arrow(wires, p.screen(b.start), from, size, color);
        }
        if e.to_end() == End::Arrow {
            wires = arrow(wires, p.screen(b.end), to, size, color);
        }
        if let Some(label) = e.label.as_deref().filter(|name| !name.is_empty()) {
            let at = path
                .sample_at(path.length() * 0.5)
                .map_or_else(|| p.xy(b.sample(0.5)), |q| q.point);
            let lw = (label.chars().count() as f32 * 12. + 18.) * z;
            labels.push(
                el().absolute(at[0] - lw * 0.5, at[1] - 11. * z)
                    .size(lw, 22. * z)
                    .center()
                    .radius(8. * z)
                    .fill(paint::paper())
                    .child(
                        text(label.to_owned())
                            .font(TextStyle::new(11.5 * z, 550.))
                            .color(ink().mix(color, 0.45)),
                    ),
            );
        }
    }
    let mut layer = canvas(wires).absolute(0., 0.).size(w, h);
    for label in labels {
        layer = layer.child(label);
    }
    layer
}

fn note(preview: &editor::Preview, w: f32, h: f32, z: f32) -> El {
    let mut content = col().size(w, h).padding(16. * z);
    let mut room = h - 16. * z;
    for line in &preview.lines {
        if room <= 0. {
            break;
        }
        let line_h = notes::line_height(line.kind, line.range.is_empty()) * z;
        room -= line_h;
        let element = if line.spans.is_empty() {
            el().h(line_h)
        } else {
            let body = text(line.text())
                .w((w - 32. * z).max(0.1))
                .wrap()
                .font(TextStyle::new(15.5 * z, 400.).lh(line_h))
                .color(ink());
            notes::styled(body, line.styled_ranges(), z)
        };
        content = content.child(element.shrink_by(0.));
    }
    content
}

fn node(s: &State, board: &Board, i: usize, w: f32, h: f32, z: f32) -> El {
    let n = &board.scene.canvas.nodes()[i];
    if let NodeKind::File { file, .. } = &n.kind
        && let Some(path) = board.document.attachments.get(file)
        && crate::storage::is_draw_file(path)
    {
        return paint::drawing_card(
            board.document.drawings.get(path).map(|item| item.as_ref()),
            board.document.markdown.get(path).map(String::as_str),
            w,
            h,
        );
    }
    let special = embeds::special(n);
    if !special && let Some(art) = shapes::draw(n, w, h, z) {
        return art;
    }
    let group = matches!(n.kind, NodeKind::Group { .. });
    let color = paint::tint(
        n.color.as_ref(),
        if group { accent() } else { paint::outline() },
    );
    let radius = if group { 18. * z } else { 13. * z };
    let mut card = el()
        .size(w, h)
        .radius(radius)
        .clip_rounded(radius)
        .fill(if group {
            color.alpha(0.08)
        } else {
            Color::WHITE.mix(color, 0.077)
        });
    let finish = |body: El| {
        body.child(
            el().absolute(0., 0.)
                .size(w, h)
                .radius(radius)
                .inert()
                .border(
                    z.clamp(0.5, 2.),
                    if group {
                        color.alpha(0.5)
                    } else {
                        color.mix(paint::outline(), 0.45)
                    },
                ),
        )
    };
    if special {
        let key = board.key(i);
        return finish(card.child(if matches!(n.kind, NodeKind::File { .. }) {
            s.nesting.pages.view(&key, w, h)
        } else {
            s.nesting.diagrams.view(&key, w, h)
        }));
    }
    if let Some(preview) = board.notes.get(&i) {
        return finish(card.child(note(preview, w, h, z)));
    }
    let file_row = |glyph: &'static rune::Icon, label: &str| {
        row()
            .size(w, h)
            .padding(13. * z)
            .items_center()
            .gap(9. * z)
            .child(icon(glyph, 20. * z).color(accent()))
            .child(
                text(label.to_owned())
                    .font(TextStyle::new(14. * z, 500.))
                    .truncate_middle()
                    .color(ink()),
            )
    };
    let body = match &n.kind {
        NodeKind::Group {
            label,
            background,
            background_style,
        } => {
            if let Some(path) = background
                .as_ref()
                .and_then(|name| board.document.attachments.get(name))
            {
                card = card.child(
                    s.media
                        .view(
                            path,
                            w,
                            h,
                            Some(background_style.unwrap_or(BackgroundStyle::Cover)),
                        )
                        .absolute(0., 0.),
                );
            }
            card.child(
                text(label.as_deref().unwrap_or("分组").to_owned())
                    .absolute(13. * z, 9. * z)
                    .max_w((w - 26. * z).max(0.1))
                    .font(TextStyle::new(15. * z, 600.))
                    .color(ink().mix(color, 0.55))
                    .truncate(),
            )
        }
        NodeKind::File { file, .. } if nested::is_canvas(FilePath::new(file)) => {
            card.child(nested::inner(s, board, i, w, h))
        }
        NodeKind::File { file, .. } => {
            if let Some(path) = board.document.attachments.get(file) {
                if MediaKind::of(path).is_some() {
                    return finish(card.child(s.media.view(path, w, h, None)));
                }
                if recorder::is_audio(path) {
                    return finish(card.child(file_row(&icons::MIC, file)));
                }
            }
            card.child(file_row(&icons::FILE, file))
        }
        NodeKind::Link { url } => card.child(file_row(&icons::LINK, url)),
        NodeKind::Text { text: source } => card.padding(16. * z).child(
            text(source[..source.floor_char_boundary(1024)].to_owned())
                .font(TextStyle::new(15.5 * z, 400.))
                .color(muted())
                .wrap(),
        ),
    };
    finish(body)
}

pub fn view(s: &State, board: &Board, w: f32, h: f32) -> El {
    let scale = board.scale(w, h);
    let mut frame = el().size(w, h).clip_soft(0.);
    if !(scale > 0. && scale.is_finite() && w > 0. && h > 0.) {
        return frame;
    }
    let p = Projection::new(board.bounds, w, h, scale);
    frame = frame.child(edges(board, &p, w, h));
    for i in 0..board.scene.canvas.nodes().len() {
        if board.scene.hidden(i) {
            continue;
        }
        let r = board.scene.rect(i);
        let [x, y] = p.xy(Point::new(r.x, r.y));
        let width = (r.width * scale) as f32;
        let height = (r.height * scale) as f32;
        frame = frame.child(node(s, board, i, width, height, scale as f32).absolute(x, y));
    }
    let strokes = board.document.ink.strokes();
    if !strokes.is_empty() {
        let mut marks = Shape::with_capacity(strokes.len());
        for stroke in strokes {
            let color = rune::hex(&stroke.color).unwrap_or_else(ink);
            let pigment = color.alpha(color.a * stroke.opacity.clamp(0., 1.) as f32);
            let points: Vec<_> = stroke.outline().iter().map(|&pt| p.xy(pt)).collect();
            marks = marks.fill_path(&Path::new().polygon(points), pigment);
        }
        frame = frame.child(canvas(marks).absolute(0., 0.).size(w, h));
    }
    frame
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projection_centers_letterboxing_at_large_world_coordinates() {
        let origin = Point::new(1e11, -1e11);
        let p = Projection::new(Rect::new(origin.x, origin.y, 400., 200.), 200., 180., 0.5);
        assert_eq!(p.xy(origin), [0., 40.]);
        assert_eq!(p.xy(origin + Point::new(400., 200.)), [200., 140.]);
        assert_eq!(p.xy(origin + Point::new(0.5, 0.25)), [0.25, 40.125]);
    }
}
