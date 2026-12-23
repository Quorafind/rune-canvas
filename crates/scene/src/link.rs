use std::collections::HashSet;

use animation::{Bezier, Point, Rect, Side, Spring, nearest_anchor};
use canvas_schema::{Edge, NodeKind, Side as Port};

use crate::{Action, Change, Scene, history::ListEdit, retarget, snap, transform};

pub(super) type Anchor = (usize, Side);
const MAGNET_RADIUS: f64 = 16.0;
const PRECISE_RADIUS: f64 = 5.0;

fn side(port: Port) -> Side {
    match port {
        Port::Top => Side::Top,
        Port::Right => Side::Right,
        Port::Bottom => Side::Bottom,
        Port::Left => Side::Left,
    }
}

fn port(side: Side) -> Port {
    match side {
        Side::Top => Port::Top,
        Side::Right => Port::Right,
        Side::Bottom => Port::Bottom,
        Side::Left => Port::Left,
    }
}

#[derive(Clone, Copy)]
struct Reconnect {
    index: usize,
    start: bool,
    original: Anchor,
    fixed_side: Option<Side>,
}

pub(super) struct Wire {
    fixed: Anchor,
    reconnect: Option<Reconnect>,
    pub target: Option<Anchor>,
    pointer: Point,
    show_preview: bool,
    offset: [Spring; 2],
    targets: Option<Box<snap::Targets>>,
}

impl Wire {
    pub fn new(scene: &Scene, pin: Anchor, pointer: Point, shift: bool) -> Self {
        let mut fixed = pin;
        let mut reconnect = None;
        // Shift 拖已有端点，重叠的平行边优先取最后绘制的一条。
        if shift {
            for (index, edge) in scene.canvas.edges().iter().enumerate().rev() {
                let Some(curve) = scene.edge(index) else {
                    continue;
                };
                let source = scene.indices[&edge.from_node];
                let destination = scene.indices[&edge.to_node];
                let from = (scene.owner(source), curve.from_side);
                let to = (scene.owner(destination), curve.to_side);
                if pin == from || pin == to {
                    let start = pin == from;
                    fixed = if start { to } else { from };
                    let (node, declared) = if start {
                        (destination, edge.to_side)
                    } else {
                        (source, edge.from_side)
                    };
                    reconnect = Some(Reconnect {
                        index,
                        start,
                        original: pin,
                        fixed_side: scene.visible_side(node, declared),
                    });
                    break;
                }
            }
        }
        Self {
            fixed,
            reconnect,
            target: None,
            pointer,
            show_preview: reconnect.is_some(),
            offset: [Spring::with_rate(0.0, 48.0); 2],
            targets: None,
        }
    }

    fn accepts(&self, scene: &Scene, candidate: usize) -> bool {
        // fixed 已经解析为由节点 ID 定位的可见代理。排除其所有端口，包括折叠组。
        let nodes = scene.canvas.nodes();
        !scene.hidden(candidate)
            && candidate != self.fixed.0
            && nodes
                .get(candidate)
                .is_some_and(|n| n.id != nodes[self.fixed.0].id)
    }

