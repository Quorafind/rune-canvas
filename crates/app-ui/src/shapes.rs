//! Excalidraw 图元的视图。画布和新建预览共用同一份几何，源数据由 exchange 保管。
use animation::{Bezier, Point};
use canvas_schema::{Edge, End, Node, NodeKind};
use rune::{
    Align, Color, El, Family, LineCap, Path, Shape, StrokeStyle, TextStyle, canvas, col, el, text,
};
use scene::round_corners;
use serde_json::Value;
use std::f64::consts::TAU;

use crate::{paint, state::State};

type P = Point;

fn xy(p: P) -> [f32; 2] {
    [p.x as f32, p.y as f32]
}

fn number(v: &Value, default: f64) -> f64 {
    v.as_f64().filter(|x| x.is_finite()).unwrap_or(default)
}

fn color(v: &Value, default: Color) -> Color {
    match v.as_str() {
        Some("transparent" | "none") => Color::TRANSPARENT,
        Some("black") => Color::BLACK,
        Some("white") => Color::WHITE,
        Some(s) => rune::hex(s).unwrap_or(default),
        None => default,
    }
}

fn opacity(source: &Value) -> f32 {
    (number(&source["opacity"], 100.).clamp(0., 100.) * 0.01) as f32
}

/// 由原始像素裁剪框映射到节点局部空间，始终使用同一媒体句柄，缩放时不重新裁切位图。
fn cropped_bounds(crop: &Value, w: f32, h: f32) -> Option<[f32; 4]> {
    let axis = |p: &str, len: &str, natural: &str, target: f32| {
        let total = number(&crop[natural], 0.);
        let from = number(&crop[p], 0.).max(0.);
        let extent = number(&crop[len], 0.).min(total - from);
        if extent <= 0. || total / extent > 16_384. {
            return None;
        }
        let ratio = f64::from(target) / extent;
        Some((-(from * ratio) as f32, (total * ratio) as f32))
    };
    let (x, width) = axis("x", "width", "naturalWidth", w)?;
    let (y, height) = axis("y", "height", "naturalHeight", h)?;
    Some([x, y, width, height])
}

pub fn image(s: &State, node: &Node, path: &std::path::Path, w: f32, h: f32) -> Option<El> {
    let raw = exchange::element(node)?;
    if raw["type"] != "image" {
        return None;
    }
    let [x, y, width, height] = cropped_bounds(&raw["crop"], w, h).unwrap_or([0., 0., w, h]);
    let sign = |i: usize| {
        if number(&raw["scale"][i], 1.) < 0. {
            -1.
        } else {
            1.
        }
    };
    let pixels = s.media.view(path, width, height, None).absolute(x, y);
    Some(
        el().size(w, h)
            .clip_soft(0.)
            .child(pixels)
            .scale_xy(sign(0), sign(1))
            .opacity(opacity(raw))
            .rotate(number(&raw["angle"], 0.) as f32),
    )
}

struct Style<'a> {
    raw: &'a Value,
    kind: &'a str,
    scale: f64,
    stroke: Color,
    fill: Color,
    width: f32,
    texture: f64,
}

impl<'a> Style<'a> {
    fn read(node: &'a Node, scale: f32, palette: &[u32; 6]) -> Option<Self> {
        let raw = exchange::element(node)?;
        let kind = raw["type"].as_str()?;
        if !matches!(
            kind,
            "rectangle" | "stickynote" | "ellipse" | "diamond" | "line" | "arrow" | "text"
        ) {
            return None;
        }
        let stroke = paint::tint_with(
            node.color.as_ref(),
            palette,
            color(&raw["strokeColor"], paint::ink()),
        );
        Some(Self::from_value(raw, kind, scale, stroke))
    }

    fn from_value(raw: &'a Value, kind: &'a str, scale: f32, stroke: Color) -> Self {
        let scale = f64::from(scale.clamp(1. / 64., 64.));
        let width = number(&raw["strokeWidth"], 1.).clamp(0., 512.);
        let fill = color(
            &raw["backgroundColor"],
            if kind == "stickynote" {
                Color::srgb(0xfff3bf)
            } else {
                Color::TRANSPARENT
            },
        );
        Self {
            raw,
            kind,
            scale,
            stroke,
            fill,
            width: (width * scale) as f32,
            texture: number(&raw["roughness"], 1.).clamp(0., 3.) * scale,
        }
    }

