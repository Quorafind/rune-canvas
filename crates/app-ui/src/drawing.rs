//! 自由笔迹与 Rune 之间的适配。文档保留原始采样，显示网格只在视口内驻留。

use std::{cell::RefCell, collections::HashMap, mem};

use animation::{Camera, Point, Rect};
use canvas_schema::NodeKind;
use ink::{Brush, Ink, Sample, Stroke};
use rune::{Area, Color, Drag, El, FillRule, LineCap, Path, Phase, Shape, Tx, canvas, el};
use scene::Scene;

use crate::{
    paint::{accent, ink as default_ink},
    state::{State, Tool},
};

/// 每个视图各自维护几何缓存。颜色、透明度、相机和笔迹次序都不改变三角剖分。
#[derive(Default)]
pub struct InkCache {
    meshes: RefCell<HashMap<u64, Mesh>>,
    carried: Option<Carried>,
}

/// 按下时冻结组成员。拖动时仅移动网格，松手才平移原始采样，避免反复剖分。
struct Carried {
    focus: usize,
    origin: Point,
    indices: Vec<usize>,
}

impl Carried {
    fn capture(scene: &Scene, ink: &Ink, focus: usize) -> Option<Self> {
        if !scene.selected(focus) {
            return None;
        }
        let groups: Vec<_> = scene
            .selected_indices()
            .filter_map(|i| {
                let n = &scene.canvas.nodes()[i];
                (!scene.collapsed(i) && matches!(n.kind, NodeKind::Group { .. }))
                    .then(|| Rect::new(n.x as f64, n.y as f64, n.width as f64, n.height as f64))
            })
            .collect();
        if groups.is_empty() && !ink.has_selection() {
            return None;
        }
        let indices: Vec<_> = ink
            .strokes()
            .iter()
            .enumerate()
            .filter_map(|(i, stroke)| {
                (ink.selected(i) || groups.iter().any(|r| r.contains_rect(stroke.bounds())))
                    .then_some(i)
            })
            .collect();
        let r = scene.rect(focus);
        (!indices.is_empty()).then_some(Self {
            focus,
            origin: Point::new(r.x, r.y),
            indices,
        })
    }

    fn delta(&self, scene: &Scene) -> Point {
        let r = scene.rect(self.focus);
        Point::new(r.x, r.y) - self.origin
    }
}

pub fn node_down(s: &mut State, at: Point, zoom: f64, additive: bool, reconnect: bool) {
    // 端口、调整手柄及框选不会带动组内笔迹。
    let focus = if s.ink.strokes().is_empty() || s.scene.control_at(at, zoom) {
        None
    } else {
        s.scene.hit_at(at, zoom)
    };
    s.marquee_ink_base = s.ink.selection_snapshot();
    let preserve = additive || focus.is_some_and(|i| s.scene.selected(i));
    s.scene.down_with_mods(at, zoom, additive, reconnect);
    if !preserve || s.scene.selected_edge().is_some() {
        s.ink.clear_selection();
    }
    s.ink_cache.carried = focus.and_then(|i| Carried::capture(&s.scene, &s.ink, i));
}

pub fn finish_nodes(s: &mut State, committed: bool) -> bool {
    let Some(group) = s.ink_cache.carried.take() else {
        return false;
    };
    committed
        && s.ink
            .translate_indices(&group.indices, group.delta(&s.scene))
}

/// 节点 Alt 原地拖拽复制提交时，将随行组内/已选笔迹按同样位移一并克隆。
pub fn finish_nodes_duplicate(s: &mut State, dx: i64, dy: i64) -> bool {
    let Some(group) = s.ink_cache.carried.take() else {
        return false;
    };
    s.ink
        .duplicate_indices_by(&group.indices, Point::new(dx as f64, dy as f64))
}

pub fn carried_indices(s: &State) -> Vec<usize> {
    s.ink_cache
        .carried
        .as_ref()
        .map_or_else(Vec::new, |c| c.indices.clone())
}

struct Mesh {
    local: Area,
    matrix: [f32; 6],
    projected: Area,
    visible: bool,
}

fn xy(p: Point) -> [f32; 2] {
    [p.x as f32, p.y as f32]
}