    fn nearest(&mut self, scene: &Scene, at: Point, radius: f64) -> Option<Anchor> {
        let nodes = scene.canvas.nodes();
        if self.targets.is_none() {
            self.targets = Some(snap::Targets::new(
                nodes
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| self.accepts(scene, *i))
                    // 端口固定在节点框上，原始框包含折叠动画中的所有端口。
                    .map(|(i, n)| (i, transform::bounds(n)))
                    .collect(),
            ));
        }
        let mut port: Option<Anchor> = None;
        let mut distance = radius;
        let area = Rect::new(at.x - radius, at.y - radius, radius * 2., radius * 2.);
        self.targets.as_ref()?.visit(area, |i| {
            let rect = scene.rect(i);
            if let Some(side) = nearest_anchor(rect, at, distance) {
                let d = rect.anchor(side).distance(at);
                if d < distance || port.is_none_or(|(previous, _)| i > previous) {
                    port = Some((i, side));
                    distance = d;
                }
            }
        });
        port
    }

    // 仅松开时检测节点本体，避免拖动穿过大卡片时预览跳到远处端口。
    fn body_target(&self, scene: &Scene, zoom: f64) -> Option<Anchor> {
        let i = scene.hit_at(self.pointer, zoom)?;
        let nodes = scene.canvas.nodes();
        if !self.accepts(scene, i)
            || (matches!(nodes[i].kind, NodeKind::Group { .. })
                && !scene.collapsed(i)
                && transform::encloses(nodes, i, self.fixed.0))
        {
            return None;
        }
        let r = scene.rect(i);
        let dx = (self.pointer.x - r.center().x) / r.width.max(1.);
        let dy = (self.pointer.y - r.center().y) / r.height.max(1.);
        let side = if dx.abs().max(dy.abs()) < 0.08 {
            Bezier::between(scene.rect(self.fixed.0), None, r, None).to_side
        } else if dx.abs() > dy.abs() {
            if dx < 0. { Side::Left } else { Side::Right }
        } else if dy < 0. {
            Side::Top
        } else {
            Side::Bottom
        };
        Some((i, side))
    }

    pub fn update(&mut self, scene: &mut Scene, at: Point, zoom: f64, moved: bool, magnetic: bool) {
        self.pointer = at;
        let radius = if magnetic {
            MAGNET_RADIUS
        } else {
            PRECISE_RADIUS
        } / zoom;
        let next = if moved {
            self.nearest(scene, at, radius)
        } else {
            None
        };
        // 尚未拉出或又回到固定端时收起草稿。其他节点即使几何重叠也仍能吸附。
        let fixed = scene.rect(self.fixed.0);
        self.show_preview = next.is_some()
            || (!moved && self.reconnect.is_some())
            || (moved && !fixed.contains(at) && nearest_anchor(fixed, at, radius).is_none());
        if magnetic {
            let correction = next.map_or(Point::ZERO, |(i, side)| scene.rect(i).anchor(side) - at);
            self.offset[0].set_target(correction.x);
            self.offset[1].set_target(correction.y);
        } else {
            self.offset[0].snap(0.);
            self.offset[1].snap(0.);
        }
        if next != self.target {
            scene.release_magnet(self.target);
            self.target = next;
            if let Some(pin) = next {
                retarget(&mut scene.magnets, pin, true);
            }
        }
    }

    pub fn tick(&mut self, dt: f64) -> bool {
        self.offset[0].tick(dt) | self.offset[1].tick(dt)
    }

    pub fn commit(self, scene: &mut Scene, zoom: f64, moved: bool) -> bool {
        scene.release_magnet(self.target);
        if !moved {
            return false;
        }
        let Some(target) = self
            .target
            .or_else(|| self.body_target(scene, zoom))
            .filter(|&(i, _)| self.accepts(scene, i))
        else {
            return false;
        };
        let id = scene.canvas.nodes()[target.0].id.clone();
        if let Some(edit) = self.reconnect {
            if target == edit.original {
                return false;
            }
            scene.commit(Change::Reconnect {
                index: edit.index,
                start: edit.start,
                id,
                side: Some(port(target.1)),
            })
        } else {
            let ids: HashSet<_> = scene.canvas.edges().iter().map(|e| e.id.as_str()).collect();
            let mut number = ids.len() + 1;
            let mut key = format!("edge-{number}");
            while ids.contains(key.as_str()) || scene.indices.contains_key(&key) {
                number += 1;
                key = format!("edge-{number}");
            }
            let mut edge = Edge::new(key, scene.canvas.nodes()[self.fixed.0].id.clone(), id);
            edge.from_side = Some(port(self.fixed.1));
            edge.to_side = Some(port(target.1));
            scene.commit(Change::Edges {
                edit: ListEdit::append(scene.canvas.edges().len(), vec![edge]),
                selected: None,
            })
        }
    }
}

impl Scene {
    fn wire(&self) -> Option<&Wire> {
        match self.action() {
            Some(Action::Wire(w)) => Some(w),
            _ => None,
        }
    }

    pub fn magnet(&self) -> Option<(usize, Side)> {
        self.wire()?.target
    }

    /// 新建连线松手前若未吸附任何目标节点且已拉出预览，返回源节点 ID 与源端口方向。
    pub fn pending_new_wire(&self) -> Option<(String, Port)> {
        let w = self.wire()?;
        if w.reconnect.is_some() || !w.show_preview || w.target.is_some() {
            return None;
        }
        let id = self.canvas.nodes().get(w.fixed.0)?.id.clone();
        Some((id, port(w.fixed.1)))
    }

    pub fn anchor_emphasis(&self, index: usize, side: Side) -> f64 {
        if self.wire().is_some_and(|w| !w.accepts(self, index)) {
            return 0.0;
        }
        self.magnets.get(&(index, side)).map_or(0.0, Spring::value)
    }