    fn linear(&self) -> bool {
        matches!(self.kind, "line" | "arrow")
    }

    fn dash(&self) -> Option<StrokeStyle> {
        let unit = self.scale as f32;
        let pattern = match self.raw["strokeStyle"].as_str()? {
            "dashed" => [8. * unit, 5. * unit + self.width],
            "dotted" => [0.08 * unit, 2.5 * unit + self.width],
            _ => return None,
        };
        Some(StrokeStyle::new().with_dash_array(pattern))
    }

    fn tip(&self, start: bool) -> Option<&str> {
        if !self.linear() {
            return None;
        }
        match self.raw.get(if start {
            "startArrowhead"
        } else {
            "endArrowhead"
        }) {
            None if self.kind == "arrow" && !start => Some("arrow"),
            Some(v) => v.as_str().filter(|s| !s.is_empty() && *s != "none"),
            _ => None,
        }
    }

    fn outline(&self, node: &Node, size: P) -> (Vec<P>, bool) {
        let P { x: w, y: h } = size;
        let mut closed = !self.linear();
        let mut points = match self.kind {
            "ellipse" => {
                // 屏幕弦高限制细分数，远景及超大图形都保持有限开销。
                let steps = ((w.max(h).sqrt() * 4.).ceil() as usize)
                    .clamp(16, 256)
                    .next_multiple_of(4);
                let arc = &self.raw["arc"];
                let start = number(&arc["start"], 0.);
                let sweep = number(&arc["sweep"], TAU).clamp(0., TAU);
                let wedge = sweep > 0. && sweep < TAU - 1e-6;
                let sweep = if wedge { sweep } else { TAU };
                let count = (steps as f64 * sweep / TAU).ceil().max(2.) as usize;
                let mut ring: Vec<_> = (0..count + usize::from(wedge))
                    .map(|i| {
                        let (sin, cos) = (start + sweep * i as f64 / count as f64).sin_cos();
                        P::new((cos + 1.) * w * 0.5, (sin + 1.) * h * 0.5)
                    })
                    .collect();
                if wedge {
                    ring.push(size * 0.5);
                }
                return (ring, true);
            }
            "diamond" => vec![
                P::new(w / 2., 0.),
                P::new(w, h / 2.),
                P::new(w / 2., h),
                P::new(0., h / 2.),
            ],
            "line" | "arrow" => {
                let mut p: Vec<_> = exchange::normalized_points(node)
                    .into_iter()
                    .map(|[x, y]| P::new(x * w, y * h))
                    .filter(|p| p.is_finite())
                    .collect();
                p.dedup();
                if p.len() < 2 {
                    p = vec![P::ZERO, size];
                }
                let looped = p.len() > 2 && p.first() == p.last();
                closed = self.kind == "line" && (looped || self.raw["polygon"] == true);
                if closed && looped {
                    p.pop();
                }
                p
            }
            _ => vec![P::ZERO, P::new(w, 0.), size, P::new(0., h)],
        };
        let rounding = &self.raw["roundness"];
        if !rounding.is_null() || self.kind == "stickynote" {
            let radius = if self.linear() {
                if self.raw["elbowed"] == true {
                    12. * self.scale
                } else {
                    f64::INFINITY
                }
            } else {
                let max = number(
                    &rounding["value"],
                    if self.kind == "stickynote" { 5. } else { 32. },
                )
                .max(0.)
                    * self.scale;
                (w.min(h) * 0.25).min(max)
            };
            points = round_corners(&points, closed, radius);
        }
        (points, closed)
    }

