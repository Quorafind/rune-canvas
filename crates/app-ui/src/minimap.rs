//! 右下角常驻画布小地图：矢量渲染内容缩略图与视口准星框，支持点击跳转、拖拽漫游与滚轮缩放。
use animation::{Point, Rect};
use canvas_schema::NodeKind;
use rune::{Cursor, Drag, El, LineCap, Phase, Shape, canvas, el};

use super::Layout;
use crate::{
    paint::tint_with,
    state::{MinimapDrag, State},
};

const DEFAULT_WORLD_BOX: Rect = Rect {
    x: -400.0,
    y: -260.0,
    width: 800.0,
    height: 520.0,
};
const MAX_MINIMAP_EDGES: usize = 600;
const OUTER_PAD: f32 = 6.0;
const INNER_PAD: f64 = 6.0;

fn expand_box(b: Rect, pad: f64) -> Rect {
    Rect::new(b.x - pad, b.y - pad, b.width + pad * 2.0, b.height + pad * 2.0)
}

fn union_box(a: Rect, b: Rect) -> Rect {
    let x = a.x.min(b.x);
    let y = a.y.min(b.y);
    let right = (a.x + a.width).max(b.x + b.width);
    let bottom = (a.y + a.height).max(b.y + b.height);
    Rect::new(x, y, (right - x).max(1.0), (bottom - y).max(1.0))
}

fn contains_box(outer: Rect, inner: Rect) -> bool {
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner.x + inner.width <= outer.x + outer.width
        && inner.y + inner.height <= outer.y + outer.height
}

fn stroke_color_from_hex(hex: &str, fallback: rune::Color) -> rune::Color {
    let raw = hex.trim_start_matches('#');
    u32::from_str_radix(raw, 16).map_or(fallback, rune::Color::srgb)
}

#[derive(Clone, Copy)]
struct Mapping {
    scale: f64,
    ox: f64,
    oy: f64,
}

impl Mapping {
    fn to_local(self, world: Point) -> [f32; 2] {
        [
            (world.x * self.scale + self.ox) as f32,
            (world.y * self.scale + self.oy) as f32,
        ]
    }

    fn to_world(self, lx: f64, ly: f64) -> Point {
        Point::new((lx - self.ox) / self.scale, (ly - self.oy) / self.scale)
    }
}

/// 返回小地图面板在窗口中的逻辑像素边界；隐藏或窗口过小时返回 `None`。
pub(super) fn bounds(s: &State, w: f32, h: f32, ui: Layout) -> Option<Rect> {
    if !s.ready || !s.minimap_visible || w < 380.0 || h < 340.0 {
        return None;
    }
    let (mw, mh) = if w < 960.0 { (156.0, 106.0) } else { (184.0, 124.0) };
    let x = w - ui.margin - mw;
    let y = h - ui.margin - ui.height() - 10.0 - mh;
    if y < 76.0 || x < 8.0 {
        return None;
    }
    Some(Rect::new(x.into(), y.into(), mw.into(), mh.into()))
}

