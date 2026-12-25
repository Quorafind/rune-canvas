//! Excalidraw 源折线与 Rune 自定义连线形状（直线、正交折线、波浪线）在锚点改变后的投影。
//! 绘制与点击测试共享同一条路径。

use animation::{Bezier, Point, Side};
use canvas_schema::Edge;

use crate::Scene;

pub const EDGE_STYLE_KEY: &str = canvas_schema::ext::RUNE_STYLE;
pub const CSM_LINE_TYPE_KEY: &str = canvas_schema::ext::CSM_LINE_TYPE;
pub const CSM_LINE_STYLE_KEY: &str = canvas_schema::ext::CSM_LINE_STYLE;
pub const CSM_LINE_THICKNESS_KEY: &str = canvas_schema::ext::CSM_LINE_THICKNESS;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum EdgeShape {
    #[default]
    Curve,
    Straight,
    Elbow,
    Wavy,
}

impl EdgeShape {
    pub fn from_code(code: &str) -> Option<Self> {
        match code {
            "curve" => Some(Self::Curve),
            "straight" | "cs-line-straight" => Some(Self::Straight),
            "elbow" | "cs-line-elbow" => Some(Self::Elbow),
            "wavy" | "cs-line-wavy" => Some(Self::Wavy),
            _ => None,
        }
    }