    fn background(&self, shape: Shape, points: &[P]) -> Shape {
        if self.fill.a <= 0. || points.len() < 3 {
            return shape;
        }
        let style = self.raw["fillStyle"].as_str().unwrap_or("solid");
        let gap = (4. * f64::from(self.width)).max(3. * self.scale);
        let solid = |s: Shape, tint: Color| {
            let polygon = points.iter().copied().map(xy).collect::<Vec<_>>();
            if self.linear() {
                s.fill_path(&Path::new().polygon(polygon), tint)
            } else {
                s.fill(polygon, tint)
            }
        };
        if !matches!(style, "hachure" | "cross-hatch" | "zigzag") {
            return solid(shape, self.fill);
        }
        if gap < 1.5 || points.len() > 4096 {
            // 条纹小于一个采样周期时绘制等效覆盖率，避免远景摩尔纹。
            return solid(
                shape,
                self.fill
                    .alpha(self.fill.a * if style == "hachure" { 0.18 } else { 0.32 }),
            );
        }
        let mut out = shape;
        let width = (self.width * 0.55).max(self.scale as f32 * 0.6);
        let mut pass = |normal: P| {
            let normal = normal.normalized();
            hatch(points, normal, gap, |a, b| {
                out = std::mem::take(&mut out).segment(
                    xy(a),
                    xy(b),
                    width,
                    LineCap::Round,
                    self.fill,
                );
                if style == "zigzag" {
                    let offset = normal * (gap * 0.45);
                    let mid = (a + b) * 0.5 + offset;
                    out =
                        std::mem::take(&mut out).stroke([xy(a), xy(mid), xy(b)], width, self.fill);
                }
            });
        };
        pass(P::new(0.75470958, 0.65605903));
        if style == "cross-hatch" {
            pass(P::new(-0.65605903, 0.75470958));
        }
        out
    }

    fn border(
        &self,
        mut shape: Shape,
        points: &[P],
        closed: bool,
        tips: [Option<&str>; 2],
    ) -> Shape {
        if self.width <= 0. || self.stroke.a <= 0. || points.len() < 2 {
            return shape;
        }
        let dash = self.dash();
        let seed = self.raw["seed"].as_i64().unwrap_or(1) as u32;
        let repeat = self.texture > 0.4 && dash.is_none();
        for pass in 0..=u32::from(repeat) {
            let line = sketch(
                points,
                closed,
                self.scale,
                self.texture,
                seed.wrapping_add(pass.wrapping_mul(7411)),
            );
            shape = if let Some(style) = &dash {
                shape.stroke_styled(line, closed, self.width, style.clone(), self.stroke)
            } else {
                shape.stroke_with(
                    line,
                    closed,
                    if repeat {
                        self.width * 0.82
                    } else {
                        self.width
                    },
                    LineCap::Round,
                    self.stroke,
                )
            };
        }
        if !closed {
            for (tip, i, j) in [
                (tips[0], 0, 1),
                (tips[1], points.len() - 1, points.len() - 2),
            ] {
                if let Some(kind) = tip {
                    shape = self.arrowhead(shape, kind, points[i], points[j]);
                }
            }
        }
        shape
    }

    fn arrowhead(&self, shape: Shape, kind: &str, at: P, towards: P) -> Shape {
        let along = (towards - at).normalized();
        let across = P::new(-along.y, along.x);
        let size = 12. * self.scale + f64::from(self.width) * 1.6;
        let pos = |x: f64, y: f64| xy(at + (along * x + across * y) * size);
        let stroke = |s: Shape, a, b| s.segment(a, b, self.width, LineCap::Round, self.stroke);
        let ring = |s: Shape, p, r: f64, solid: bool| {
            let path = Path::arc(p, (size * r) as f32, 0., std::f32::consts::TAU).close();
            if solid {
                s.fill_path(&path, self.stroke)
            } else {
                s.fill_path(&path, paint::paper().alpha(self.stroke.a))
                    .stroke_path(&path, self.width, LineCap::Round, self.stroke)
            }
        };
        let bar = |s: Shape, x| stroke(s, pos(x, -0.45), pos(x, 0.45));
        match kind {
            "circle" | "circle_outline" | "dot" => {
                ring(shape, pos(0.35, 0.), 0.35, kind != "circle_outline")
            }
            "bar" => bar(shape, 0.),
            "triangle" | "triangle_outline" | "diamond" | "diamond_outline" => {
                let poly = if kind.starts_with("triangle") {
                    vec![pos(0., 0.), pos(0.9, -0.46), pos(0.9, 0.46)]
                } else {
                    vec![
                        pos(0., 0.),
                        pos(0.57, -0.39),
                        pos(1.14, 0.),
                        pos(0.57, 0.39),
                    ]
                };
                if kind.ends_with("_outline") {
                    shape
                        .fill(poly.clone(), paint::paper().alpha(self.stroke.a))
                        .stroke_with(poly, true, self.width, LineCap::Round, self.stroke)
                } else {
                    shape.fill(poly, self.stroke)
                }
            }
            k if k.starts_with("cardinality_") || k.starts_with("crowfoot_") => {
                let s = if k.ends_with("many") {
                    shape.stroke(
                        [pos(0., -0.47), pos(0.75, 0.), pos(0., 0.47)],
                        self.width,
                        self.stroke,
                    )
                } else {
                    bar(shape, 0.45)
                };
                if k.contains("zero_or") {
                    ring(s, pos(1.12, 0.), 0.25, false)
                } else if k.contains("one_or") || k.contains("exactly") {
                    bar(s, 0.94)
                } else {
                    s
                }
            }
            _ => shape.stroke(
                [pos(1., -0.42), xy(at), pos(1., 0.42)],
                self.width,
                self.stroke,
            ),
        }
    }
}