impl Mesh {
    fn new(points: &[Point], origin: Point) -> Self {
        // 先在双精度下减去笔画原点，远离世界原点的细笔触也能保留局部精度。
        let polygon: Vec<_> = points.iter().map(|p| xy(*p - origin)).collect();
        // 整笔使用非零绕数填充，荧光笔自交时不会叠加自身的透明度。
        let local = Area::new(&Path::new().polygon(polygon), FillRule::NonZero);
        Self {
            projected: local.clone(),
            local,
            matrix: [1., 0., 0., 1., 0., 0.],
            visible: false,
        }
    }

    fn project(&mut self, at: Point, zoom: f64) -> &Area {
        self.visible = true;
        let z = zoom as f32;
        let [x, y] = xy(at);
        let matrix = [z, 0., 0., z, x, y];
        if self.matrix != matrix {
            self.projected = self.local.transformed(matrix);
            self.matrix = matrix;
        }
        &self.projected
    }
}

fn pigment(color: &str, opacity: f64) -> Color {
    let c = rune::hex(color).unwrap_or_else(default_ink);
    c.alpha(c.a * opacity.clamp(0., 1.) as f32)
}

impl InkCache {
    #[cfg(test)]
    fn paint(
        &self,
        camera: &Camera,
        viewport: Point,
        strokes: &[Stroke],
        delta: Point,
    ) -> Shape {
        self.paint_filtered(camera, viewport, strokes, delta, |_| false)
    }

    fn paint_filtered(
        &self,
        camera: &Camera,
        viewport: Point,
        strokes: &[Stroke],
        delta: Point,
        is_hidden: impl Fn(usize) -> bool,
    ) -> Shape {
        let mut meshes = self.meshes.borrow_mut();
        let mut shape = Shape::with_capacity(meshes.len());
        let start = camera.screen_to_world(Point::ZERO);
        let span = viewport / camera.zoom();
        let view = Rect::new(start.x, start.y, span.x, span.y);
        for (i, stroke) in strokes.iter().enumerate() {
            if is_hidden(i) {
                continue;
            }
            let bounds = stroke.bounds();
            let origin = Point::new(bounds.x, bounds.y);
            let carried = delta != Point::ZERO
                && self
                    .carried
                    .as_ref()
                    .is_some_and(|m| m.indices.binary_search(&i).is_ok());
            let at = if carried { origin + delta } else { origin };
            let visible_bounds = Rect {
                x: at.x,
                y: at.y,
                ..bounds
            };
            if !visible_bounds.intersects(view) || stroke.opacity <= 0. {
                continue;
            }
            let mesh = meshes
                .entry(stroke.geometry_revision())
                .or_insert_with(|| Mesh::new(stroke.outline(), origin));
            let screen = mesh.project(camera.world_to_screen(at), camera.zoom());
            shape = shape.fill_area(screen, pigment(&stroke.color, stroke.opacity));
        }
        // 撤销、局部擦除和追加采样会替换几何版本，过期网格在本帧末尾回收。
        meshes.retain(|_, mesh| mem::take(&mut mesh.visible));
        shape
    }
}

fn brush(tool: Tool) -> Option<Brush> {
    match tool {
        Tool::Pen => Some(Brush::Pen),
        Tool::Pencil => Some(Brush::Pencil),
        Tool::Highlighter => Some(Brush::Highlighter),
        _ => None,
    }
}

fn sample(world: Point, d: &Drag) -> Sample {
    // 鼠标无压力数据时让笔迹模型按速度估算，以免人为赋值覆盖手写笔的真实压感。
    let pressure = d.metrics().and_then(|m| m.pressure).map(f64::from);
    Sample::new(world, pressure, d.time())
}

fn eraser_radius(width: f64, zoom: f64) -> f64 {
    (width * 0.5).max(4. / zoom)
}

/// 选框与手柄的边距保持屏幕尺寸，避免单击形成的小圆点被缩放手柄盖住。
fn selection_frame(camera: &Camera, bounds: Rect) -> Rect {
    let center = camera.world_to_screen(bounds.center());
    let w = (bounds.width * camera.zoom() + 10.).max(22.);
    let h = (bounds.height * camera.zoom() + 10.).max(22.);
    Rect::new(center.x - w * 0.5, center.y - h * 0.5, w, h)
}

