//! Excalidraw 源折线在锚点改变后的投影。绘制与点击测试共享同一条路径。

use animation::{Bezier, Point};
use canvas_schema::Edge;

use crate::Scene;

impl Scene {
    pub fn native_route(&self, edge: &Edge, curve: Bezier) -> Option<Vec<Point>> {
        let raw = edge.extra.get("excalidraw")?;
        if !matches!(raw["type"].as_str(), Some("line" | "arrow"))
            || edge.from_node == edge.to_node
            || curve.start == curve.end
        {
            return None;
        }
        let source = raw["points"].as_array()?;
        if source.len() < 2 {
            return None;
        }
        if source.len() == 2 {
            return Some(vec![curve.start, curve.end]);
        }
        let mut points = Vec::with_capacity(source.len());
        for item in source {
            let p = Point::new(item[0].as_f64()?, item[1].as_f64()?);
            if !p.is_finite() {
                return None;
            }
            points.push(p);
        }
        let origin = points[0];
        let last = points.len() - 1;
        let span = points[last] - origin;
        let moved = curve.end - curve.start;
        let mut reach = Point::ZERO;
        for p in &mut points {
            *p -= origin;
            reach.x = reach.x.max(p.x.abs());
            reach.y = reach.y.max(p.y.abs());
        }
        for (i, p) in points.iter_mut().enumerate() {
            // 某一轴的首尾近乎重合时，沿路径分摊端点位移，保留该轴上的折返。
            let map = |v: f64, old: f64, new: f64, max_offset: f64| {
                if old.abs() < (max_offset * 0.1).max(1e-6) {
                    v + (new - old) * (i as f64 / last as f64)
                } else {
                    v / old * new
                }
            };
            *p = curve.start
                + Point::new(
                    map(p.x, span.x, moved.x, reach.x),
                    map(p.y, span.y, moved.y, reach.y),
                );
            if !p.is_finite() {
                return None;
            }
        }
        points[0] = curve.start;
        points[last] = curve.end;
        points.dedup();
        if !raw["roundness"].is_null() {
            let radius = if raw["elbowed"] == true {
                12.0
            } else {
                f64::INFINITY
            };
            points = round_corners(&points, false, radius);
        }
        Some(points)
    }
}

/// 相邻段各最多裁去一半，短边与重复点也不会造成反向圆角。
pub fn round_corners(points: &[Point], closed: bool, radius: f64) -> Vec<Point> {
    let mut out = Vec::with_capacity(points.len());
    let n = points.len();
    for (i, &b) in points.iter().enumerate() {
        if !closed && (i == 0 || i + 1 == n) {
            out.push(b);
            continue;
        }
        let prev = points[(i + n - 1) % n] - b;
        let next = points[(i + 1) % n] - b;
        let distance = radius.min(prev.length() * 0.5).min(next.length() * 0.5);
        if distance < 0.1 {
            out.push(b);
            continue;
        }
        let a = prev.normalized() * distance;
        let c = next.normalized() * distance;
        let steps = (distance.sqrt().ceil() as usize).clamp(8, 24);
        for j in 0..=steps {
            let t = j as f64 / steps as f64;
            out.push(b + a * ((1. - t) * (1. - t)) + c * (t * t));
        }
    }
    out.dedup();
    out
}