    pub const fn code(self) -> &'static str {
        match self {
            Self::Curve => "curve",
            Self::Straight => "straight",
            Self::Elbow => "elbow",
            Self::Wavy => "wavy",
        }
    }

    pub const fn csm_class(self) -> Option<&'static str> {
        match self {
            Self::Curve => None,
            Self::Straight => Some("cs-line-straight"),
            Self::Elbow => Some("cs-line-elbow"),
            Self::Wavy => Some("cs-line-wavy"),
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Curve => "曲线",
            Self::Straight => "直线",
            Self::Elbow => "折线",
            Self::Wavy => "波浪线",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum EdgeDash {
    #[default]
    Solid,
    Dashed,
    DashedRound,
    Dotted,
    DottedLine,
}

impl EdgeDash {
    pub fn from_code(code: &str) -> Option<Self> {
        match code {
            "solid" => Some(Self::Solid),
            "dashed" | "cs-line-dashed" => Some(Self::Dashed),
            "dashed-round" | "cs-line-dashed-round" => Some(Self::DashedRound),
            "dotted" | "cs-line-dotted" => Some(Self::Dotted),
            "dotted-line" | "cs-line-dotted-line" => Some(Self::DottedLine),
            _ => None,
        }
    }

    pub const fn code(self) -> &'static str {
        match self {
            Self::Solid => "solid",
            Self::Dashed => "dashed",
            Self::DashedRound => "dashed-round",
            Self::Dotted => "dotted",
            Self::DottedLine => "dotted-line",
        }
    }

    pub const fn csm_class(self) -> Option<&'static str> {
        match self {
            Self::Solid => None,
            Self::Dashed => Some("cs-line-dashed"),
            Self::DashedRound => Some("cs-line-dashed-round"),
            Self::Dotted => Some("cs-line-dotted"),
            Self::DottedLine => Some("cs-line-dotted-line"),
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Solid => "实线",
            Self::Dashed => "虚线",
            Self::DashedRound => "圆头虚线",
            Self::Dotted => "点线",
            Self::DottedLine => "点划线",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Solid => Self::Dashed,
            Self::Dashed => Self::DashedRound,
            Self::DashedRound => Self::Dotted,
            Self::Dotted => Self::DottedLine,
            Self::DottedLine => Self::Solid,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum EdgeThickness {
    #[default]
    Normal,
    Thick,
    Thicker,
}

impl EdgeThickness {
    pub fn from_code(code: &str) -> Option<Self> {
        match code {
            "normal" => Some(Self::Normal),
            "thick" | "cs-line-thick" => Some(Self::Thick),
            "thicker" | "cs-line-thicker" => Some(Self::Thicker),
            _ => None,
        }
    }

    pub const fn csm_class(self) -> Option<&'static str> {
        match self {
            Self::Normal => None,
            Self::Thick => Some("cs-line-thick"),
            Self::Thicker => Some("cs-line-thicker"),
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Normal => "标准",
            Self::Thick => "加粗",
            Self::Thicker => "特粗",
        }
    }

    pub const fn width_scale(self) -> f32 {
        match self {
            Self::Normal => 1.0,
            Self::Thick => 2.1,
            Self::Thicker => 3.1,
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Normal => Self::Thick,
            Self::Thick => Self::Thicker,
            Self::Thicker => Self::Normal,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct EdgeStyle {
    pub shape: EdgeShape,
    pub dash: EdgeDash,
    pub thickness: EdgeThickness,
}

impl EdgeStyle {
    pub fn of(edge: &Edge) -> Self {
        let rs = edge.extra.get(EDGE_STYLE_KEY);
        let raw = edge.extra.get("excalidraw");
        let shape = edge
            .extra
            .get(CSM_LINE_TYPE_KEY)
            .and_then(|v| v.as_str())
            .and_then(EdgeShape::from_code)
            .or_else(|| {
                rs.and_then(|v| v.get("shape"))
                    .and_then(|v| v.as_str())
                    .and_then(EdgeShape::from_code)
            })
            .or_else(|| {
                raw.filter(|v| v["elbowed"] == true)
                    .map(|_| EdgeShape::Elbow)
            })
            .unwrap_or(EdgeShape::Curve);
        let dash = edge
            .extra
            .get(CSM_LINE_STYLE_KEY)
            .and_then(|v| v.as_str())
            .and_then(EdgeDash::from_code)
            .or_else(|| {
                rs.and_then(|v| v.get("dash"))
                    .and_then(|v| v.as_str())
                    .and_then(EdgeDash::from_code)
            })
            .or_else(|| {
                raw.and_then(|v| v["strokeStyle"].as_str())
                    .and_then(EdgeDash::from_code)
            })
            .unwrap_or(EdgeDash::Solid);
        let thickness = edge
            .extra
            .get(CSM_LINE_THICKNESS_KEY)
            .and_then(|v| v.as_str())
            .and_then(EdgeThickness::from_code)
            .or_else(|| {
                raw.and_then(|v| v["strokeWidth"].as_f64()).map(|w| {
                    if w >= 4.0 {
                        EdgeThickness::Thicker
                    } else if w >= 2.8 {
                        EdgeThickness::Thick
                    } else {
                        EdgeThickness::Normal
                    }
                })
            })
            .unwrap_or(EdgeThickness::Normal);
        Self {
            shape,
            dash,
            thickness,
        }
    }

    /// 以 Canvas Style Menu 顶层字段写盘（`lineType` / `lineStyle` / `lineThickness`），
    /// 恢复默认时删除字段并清理旧版冗余 `runeStyle`。
    pub fn write_to(self, edge: &mut Edge) {
        edge.extra.remove(EDGE_STYLE_KEY);
        if let Some(cls) = self.shape.csm_class() {
            edge.extra
                .insert(CSM_LINE_TYPE_KEY.into(), serde_json::Value::String(cls.into()));
        } else {
            edge.extra.remove(CSM_LINE_TYPE_KEY);
        }
        if let Some(cls) = self.dash.csm_class() {
            edge.extra
                .insert(CSM_LINE_STYLE_KEY.into(), serde_json::Value::String(cls.into()));
        } else {
            edge.extra.remove(CSM_LINE_STYLE_KEY);
        }
        if let Some(cls) = self.thickness.csm_class() {
            edge.extra.insert(
                CSM_LINE_THICKNESS_KEY.into(),
                serde_json::Value::String(cls.into()),
            );
        } else {
            edge.extra.remove(CSM_LINE_THICKNESS_KEY);
        }
    }

    pub fn is_default(self) -> bool {
        self.shape == EdgeShape::Curve
            && self.dash == EdgeDash::Solid
            && self.thickness == EdgeThickness::Normal
    }
}

fn simplify_orthogonal(pts: Vec<Point>) -> Vec<Point> {
    let mut clean: Vec<Point> = Vec::with_capacity(pts.len());
    for pt in pts {
        if clean.last().is_none_or(|prev| prev.distance(pt) > 0.5) {
            clean.push(pt);
        }
    }
    if clean.len() <= 2 {
        return clean;
    }
    let mut out = Vec::with_capacity(clean.len());
    out.push(clean[0]);
    for i in 1..clean.len() - 1 {
        let a = *out.last().unwrap();
        let b = clean[i];
        let c = clean[i + 1];
        let same_x = (a.x - b.x).abs() < 0.5 && (b.x - c.x).abs() < 0.5;
        let same_y = (a.y - b.y).abs() < 0.5 && (b.y - c.y).abs() < 0.5;
        if !same_x && !same_y {
            out.push(b);
        }
    }
    out.push(*clean.last().unwrap());
    out
}

fn elbow_route(curve: Bezier) -> Vec<Point> {
    let p = curve.start;
    let q = curve.end;
    let n1 = curve.from_side.normal();
    let n2 = curve.to_side.normal();
    let stub = (p.distance(q) * 0.25).clamp(16.0, 28.0);
    let p1 = p + n1 * stub;
    let q1 = q + n2 * stub;
    let horiz_a = matches!(curve.from_side, Side::Left | Side::Right);
    let horiz_b = matches!(curve.to_side, Side::Left | Side::Right);
    let pts = if horiz_a && horiz_b {
        let forward = (n1.x > 0.0 && p1.x <= q1.x) || (n1.x < 0.0 && p1.x >= q1.x);
        if forward && (n1.x + n2.x).abs() < 0.1 {
            let mx = (p.x + q.x) * 0.5;
            vec![p, Point::new(mx, p.y), Point::new(mx, q.y), q]
        } else {
            let mut my = (p.y + q.y) * 0.5;
            if (p.y - q.y).abs() < 24.0 {
                my = p.y.min(q.y) - 36.0;
            }
            vec![p, p1, Point::new(p1.x, my), Point::new(q1.x, my), q1, q]
        }
    } else if !horiz_a && !horiz_b {
        let forward = (n1.y > 0.0 && p1.y <= q1.y) || (n1.y < 0.0 && p1.y >= q1.y);
        if forward && (n1.y + n2.y).abs() < 0.1 {
            let my = (p.y + q.y) * 0.5;
            vec![p, Point::new(p.x, my), Point::new(q.x, my), q]
        } else {
            let mut mx = (p.x + q.x) * 0.5;
            if (p.x - q.x).abs() < 24.0 {
                mx = p.x.min(q.x) - 36.0;
            }
            vec![p, p1, Point::new(mx, p1.y), Point::new(mx, q1.y), q1, q]
        }
    } else if horiz_a {
        let ok_x = if n1.x > 0.0 { q.x >= p1.x } else { q.x <= p1.x };
        let ok_y = if n2.y > 0.0 { p.y >= q1.y } else { p.y <= q1.y };
        if ok_x && ok_y {
            vec![p, Point::new(q.x, p.y), q]
        } else {
            vec![p, p1, Point::new(p1.x, q1.y), q1, q]
        }
    } else {
        let ok_y = if n1.y > 0.0 { q.y >= p1.y } else { q.y <= p1.y };
        let ok_x = if n2.x > 0.0 { p.x >= q1.x } else { p.x <= q1.x };
        if ok_x && ok_y {
            vec![p, Point::new(p.x, q.y), q]
        } else {
            vec![p, p1, Point::new(q1.x, p1.y), q1, q]
        }
    };
    let simplified = simplify_orthogonal(pts);
    round_corners(&simplified, false, 8.0)
}

fn wavy_route(curve: Bezier) -> Vec<Point> {
    const COARSE: usize = 64;
    let mut samples = Vec::with_capacity(COARSE + 1);
    let mut arc = Vec::with_capacity(COARSE + 1);
    for i in 0..=COARSE {
        let pt = curve.sample(i as f64 / COARSE as f64);
        let dist = samples
            .last()
            .map_or(0.0, |prev: &Point| prev.distance(pt));
        let acc = arc.last().copied().unwrap_or(0.0) + dist;
        samples.push(pt);
        arc.push(acc);
    }
    let total = *arc.last().unwrap_or(&0.0);
    if total < 10.0 {
        return vec![curve.start, curve.end];
    }
    let steps = ((total / 2.5).ceil() as usize).clamp(24, 240);
    let wavelength = 20.0;
    let amp = 5.0;
    let lead = (total * 0.22).min(16.0);
    let mut out = Vec::with_capacity(steps + 1);
    let mut j = 0usize;
    for i in 0..=steps {
        let s = total * i as f64 / steps as f64;
        while j < COARSE - 1 && arc[j + 1] < s {
            j += 1;
        }
        let seg = arc[j + 1] - arc[j];
        let frac = if seg > 1e-6 {
            ((s - arc[j]) / seg).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let base = samples[j] + (samples[j + 1] - samples[j]) * frac;
        let tangent = samples[j + 1] - samples[j];
        let tlen = tangent.length();
        let (tx, ty) = if tlen > 1e-6 {
            (tangent.x / tlen, tangent.y / tlen)
        } else {
            (1.0, 0.0)
        };
        let edge_dist = s.min(total - s);
        let env = if edge_dist < lead {
            (std::f64::consts::FRAC_PI_2 * edge_dist / lead).sin()
        } else {
            1.0
        };
        let offset = amp * env * (std::f64::consts::TAU * s / wavelength).sin();
        out.push(Point::new(base.x - ty * offset, base.y + tx * offset));
    }
    out[0] = curve.start;
    out[steps] = curve.end;
    out
}

pub fn polyline_midpoint(points: &[Point]) -> Point {
    if points.is_empty() {
        return Point::ZERO;
    }
    if points.len() == 1 {
        return points[0];
    }
    let mut total = 0.0;
    for pair in points.windows(2) {
        total += pair[0].distance(pair[1]);
    }
    let half = total * 0.5;
    let mut acc = 0.0;
    for pair in points.windows(2) {
        let len = pair[0].distance(pair[1]);
        if acc + len >= half && len > 1e-6 {
            let t = (half - acc) / len;
            return pair[0] + (pair[1] - pair[0]) * t;
        }
        acc += len;
    }
    *points.last().unwrap()
}

impl Scene {
    pub fn native_route(&self, edge: &Edge, curve: Bezier) -> Option<Vec<Point>> {
        if edge.from_node == edge.to_node || curve.start == curve.end {
            return None;
        }
        // 优先响应 Canvas Style Menu (`lineType`) 或旧版 `runeStyle` 显式连线形状（直线 / 折线 / 波浪线）。
        let explicit_shape = edge
            .extra
            .get(CSM_LINE_TYPE_KEY)
            .and_then(|v| v.as_str())
            .and_then(EdgeShape::from_code)
            .or_else(|| {
                edge.extra
                    .get(EDGE_STYLE_KEY)
                    .and_then(|v| v.get("shape"))
                    .and_then(|v| v.as_str())
                    .and_then(EdgeShape::from_code)
            });
        if let Some(shape) = explicit_shape {
            return match shape {
                EdgeShape::Curve => None,
                EdgeShape::Straight => Some(vec![curve.start, curve.end]),
                EdgeShape::Elbow => Some(elbow_route(curve)),
                EdgeShape::Wavy => Some(wavy_route(curve)),
            };
        }
        let raw = edge.extra.get("excalidraw")?;
        if !matches!(raw["type"].as_str(), Some("line" | "arrow")) {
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