// 在斜线法向上扫描，使用半开边界处理共享顶点。奇偶配对也能正确裁切凹多边形。
fn hatch(points: &[P], normal: P, gap: f64, mut draw: impl FnMut(P, P)) {
    let tangent = P::new(-normal.y, normal.x);
    let mut low = f64::INFINITY;
    let mut high = f64::NEG_INFINITY;
    for p in points {
        let d = p.dot(normal);
        low = low.min(d);
        high = high.max(d);
    }
    let count = (((high - low) / gap).ceil() as usize).clamp(1, 512);
    let step = (high - low) / count as f64;
    let mut hits = Vec::with_capacity(4);
    for i in 0..count {
        let d = low + step * (i as f64 + 0.5);
        hits.clear();
        for (&a, &b) in points.iter().zip(points.iter().cycle().skip(1)) {
            let da = a.dot(normal);
            let db = b.dot(normal);
            if (da > d) != (db > d) {
                hits.push((a + (b - a) * ((d - da) / (db - da))).dot(tangent));
            }
        }
        hits.sort_unstable_by(f64::total_cmp);
        for span in hits.as_chunks::<2>().0 {
            draw(
                normal * d + tangent * span[0],
                normal * d + tangent * span[1],
            );
        }
    }
}

// 按弧长而非顶点编号采样低频扰动。闭合图形使用整数周期，首尾连续；开放路径固定端点。
fn sketch(points: &[P], closed: bool, scale: f64, texture: f64, seed: u32) -> Vec<[f32; 2]> {
    let plain = || points.iter().copied().map(xy).collect();
    if points.len() < 2 || texture <= 0.01 || points.len() > 4096 {
        return plain();
    }
    let segments = points.len() - usize::from(!closed);
    let length: f64 = (0..segments)
        .map(|i| points[i].distance(points[(i + 1) % points.len()]))
        .sum();
    let amp = texture.min(length * 0.02);
    if amp <= 0.01 {
        return plain();
    }
    let freq = (length / (scale * 128.)).round().clamp(2., 256.) * TAU / length;
    let phase = seed.wrapping_mul(2654435761) as f64 / u32::MAX as f64 * TAU;
    let mut out = Vec::with_capacity(points.len());
    let mut distance = 0.;
    for i in 0..segments {
        let a = points[i];
        let b = points[(i + 1) % points.len()];
        let delta = b - a;
        let len = delta.length();
        let n = ((len / (scale * 12.).max(2.)).ceil() as usize).clamp(1, 96.min(8192 / segments));
        for j in 0..n {
            let t = j as f64 / n as f64;
            let arc = distance + len * t;
            let u = arc * freq;
            let offset = P::new(
                (u + phase).cos() + 0.32 * (3. * u - phase).sin(),
                (u - phase).sin() + 0.28 * (2. * u + phase).cos(),
            );
            let decay = if closed {
                1.
            } else {
                (arc.min(length - arc) / (scale * 14.)).clamp(0., 1.)
            };
            out.push(xy(a + delta * t + offset * (amp * decay)));
        }
        distance += len;
    }
    if !closed {
        out.push(xy(points[points.len() - 1]));
    }
    out
}