    pub(super) fn release_magnet(&mut self, pin: Option<Anchor>) {
        if let Some(pin) = pin {
            retarget(&mut self.magnets, pin, false);
            self.animating = true;
        }
    }

    pub fn preview(&self) -> Option<Bezier> {
        let w = self.wire().filter(|w| w.show_preview)?;
        let fixed = self.rect(w.fixed.0);
        let at = w.pointer + Point::new(w.offset[0].value(), w.offset[1].value());
        // 磁吸后以目标节点的真实尺寸计算自动选边，避免释放时固定端跳到另一侧。
        let (free, moving) = if let Some((index, side)) = w.target {
            let mut rect = self.rect(index);
            let shift = at - rect.anchor(side);
            rect.x += shift.x;
            rect.y += shift.y;
            (rect, Some(side))
        } else {
            (Rect::new(at.x, at.y, 0.0, 0.0), None)
        };
        let fixed_side = w.reconnect.map_or(Some(w.fixed.1), |r| r.fixed_side);
        Some(if w.reconnect.is_some_and(|r| r.start) {
            Bezier::between(free, moving, fixed, fixed_side)
        } else {
            Bezier::between(fixed, fixed_side, free, moving)
        })
    }

    fn visible_side(&self, index: usize, declared: Option<Port>) -> Option<Side> {
        if self.hidden(index) {
            None
        } else {
            declared.map(side)
        }
    }

    pub fn edge(&self, index: usize) -> Option<Bezier> {
        if self
            .wire()
            .and_then(|w| w.reconnect)
            .is_some_and(|r| r.index == index)
        {
            return None;
        }
        let edge = self.canvas.edges().get(index)?;
        let from = *self.indices.get(&edge.from_node)?;
        let to = *self.indices.get(&edge.to_node)?;
        if self.explicitly_hidden(from) || self.explicitly_hidden(to) {
            return None;
        }
        let (a, b) = (self.owner(from), self.owner(to));
        // 文件中的旧自环、显式隐藏节点和折叠后两端共用代理的边不绘制。
        if a == b || self.explicitly_hidden(a) || self.explicitly_hidden(b) {
            return None;
        }
        Some(Bezier::between(
            self.rect(a),
            self.visible_side(from, edge.from_side),
            self.rect(b),
            self.visible_side(to, edge.to_side),
        ))
    }

    /// 按绘制逆序检测，点击容差以屏幕点计，与画布缩放解耦。
    pub fn hit_edge(&self, at: Point, zoom: f64) -> Option<usize> {
        if !at.is_finite() || !zoom.is_finite() || zoom <= 0.0 {
            return None;
        }
        let tolerance = 6.0 / zoom;
        (0..self.canvas.edges().len()).rev().find(|&i| {
            self.edge(i).is_some_and(|e| {
                if let Some(route) = self.native_route(&self.canvas.edges()[i], e) {
                    return route
                        .windows(2)
                        .any(|pair| distance_to_segment(at, pair[0], pair[1]) <= tolerance);
                }
                touches([e.start, e.control1, e.control2, e.end], at, tolerance, 0)
            })
        })
    }
}

pub(super) fn distance_to_segment(p: Point, a: Point, b: Point) -> f64 {
    let axis = b - a;
    let length = axis.dot(axis);
    if length <= f64::EPSILON {
        return p.distance(a);
    }
    let t = ((p - a).dot(axis) / length).clamp(0.0, 1.0);
    p.distance(a + axis * t)
}

// 只在鼠标附近细分三次曲线，不生成中间折线。限制深度以处理极长边和重合端点。
fn touches(points: [Point; 4], at: Point, radius: f64, depth: u8) -> bool {
    if points.iter().all(|p| p.x < at.x - radius)
        || points.iter().all(|p| p.x > at.x + radius)
        || points.iter().all(|p| p.y < at.y - radius)
        || points.iter().all(|p| p.y > at.y + radius)
    {
        return false;
    }
    let [a, b, c, d] = points;
    if depth == 16
        || (distance_to_segment(b, a, d) < radius * 0.08
            && distance_to_segment(c, a, d) < radius * 0.08)
    {
        return distance_to_segment(at, a, d) <= radius;
    }
    let ab = (a + b) * 0.5;
    let bc = (b + c) * 0.5;
    let cd = (c + d) * 0.5;
    let left = (ab + bc) * 0.5;
    let right = (bc + cd) * 0.5;
    let mid = (left + right) * 0.5;
    touches([a, ab, left, mid], at, radius, depth + 1)
        || touches([mid, right, cd, d], at, radius, depth + 1)
}
