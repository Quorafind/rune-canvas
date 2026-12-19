//! CPU 与 WebGPU 共用的 Rune 场景。固定步长便于宿主直接传入 Float32Array。

use rune::{Color, El, LineCap, Path, Shape, canvas, el};

const NODE: usize = 8;
const EDGE: usize = 10;
const ACCENT: u32 = 0x22675e;
const LINE: u32 = 0xdadfdb;
const GROUP: u32 = 1;
const SELECTED: u32 = 2;
const HOVER: u32 = 4;
const SHAPE: u32 = 8;
const STRIPE: u32 = 16;
const EDITING: u32 = 32;

/// 所有宿主在提交视图之前使用同一份几何校验。颜色在 f32 中按 RGB24 精确表示。
pub fn validate_frame(zoom: f32, nodes: &[f32], edges: &[f32]) -> Result<(), String> {
    if !zoom.is_finite() || zoom <= 0. || zoom > 1024. {
        return Err("画布倍率无效".into());
    }
    if !nodes.len().is_multiple_of(NODE) || !edges.len().is_multiple_of(EDGE) {
        return Err("Rune 节点或连线数据不完整".into());
    }
    if !nodes.iter().chain(edges).all(|v| v.is_finite()) {
        return Err("Rune 绘图参数含非有限值".into());
    }
    Ok(())
}

/// 宿主提交的是屏幕点。节点按输入顺序绘制，列表前端为底层。
///
/// 节点序列为 x, y, width, height, 原色, 填充色, 标志, 填充透明度。
/// 标志位依次表示组、选中、悬停、透明形状、强调色条、正在编辑。
/// 连线为起点、两个控制点、终点的 x/y 对，随后为颜色、标志。
/// 连线标志位依次表示起点箭头、终点箭头、选中。
pub fn surface_view(zoom: f32, nodes: &[f32], edges: &[f32]) -> El {
    let mut root = el().key("rune-surface").w_full().h_full().clip_soft(0.);
    let unit = zoom.sqrt().clamp(0.55, 2.);
    let mut shape = Shape::new();
    for edge in edges.as_chunks::<EDGE>().0 {
        shape = connect(shape, edge, unit);
    }
    if !shape.is_empty() {
        root = root.child(
            canvas(shape)
                .key("wires")
                .absolute(0., 0.)
                .w_full()
                .h_full(),
        );
    }
    root.children(
        nodes
            .as_chunks::<NODE>()
            .0
            .iter()
            .filter_map(|node| card(node, zoom)),
    )
}

// 与 CSS color-mix(in srgb, color 52%, #dadfdb) 使用相同的颜色空间。
fn outline(tint: u32) -> Color {
    let mix = |shift: u32| {
        let a = (tint >> shift) & 255;
        let b = (LINE >> shift) & 255;
        ((52 * a + 48 * b + 50) / 100) << shift
    };
    Color::srgb(mix(16) | mix(8) | mix(0))
}

fn card(node: &[f32; NODE], zoom: f32) -> Option<El> {
    let &[x, y, w, h, tint, fill, flags, alpha] = node;
    let flags = flags as u32;
    let group = flags & GROUP != 0;
    let selected = flags & SELECTED != 0;
    let hovered = flags & HOVER != 0;
    let transparent = flags & SHAPE != 0;
    if w <= 0. || h <= 0. || (transparent && !selected) {
        return None;
    }
    let radius = if group {
        19.
    } else if transparent {
        3.
    } else {
        14.
    };
    let border = if selected {
        Color::srgb(ACCENT)
    } else if hovered {
        Color::srgb(0x59867f)
    } else {
        outline(tint as u32)
    };
    let mut card = el()
        .absolute(x, y)
        .size(w, h)
        .radius((radius * zoom).min(w.min(h) * 0.5))
        .border(if selected { 1.8 } else { zoom }, border);
    if transparent {
        return Some(card);
    }
    card = card.fill(Color::srgb(fill as u32).alpha(alpha.clamp(0., 1.)));
    if !group {
        let (dy, blur, rgb, opacity) = if flags & EDITING != 0 {
            (5., 21., ACCENT, 37. / 255.)
        } else if hovered {
            (6., 22., 0x213130, 37. / 255.)
        } else {
            (3., 13., 0x213130, 20. / 255.)
        };
        card = card.shadow(dy * zoom, blur * zoom, Color::srgb(rgb).alpha(opacity));
    }
    if flags & STRIPE != 0 && h > 21. * zoom {
        card = card.child(
            el().absolute(0., 21. * zoom)
                .size((3.5 * zoom).min(w), (28. * zoom).min(h - 21. * zoom))
                .radius(2. * zoom)
                .fill(Color::srgb(tint as u32)),
        );
    }
    Some(card)
}

fn connect(shape: Shape, edge: &[f32; EDGE], unit: f32) -> Shape {
    let &[x0, y0, cx0, cy0, cx1, cy1, x1, y1, rgb, bits] = edge;
    let flags = bits as u32;
    let selected = flags & 4 != 0;
    let ink = Color::srgb(if selected { ACCENT } else { rgb as u32 });
    let (p, a, b, q) = ([x0, y0], [cx0, cy0], [cx1, cy1], [x1, y1]);
    let path = Path::new().move_to(p).cubic_to(a, b, q);
    let mut result = shape.stroke_path(
        &path,
        unit * if selected { 2.8 } else { 1.85 },
        LineCap::Round,
        ink,
    );
    if flags & 1 != 0 {
        result = arrow(result, p, a, q, unit * 10., ink);
    }
    if flags & 2 != 0 {
        result = arrow(result, q, b, p, unit * 10., ink);
    }
    result
}

fn arrow(
    shape: Shape,
    tip: [f32; 2],
    control: [f32; 2],
    opposite: [f32; 2],
    size: f32,
    ink: Color,
) -> Shape {
    let [x, y] = tip;
    let [cx, cy] = if control == tip { opposite } else { control };
    let (dx, dy) = (cx - x, cy - y);
    let len = dx.hypot(dy);
    if len <= f32::EPSILON || !len.is_finite() {
        return shape;
    }
    let (sx, sy) = (size * dx / len, size * dy / len);
    let base = [x + sx, y + sy];
    shape.fill_path(
        &Path::new()
            .move_to(tip)
            .line_to([base[0] - sy * 0.49, base[1] + sx * 0.49])
            .line_to([base[0] + sy * 0.49, base[1] - sx * 0.49])
            .close(),
        ink,
    )
}