fn line_center(points: &[P], label: &Value) -> P {
    let start = points[0];
    let path = points[1..]
        .iter()
        .fold(Path::new().move_to(xy(start)), |path, &p| {
            path.line_to(xy(p))
        });
    let ratio = number(&label["labelPosition"], 0.5).clamp(0., 1.) as f32;
    path.sample_at(path.length() * ratio)
        .map_or(start, |p| P::new(p.point[0].into(), p.point[1].into()))
}

/// 绑定箭头复用场景端点。重连或折叠后文字位置按新路径弧长计算。
pub fn edge(s: &State, shape: Shape, b: Bezier, edge: &Edge, tint: Color) -> (Shape, Point) {
    let map = |p| s.camera.world_to_screen(p);
    let start = edge.from_end() == End::Arrow;
    let end = edge.to_end() == End::Arrow;
    let native = edge
        .extra
        .get("excalidraw")
        .filter(|raw| matches!(raw["type"].as_str(), Some("line" | "arrow")));
    let Some(raw) = native else {
        return (
            paint::curve(s, shape, b, start, end, tint),
            map(b.sample(0.5)),
        );
    };
    let z = s.camera.zoom();
    let stroke = if edge.color.is_some() {
        tint
    } else {
        color(&raw["strokeColor"], tint)
    };
    let stroke = stroke.alpha(stroke.a * opacity(raw));
    let style = Style::from_value(
        raw,
        raw["type"].as_str().unwrap_or("arrow"),
        z as f32,
        stroke,
    );
    let Some(route) = s.scene.native_route(edge, b) else {
        return (
            paint::curve(s, shape, b, start, end, stroke),
            map(b.sample(0.5)),
        );
    };
    let points: Vec<_> = route.into_iter().map(map).collect();
    let at = if edge.label.is_some() {
        line_center(
            &points,
            edge.extra
                .get("excalidrawBoundText")
                .unwrap_or(&Value::Null),
        )
    } else {
        map(b.sample(0.5))
    };
    let margin = 32. * z + f64::from(style.width);
    if points.iter().all(|p| p.x < -margin)
        || points.iter().all(|p| p.x > s.viewport.x + margin)
        || points.iter().all(|p| p.y < -margin)
        || points.iter().all(|p| p.y > s.viewport.y + margin)
    {
        return (shape, at);
    }
    let tips = [
        start.then(|| style.tip(true).unwrap_or("arrow")),
        end.then(|| style.tip(false).unwrap_or("arrow")),
    ];
    (style.border(shape, &points, false, tips), at)
}

fn label(style: &Style<'_>, body: &str, raw: &Value, size: P, points: &[P]) -> El {
    let z = style.scale as f32;
    let size_pt = number(&raw["fontSize"], 20.).clamp(1., 1024.) as f32 * z;
    let lh = number(&raw["lineHeight"], 1.25).clamp(0.5, 4.) as f32 * size_pt;
    let family = match raw["fontFamily"].as_u64() {
        Some(1 | 5) => Family::Named("Excalifont, Virgil, Segoe Print, KaiTi"),
        Some(2) => Family::Named("Helvetica, Arial"),
        Some(3 | 8) => Family::SystemMono,
        Some(6) => Family::Named("Nunito, Arial"),
        Some(7) => Family::Named("Lilita One, Arial Black"),
        Some(9) => Family::Named("Liberation Sans, Arial"),
        Some(10) => Family::Named("Assistant"),
        _ => Family::Sans,
    };
    let standalone = style.kind == "text";
    let align = match raw["textAlign"].as_str() {
        Some("right") => Align::End,
        Some("left") => Align::Start,
        None if standalone => Align::Start,
        _ => Align::Center,
    };
    let ink = if standalone {
        style.stroke
    } else {
        color(&raw["strokeColor"], paint::ink())
    };
    let content = text(body.to_owned())
        .font(TextStyle::new(size_pt, 400.).lh(lh).family(family))
        .color(ink)
        .align(align);
    if style.linear() {
        let pos = line_center(points, raw);
        let width = number(&raw["width"], size.x / style.scale).clamp(60., 1600.) as f32 * z;
        let height = number(&raw["height"], 25.).clamp(20., 1024.) as f32 * z;
        return col()
            .absolute(pos.x as f32 - width * 0.5, pos.y as f32 - height * 0.5)
            .size(width, height)
            .center()
            .child(
                content
                    .nowrap()
                    .px(3. * z)
                    .fill(paint::paper())
                    .radius(2. * z),
            );
    }
    let w = size.x as f32;
    let h = size.y as f32;
    let (width, height) = match style.kind {
        "diamond" => (w * 0.55, h * 0.55),
        "ellipse" => (w * 0.71, h * 0.71),
        "text" => (w, h),
        _ => ((w - 12. * z).max(1.), (h - 12. * z).max(1.)),
    };
    let frame = col()
        .absolute((w - width) / 2., (h - height) / 2.)
        .size(width, height);
    let frame = match raw["verticalAlign"].as_str() {
        Some("bottom") => frame.justify_end(),
        Some("top") => frame,
        None if standalone => frame,
        _ => frame.justify_center(),
    };
    let content = content.w(width);
    frame.child(if raw["autoResize"] == true {
        content.nowrap()
    } else {
        content.wrap()
    })
}

