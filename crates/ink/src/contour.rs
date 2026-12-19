use std::f64::consts::{PI, TAU};
use std::sync::atomic::{AtomicU64, Ordering};

use animation::{Point, Rect};

use crate::{Brush, Stroke};

static SERIAL: AtomicU64 = AtomicU64::new(1);

#[derive(Debug)]
pub(super) struct Geometry {
    pub outline: Vec<Point>,
    pub bounds: Rect,
    pub revision: u64,
}

#[derive(Clone, Copy)]
pub(super) struct Knot {
    pub point: Point,
    radius: f64,
    // 原始采样的分数下标，用于把曲线上的擦除切口映射回可编辑的原始笔迹。
    pub source: f64,
}

fn cross(a: Point, b: Point) -> f64 {
    a.x * b.y - a.y * b.x
}

fn normal(v: Point) -> Point {
    Point::new(-v.y, v.x)
}

fn direction(a: Knot, b: Knot) -> Point {
    (b.point - a.point).normalized()
}

fn smooth(t: f64) -> f64 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

/// 用采样间隔估计速度。以秒为时间常数平滑笔压，不依赖窗口的刷新率。
fn knots(stroke: &Stroke) -> Vec<Knot> {
    let mut nodes: Vec<Knot> = Vec::with_capacity(stroke.samples.len());
    let mut pressure = 0.65;
    let mut last_time = 0.;
    for (i, sample) in stroke.samples.iter().enumerate() {
        let p = sample.point();
        let distance = nodes.last().map_or(0., |last| last.point.distance(p));
        let dt = if sample.time > last_time && !nodes.is_empty() {
            (sample.time - last_time).clamp(0.0005, 0.1)
        } else {
            1. / 120.
        };
        let speed = distance / dt;
        let input = sample
            .pressure
            .unwrap_or_else(|| 0.08 + 0.76 / (1. + speed / 620.));
        if nodes.is_empty() {
            pressure = input;
        } else {
            let response = if sample.pressure.is_some() {
                0.007
            } else {
                0.018
            };
            // 高速划线即使只经历数毫秒也可能跨越多个笔宽，避免起笔压力拖到半条线以后。
            let travel = distance / (3. * stroke.width).max(1.);
            pressure += (input - pressure) * -(-dt / response - travel).exp_m1();
        }
        let weight = match stroke.brush {
            Brush::Pen => 0.16 + 0.94 * pressure.powf(0.78),
            Brush::Pencil => 0.40 + 0.60 * pressure.sqrt(),
            Brush::Highlighter => 1.,
        };
        let radius = stroke.width * 0.5 * weight;
        // 停笔时的重复上报只更新压力。不能给零长线段求法向。
        if let Some(last) = nodes.last_mut()
            && distance < 1e-5
        {
            last.radius = last.radius.max(radius);
        } else {
            nodes.push(Knot {
                point: p,
                radius,
                source: i as f64,
            });
        }
        last_time = sample.time;
    }
    stabilize(&mut nodes, stroke);
    nodes
}

/// 局部、对称地抑制手抖，不让笔尖滞后于光标。大弯和急转折处保留手写细节。
fn stabilize(nodes: &mut [Knot], stroke: &Stroke) {
    if nodes.len() < 3 {
        return;
    }
    let amount = match stroke.brush {
        Brush::Pen => 0.50,
        Brush::Pencil => 0.18,
        Brush::Highlighter => 0.38,
    };
    let threshold = (stroke.width * 0.45).clamp(0.25, 2.5);
    let mut previous = nodes[0].point;
    for i in 1..nodes.len() - 1 {
        let p = nodes[i].point;
        let next = nodes[i + 1].point;
        let (left, right) = (p.distance(previous), p.distance(next));
        let midpoint = previous + (next - previous) * (left / (left + right));
        let drift = midpoint - p;
        let suppression = 1. - smooth(drift.length() / (threshold * 2.));
        nodes[i].point += drift * (amount * suppression);
        previous = p;
    }
}

/// 非等距中央切线。对急转弯缩短手柄，以免在尖角、短笔画及回折处产生回环。
fn tangent(nodes: &[Knot], i: usize, chord: Point, start: bool) -> Point {
    if i == 0 || i + 1 == nodes.len() {
        return chord;
    }
    let a = nodes[i].point - nodes[i - 1].point;
    let b = nodes[i + 1].point - nodes[i].point;
    let (u, v) = (a.normalized(), b.normalized());
    let adjacent = if start { a } else { b };
    let damp = smooth((u.dot(v) + 0.85) / 1.35);
    (u + v).normalized() * (damp * chord.length().min(adjacent.length() * 1.5))
}

