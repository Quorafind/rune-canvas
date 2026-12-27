//! 右下角常驻画布小地图：双层渲染（离屏 Pixels 静态缩略图缓存 + 轻量视口准星框），
//! 常规漫游平移与缩放零节点遍历、零重绘，支持点击跳转、拖拽漫游与滚轮缩放。
use animation::{Point, Rect};
use canvas_schema::{Color as CanvasColor, NodeKind};
use rune::{Cursor, Drag, El, Phase, Pixels, Shape, SurfaceFit, canvas, el};

use super::Layout;
use crate::{
    state::{MinimapDrag, State},
    themes::ThemeColors,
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
const RASTER_SCALE: f64 = 2.0;

#[derive(Clone, Copy, PartialEq, Eq)]
struct RasterKey {
    revision: u64,
    fold_gen: u64,
    stroke_count: usize,
    theme: ThemeColors,
    pw: u32,
    ph: u32,
    sel_hash: u64,
    world_bits: [u64; 4],
}

#[derive(Default)]
pub(crate) struct MinimapCache {
    base_key: Option<(u64, u64, usize)>,
    base_box: Option<Rect>,
    raster_key: Option<RasterKey>,
    pixels: Option<Pixels>,
    buf: Vec<u8>,
}

impl MinimapCache {
    pub fn clear(&mut self) {
        self.base_key = None;
        self.base_box = None;
        self.raster_key = None;
        self.pixels = None;
    }
}

fn expand_box(b: Rect, pad: f64) -> Rect {
    Rect::new(
        b.x - pad,
        b.y - pad,
        b.width + pad * 2.0,
        b.height + pad * 2.0,
    )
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

fn rgb_of(hex: u32) -> [u8; 3] {
    [
        ((hex >> 16) & 0xff) as u8,
        ((hex >> 8) & 0xff) as u8,
        (hex & 0xff) as u8,
    ]
}

fn mix_rgb(a: [u8; 3], b: [u8; 3], t: f32) -> [u8; 3] {
    let inv = 1.0 - t;
    [
        (a[0] as f32 * inv + b[0] as f32 * t).round() as u8,
        (a[1] as f32 * inv + b[1] as f32 * t).round() as u8,
        (a[2] as f32 * inv + b[2] as f32 * t).round() as u8,
    ]
}

fn canvas_color_rgb(c: Option<&CanvasColor>, palette: &[u32; 6], fallback: [u8; 3]) -> [u8; 3] {
    match c {
        Some(c) if let Some(i) = c.preset() => rgb_of(palette[(i - 1) as usize]),
        Some(c) if let Some([r, g, b, _]) = c.rgba8() => [r, g, b],
        _ => fallback,
    }
}

fn stroke_rgb_from_hex(hex: &str, fallback: [u8; 3]) -> [u8; 3] {
    let raw = hex.trim_start_matches('#');
    u32::from_str_radix(raw, 16).map_or(fallback, rgb_of)
}

#[inline]
fn blend_px(buf: &mut [u8], idx: usize, rgb: [u8; 3], alpha: u8) {
    if alpha == 0 {
        return;
    }
    if alpha == 255 {
        buf[idx] = rgb[0];
        buf[idx + 1] = rgb[1];
        buf[idx + 2] = rgb[2];
        buf[idx + 3] = 255;
        return;
    }
    let sa = u32::from(alpha);
    let da = u32::from(buf[idx + 3]);
    let inv = 255 - sa;
    let out_a = sa + ((da * inv + 127) / 255);
    if out_a == 0 {
        return;
    }
    for c in 0..3 {
        let num = u32::from(rgb[c]) * sa + ((u32::from(buf[idx + c]) * da * inv + 127) / 255);
        buf[idx + c] = ((num + out_a / 2) / out_a).min(255) as u8;
    }
    buf[idx + 3] = out_a.min(255) as u8;
}

struct Raster<'a> {
    buf: &'a mut [u8],
    pw: i32,
    ph: i32,
}

impl Raster<'_> {
    fn fill_rect(&mut self, rect: Rect, rgb: [u8; 3], alpha: u8) {
        let min_x = (rect.x.floor() as i32).clamp(0, self.pw);
        let min_y = (rect.y.floor() as i32).clamp(0, self.ph);
        let max_x = ((rect.x + rect.width).ceil() as i32).clamp(0, self.pw);
        let max_y = ((rect.y + rect.height).ceil() as i32).clamp(0, self.ph);
        if min_x >= max_x || min_y >= max_y {
            return;
        }
        let stride = (self.pw as usize) * 4;
        for y in min_y..max_y {
            let row_off = (y as usize) * stride;
            for x in min_x..max_x {
                blend_px(self.buf, row_off + (x as usize) * 4, rgb, alpha);
            }
        }
    }

    fn stroke_rect(&mut self, rect: Rect, rgb: [u8; 3], alpha: u8) {
        let min_x = (rect.x.floor() as i32).clamp(0, self.pw - 1);
        let min_y = (rect.y.floor() as i32).clamp(0, self.ph - 1);
        let max_x = ((rect.x + rect.width).ceil() as i32 - 1).clamp(0, self.pw - 1);
        let max_y = ((rect.y + rect.height).ceil() as i32 - 1).clamp(0, self.ph - 1);
        if min_x > max_x || min_y > max_y {
            return;
        }
        let stride = (self.pw as usize) * 4;
        for x in min_x..=max_x {
            blend_px(
                self.buf,
                (min_y as usize) * stride + (x as usize) * 4,
                rgb,
                alpha,
            );
            if max_y != min_y {
                blend_px(
                    self.buf,
                    (max_y as usize) * stride + (x as usize) * 4,
                    rgb,
                    alpha,
                );
            }
        }
        for y in (min_y + 1)..max_y {
            let row_off = (y as usize) * stride;
            blend_px(self.buf, row_off + (min_x as usize) * 4, rgb, alpha);
            if max_x != min_x {
                blend_px(self.buf, row_off + (max_x as usize) * 4, rgb, alpha);
            }
        }
    }

    fn draw_line(&mut self, a: Point, b: Point, rgb: [u8; 3], alpha: u8) {
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let steps = dx.abs().max(dy.abs()).ceil() as i32;
        if steps <= 0 {
            return;
        }
        let stride = (self.pw as usize) * 4;
        let inv = 1.0 / f64::from(steps);
        for step in 0..=steps {
            let t = f64::from(step) * inv;
            let x = (a.x + dx * t).round() as i32;
            let y = (a.y + dy * t).round() as i32;
            if x >= 0 && x < self.pw && y >= 0 && y < self.ph {
                blend_px(self.buf, (y as usize) * stride + (x as usize) * 4, rgb, alpha);
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Mapping {
    scale: f64,
    ox: f64,
    oy: f64,
}

impl Mapping {
    fn to_world(self, lx: f64, ly: f64) -> Point {
        Point::new((lx - self.ox) / self.scale, (ly - self.oy) / self.scale)
    }
}

fn selection_hash(s: &State) -> u64 {
    let mut h = 0xcbf29ce484222325_u64;
    for idx in s.scene.selected_indices() {
        h ^= idx as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h ^= 0xff_u64;
    for i in 0..s.ink.strokes().len() {
        if s.ink.selected(i) {
            h ^= i as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    }
    h
}

fn compute_base_box(s: &State) -> Rect {
    let nodes = s.scene.canvas.nodes();
    let mut content_box: Option<Rect> = None;
    for i in 0..nodes.len() {
        if s.scene.hidden(i) {
            continue;
        }
        let r = s.scene.visual_bounds(i);
        if r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite() {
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
    expand_box(content, pad)
}

fn rasterize_scene(s: &State, map: Mapping, pw: u32, ph: u32, buf: &mut Vec<u8>) {
    let byte_len = (pw as usize) * (ph as usize) * 4;
    buf.clear();
    buf.resize(byte_len, 0);
    let mut raster = Raster {
        buf,
        pw: pw as i32,
        ph: ph as i32,
    };

    let th = s.theme();
    let accent_rgb = rgb_of(th.accent);
    let wire_rgb = rgb_of(th.dim);
    let card_default_rgb = mix_rgb(rgb_of(th.line), rgb_of(th.dim), 0.25);
    let card_border_rgb = rgb_of(th.ink);

    let nodes = s.scene.canvas.nodes();
    let scale = map.scale * RASTER_SCALE;
    let ox = map.ox * RASTER_SCALE;
    let oy = map.oy * RASTER_SCALE;

    // 1) 分组底框
    for (i, n) in nodes.iter().enumerate() {
        if !matches!(n.kind, NodeKind::Group { .. }) || s.scene.hidden(i) {
            continue;
        }
        let r = s.scene.visual_bounds(i);
        if !(r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite()) {
            continue;
        }
        let dst = Rect::new(
            r.x * scale + ox,
            r.y * scale + oy,
            (r.width * scale).max(2.0 * RASTER_SCALE),
            (r.height * scale).max(2.0 * RASTER_SCALE),
        );
        let selected = s.scene.selected(i);
        let tint = canvas_color_rgb(n.color.as_ref(), &th.palette, accent_rgb);
        raster.fill_rect(dst, tint, 36);
        raster.stroke_rect(
            dst,
            if selected { accent_rgb } else { tint },
            if selected { 230 } else { 115 },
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
            if s.scene.hidden(a_idx) || s.scene.hidden(b_idx) {
                continue;
            }
            let ca = s.scene.visual_bounds(a_idx).center();
            let cb = s.scene.visual_bounds(b_idx).center();
            raster.draw_line(
                Point::new(ca.x * scale + ox, ca.y * scale + oy),
                Point::new(cb.x * scale + ox, cb.y * scale + oy),
                wire_rgb,
                92,
            );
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
        let dst = Rect::new(
            r.x * scale + ox,
            r.y * scale + oy,
            (r.width * scale).max(1.5 * RASTER_SCALE),
            (r.height * scale).max(1.5 * RASTER_SCALE),
        );
        let selected = s.ink.selected(i);
        let rgb = if selected {
            accent_rgb
        } else {
            stroke_rgb_from_hex(&stroke.color, accent_rgb)
        };
        raster.fill_rect(dst, rgb, if selected { 216 } else { 115 });
    }

    // 4) 普通卡片与图形节点
    for (i, n) in nodes.iter().enumerate() {
        if matches!(n.kind, NodeKind::Group { .. }) || s.scene.hidden(i) {
            continue;
        }
        let r = s.scene.visual_bounds(i);
        if !(r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite()) {
            continue;
        }
        let rw = (r.width * scale).max(2.0 * RASTER_SCALE);
        let rh = (r.height * scale).max(1.6 * RASTER_SCALE);
        let dst = Rect::new(r.x * scale + ox, r.y * scale + oy, rw, rh);
        let selected = s.scene.selected(i);
        let (rgb, alpha) = if selected {
            (accent_rgb, 242)
        } else if n.color.is_some() {
            (canvas_color_rgb(n.color.as_ref(), &th.palette, card_default_rgb), 204)
        } else {
            (card_default_rgb, 192)
        };
        raster.fill_rect(dst, rgb, alpha);
        if !selected && rw >= 8.0 && rh >= 6.0 {
            raster.stroke_rect(dst, card_border_rgb, 46);
        }
    }
}

/// 返回小地图面板在窗口中的逻辑像素边界；隐藏或窗口过小时返回 `None`。
pub(super) fn bounds(s: &State, w: f32, h: f32, ui: Layout) -> Option<Rect> {
    if !s.ready || !s.minimap_visible || w < 380.0 || h < 340.0 {
        return None;
    }
    let (mw, mh) = if w < 960.0 {
        (156.0, 106.0)
    } else {
        (184.0, 124.0)
    };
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
    let pw = (map_w * RASTER_SCALE).round().max(1.0) as u32;
    let ph = (map_h * RASTER_SCALE).round().max(1.0) as u32;

    let th = s.theme();
    let accent = th.accent();
    let base_key = (s.revision, s.scene.fold_generation(), s.ink.strokes().len());

    let mut cache = s.minimap_cache.borrow_mut();
    let base_box = if cache.base_key == Some(base_key)
        && let Some(cached) = cache.base_box
    {
        cached
    } else {
        let computed = compute_base_box(s);
        cache.base_key = Some(base_key);
        cache.base_box = Some(computed);
        computed
    };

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

    let raster_key = RasterKey {
        revision: base_key.0,
        fold_gen: base_key.1,
        stroke_count: base_key.2,
        theme: *th,
        pw,
        ph,
        sel_hash: selection_hash(s),
        world_bits: [
            world_box.x.to_bits(),
            world_box.y.to_bits(),
            world_box.width.to_bits(),
            world_box.height.to_bits(),
        ],
    };

    let pixels = if cache.raster_key == Some(raster_key)
        && let Some(ref existing) = cache.pixels
    {
        existing.clone()
    } else {
        rasterize_scene(s, map, pw, ph, &mut cache.buf);
        let built = Pixels::from_rgba(pw, ph, cache.buf.clone());
        cache.raster_key = Some(raster_key);
        cache.pixels = Some(built.clone());
        built
    };
    drop(cache);

    // 仅在顶层矢量绘制当前相机视口准星框（高倍放大保持最小可读尺寸 8x6）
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
    let reticle = Shape::new()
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
            el().key("minimap-raster")
                .absolute(0.0, 0.0)
                .size(stage_w, stage_h)
                .pixels_fit(&pixels, SurfaceFit::Fill)
                .inert(),
        )
        .child(
            canvas(reticle)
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