pub fn is_textbox_shape(node: &Node) -> bool {
    if !matches!(node.kind, NodeKind::Text { .. }) {
        return false;
    }
    let Some(raw) = exchange::element(node) else {
        return false;
    };
    matches!(
        raw["type"].as_str(),
        Some("rectangle" | "stickynote" | "ellipse" | "diamond" | "line" | "arrow" | "text")
    )
}

pub fn draw(node: &Node, w: f32, h: f32, z: f32) -> Option<El> {
    draw_with_palette_opts(node, w, h, z, &crate::themes::DEFAULT_PALETTE, false)
}

pub fn draw_with_palette(
    node: &Node,
    w: f32,
    h: f32,
    z: f32,
    palette: &[u32; 6],
) -> Option<El> {
    draw_with_palette_opts(node, w, h, z, palette, false)
}

pub fn draw_with_palette_opts(
    node: &Node,
    w: f32,
    h: f32,
    z: f32,
    palette: &[u32; 6],
    hide_text: bool,
) -> Option<El> {
    let NodeKind::Text { text: body } = &node.kind else {
        return None;
    };
    if !w.is_finite() || !h.is_finite() || !z.is_finite() || z <= 0. {
        return None;
    }
    let style = Style::read(node, z, palette)?;
    let size = P::new(f64::from(w), f64::from(h));
    let mut shape = Shape::new();
    let mut points = Vec::new();
    if style.kind != "text" {
        let (outline, closed) = style.outline(node, size);
        if closed {
            shape = style.background(shape, &outline);
        }
        shape = style.border(shape, &outline, closed, [style.tip(true), style.tip(false)]);
        points = outline;
    }
    let mut layer = canvas(shape).size(w, h);
    if !hide_text && !body.is_empty() {
        let standalone = style.kind == "text";
        let raw = if standalone {
            style.raw
        } else {
            exchange::bound_text(node).unwrap_or(&Value::Null)
        };
        let child = label(&style, body, raw, size, &points);
        layer = layer.child(if standalone {
            child
        } else {
            child.opacity(opacity(raw))
        });
    }
    Some(
        layer
            .opacity(opacity(style.raw))
            .rotate(number(&style.raw["angle"], 0.) as f32),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn jitter_is_seeded_tracks_scale_and_keeps_endpoints() {
        let p = [P::new(0., 1.), P::new(96., 29.), P::new(213., 122.)];
        let line = sketch(&p, false, 1., 1., 37);
        assert_eq!(line, sketch(&p, false, 1., 1., 37));
        assert_ne!(line, sketch(&p, false, 1., 1., 24));
        assert_eq!(line.first(), Some(&xy(p[0])));
        assert_eq!(line.last(), Some(&xy(p[2])));
        let twice = sketch(&p.map(|v| v * 2.), false, 2., 2., 37);
        assert_eq!(
            twice,
            line.iter()
                .map(|[x, y]| [2. * x, 2. * y])
                .collect::<Vec<_>>()
        );
        assert_eq!(sketch(&p, false, 1., 0., 37), p.map(xy));
    }

    #[test]
    fn hachure_respects_open_notch_in_concave_polygon() {
        let outline = [
            [0., 0.],
            [100., 0.],
            [100., 70.],
            [70., 70.],
            [70., 20.],
            [20., 20.],
            [20., 70.],
            [0., 70.],
        ]
        .map(|[x, y]| P::new(x, y));
        let mut count = 0;
        hatch(&outline, P::new(0., 1.), 10., |a, b| {
            if a.y > 20. {
                assert!(a.x.min(b.x) >= 70. || a.x.max(b.x) <= 20.);
            }
            count += 1;
        });
        assert_eq!(count, 12);
    }

    #[test]
    fn ellipse_sector_includes_center_and_both_boundary_points() {
        let mut node = exchange::make_shape("a", "ellipse", 0, 0, 100, 80, "#112233");
        node.extra["excalidraw"]["arc"] = json!({"start":0,"sweep":std::f64::consts::FRAC_PI_2});
        let style = Style::read(&node, 1., &crate::themes::DEFAULT_PALETTE).unwrap();
        let (outline, closed) = style.outline(&node, P::new(100., 80.));
        assert!(closed);
        assert_eq!(outline.first(), Some(&P::new(100., 40.)));
        assert!(outline[outline.len() - 2].distance(P::new(50., 80.)) < 1e-5);
        assert_eq!(outline.last(), Some(&P::new(50., 40.)));
    }

    #[test]
    fn reversed_arrow_keeps_direction_and_handles_explicit_no_tip() {
        let mut node = exchange::make_shape("a", "arrow", 250, 0, -100, 65, "#121212");
        let style = Style::read(&node, 1., &crate::themes::DEFAULT_PALETTE).unwrap();
        let (points, closed) = style.outline(&node, P::new(100., 65.));
        assert!(!closed);
        assert_eq!(points, [P::new(100., 0.), P::new(0., 65.)]);
        assert_eq!(style.tip(false), Some("arrow"));
        node.extra["excalidraw"]["endArrowhead"] = Value::Null;
        node.extra["excalidraw"]["strokeStyle"] = json!("dotted");
        let style = Style::read(&node, 2., &crate::themes::DEFAULT_PALETTE).unwrap();
        assert_eq!(style.tip(false), None);
        assert!(style.dash().unwrap().is_dashed());
        assert_eq!(style.width, 4.);
    }

    #[test]
    fn standalone_text_and_all_geometries_render_but_canvas_notes_do_not() {
        let mut node = Node::new(
            "a",
            0,
            0,
            100,
            60,
            NodeKind::Text {
                text: "示例".into(),
            },
        );
        assert!(draw(&node, 100., 60., 1.).is_none());
        for kind in [
            "text",
            "rectangle",
            "ellipse",
            "stickynote",
            "diamond",
            "arrow",
            "line",
        ] {
            node.extra.insert(
                "excalidraw".into(),
                json!({"type":kind,"strokeWidth":2,
                "fillStyle":"cross-hatch","backgroundColor":"#ac6762","angle":0.3,
                "roundness":{"type":3},"points":[[0,0],[40,0],[100,60]]}),
            );
            assert!(draw(&node, 100., 60., 1.).is_some());
        }
        assert!(draw(&node, 100., 60., f32::NAN).is_none());
    }

    #[test]
    fn label_position_uses_distance_instead_of_vertex_count() {
        let line = [P::ZERO, P::new(10., 0.), P::new(10., 90.)];
        assert_eq!(
            line_center(&line, &json!({"labelPosition":0.2})),
            P::new(10., 10.)
        );
    }

    #[test]
    fn crop_preserves_the_source_ratio_and_clips_bad_bounds() {
        let mut crop =
            json!({"x":50,"y":20,"width":150,"height":80,"naturalWidth":300,"naturalHeight":200});
        assert_eq!(
            cropped_bounds(&crop, 300., 160.),
            Some([-100., -40., 600., 400.])
        );
        crop["width"] = json!(0);
        assert_eq!(cropped_bounds(&crop, 300., 160.), None);
        crop["width"] = json!(250);
        crop["x"] = json!(320);
        assert_eq!(cropped_bounds(&crop, 300., 160.), None);
    }
}