pub(super) fn spine(stroke: &Stroke) -> Vec<Knot> {
    let nodes = knots(stroke);
    if nodes.len() < 2 {
        return nodes;
    }
    let mut spine = Vec::with_capacity(nodes.len() * 2);
    spine.push(nodes[0]);
    for i in 0..nodes.len() - 1 {
        let (a, b) = (nodes[i], nodes[i + 1]);
        let chord = b.point - a.point;
        let first = tangent(&nodes, i, chord, true);
        let last = tangent(&nodes, i + 1, chord, false);
        // 以控制点对直线的偏离量分配样本，长直线无需按像素细分。
        let bend = (first - chord).length().max((last - chord).length());
        let split = (bend / (stroke.width * 0.035).clamp(0.04, 0.5))
            .sqrt()
            .ceil() as usize;
        let split = split.clamp(1, 24);
        for j in 1..=split {
            let t = j as f64 / split as f64;
            let u = 1. - t;
            let point = a.point + chord * smooth(t) + (first * u - last * t) * (u * t);
            if spine.last().is_some_and(|k| k.point.distance(point) > 1e-6) {
                spine.push(Knot {
                    point,
                    radius: a.radius + (b.radius - a.radius) * smooth(t),
                    source: a.source + (b.source - a.source) * t,
                });
            }
        }
    }
    if stroke.brush != Brush::Highlighter && spine.len() > 1 {
        taper(&mut spine, stroke);
    }
    simplify(&mut spine, (stroke.width * 0.007).clamp(0.002, 0.075));
    spine
}

/// 仅减少绘制顶点，不改原始采样。区间按倍数扩张，逐点限制位置和笔压误差；
/// 笔压跳变或折返时停止扩张，长直线的总检查次数与采样数成线性关系。
fn simplify(knots: &mut Vec<Knot>, tolerance: f64) {
    let Some(last) = knots.len().checked_sub(1) else {
        return;
    };
    let mut from = 0;
    let mut write = 1;
    while from < last {
        let mut stride = 1;
        while from + stride < last && stride < 64 {
            let to = (from + 2 * stride).min(last);
            let (a, b) = (knots[from], knots[to]);
            let chord = b.point - a.point;
            let distance = chord.length();
            if distance < 1e-6 {
                break;
            }
            let unit = chord / distance;
            let mut previous = 0.;
            let valid = knots[from + 1..to].iter().all(|v| {
                let delta = v.point - a.point;
                let t = delta.dot(unit) / distance;
                let fits = t >= previous
                    && t <= 1.
                    && cross(delta, unit).abs() <= tolerance
                    && (v.radius - a.radius - (b.radius - a.radius) * t).abs() <= tolerance;
                previous = t;
                fits
            });
            if !valid {
                break;
            }
            stride = to - from;
        }
        from += stride;
        knots[write] = knots[from];
        write += 1;
    }
    knots.truncate(write);
}

fn taper(spine: &mut Vec<Knot>, stroke: &Stroke) {
    let length: f64 = spine
        .windows(2)
        .map(|s| s[1].point.distance(s[0].point))
        .sum();
    let ramp = (stroke.width * 1.8).min(length * 0.28);
    let strength = if stroke.brush == Brush::Pen {
        0.56
    } else {
        0.22
    };
    let mut distance = 0.;
    let mut previous = spine[0].point;
    let mut out = Vec::with_capacity(spine.len() + 6);
    let stops = [0.45 * ramp, ramp, length - ramp, length - 0.45 * ramp];
    let mut next = 0;
    for (i, &node) in spine.iter().enumerate() {
        let step = node.point.distance(previous);
        let end = distance + step;
        let gain = |d: f64| {
            1. - strength * ((1. - smooth(d / ramp)) * 0.56 + (1. - smooth((length - d) / ramp)))
        };
        while next < stops.len() && stops[next] < end {
            let d = stops[next];
            if i > 0 && d - distance > 1e-5 && end - d > 1e-5 {
                let t = (d - distance) / step;
                out.push(Knot {
                    point: previous + (node.point - previous) * t,
                    radius: (spine[i - 1].radius * (1. - t) + node.radius * t) * gain(d),
                    source: spine[i - 1].source + (node.source - spine[i - 1].source) * t,
                });
            }
            next += 1;
        }
        out.push(Knot {
            radius: node.radius * gain(end),
            ..node
        });
        previous = node.point;
        distance = end;
    }
    *spine = out;
}

fn arc(out: &mut Vec<Point>, node: Knot, from: Point, angle: f64) {
    let mut steps = (angle.abs() * node.radius.sqrt() * 1.8)
        .ceil()
        .clamp(3., 64.) as usize;
    if angle.abs() == PI {
        steps = steps.next_multiple_of(2);
    }
    // 开区间，端点由相邻的切边提供。
    for i in 1..steps {
        let (sin, cos) = (angle * i as f64 / steps as f64).sin_cos();
        out.push(node.point + (from * cos + normal(from) * sin) * node.radius);
    }
}