fn draw_selection(mut shape: Shape, frame: Rect) -> Shape {
    let (left, top) = (frame.x as f32, frame.y as f32);
    let (right, bottom) = (left + frame.width as f32, top + frame.height as f32);
    let corners = [[left, top], [right, top], [right, bottom], [left, bottom]];
    shape = shape.stroke_with(corners, true, 1.25, LineCap::Round, accent());
    shape
        .rounded_rect([right - 5., bottom - 5., 10., 10.], 3., accent())
        .rounded_rect([right - 3., bottom - 3., 6., 6.], 1., Color::WHITE)
}

fn cursor(s: &State) -> Option<El> {
    let p = s.input.pointer?;
    let tool = s.input.tool;
    let erase = tool == Tool::Eraser;
    if s.input.space
        || s.input.pan.is_some()
        || (!erase && (s.ink.dragging() || brush(tool).is_none()))
    {
        return None;
    }
    let z = s.camera.zoom();
    let diameter = if erase {
        2. * eraser_radius(s.stroke_width, z) * z
    } else {
        (s.stroke_width * z).max(3.)
    } as f32;
    let color = if erase {
        Color::WHITE.alpha(0.4)
    } else {
        pigment(&s.stroke_color, s.stroke_opacity)
    };
    Some(
        el().key("brush-tip")
            .absolute(p.x as f32 - diameter * 0.5, p.y as f32 - diameter * 0.5)
            .size(diameter, diameter)
            .radius(diameter * 0.5)
            .fill(color)
            .border(
                1.,
                if erase {
                    accent()
                } else {
                    default_ink().alpha(0.5)
                },
            ),
    )
}

fn carried_delta(s: &State) -> Point {
    s.ink_cache
        .carried
        .as_ref()
        .filter(|_| s.scene.dragging())
        .map_or(Point::ZERO, |m| m.delta(&s.scene))
}

/// 笔迹选框与浮动工具栏共用同一投影，包含节点拖动过程中尚未写回原始采样的位移。
pub fn selection_screen(s: &State) -> Option<Rect> {
    if !s.ink.has_selection() {
        return None;
    }
    let delta = carried_delta(s);
    // 选区两端的笔迹可能都在屏幕外，不能因它们的联合包围框穿过视口就显示空选框。
    let origin = s.camera.screen_to_world(Point::ZERO) - delta;
    let span = s.viewport / s.camera.zoom();
    let visible = Rect::new(origin.x, origin.y, span.x, span.y);
    if !s
        .ink
        .selected_indices()
        .any(|i| s.ink.strokes()[i].bounds().intersects(visible))
    {
        return None;
    }
    let mut bounds = s.ink.selection_bounds()?;
    bounds.x += delta.x;
    bounds.y += delta.y;
    Some(selection_frame(&s.camera, bounds))
}

/// 不挂任何输入处理器，指针由视口统一捕获，跨越子节点时不会中断笔迹。
pub fn layer(s: &State) -> El {
    let delta = carried_delta(s);
    let mut shape = s.ink_cache.paint_filtered(
        &s.camera,
        s.viewport,
        s.ink.strokes(),
        delta,
        |i| s.stroke_hidden(i),
    );
    if s.input.tool == Tool::Select
        && let Some(frame) = selection_screen(s)
    {
        shape = draw_selection(shape, frame);
    }
    let overlay = canvas(shape)
        .absolute(0., 0.)
        .key("ink")
        .w_full()
        .h_full()
        .inert();
    match cursor(s) {
        Some(cursor) => overlay.child(cursor),
        None => overlay,
    }
}

fn select(s: &mut State, at: Point, additive: bool, cmd: bool, alt: bool) -> bool {
    let p = s.camera.world_to_screen(at);
    let z = s.camera.zoom();
    // 允许按住 Shift 命中缩放手柄进行等比缩放，仅在 Ctrl/Alt 修饰时避让。
    if !cmd && !alt && let Some(bounds) = s.ink.selection_bounds() {
        let r = selection_frame(&s.camera, bounds);
        if p.distance(Point::new(r.x + r.width, r.y + r.height)) <= 9. {
            s.scene.clear_selection();
            s.ink.begin_transform(at, true);
            return true;
        }
    }
    if !s.scene.control_at(at, z)
        && let Some(i) = s.ink.hit(at, 4. / z)
        && !s.stroke_hidden(i)
    {
        if additive && !alt {
            if s.ink.selected(i) {
                // 延迟反选：松手未移动才反选，按下拖动可直接带 Shift/Ctrl 平移或进入子画布。
                s.ink.begin_transform_with_toggle(at, false, Some(i));
            } else {
                s.ink.select(i, true);
                s.ink.begin_transform(at, false);
            }
        } else {
            s.scene.clear_selection();
            if !s.ink.selected(i) {
                s.ink.select(i, false);
            }
            s.ink.begin_transform(at, false);
        }
        return true;
    }
    false
}

