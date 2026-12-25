//! 命中测试使用世界坐标。将指针逆旋转到节点局部空间，窄线按屏幕点扩展容差。

use std::f64::consts::TAU;

use animation::{Point, Rect};
use canvas_schema::Node;

use crate::{Scene, link::distance_to_segment, round_corners};

impl Scene {
    pub fn hit(&self, at: Point) -> Option<usize> {
        self.hit_at(at, 1.0)
    }

    pub fn hit_at(&self, at: Point, zoom: f64) -> Option<usize> {
        if !at.is_finite() || !zoom.is_finite() || zoom <= 0.0 {
            return None;
        }
        let nodes = self.canvas.nodes();
        if nodes.len() >= 24 && !matches!(self.action(), Some(crate::Action::Transform(_))) {
            self.ensure_spatial();
            let mut cache = self.spatial.borrow_mut();
            let pad = 5.0 / zoom + cache.max_extra_pad;
            let mut scratch = std::mem::take(&mut cache.scratch);
            cache.grid.query_point(at.x, at.y, pad, &mut scratch);
            let found = scratch.iter().copied().find(|&i| {
                !self.hidden(i) && contains(&nodes[i], self.rect(i), at, zoom)
            });
            cache.scratch = scratch;
            return found;
        }
        nodes
            .iter()
            .enumerate()
            .rev()
            .find_map(|(i, node)| {
                (!self.hidden(i) && contains(node, self.rect(i), at, zoom)).then_some(i)
            })
    }

    pub fn visual_bounds(&self, index: usize) -> Rect {
        let Some(node) = self.canvas.nodes().get(index) else {
            return Rect::default();
        };
        projected(node, self.rect(index))
    }
}

fn kind(node: &Node) -> Option<&str> {
    node.extra.get("excalidraw")?["type"].as_str()
}

pub(super) fn linear(node: &Node) -> bool {
    matches!(kind(node), Some("line" | "arrow"))
}

pub(crate) fn extra_hit_pad(node: &Node) -> f64 {
    if !linear(node) {
        return 0.0;
    }
    node.extra
        .get("excalidraw")
        .and_then(|raw| raw["strokeWidth"].as_f64())
        .filter(|v| v.is_finite())
        .unwrap_or(1.0)
        .clamp(0.0, 512.0)
        * 0.5
}

fn angle(node: &Node) -> f64 {
    if !matches!(
        kind(node),
        Some(
            "text"
                | "image"
                | "line"
                | "arrow"
                | "ellipse"
                | "diamond"
                | "stickynote"
                | "rectangle"
        )
    ) {
        return 0.0;
    }
    node.extra["excalidraw"]["angle"]
        .as_f64()
        .filter(|n| n.is_finite())
        .unwrap_or(0.0)
}

pub(super) fn projected(node: &Node, r: Rect) -> Rect {
    let angle = angle(node);
    if angle == 0.0 {
        return r;
    }
    let (sin, cos) = angle.sin_cos();
    let w = r.width * cos.abs() + r.height * sin.abs();
    let h = r.height * cos.abs() + r.width * sin.abs();
    let p = r.center();
    Rect::new(p.x - w * 0.5, p.y - h * 0.5, w, h)
}

fn contains(node: &Node, r: Rect, at: Point, zoom: f64) -> bool {
    let Some(raw) = node.extra.get("excalidraw") else {
        return r.contains(at);
    };
    let line = linear(node);
    let tolerance = if line {
        5.0 / zoom + raw["strokeWidth"].as_f64().unwrap_or(1.0).clamp(0.0, 512.0) * 0.5
    } else {
        0.0
    };
    let half = Point::new(r.width, r.height) * 0.5;
    let mut p = at - r.center();
    if p.x.abs().max(p.y.abs()) > half.x + half.y + tolerance {
        return false;
    }
    let angle = angle(node);
    if angle != 0.0 {
        let (sin, cos) = angle.sin_cos();
        p = Point::new(p.x * cos + p.y * sin, p.y * cos - p.x * sin);
    }
    if p.x.abs() > half.x + tolerance || p.y.abs() > half.y + tolerance {
        return false;
    }
    if line {
        return on_line(node, half, p, tolerance);
    }
    let x = p.x / half.x.max(1e-6);
    let y = p.y / half.y.max(1e-6);
    match kind(node) {
        Some("diamond") => x.abs() + y.abs() <= 1.0,
        Some("ellipse") => {
            let arc = &raw["arc"];
            let sweep = arc["sweep"].as_f64().unwrap_or(TAU);
            let start = arc["start"].as_f64().unwrap_or(0.0);
            x * x + y * y <= 1.0
                && (sweep <= 0.0
                    || sweep >= TAU - 1e-6
                    || p == Point::ZERO
                    || (y.atan2(x) - start).rem_euclid(TAU) <= sweep)
        }
        _ => true,
    }
}

fn on_line(node: &Node, half: Point, p: Point, tolerance: f64) -> bool {
    let raw = &node.extra["excalidraw"];
    let mut path: Vec<_> = raw["points"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| {
            let point = Point::new(a[0].as_f64()?, a[1].as_f64()?);
            point.is_finite().then_some(point)
        })
        .collect();
    path.dedup();
    if path.len() < 2 {
        return distance_to_segment(p, -half, half) <= tolerance;
    }
    let (mut lo, mut hi) = (path[0], path[0]);
    for q in &path {
        lo.x = lo.x.min(q.x);
        lo.y = lo.y.min(q.y);
        hi.x = hi.x.max(q.x);
        hi.y = hi.y.max(q.y);
    }
    // 水平和竖直路径位于退化轴的中心线上，方向与源折线一致。
    let scale = |x, a, b, h| {
        if b > a {
            ((x - a) / (b - a) * 2.0 - 1.0) * h
        } else {
            0.0
        }
    };
    for q in &mut path {
        q.x = scale(q.x, lo.x, hi.x, half.x);
        q.y = scale(q.y, lo.y, hi.y, half.y);
    }
    let looped = path.len() > 2 && path.first() == path.last();
    let closed = kind(node) == Some("line") && (looped || raw["polygon"] == true);
    if closed && looped {
        path.pop();
    }
    if !raw["roundness"].is_null() {
        let radius = if raw["elbowed"] == true {
            12.0
        } else {
            f64::INFINITY
        };
        path = round_corners(&path, closed, radius);
    }
    if closed {
        path.push(path[0]);
    }
    let mut inside = false;
    for pair in path.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if distance_to_segment(p, a, b) <= tolerance {
            return true;
        }
        if closed
            && (a.y > p.y) != (b.y > p.y)
            && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y)
        {
            inside = !inside;
        }
    }
    inside
}