pub(super) fn view(s: &State, (w, h): (f32, f32), ui: Layout) -> Option<El> {
    let rect = bounds(s, w, h, ui)?;
    let mw = rect.width as f32;
    let mh = rect.height as f32;
    let stage_w = (mw - OUTER_PAD * 2.0).max(16.0);
    let stage_h = (mh - OUTER_PAD * 2.0).max(16.0);
    let map_w = f64::from(stage_w);
    let map_h = f64::from(stage_h);

    let th = s.theme();
    let accent = th.accent();
    let nodes = s.scene.canvas.nodes();
    let mut content_box: Option<Rect> = None;
    let mut node_boxes: Vec<Option<Rect>> = vec![None; nodes.len()];
    for (i, _) in nodes.iter().enumerate() {
        if s.scene.hidden(i) {
            continue;
        }
        let r = s.scene.visual_bounds(i);
        if r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite() {
            node_boxes[i] = Some(r);
            content_box = Some(content_box.map_or(r, |acc| union_box(acc, r)));
        }
    }
    for (i, stroke) in s.ink.strokes().iter().enumerate() {
        if s.stroke_hidden(i) {
            continue;
        }
        let r = stroke.bounds();
        if r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite() {
            content_box = Some(content_box.map_or(r, |acc| union_box(acc, r)));
        }
    }
    let content = content_box.unwrap_or(DEFAULT_WORLD_BOX);
    let pad = (content.width.max(content.height) * 0.12).max(120.0);
    let base_box = expand_box(content, pad);

    let zoom = s.camera.zoom().max(1e-4);
    let off = s.camera.offset();
    let cam_box = Rect::new(
        -off.x / zoom,
        -off.y / zoom,
        s.viewport.x / zoom,
        s.viewport.y / zoom,
    );
    let world_box = if contains_box(base_box, cam_box) {
        base_box
    } else {
        union_box(base_box, cam_box)
    };
    let scale = ((map_w - INNER_PAD * 2.0).max(1e-5) / world_box.width.max(1.0))
        .min((map_h - INNER_PAD * 2.0).max(1e-5) / world_box.height.max(1.0));
    let ox = (map_w - world_box.width * scale) * 0.5 - world_box.x * scale;
    let oy = (map_h - world_box.height * scale) * 0.5 - world_box.y * scale;
    let map = Mapping { scale, ox, oy };

    let mut shape = Shape::new();
    let wire_color = th.dim().alpha(0.36);
    let card_default = th.line().mix(th.dim(), 0.25);
    let card_border = th.ink().alpha(0.18);

    // 1) 分组底框
    for (i, n) in nodes.iter().enumerate() {
        if !matches!(n.kind, NodeKind::Group { .. }) {
            continue;
        }
        let Some(r) = node_boxes[i] else { continue };
        let tl = map.to_local(Point::new(r.x, r.y));
        let rw = (r.width * scale).max(2.0) as f32;
        let rh = (r.height * scale).max(2.0) as f32;
        let selected = s.scene.selected(i);
        let tint = tint_with(n.color.as_ref(), &th.palette, accent);
        shape = shape.rect([tl[0], tl[1], rw, rh], tint.alpha(0.14));
        let stroke_color = if selected {
            accent.alpha(0.9)
        } else {
            tint.alpha(0.45)
        };
        shape = shape.stroke(
            vec![
                [tl[0], tl[1]],
                [tl[0] + rw, tl[1]],
                [tl[0] + rw, tl[1] + rh],
                [tl[0], tl[1] + rh],
                [tl[0], tl[1]],
            ],
            if selected { 1.2 } else { 0.8 },
            stroke_color,
        );
    }

    // 2) 连线（超大图跳过过密连线以保持瞬时渲染）
    let edges = s.scene.canvas.edges();
    if !edges.is_empty() && edges.len() <= MAX_MINIMAP_EDGES {
        for edge in edges {
            if edge.from_node == edge.to_node {
                continue;
            }
            let Some(a_idx) = s.scene.index_of(&edge.from_node) else {
                continue;
            };
            let Some(b_idx) = s.scene.index_of(&edge.to_node) else {
                continue;
            };
            let Some(ra) = node_boxes.get(a_idx).copied().flatten() else {
                continue;
            };
            let Some(rb) = node_boxes.get(b_idx).copied().flatten() else {
                continue;
            };
            let pa = map.to_local(ra.center());
            let pb = map.to_local(rb.center());
            shape = shape.line(pa, pb, 0.85, LineCap::Round, wire_color);
        }
    }

    // 3) 笔迹色块
    for (i, stroke) in s.ink.strokes().iter().enumerate() {
        if s.stroke_hidden(i) {
            continue;
        }
        let r = stroke.bounds();
        if !(r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite()) {
            continue;
        }
        let tl = map.to_local(Point::new(r.x, r.y));
        let rw = (r.width * scale).max(1.5) as f32;
        let rh = (r.height * scale).max(1.5) as f32;
        let selected = s.ink.selected(i);
        let color = if selected {
            accent.alpha(0.85)
        } else {
            stroke_color_from_hex(&stroke.color, accent).alpha(0.45)
        };
        shape = shape.rect([tl[0], tl[1], rw, rh], color);
    }

    // 4) 普通卡片与图形节点
    for (i, n) in nodes.iter().enumerate() {
        if matches!(n.kind, NodeKind::Group { .. }) {
            continue;
        }
        let Some(r) = node_boxes[i] else { continue };
        let tl = map.to_local(Point::new(r.x, r.y));
        let rw = (r.width * scale).max(2.2) as f32;
        let rh = (r.height * scale).max(1.8) as f32;
        let selected = s.scene.selected(i);
        let fill = if selected {
            accent.alpha(0.95)
        } else if n.color.is_some() {
            tint_with(n.color.as_ref(), &th.palette, card_default).alpha(0.8)
        } else {
            card_default.alpha(0.75)
        };
        shape = shape.rect([tl[0], tl[1], rw, rh], fill);
        if !selected && rw >= 4.0 && rh >= 3.0 {
            shape = shape.stroke(
                vec![
                    [tl[0], tl[1]],
                    [tl[0] + rw, tl[1]],
                    [tl[0] + rw, tl[1] + rh],
                    [tl[0], tl[1] + rh],
                    [tl[0], tl[1]],
                ],
                0.6,
                card_border,
            );
        }
    }

    // 5) 当前相机视口准星框（高倍放大保持最小可读尺寸 8x6）
    let raw_w = cam_box.width * scale;
    let raw_h = cam_box.height * scale;
    let raw_x = cam_box.x * scale + ox;
    let raw_y = cam_box.y * scale + oy;
    let vw = raw_w.clamp(8.0, map_w);
    let vh = raw_h.clamp(6.0, map_h);
    let cx = raw_x + raw_w * 0.5;
    let cy = raw_y + raw_h * 0.5;
    let vx = (cx - vw * 0.5).clamp(0.0, (map_w - vw).max(0.0)) as f32;
    let vy = (cy - vh * 0.5).clamp(0.0, (map_h - vh).max(0.0)) as f32;
    let vwf = vw as f32;
    let vhf = vh as f32;
    shape = shape
        .rounded_rect([vx, vy, vwf, vhf], 3.0, accent.alpha(0.14))
        .stroke(
            vec![
                [vx, vy],
                [vx + vwf, vy],
                [vx + vwf, vy + vhf],
                [vx, vy + vhf],
                [vx, vy],
            ],
            1.5,
            accent,
        );

    let stage_bg = th.paper().mix(th.card(), 0.24);
    let stage = el()
        .key("minimap-stage")
        .role("region")
        .label("小地图导航区")
        .hit()
        .size(stage_w, stage_h)
        .radius(9.0)
        .fill(stage_bg)
        .border(1.0, th.line().alpha(0.65))
        .clip_rounded(9.0)
        .cursor(if s.minimap_drag.is_some() {
            Cursor::Grabbing
        } else {
            Cursor::Pointer
        })
        .on_drag(move |s: &mut State, d: &mut Drag, _| match d.phase {
            Phase::Down => {
                let pt = map.to_world(f64::from(d.x), f64::from(d.y));
                let covers_most = raw_w >= map_w * 0.9 && raw_h >= map_h * 0.9;
                let inside = !covers_most && cam_box.contains(pt);
                let offset = if inside {
                    pt - cam_box.center()
                } else {
                    Point::ZERO
                };
                s.minimap_drag = Some(MinimapDrag {
                    offset,
                    scale: map.scale,
                    ox: map.ox,
                    oy: map.oy,
                });
                if !inside {
                    s.manual();
                    s.camera.center_on(pt, s.viewport);
                }
            }
            Phase::Move => {
                if let Some(drag) = s.minimap_drag {
                    let pt = Point::new(
                        (f64::from(d.x) - drag.ox) / drag.scale,
                        (f64::from(d.y) - drag.oy) / drag.scale,
                    );
                    s.manual();
                    s.camera.center_on(pt - drag.offset, s.viewport);
                }
            }
            Phase::Up => {
                if !d.cancelled()
                    && let Some(drag) = s.minimap_drag
                    && d.dx.hypot(d.dy) >= 1.0
                {
                    let pt = Point::new(
                        (f64::from(d.x) - drag.ox) / drag.scale,
                        (f64::from(d.y) - drag.oy) / drag.scale,
                    );
                    s.manual();
                    s.camera.center_on(pt - drag.offset, s.viewport);
                }
                s.minimap_drag = None;
            }
        })
        .on_wheel(|s: &mut State, e, _| {
            let raw = e
                .ticks
                .map_or(f64::from(e.dy) * 0.0025, |t| f64::from(t) * 0.14);
            if raw.abs() > 1e-6 {
                let delta = 0.35 * (raw / 0.35).tanh();
                s.zoom(s.viewport * 0.5, delta.exp());
            }
            true
        })
        .child(
            canvas(shape)
                .key("minimap-canvas")
                .absolute(0.0, 0.0)
                .size(stage_w, stage_h)
                .inert(),
        );

    Some(
        el().key("minimap")
            .role("region")
            .label("画布小地图")
            .hit()
            .absolute(rect.x as f32, rect.y as f32)
            .size(mw, mh)
            .padding(OUTER_PAD)
            .radius(14.0)
            .fill(th.card())
            .border(1.0, th.line())
            .shadow(4.0, 14.0, th.ink().alpha(0.11))
            .child(stage),
    )
}