/// 沿一侧生成边界，末端绕半圆接反向边。向内使用受限斜接，向外的大拐角走圆弧。
fn side(out: &mut Vec<Point>, spine: &[Knot]) {
    let mut unit = direction(spine[0], spine[1]);
    out.push(spine[0].point + normal(unit) * spine[0].radius);
    for window in spine.windows(3) {
        let node = window[1];
        let next = direction(node, window[2]);
        let dot = unit.dot(next).clamp(-1., 1.);
        let turn = cross(unit, next);
        if dot < -0.975 || (dot < 0.72 && turn < 0.) {
            out.push(node.point + normal(unit) * node.radius);
            arc(
                out,
                node,
                normal(unit),
                if dot < -0.975 { -PI } else { turn.atan2(dot) },
            );
            out.push(node.point + normal(next) * node.radius);
        } else {
            let miter = (normal(unit) + normal(next)) / (1. + dot);
            out.push(node.point + miter * (node.radius / (miter.length() / 1.35).max(1.)));
        }
        unit = next;
    }
    let end = spine[spine.len() - 1];
    out.push(end.point + normal(unit) * end.radius);
    arc(out, end, normal(unit), -PI);
}

pub(super) fn bounds(points: &[Point]) -> Rect {
    let Some(&first) = points.first() else {
        return Rect::default();
    };
    let (mut low, mut high) = (first, first);
    for p in &points[1..] {
        low.x = low.x.min(p.x);
        low.y = low.y.min(p.y);
        high.x = high.x.max(p.x);
        high.y = high.y.max(p.y);
    }
    Rect::new(low.x, low.y, high.x - low.x, high.y - low.y)
}

impl Geometry {
    pub fn build(stroke: &Stroke) -> Self {
        let mut nodes = spine(stroke);
        let mut outline = Vec::new();
        match nodes.as_slice() {
            [] => {}
            [node] => {
                let n = ((node.radius.sqrt() * 3.).ceil() as usize).clamp(5, 20) * 4;
                for i in 0..n {
                    let (s, c) = (-TAU * i as f64 / n as f64).sin_cos();
                    outline.push(node.point + Point::new(c, s) * node.radius);
                }
            }
            _ => {
                outline.reserve(nodes.len() * 2 + 20);
                side(&mut outline, &nodes);
                nodes.reverse();
                side(&mut outline, &nodes);
            }
        }
        Self {
            bounds: bounds(&outline),
            outline,
            revision: SERIAL.fetch_add(1, Ordering::Relaxed),
        }
    }

    /// 碰撞覆盖两次输入之间的胶囊区域，即使快速划过细笔画也不会漏擦。
    pub fn touches(&self, start: Point, end: Point, radius: f64) -> bool {
        let radius = radius.max(0.);
        let area = Rect::new(
            start.x.min(end.x) - radius,
            start.y.min(end.y) - radius,
            (start.x - end.x).abs() + 2. * radius,
            (start.y - end.y).abs() + 2. * radius,
        );
        if !self.bounds.intersects(area) {
            return false;
        }
        let Some(&last) = self.outline.last() else {
            return false;
        };
        let mut from = last;
        let mut winding = 0i32;
        for &to in &self.outline {
            if from.x.min(to.x) <= area.x + area.width
                && from.x.max(to.x) >= area.x
                && from.y.min(to.y) <= area.y + area.height
                && from.y.max(to.y) >= area.y
                && capsule_intersection(from, to, start, end, radius).is_some()
            {
                return true;
            }
            if from.y <= start.y && to.y > start.y && cross(to - from, start - from) > 0. {
                winding += 1;
            } else if from.y > start.y && to.y <= start.y && cross(to - from, start - from) < 0. {
                winding -= 1;
            }
            from = to;
        }
        winding != 0
    }
}

/// 求线段 p→q 位于胶囊内的参数区间。胶囊是两个端点圆与中间矩形的凸并集。
pub(super) fn capsule_intersection(
    p: Point,
    q: Point,
    a: Point,
    b: Point,
    r: f64,
) -> Option<(f64, f64)> {
    let d = q - p;
    let len = d.length();
    let u = d.normalized();
    let axis = (b - a).normalized();
    let mut lo = 1_f64;
    let mut hi = 0_f64;
    let mut interval = |start: f64, end: f64| {
        if end >= 0. && start <= 1. && end >= start {
            lo = lo.min(start.max(0.));
            hi = hi.max(end.min(1.));
        }
    };
    for center in [a, b] {
        let v = center - p;
        if len < 1e-12 {
            if v.length() <= r {
                return Some((0., 1.));
            }
            continue;
        }
        let h = cross(u, v);
        if h.abs() > r {
            continue;
        }
        let span = (r * r - h * h).max(0.).sqrt();
        let proj = u.dot(v);
        interval((proj - span) / len, (proj + span) / len);
    }
    if axis != Point::ZERO {
        let mut enter = 0_f64;
        let mut exit = 1_f64;
        for (along, min, max) in [(axis, 0., (b - a).length()), (normal(axis), -r, r)] {
            let offset = (p - a).dot(along);
            let speed = d.dot(along);
            if speed.abs() < 1e-12 {
                if offset < min || offset > max {
                    exit = -1.;
                    break;
                }
            } else {
                let (t0, t1) = ((min - offset) / speed, (max - offset) / speed);
                enter = enter.max(t0.min(t1));
                exit = exit.min(t0.max(t1));
            }
        }
        interval(enter, exit);
    }
    (lo <= hi).then_some((lo, hi))
}