/// 返回本次按下是否由笔迹层处理。未命中留给节点、连线和框选手势。
pub fn down(s: &mut State, world: Point, d: &Drag, _tx: &Tx) -> bool {
    let mods = d.press_mods();
    let shift = mods.shift;
    let cmd = mods.cmd;
    let additive = shift || cmd;
    let alt = mods.alt;
    let tool = s.input.tool;
    if tool == Tool::Eraser || d.metrics().is_some_and(|m| m.eraser) {
        s.scene.clear_selection();
        let radius = eraser_radius(s.stroke_width, s.camera.zoom());
        if shift {
            s.ink.begin_erase(world, radius);
        } else {
            s.ink.begin_cut(world, radius);
        }
    } else if let Some(b) = brush(tool) {
        s.scene.clear_selection();
        s.ink.begin(
            b,
            &s.stroke_color,
            s.stroke_width,
            s.stroke_opacity,
            sample(world, d),
        );
    } else if tool != Tool::Select || !select(s, world, additive, cmd, alt) {
        return false;
    }
    s.input.last_click = None;
    true
}

/// 移动期间只更新临时几何，松开统一写入一条撤销记录。取消恢复手势前的版本。
pub fn drag(s: &mut State, world: Point, d: &Drag, tx: &Tx) -> bool {
    if d.cancelled() {
        s.drag_duplicate = false;
        s.ink.cancel();
        return false;
    }
    let mods = tx.mods();
    let moved = d.dx.hypot(d.dy) >= 3.;
    s.ink.set_erase_whole(mods.shift);
    let constrain = if s.ink.resizing_strokes() {
        mods.shift
    } else {
        mods.shift && !mods.cmd
    };
    let is_dup = moved && s.ink.moving_strokes() && mods.alt && !mods.cmd;
    s.drag_duplicate = is_dup;
    s.ink.push_with_mods(sample(world, d), constrain);
    if d.phase == Phase::Up {
        s.drag_duplicate = false;
        if is_dup {
            let delta = s.ink.moving_delta();
            let indices: Vec<usize> = s.ink.selected_indices().collect();
            s.ink.cancel();
            return delta != Point::ZERO && s.ink.duplicate_indices_by(&indices, delta);
        }
        return s.ink.finish_with_moved(moved);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grouped_ink_moves_once_with_snap_and_undo_keeps_the_explicit_selection() {
        use crate::state::{Action, DEMO};
        let mut s = State::open(DEMO.into());
        s.ready = true;
        s.scene = Scene::new(
            canvas_schema::Canvas::from_json(
                r#"{"nodes":[
            {"id":"a","type":"group","x":0,"y":0,"width":180,"height":180},
            {"id":"b","type":"group","x":40,"y":40,"width":100,"height":100}
        ]}"#,
            )
            .unwrap(),
        );
        let dot = |id: &str, x: f64| {
            Stroke::new(
                id,
                Brush::Pen,
                "#267f76",
                4.,
                1.,
                vec![Sample::new(Point::new(x, 70.), None, 0.)],
            )
        };
        s.ink = Ink::new(vec![
            dot("inside", 64.),
            dot("explicit", 206.),
            dot("outside", 251.),
        ]);
        s.scene.select_all();
        s.ink.select(1, false);
        let start = Point::new(20., 20.);
        let to = start + Point::new(39., 21.);
        node_down(&mut s, start, 1., false, false);
        s.scene.move_to(to, 1.);
        s.scene.cancel();
        assert!(!finish_nodes(&mut s, false));
        assert_eq!(s.ink.strokes()[0].samples[0].x, 64.);
        assert!(!s.ink.can_undo());
        node_down(&mut s, start, 1., false, false);
        let moved = s.scene.up(to, 1.);
        let carried = finish_nodes(&mut s, moved);
        assert!(moved && carried);
        s.commit(moved, carried);
        assert_eq!(s.ink.strokes()[0].samples[0].point(), Point::new(104., 90.));
        assert_eq!(s.ink.strokes()[1].samples[0].x, 246.);
        assert_eq!(s.ink.strokes()[2].samples[0].x, 251.);
        s.act(Action::Undo, &mut Tx::default());
        assert_eq!(s.ink.strokes()[0].samples[0].x, 64.);
        assert_eq!(s.scene.canvas.nodes()[1].x, 40);
        assert_eq!(s.ink.selected_indices().collect::<Vec<_>>(), [1]);
        s.act(Action::Redo, &mut Tx::default());
        assert_eq!(s.scene.canvas.nodes()[1].x, 80);
        assert_eq!(s.ink.strokes()[0].samples[0].x, 104.);
    }

    #[test]
    fn rune_delivers_pressure_for_pen_and_leaves_mouse_unspecified() {
        use rune::{Env, PointerKind, PointerMetrics, Runtime};
        let mut rt = Runtime::new(
            Vec::<Sample>::new(),
            |_, _| {
                el().size(120., 80.)
                    .on_drag(|samples: &mut Vec<Sample>, d, _| {
                        samples.push(sample(Point::new(d.x.into(), d.y.into()), d));
                    })
            },
            (120., 80.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let soft = Some(PointerMetrics::new().with_pressure(0.25));
        let firm = Some(PointerMetrics::new().with_pressure(0.75));
        rt.pointer_down_with(10., 12., PointerKind::Pen, 7, soft);
        rt.pointer_move_with(40., 12., PointerKind::Pen, 7, firm);
        rt.pointer_up_with(40., 12., PointerKind::Pen, 7, firm);
        rt.frame(1. / 60.);
        assert_eq!(rt.state[0].pressure, Some(0.25));
        assert_eq!(rt.state[1].pressure, Some(0.75));
        rt.pointer_down(70., 12.);
        rt.pointer_up(70., 12.);
        rt.frame(1. / 60.);
        assert_eq!(rt.state.last().unwrap().pressure, None);
    }

    #[test]
    fn far_from_origin_projection_keeps_fractional_width() {
        let origin = Point::new(1e10, -1e10);
        let points = [
            origin,
            origin + Point::new(1., 0.),
            origin + Point::new(1., 0.25),
            origin + Point::new(0., 0.25),
        ];
        let mut mesh = Mesh::new(&points, origin);
        let first = mesh.project(Point::new(3., 8.), 16.);
        assert!(first.contains([6., 10.]));
        assert!(!first.contains([6., 13.]));
        let next = mesh.project(Point::new(20., 4.), 32.);
        assert!(next.contains([40., 9.]));
        assert!(!next.contains([6., 10.]));
    }

    #[test]
    fn offscreen_mesh_is_discarded_without_deleting_source() {
        let cache = InkCache::default();
        let viewport = Point::new(400., 200.);
        let samples = vec![Sample::new(Point::new(25., 40.), Some(0.5), 0.)];
        let strokes = [Stroke::new("dot", Brush::Pen, "#267f76", 4., 1., samples)];
        assert!(
            !cache
                .paint(&Camera::default(), viewport, &strokes, Point::ZERO)
                .is_empty()
        );
        assert_eq!(cache.meshes.borrow().len(), 1);
        assert!(
            cache
                .paint(&Camera::new(viewport, 1.), viewport, &strokes, Point::ZERO)
                .is_empty()
        );
        assert!(cache.meshes.borrow().is_empty());
        assert!(
            !cache
                .paint(&Camera::default(), viewport, &strokes, Point::ZERO)
                .is_empty()
        );
    }

    #[test]
    fn small_strokes_are_selectable_at_any_zoom() {
        for z in [0.02, 1., 64.] {
            let camera = Camera::new(Point::new(10., -20.), z);
            let dot = Rect::new(40., 30., 1., 1.);
            let frame = selection_frame(&camera, dot);
            let handle = Point::new(frame.x + frame.width, frame.y + frame.height);
            assert!(camera.world_to_screen(dot.center()).distance(handle) > 9.);
            assert!(eraser_radius(1., z) * z >= 4.);
        }
    }
}
