//! 批量拖入文件智能排版、双链自动建边与「防穿卡 / 防压线」几何布局路由引擎。
//!
//! 核心保证：
//! 1. 不挪动画布上任何已有的旧卡片；
//! 2. 新插入卡片的整体落点自动避开已有旧卡片与已有旧连线（防止笔记压在线段上）；
//! 3. 开启双链自动连线时，采用跨层虚拟走廊节点（Dummy Corridor）+ 重心交叉最小化排布新卡片，
//!    防止跨层长边被中间层卡片阻挡；
//! 4. 对每条新建双链边（含新↔新与新↔旧）按前端一致的三次贝塞尔/正交折线公式精确检测碰撞，
//!    优先选零穿卡平滑曲线，必要时自动切换直角折线（`cs-line-elbow`）或微推阻挡新卡片让路。

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};

use canvas_schema::{Canvas, Edge, Node, NodeKind, Side};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::fresh_id;
use crate::links::{
    build_resolved_stem_lookup, extract_markdown_links, lookup_resolved_targets,
    normalize_note_key, stem_key,
};

const ALL_SIDES: [Side; 4] = [Side::Left, Side::Right, Side::Top, Side::Bottom];
const CORRIDOR_SIZE: i64 = 52;
const GROUP_TITLE_HEIGHT: i64 = 30;
const CARD_CLEARANCE: f64 = 10.0;
const PLACEMENT_CARD_MARGIN: f64 = 16.0;
const PLACEMENT_EDGE_MARGIN: f64 = 12.0;

fn default_arrange_mode() -> String {
    "grid".to_owned()
}
fn default_true() -> bool {
    true
}
fn default_gap() -> i64 {
    24
}
fn default_padding() -> i64 {
    24
}
fn default_order() -> String {
    "visual".to_owned()
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizeLayoutOptions {
    /// 对象间距
    #[serde(default = "default_gap")]
    pub gap: i64,
    /// 分组内边距
    #[serde(default = "default_padding")]
    pub padding: i64,
    /// 网格/瀑布流列数（0 表示自动）
    #[serde(default)]
    pub columns: usize,
    /// 单选分组时是否自动调整组框
    #[serde(default = "default_true")]
    pub fit: bool,
    /// 排列基准顺序："visual" | "layer" | "reverse"
    #[serde(default = "default_order")]
    pub order: String,
}

impl Default for OptimizeLayoutOptions {
    fn default() -> Self {
        Self {
            gap: default_gap(),
            padding: default_padding(),
            columns: 0,
            fit: true,
            order: default_order(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizeSummary {
    pub moved_nodes: usize,
    pub rerouted_edges: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartDropOptions {
    /// 排列方式："none" | "grid" | "masonry" | "flow-right" | "flow-down" | "row" | "column"
    #[serde(default = "default_arrange_mode")]
    pub arrange_mode: String,
    /// 是否自动按双链连接并做防穿卡/防压线拓扑布局
    #[serde(default = "default_true")]
    pub auto_link: bool,
    /// 对象间距
    #[serde(default = "default_gap")]
    pub gap: i64,
    /// 网格/瀑布流列数（0 表示自动）
    #[serde(default)]
    pub columns: usize,
    /// 外包分组内边距
    #[serde(default = "default_padding")]
    pub padding: i64,
    /// 若需自动外包分组，传入分组名称
    #[serde(default)]
    pub group_label: Option<String>,
    /// 期望锚点 X（世界坐标）
    #[serde(default)]
    pub anchor_x: i64,
    /// 期望锚点 Y（世界坐标）
    #[serde(default)]
    pub anchor_y: i64,
}

impl Default for SmartDropOptions {
    fn default() -> Self {
        Self {
            arrange_mode: default_arrange_mode(),
            auto_link: true,
            gap: default_gap(),
            columns: 0,
            padding: default_padding(),
            group_label: None,
            anchor_x: 0,
            anchor_y: 0,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartDropSummary {
    pub added_edges: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Clone, Copy, Debug)]
struct RectF {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl RectF {
    fn from_node(n: &Node) -> Self {
        Self {
            x: n.x as f64,
            y: n.y as f64,
            w: n.width.max(1) as f64,
            h: n.height.max(1) as f64,
        }
    }

    fn expanded(self, m: f64) -> Self {
        Self {
            x: self.x - m,
            y: self.y - m,
            w: (self.w + m * 2.0).max(1.0),
            h: (self.h + m * 2.0).max(1.0),
        }
    }

    fn shrunk(self, m: f64) -> Self {
        let inset = m.min(self.w * 0.25).min(self.h * 0.25);
        Self {
            x: self.x + inset,
            y: self.y + inset,
            w: (self.w - inset * 2.0).max(1.0),
            h: (self.h - inset * 2.0).max(1.0),
        }
    }

    fn right(self) -> f64 {
        self.x + self.w
    }

    fn bottom(self) -> f64 {
        self.y + self.h
    }

    fn center(self) -> [f64; 2] {
        [self.x + self.w * 0.5, self.y + self.h * 0.5]
    }

    fn intersects(self, other: Self) -> bool {
        self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }

    fn anchor(self, side: Side) -> [f64; 2] {
        let c = self.center();
        match side {
            Side::Left => [self.x, c[1]],
            Side::Right => [self.right(), c[1]],
            Side::Top => [c[0], self.y],
            Side::Bottom => [c[0], self.bottom()],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RouteShape {
    Curve,
    Elbow,
}

fn side_normal(side: Side) -> [f64; 2] {
    match side {
        Side::Left => [-1.0, 0.0],
        Side::Right => [1.0, 0.0],
        Side::Top => [0.0, -1.0],
        Side::Bottom => [0.0, 1.0],
    }
}

fn dist2(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// 与 `web/ui/geometry.js` `ports()` 一致的默认端口推导，供采样画布已有未显式指定端口的旧连线。
fn default_sides(from: RectF, to: RectF, a: Option<Side>, b: Option<Side>) -> (Side, Side) {
    let p = from.center();
    let q = to.center();
    let dx = q[0] - p[0];
    let dy = q[1] - p[1];
    if dx.abs() - (from.w + to.w) * 0.5 >= dy.abs() - (from.h + to.h) * 0.5 {
        let s = a.unwrap_or(if dx > 0.0 { Side::Right } else { Side::Left });
        let e = b.unwrap_or(if dx > 0.0 { Side::Left } else { Side::Right });
        (s, e)
    } else {
        let s = a.unwrap_or(if dy > 0.0 { Side::Bottom } else { Side::Top });
        let e = b.unwrap_or(if dy > 0.0 { Side::Top } else { Side::Bottom });
        (s, e)
    }
}

/// 与 `web/ui/geometry.js` `curve()` 完全一致的三次贝塞尔曲线采样。
fn sample_curve(from: RectF, to: RectF, start: Side, end: Side) -> Vec<[f64; 2]> {
    let p = from.anchor(start);
    let q = to.anchor(end);
    let n1 = side_normal(start);
    let n2 = side_normal(end);
    let span = (dist2(p, q) * 0.45).max(18.0);
    let c = [p[0] + n1[0] * span, p[1] + n1[1] * span];
    let d = [q[0] + n2[0] * span, q[1] + n2[1] * span];
    const STEPS: usize = 24;
    let mut pts = Vec::with_capacity(STEPS + 1);
    for i in 0..=STEPS {
        let t = i as f64 / STEPS as f64;
        let u = 1.0 - t;
        let u2 = u * u;
        let t2 = t * t;
        let a = u2 * u;
        let k1 = 3.0 * u2 * t;
        let k2 = 3.0 * u * t2;
        let k3 = t2 * t;
        pts.push([
            a * p[0] + k1 * c[0] + k2 * d[0] + k3 * q[0],
            a * p[1] + k1 * c[1] + k2 * d[1] + k3 * q[1],
        ]);
    }
    pts
}

/// 与 `web/ui/edge-path.js` `elbowPoints()` 完全一致的直角折线采样。
fn sample_elbow(from: RectF, to: RectF, start: Side, end: Side) -> Vec<[f64; 2]> {
    let p = from.anchor(start);
    let q = to.anchor(end);
    let [dx, dy] = side_normal(start);
    let [ex, ey] = side_normal(end);
    let stub = (dist2(p, q) * 0.25).clamp(16.0, 28.0);
    let p1 = [p[0] + dx * stub, p[1] + dy * stub];
    let q1 = [q[0] + ex * stub, q[1] + ey * stub];
    let horiz_a = matches!(start, Side::Left | Side::Right);
    let horiz_b = matches!(end, Side::Left | Side::Right);

    let raw = if horiz_a && horiz_b {
        let forward = (dx > 0.0 && p1[0] <= q1[0]) || (dx < 0.0 && p1[0] >= q1[0]);
        if forward && (dx + ex).abs() < 1e-6 {
            let mx = (p[0] + q[0]) * 0.5;
            vec![p, [mx, p[1]], [mx, q[1]], q]
        } else {
            let mut my = (p[1] + q[1]) * 0.5;
            if (p[1] - q[1]).abs() < 24.0 {
                my = p[1].min(q[1]) - 36.0;
            }
            vec![p, p1, [p1[0], my], [q1[0], my], q1, q]
        }
    } else if !horiz_a && !horiz_b {
        let forward = (dy > 0.0 && p1[1] <= q1[1]) || (dy < 0.0 && p1[1] >= q1[1]);
        if forward && (dy + ey).abs() < 1e-6 {
            let my = (p[1] + q[1]) * 0.5;
            vec![p, [p[0], my], [q[0], my], q]
        } else {
            let mut mx = (p[0] + q[0]) * 0.5;
            if (p[0] - q[0]).abs() < 24.0 {
                mx = p[0].min(q[0]) - 36.0;
            }
            vec![p, p1, [mx, p1[1]], [mx, q1[1]], q1, q]
        }
    } else if horiz_a {
        let ok_x = if dx > 0.0 {
            q[0] >= p1[0]
        } else {
            q[0] <= p1[0]
        };
        let ok_y = if ey > 0.0 {
            p[1] >= q1[1]
        } else {
            p[1] <= q1[1]
        };
        if ok_x && ok_y {
            vec![p, [q[0], p[1]], q]
        } else {
            vec![p, p1, [p1[0], q1[1]], q1, q]
        }
    } else {
        let ok_y = if dy > 0.0 {
            q[1] >= p1[1]
        } else {
            q[1] <= p1[1]
        };
        let ok_x = if ex > 0.0 {
            p[0] >= q1[0]
        } else {
            p[0] <= q1[0]
        };
        if ok_x && ok_y {
            vec![p, [p[0], q[1]], q]
        } else {
            vec![p, p1, [q1[0], p1[1]], q1, q]
        }
    };
    let mut clean = Vec::with_capacity(raw.len());
    for pt in raw {
        if clean
            .last()
            .is_none_or(|prev: &[f64; 2]| dist2(*prev, pt) > 0.5)
        {
            clean.push(pt);
        }
    }
    clean
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FixedEdgeShape {
    Straight,
    Wavy,
}

fn raw_edge_line_type(edge: &Edge) -> Option<&str> {
    edge.extra
        .get("lineType")
        .and_then(|v| v.as_str())
        .or_else(|| {
            edge.extra
                .get("styleAttributes")
                .and_then(|v| v.get("lineType"))
                .and_then(|v| v.as_str())
        })
        .or_else(|| {
            edge.extra
                .get("runeStyle")
                .and_then(|v| v.get("shape"))
                .and_then(|v| v.as_str())
        })
}

fn fixed_edge_shape(edge: &Edge) -> Option<FixedEdgeShape> {
    match raw_edge_line_type(edge) {
        Some("straight" | "cs-line-straight") => Some(FixedEdgeShape::Straight),
        Some("wavy" | "cs-line-wavy") => Some(FixedEdgeShape::Wavy),
        _ => None,
    }
}

fn edge_shape(edge: &Edge) -> RouteShape {
    if matches!(raw_edge_line_type(edge), Some("elbow" | "cs-line-elbow")) {
        RouteShape::Elbow
    } else {
        RouteShape::Curve
    }
}

fn sample_straight(from: RectF, to: RectF, start: Side, end: Side) -> Vec<[f64; 2]> {
    vec![from.anchor(start), to.anchor(end)]
}

fn sample_edge_with_sides(
    edge: &Edge,
    from: RectF,
    to: RectF,
    start: Side,
    end: Side,
) -> Vec<[f64; 2]> {
    match fixed_edge_shape(edge) {
        Some(FixedEdgeShape::Straight) => sample_straight(from, to, start, end),
        Some(FixedEdgeShape::Wavy) => sample_curve(from, to, start, end),
        None => sample_route(from, to, start, end, edge_shape(edge)),
    }
}

fn apply_auto_edge_shape(edge: &mut Edge, shape: RouteShape) {
    match shape {
        RouteShape::Elbow => {
            edge.extra
                .insert("lineType".to_owned(), json!("cs-line-elbow"));
            let clear_sa = if let Some(obj) = edge
                .extra
                .get_mut("styleAttributes")
                .and_then(|v| v.as_object_mut())
            {
                obj.remove("lineType");
                obj.is_empty()
            } else {
                false
            };
            if clear_sa {
                edge.extra.remove("styleAttributes");
            }
        }
        RouteShape::Curve => {
            if matches!(
                edge.extra.get("lineType").and_then(|v| v.as_str()),
                Some("elbow" | "cs-line-elbow")
            ) {
                edge.extra.remove("lineType");
            }
            let clear_sa = if let Some(obj) = edge
                .extra
                .get_mut("styleAttributes")
                .and_then(|v| v.as_object_mut())
            {
                if matches!(
                    obj.get("lineType").and_then(|v| v.as_str()),
                    Some("elbow" | "cs-line-elbow")
                ) {
                    obj.remove("lineType");
                }
                obj.is_empty()
            } else {
                false
            };
            if clear_sa {
                edge.extra.remove("styleAttributes");
            }
            let clear_rs = if let Some(obj) = edge
                .extra
                .get_mut("runeStyle")
                .and_then(|v| v.as_object_mut())
            {
                if matches!(obj.get("shape").and_then(|v| v.as_str()), Some("elbow")) {
                    obj.remove("shape");
                }
                obj.is_empty()
            } else {
                false
            };
            if clear_rs {
                edge.extra.remove("runeStyle");
            }
        }
    }
}

fn sample_route(
    from: RectF,
    to: RectF,
    start: Side,
    end: Side,
    shape: RouteShape,
) -> Vec<[f64; 2]> {
    match shape {
        RouteShape::Curve => sample_curve(from, to, start, end),
        RouteShape::Elbow => sample_elbow(from, to, start, end),
    }
}

/// Liang-Barsky 精确线段与 AABB 矩形相交判定。
fn segment_hits_rect(a: [f64; 2], b: [f64; 2], r: RectF) -> bool {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let mut t0 = 0.0_f64;
    let mut t1 = 1.0_f64;
    let checks = [
        (-dx, a[0] - r.x),
        (dx, r.right() - a[0]),
        (-dy, a[1] - r.y),
        (dy, r.bottom() - a[1]),
    ];
    for (p, q) in checks {
        if p.abs() < 1e-12 {
            if q < 0.0 {
                return false;
            }
        } else {
            let t = q / p;
            if p < 0.0 {
                if t > t1 {
                    return false;
                }
                if t > t0 {
                    t0 = t;
                }
            } else {
                if t < t0 {
                    return false;
                }
                if t < t1 {
                    t1 = t;
                }
            }
        }
    }
    t0 <= t1
}

fn polyline_hits_rect(pts: &[[f64; 2]], r: RectF) -> bool {
    pts.windows(2).any(|w| segment_hits_rect(w[0], w[1], r))
}

fn polyline_length(pts: &[[f64; 2]]) -> f64 {
    pts.windows(2).map(|w| dist2(w[0], w[1])).sum()
}

fn cross2(o: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

fn segments_strictly_cross(a1: [f64; 2], a2: [f64; 2], b1: [f64; 2], b2: [f64; 2]) -> bool {
    if dist2(a1, b1) < 2.0 || dist2(a1, b2) < 2.0 || dist2(a2, b1) < 2.0 || dist2(a2, b2) < 2.0 {
        return false;
    }
    let d1 = cross2(a1, a2, b1);
    let d2 = cross2(a1, a2, b2);
    let d3 = cross2(b1, b2, a1);
    let d4 = cross2(b1, b2, a2);
    ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
}

fn polylines_cross_count(a: &[[f64; 2]], b: &[[f64; 2]]) -> usize {
    let mut hits = 0usize;
    for sa in a.windows(2) {
        for sb in b.windows(2) {
            if segments_strictly_cross(sa[0], sa[1], sb[0], sb[1]) {
                hits += 1;
            }
        }
    }
    hits
}

/// 扫描新插入节点与画布所有非分组节点间的双链关系（含新↔新与新↔旧）。
fn discover_new_links(
    canvas: &Canvas,
    inserted_set: &HashSet<usize>,
    note_texts: &HashMap<String, String>,
    resolved_links: &HashMap<String, Vec<String>>,
) -> Vec<(usize, usize)> {
    let non_group: Vec<usize> = canvas
        .nodes()
        .iter()
        .enumerate()
        .filter(|(_, n)| !matches!(n.kind, NodeKind::Group { .. }))
        .map(|(i, _)| i)
        .collect();
    if non_group.len() < 2 {
        return Vec::new();
    }

    let mut by_full: HashMap<String, Vec<usize>> = HashMap::new();
    let mut by_stem: HashMap<String, Vec<usize>> = HashMap::new();
    for &idx in &non_group {
        if let NodeKind::File { file, .. } = &canvas.nodes()[idx].kind {
            by_full.entry(normalize_note_key(file)).or_default().push(idx);
            by_stem.entry(stem_key(file)).or_default().push(idx);
        }
    }

    let id_to_idx: HashMap<&str, usize> = canvas
        .nodes()
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.as_str(), i))
        .collect();
    let mut existing: HashSet<(usize, usize)> = canvas
        .edges()
        .iter()
        .filter_map(|e| {
            let a = *id_to_idx.get(e.from_node.as_str())?;
            let b = *id_to_idx.get(e.to_node.as_str())?;
            Some((a, b))
        })
        .collect();

    let resolved_stems = build_resolved_stem_lookup(resolved_links);
    let mut discovered = Vec::new();

    for &from_idx in &non_group {
        let from_node = &canvas.nodes()[from_idx];
        let mut refs: Vec<String> = Vec::new();
        match &from_node.kind {
            NodeKind::File { file, .. } => {
                if let Some(host_targets) =
                    lookup_resolved_targets(file, resolved_links, &resolved_stems)
                {
                    refs.extend(host_targets.iter().cloned());
                }
                if let Some(body) = note_texts
                    .get(file)
                    .or_else(|| note_texts.get(&from_node.id))
                {
                    refs.extend(extract_markdown_links(body));
                }
            }
            NodeKind::Text { text } => {
                refs.extend(extract_markdown_links(text));
            }
            _ => {}
        }

        for r in refs {
            let full_k = normalize_note_key(&r);
            let stem_k = stem_key(&r);
            let Some(targets) = by_full.get(&full_k).or_else(|| by_stem.get(&stem_k)) else {
                continue;
            };
            for &to_idx in targets {
                if to_idx == from_idx {
                    continue;
                }
                // 至少一端必须是本次新插入节点（兼顾新↔新与新↔旧，不动旧↔旧）
                if !inserted_set.contains(&from_idx) && !inserted_set.contains(&to_idx) {
                    continue;
                }
                if existing.insert((from_idx, to_idx)) {
                    discovered.push((from_idx, to_idx));
                }
            }
        }
    }
    discovered
}

/// 常规无双链网格 / 瀑布流 / 单行 / 单列紧凑排版（返回相对 (0,0) 的位置）。
fn pack_simple(sizes: &[(i64, i64)], mode: &str, gap: i64, columns: usize) -> Vec<(i64, i64)> {
    let n = sizes.len();
    if n == 0 {
        return Vec::new();
    }
    let cols = match mode {
        "row" | "flow-right" => n,
        "column" | "flow-down" => 1,
        _ => {
            if columns == 0 {
                (n as f64).sqrt().ceil().max(1.0) as usize
            } else {
                columns.min(n)
            }
        }
    };
    let mut pos = vec![(0_i64, 0_i64); n];
    if mode == "masonry" {
        let stride = sizes.iter().map(|(w, _)| *w).max().unwrap_or(0) + gap;
        let mut heap: BinaryHeap<Reverse<(i64, usize)>> =
            (0..cols).map(|c| Reverse((0, c))).collect();
        for (i, &(_, h)) in sizes.iter().enumerate() {
            if let Some(mut top) = heap.peek_mut() {
                let Reverse((height, col)) = *top;
                pos[i] = (col as i64 * stride, height);
                *top = Reverse((height + h.max(1) + gap, col));
            }
        }
        return pos;
    }

    let rows = n.div_ceil(cols);
    let mut col_w = vec![0_i64; cols];
    let mut row_h = vec![0_i64; rows];
    for (i, &(w, h)) in sizes.iter().enumerate() {
        col_w[i % cols] = col_w[i % cols].max(w);
        row_h[i / cols] = row_h[i / cols].max(h);
    }
    let mut xs = vec![0_i64; cols];
    let mut ys = vec![0_i64; rows];
    let mut cursor = 0_i64;
    for (c, &w) in col_w.iter().enumerate() {
        xs[c] = cursor;
        cursor += w + gap;
    }
    cursor = 0;
    for (r, &h) in row_h.iter().enumerate() {
        ys[r] = cursor;
        cursor += h + gap;
    }
    for i in 0..n {
        pos[i] = (xs[i % cols], ys[i / cols]);
    }
    pos
}

#[derive(Clone, Copy, Debug)]
enum SlotKind {
    Real(usize),
    Dummy,
}

#[derive(Clone, Debug)]
struct SlotNode {
    kind: SlotKind,
    layer: usize,
    cross_size: i64,
    prev: Vec<usize>,
    next: Vec<usize>,
    bias: Option<f64>,
}

/// 带跨层虚拟走廊节点（Dummy Corridor）与重心交叉最小化的有向图分层排版。
/// 虚拟走廊在中间层真实占据 `CORRIDOR_SIZE` 空隙，确保跨层长边绝不穿过中间层真实笔记卡片。
fn layout_linked_dag(
    sizes: &[(i64, i64)],
    edges: &[(usize, usize)],
    external_bias: &[Option<f64>],
    layer_gap: i64,
    cross_gap: i64,
    vertical: bool,
) -> Vec<(i64, i64)> {
    let n = sizes.len();
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![(0, 0)];
    }

    // 1) 贪心反馈弧集（FAS）构造无环拓扑序，安全处理任意双向互链与有向环。
    let mut out_adj = vec![Vec::<usize>::new(); n];
    let mut in_adj = vec![Vec::<usize>::new(); n];
    for &(u, v) in edges {
        if u < n && v < n && u != v {
            out_adj[u].push(v);
            in_adj[v].push(u);
        }
    }
    let mut remaining: Vec<bool> = vec![true; n];
    let mut rem_count = n;
    let mut left_seq = Vec::with_capacity(n);
    let mut right_seq = Vec::with_capacity(n);
    while rem_count > 0 {
        let mut progressed = false;
        // 优先取出入度为 0 的源点
        for u in 0..n {
            if remaining[u] && in_adj[u].iter().all(|&p| !remaining[p]) {
                remaining[u] = false;
                rem_count -= 1;
                left_seq.push(u);
                progressed = true;
            }
        }
        if progressed {
            continue;
        }
        // 取出出度为 0 的汇点
        for u in 0..n {
            if remaining[u] && out_adj[u].iter().all(|&c| !remaining[c]) {
                remaining[u] = false;
                rem_count -= 1;
                right_seq.push(u);
                progressed = true;
            }
        }
        if progressed {
            continue;
        }
        // 破环：挑出 (有效出度 - 有效入度) 最大的节点放左侧
        if let Some(best) = (0..n).filter(|&u| remaining[u]).max_by_key(|&u| {
            let out_d = out_adj[u].iter().filter(|&&c| remaining[c]).count() as isize;
            let in_d = in_adj[u].iter().filter(|&&p| remaining[p]).count() as isize;
            (out_d - in_d, Reverse(u))
        }) {
            remaining[best] = false;
            rem_count -= 1;
            left_seq.push(best);
        }
    }
    right_seq.reverse();
    left_seq.extend(right_seq);

    let mut topo_pos = vec![0usize; n];
    for (rank, &u) in left_seq.iter().enumerate() {
        topo_pos[u] = rank;
    }

    // 2) 按正向 DAG 边做最长路径分层
    let mut layer = vec![0usize; n];
    let mut dag_pairs = Vec::new();
    for &(u, v) in edges {
        if u < n && v < n && u != v {
            let (a, b) = if topo_pos[u] < topo_pos[v] {
                (u, v)
            } else {
                (v, u)
            };
            dag_pairs.push((a, b));
        }
    }
    dag_pairs.sort_unstable();
    dag_pairs.dedup();
    for &u in &left_seq {
        for &(a, b) in &dag_pairs {
            if a == u && layer[b] <= layer[a] {
                layer[b] = layer[a] + 1;
            }
        }
    }

    let num_layers = layer.iter().copied().max().unwrap_or(0) + 1;

    // 3) 展开跨层长边虚拟走廊节点（Dummy Corridor）
    let mut slots: Vec<SlotNode> = (0..n)
        .map(|i| SlotNode {
            kind: SlotKind::Real(i),
            layer: layer[i],
            cross_size: if vertical { sizes[i].0 } else { sizes[i].1 },
            prev: Vec::new(),
            next: Vec::new(),
            bias: external_bias[i],
        })
        .collect();

    for &(a, b) in &dag_pairs {
        let la = layer[a];
        let lb = layer[b];
        if lb <= la {
            continue;
        }
        let mut prev_slot = a;
        for mid_layer in (la + 1)..lb {
            let dummy_id = slots.len();
            slots.push(SlotNode {
                kind: SlotKind::Dummy,
                layer: mid_layer,
                cross_size: CORRIDOR_SIZE,
                prev: vec![prev_slot],
                next: Vec::new(),
                bias: None,
            });
            slots[prev_slot].next.push(dummy_id);
            prev_slot = dummy_id;
        }
        slots[prev_slot].next.push(b);
        slots[b].prev.push(prev_slot);
    }

    let mut rows: Vec<Vec<usize>> = vec![Vec::new(); num_layers];
    for (id, slot) in slots.iter().enumerate() {
        rows[slot.layer].push(id);
    }
    // 初始按关联旧卡片方位偏置排序第 0 层，减少与画布旧卡片跨区连线交叉
    for row in &mut rows {
        row.sort_by(|&a, &b| {
            let ba = slots[a].bias.unwrap_or(0.0);
            let bb = slots[b].bias.unwrap_or(0.0);
            ba.total_cmp(&bb).then_with(|| a.cmp(&b))
        });
    }

    // 4) 正反 4 轮重心交叉最小化排序（包含真实节点与虚拟走廊节点）
    let mut order_pos = vec![0.0_f64; slots.len()];
    let sync_order = |rows: &[Vec<usize>], order_pos: &mut [f64]| {
        for row in rows {
            for (idx, &slot_id) in row.iter().enumerate() {
                order_pos[slot_id] = idx as f64;
            }
        }
    };
    sync_order(&rows, &mut order_pos);

    for _ in 0..2 {
        for l in 1..num_layers {
            rows[l].sort_by(|&a, &b| {
                let avg = |id: usize| {
                    let ps = &slots[id].prev;
                    if ps.is_empty() {
                        order_pos[id]
                    } else {
                        ps.iter().map(|&p| order_pos[p]).sum::<f64>() / ps.len() as f64
                    }
                };
                avg(a).total_cmp(&avg(b)).then_with(|| a.cmp(&b))
            });
            sync_order(&rows, &mut order_pos);
        }
        for l in (0..num_layers.saturating_sub(1)).rev() {
            rows[l].sort_by(|&a, &b| {
                let avg = |id: usize| {
                    let ns = &slots[id].next;
                    if ns.is_empty() {
                        order_pos[id]
                    } else {
                        ns.iter().map(|&c| order_pos[c]).sum::<f64>() / ns.len() as f64
                    }
                };
                avg(a).total_cmp(&avg(b)).then_with(|| a.cmp(&b))
            });
            sync_order(&rows, &mut order_pos);
        }
    }

    // 5) 按主轴和副轴生成最终坐标（真实节点保留，虚拟走廊节点只占位留通道）
    let row_lengths: Vec<i64> = rows
        .iter()
        .map(|row| {
            let sum: i64 = row.iter().map(|&id| slots[id].cross_size).sum();
            sum + (row.len().saturating_sub(1) as i64) * cross_gap
        })
        .collect();
    let max_cross = row_lengths.iter().copied().max().unwrap_or(0);

    let mut result = vec![(0_i64, 0_i64); n];
    let mut main_cursor = 0_i64;
    for (row, &row_len) in rows.iter().zip(row_lengths.iter()) {
        let mut cross_cursor = (max_cross - row_len) / 2;
        let mut layer_main = 0_i64;
        for &slot_id in row {
            match slots[slot_id].kind {
                SlotKind::Real(real_i) => {
                    let (w, h) = sizes[real_i];
                    if vertical {
                        result[real_i] = (cross_cursor, main_cursor);
                        layer_main = layer_main.max(h);
                        cross_cursor += w + cross_gap;
                    } else {
                        result[real_i] = (main_cursor, cross_cursor);
                        layer_main = layer_main.max(w);
                        cross_cursor += h + cross_gap;
                    }
                }
                SlotKind::Dummy => {
                    cross_cursor += CORRIDOR_SIZE + cross_gap;
                }
            }
        }
        main_cursor += layer_main + layer_gap;
    }

    // 归一化到最小 (0, 0)
    let min_x = result.iter().map(|p| p.0).min().unwrap_or(0);
    let min_y = result.iter().map(|p| p.1).min().unwrap_or(0);
    for p in &mut result {
        p.0 -= min_x;
        p.1 -= min_y;
    }
    result
}

/// 采集画布上所有已存在的旧连线几何折线，用于落点防压线避让。
fn sample_existing_edges(canvas: &Canvas) -> Vec<Vec<[f64; 2]>> {
    let by_id: HashMap<&str, &Node> = canvas.nodes().iter().map(|n| (n.id.as_str(), n)).collect();
    let mut lines = Vec::new();
    for e in canvas.edges() {
        if e.from_node == e.to_node {
            continue;
        }
        let (Some(&from), Some(&to)) = (
            by_id.get(e.from_node.as_str()),
            by_id.get(e.to_node.as_str()),
        ) else {
            continue;
        };
        let rf = RectF::from_node(from);
        let rt = RectF::from_node(to);
        let (s, t) = default_sides(rf, rt, e.from_side, e.to_side);
        lines.push(sample_edge_with_sides(e, rf, rt, s, t));
    }
    lines
}

/// 寻找离期望锚点最近、且既不重叠旧卡片也不压在已有旧连线上的安全整体平移量。
fn find_clear_placement(
    nodes: &[Node],
    inserted_indices: &[usize],
    old_card_boxes: &[RectF],
    old_edge_lines: &[Vec<[f64; 2]>],
    group_pad: Option<i64>,
) -> (i64, i64) {
    if old_card_boxes.is_empty() && old_edge_lines.is_empty() {
        return (0, 0);
    }

    let check_conflicts = |dx: i64, dy: i64| -> usize {
        let mut hits = 0usize;
        for &idx in inserted_indices {
            let mut r = RectF::from_node(&nodes[idx]);
            r.x += dx as f64;
            r.y += dy as f64;
            let card_box = r.expanded(PLACEMENT_CARD_MARGIN);
            let edge_box = r.expanded(PLACEMENT_EDGE_MARGIN);
            for &old_r in old_card_boxes {
                if card_box.intersects(old_r) {
                    hits += 1;
                }
            }
            for line in old_edge_lines {
                if polyline_hits_rect(line, edge_box) {
                    hits += 1;
                }
            }
        }
        hits
    };

    if check_conflicts(0, 0) == 0 {
        return (0, 0);
    }

    // 计算新卡片群和已有障碍物的联合包围盒，构造精准外缘候选 + 多圈螺旋网格候选
    let mut new_min_x = i64::MAX;
    let mut new_min_y = i64::MAX;
    let mut new_max_x = i64::MIN;
    let mut new_max_y = i64::MIN;
    for &idx in inserted_indices {
        let n = &nodes[idx];
        new_min_x = new_min_x.min(n.x);
        new_min_y = new_min_y.min(n.y);
        new_max_x = new_max_x.max(n.x + n.width);
        new_max_y = new_max_y.max(n.y + n.height);
    }
    let extra_pad = group_pad.unwrap_or(0) + 48;
    let new_w = (new_max_x - new_min_x).max(120);
    let new_h = (new_max_y - new_min_y).max(120);

    let mut candidates: Vec<(i64, i64)> = Vec::new();
    let step = 48_i64;
    for ring in 1..=16_i64 {
        let r = ring * step;
        for k in -ring..=ring {
            let s = k * step;
            candidates.push((r, s));
            candidates.push((-r, s));
            if k.abs() < ring {
                candidates.push((s, r));
                candidates.push((s, -r));
            }
        }
    }
    // 额外追加旧卡片总包围盒四侧外围的精准落点，保证超大画布也能立即脱困
    if !old_card_boxes.is_empty() {
        let old_min_x = old_card_boxes
            .iter()
            .map(|r| r.x)
            .fold(f64::INFINITY, f64::min)
            .floor() as i64;
        let old_min_y = old_card_boxes
            .iter()
            .map(|r| r.y)
            .fold(f64::INFINITY, f64::min)
            .floor() as i64;
        let old_max_x = old_card_boxes
            .iter()
            .map(|r| r.right())
            .fold(f64::NEG_INFINITY, f64::max)
            .ceil() as i64;
        let old_max_y = old_card_boxes
            .iter()
            .map(|r| r.bottom())
            .fold(f64::NEG_INFINITY, f64::max)
            .ceil() as i64;
        candidates.push((old_max_x + extra_pad - new_min_x, 0));
        candidates.push((0, old_max_y + extra_pad - new_min_y));
        candidates.push((old_min_x - extra_pad - new_w - new_min_x, 0));
        candidates.push((0, old_min_y - extra_pad - new_h - new_min_y));
    }

    candidates.sort_by_key(|&(dx, dy)| dx.saturating_mul(dx).saturating_add(dy.saturating_mul(dy)));
    candidates.dedup();

    let mut best = (0_i64, 0_i64);
    let mut best_hits = usize::MAX;
    for (dx, dy) in candidates {
        let hits = check_conflicts(dx, dy);
        if hits == 0 {
            return (dx, dy);
        }
        if hits < best_hits {
            best_hits = hits;
            best = (dx, dy);
        }
    }
    best
}

struct RouteChoice {
    from_side: Side,
    to_side: Side,
    shape: RouteShape,
    pts: Vec<[f64; 2]>,
    hits: usize,
    hit_indices: Vec<usize>,
    score: f64,
}

fn flow_direction_penalty(from: RectF, to: RectF, start: Side, end: Side) -> f64 {
    let fc = from.center();
    let tc = to.center();
    let dx = tc[0] - fc[0];
    let dy = tc[1] - fc[1];
    let [nx1, ny1] = side_normal(start);
    let [nx2, ny2] = side_normal(end);
    let len = dx.hypot(dy).max(1.0);
    let ux = dx / len;
    let uy = dy / len;
    // 起点法向越顺着 from->to 方向得分越好，终点法向越顺着 to->from 方向得分越好
    let align_start = nx1 * ux + ny1 * uy;
    let align_end = -(nx2 * ux + ny2 * uy);
    ((1.0 - align_start) + (1.0 - align_end)) * 65.0
}

fn evaluate_best_route(
    nodes: &[Node],
    u_idx: usize,
    v_idx: usize,
    routed_lines: &[Vec<[f64; 2]>],
) -> RouteChoice {
    let from = RectF::from_node(&nodes[u_idx]);
    let to = RectF::from_node(&nodes[v_idx]);
    let from_inner = from.shrunk(4.0);
    let to_inner = to.shrunk(4.0);
    let obstacles: Vec<(usize, RectF)> = nodes
        .iter()
        .enumerate()
        .filter(|&(i, n)| i != u_idx && i != v_idx && !matches!(n.kind, NodeKind::Group { .. }))
        .map(|(i, n)| (i, RectF::from_node(n).expanded(CARD_CLEARANCE)))
        .collect();

    let mut best: Option<RouteChoice> = None;

    for &shape in &[RouteShape::Curve, RouteShape::Elbow] {
        for &from_side in &ALL_SIDES {
            for &to_side in &ALL_SIDES {
                let pts = sample_route(from, to, from_side, to_side, shape);
                let mut hit_indices = Vec::new();
                for &(obs_idx, obs_rect) in &obstacles {
                    if polyline_hits_rect(&pts, obs_rect) {
                        hit_indices.push(obs_idx);
                    }
                }
                // 检测曲线或折线中段是否回头穿过起终点自身内部
                let self_hits = if pts.len() > 3 {
                    let mid = &pts[1..pts.len() - 1];
                    usize::from(polyline_hits_rect(mid, from_inner))
                        + usize::from(polyline_hits_rect(mid, to_inner))
                } else {
                    0
                };
                let hits = hit_indices.len() + self_hits;
                let crossings: usize = routed_lines
                    .iter()
                    .map(|line| polylines_cross_count(&pts, line))
                    .sum();
                let length = polyline_length(&pts);
                let dir_pen = flow_direction_penalty(from, to, from_side, to_side);
                let shape_pen = if shape == RouteShape::Elbow { 85.0 } else { 0.0 };
                let score = (hits as f64) * 1_000_000.0
                    + (crossings as f64) * 650.0
                    + length
                    + dir_pen
                    + shape_pen;

                let better = best.as_ref().is_none_or(|cur| score < cur.score);
                if better {
                    best = Some(RouteChoice {
                        from_side,
                        to_side,
                        shape,
                        pts,
                        hits,
                        hit_indices,
                        score,
                    });
                }
            }
        }
    }

    best.expect("16 种端口组合必然产生至少一个候选")
}

/// 批量拖入智能排版 + 自动双链连线 + 防穿卡/防压线路由 + 可选自动建组。
pub fn smart_drop_layout(
    canvas: &Canvas,
    inserted_ids: &[String],
    note_texts: &HashMap<String, String>,
    resolved_links: &HashMap<String, Vec<String>>,
    options: &SmartDropOptions,
) -> Option<(Canvas, SmartDropSummary)> {
    if inserted_ids.is_empty() {
        return None;
    }

    let id_to_idx: HashMap<&str, usize> = canvas
        .nodes()
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.as_str(), i))
        .collect();

    let mut inserted_indices: Vec<usize> = Vec::with_capacity(inserted_ids.len());
    let mut inserted_set: HashSet<usize> = HashSet::with_capacity(inserted_ids.len());
    for id in inserted_ids {
        if let Some(&idx) = id_to_idx.get(id.as_str())
            && !matches!(canvas.nodes()[idx].kind, NodeKind::Group { .. })
            && inserted_set.insert(idx)
        {
            inserted_indices.push(idx);
        }
    }
    if inserted_indices.is_empty() {
        return None;
    }

    let mut next = canvas.clone();
    let gap = options.gap.clamp(0, 512);
    let layer_gap = gap.max(108);
    let cross_gap = gap.max(36);
    let padding = options.padding.clamp(8, 512);

    // 1) 若开启自动双链，发现新↔新与新↔旧双链
    let discovered = if options.auto_link {
        discover_new_links(&next, &inserted_set, note_texts, resolved_links)
    } else {
        Vec::new()
    };

    let mut local_of: HashMap<usize, usize> = HashMap::with_capacity(inserted_indices.len());
    for (local, &global_idx) in inserted_indices.iter().enumerate() {
        local_of.insert(global_idx, local);
    }

    let mut internal_edges: Vec<(usize, usize)> = Vec::new();
    let mut external_bias_acc: Vec<(f64, usize)> = vec![(0.0, 0); inserted_indices.len()];
    let vertical = options.arrange_mode == "flow-down";

    for &(u, v) in &discovered {
        match (local_of.get(&u).copied(), local_of.get(&v).copied()) {
            (Some(lu), Some(lv)) => internal_edges.push((lu, lv)),
            (Some(lu), None) => {
                let c = RectF::from_node(&next.nodes()[v]).center();
                external_bias_acc[lu].0 += if vertical { c[0] } else { c[1] };
                external_bias_acc[lu].1 += 1;
            }
            (None, Some(lv)) => {
                let c = RectF::from_node(&next.nodes()[u]).center();
                external_bias_acc[lv].0 += if vertical { c[0] } else { c[1] };
                external_bias_acc[lv].1 += 1;
            }
            (None, None) => {}
        }
    }

    let external_bias: Vec<Option<f64>> = external_bias_acc
        .iter()
        .map(|&(sum, cnt)| (cnt > 0).then_some(sum / cnt as f64))
        .collect();

    // 2) 新节点内部相对排布
    let sizes: Vec<(i64, i64)> = inserted_indices
        .iter()
        .map(|&idx| {
            let n = &next.nodes()[idx];
            (n.width.max(1), n.height.max(1))
        })
        .collect();

    let mut rel_pos: Option<Vec<(i64, i64)>> = None;
    if options.auto_link && !internal_edges.is_empty() {
        let mut linked_mask = vec![false; inserted_indices.len()];
        for &(a, b) in &internal_edges {
            linked_mask[a] = true;
            linked_mask[b] = true;
        }
        let linked_locals: Vec<usize> = (0..inserted_indices.len())
            .filter(|&i| linked_mask[i])
            .collect();
        let iso_locals: Vec<usize> = (0..inserted_indices.len())
            .filter(|&i| !linked_mask[i])
            .collect();

        let mut linked_remap = vec![usize::MAX; inserted_indices.len()];
        for (pos, &li) in linked_locals.iter().enumerate() {
            linked_remap[li] = pos;
        }
        let sub_sizes: Vec<(i64, i64)> = linked_locals.iter().map(|&i| sizes[i]).collect();
        let sub_edges: Vec<(usize, usize)> = internal_edges
            .iter()
            .map(|&(a, b)| (linked_remap[a], linked_remap[b]))
            .collect();
        let sub_bias: Vec<Option<f64>> = linked_locals.iter().map(|&i| external_bias[i]).collect();
        let linked_pos = layout_linked_dag(
            &sub_sizes,
            &sub_edges,
            &sub_bias,
            layer_gap,
            cross_gap,
            vertical,
        );

        let mut combined = vec![(0_i64, 0_i64); inserted_indices.len()];
        let mut linked_max_x = 0_i64;
        let mut linked_max_y = 0_i64;
        for (&li, &(x, y)) in linked_locals.iter().zip(linked_pos.iter()) {
            combined[li] = (x, y);
            linked_max_x = linked_max_x.max(x + sizes[li].0);
            linked_max_y = linked_max_y.max(y + sizes[li].1);
        }

        if !iso_locals.is_empty() {
            let iso_mode = if options.arrange_mode == "none" {
                "grid"
            } else {
                options.arrange_mode.as_str()
            };
            let iso_sizes: Vec<(i64, i64)> = iso_locals.iter().map(|&i| sizes[i]).collect();
            let iso_pos = pack_simple(&iso_sizes, iso_mode, gap, options.columns);
            let (ox, oy) = if vertical {
                (linked_max_x + layer_gap, 0)
            } else {
                (0, linked_max_y + layer_gap)
            };
            for (&ii, &(x, y)) in iso_locals.iter().zip(iso_pos.iter()) {
                combined[ii] = (ox + x, oy + y);
            }
        }
        rel_pos = Some(combined);
    } else if inserted_indices.len() >= 2 && options.arrange_mode != "none" {
        // 如果存在与画布已有旧卡片的跨区连线，先按关联旧卡片方位排序减少跨区连线交叉
        let mut order: Vec<usize> = (0..inserted_indices.len()).collect();
        if external_bias.iter().any(Option::is_some) {
            order.sort_by(|&a, &b| {
                let ba = external_bias[a].unwrap_or(f64::INFINITY);
                let bb = external_bias[b].unwrap_or(f64::INFINITY);
                ba.total_cmp(&bb).then_with(|| a.cmp(&b))
            });
        }
        let ordered_sizes: Vec<(i64, i64)> = order.iter().map(|&i| sizes[i]).collect();
        let packed = pack_simple(
            &ordered_sizes,
            options.arrange_mode.as_str(),
            gap,
            options.columns,
        );
        let mut combined = vec![(0_i64, 0_i64); inserted_indices.len()];
        for (&orig, p) in order.iter().zip(packed) {
            combined[orig] = p;
        }
        rel_pos = Some(combined);
    }

    if let Some(positions) = rel_pos {
        for (&global_idx, &(rx, ry)) in inserted_indices.iter().zip(positions.iter()) {
            let n = &mut next.nodes_mut()[global_idx];
            n.x = options.anchor_x + rx;
            n.y = options.anchor_y + ry;
        }
    }

    // 3) 整块落点避让：确保新插入卡片绝不压住已有旧卡片或已有旧连线
    let old_card_boxes: Vec<RectF> = next
        .nodes()
        .iter()
        .enumerate()
        .filter(|&(i, n)| !inserted_set.contains(&i) && !matches!(n.kind, NodeKind::Group { .. }))
        .map(|(_, n)| RectF::from_node(n).expanded(PLACEMENT_CARD_MARGIN))
        .collect();
    let old_edge_lines = sample_existing_edges(&next);
    let (shift_x, shift_y) = find_clear_placement(
        next.nodes(),
        &inserted_indices,
        &old_card_boxes,
        &old_edge_lines,
        options.group_label.as_ref().map(|_| padding),
    );
    if shift_x != 0 || shift_y != 0 {
        for &idx in &inserted_indices {
            let n = &mut next.nodes_mut()[idx];
            n.x += shift_x;
            n.y += shift_y;
        }
    }

    // 4) 为每条新双链边执行防穿卡端口优选 + 折线降级 + 必要时微推新卡片让出走廊
    let mut pending_edges = discovered;
    // 短边优先路由，长边后选路径绕开短边
    pending_edges.sort_by(|&(u1, v1), &(u2, v2)| {
        let d1 = dist2(
            RectF::from_node(&next.nodes()[u1]).center(),
            RectF::from_node(&next.nodes()[v1]).center(),
        );
        let d2 = dist2(
            RectF::from_node(&next.nodes()[u2]).center(),
            RectF::from_node(&next.nodes()[v2]).center(),
        );
        d1.total_cmp(&d2).then_with(|| (u1, v1).cmp(&(u2, v2)))
    });

    let mut routed_lines: Vec<Vec<[f64; 2]>> = old_edge_lines;
    let mut added_edges = 0usize;

    for (u_idx, v_idx) in pending_edges {
        let mut choice = evaluate_best_route(next.nodes(), u_idx, v_idx, &routed_lines);

        // 若 32 种曲线/折线均被某张新插入卡片阻挡，尝试沿副轴微推该新卡片让出走线走廊
        if choice.hits > 0 {
            let blockers: Vec<usize> = choice
                .hit_indices
                .iter()
                .copied()
                .filter(|idx| inserted_set.contains(idx))
                .collect();
            for blocker_idx in blockers {
                let orig_x = next.nodes()[blocker_idx].x;
                let orig_y = next.nodes()[blocker_idx].y;
                let mut solved = false;
                for mag in [44_i64, 88, 136, 188, 248] {
                    let deltas = if vertical {
                        [(mag, 0), (-mag, 0), (0, mag), (0, -mag)]
                    } else {
                        [(0, mag), (0, -mag), (mag, 0), (-mag, 0)]
                    };
                    for (dx, dy) in deltas {
                        next.nodes_mut()[blocker_idx].x = orig_x + dx;
                        next.nodes_mut()[blocker_idx].y = orig_y + dy;
                        let moved_rect =
                            RectF::from_node(&next.nodes()[blocker_idx]).expanded(CARD_CLEARANCE);
                        let collides_card = next.nodes().iter().enumerate().any(|(i, n)| {
                            i != blocker_idx
                                && !matches!(n.kind, NodeKind::Group { .. })
                                && moved_rect.intersects(RectF::from_node(n))
                        });
                        let collides_routed = routed_lines
                            .iter()
                            .any(|line| polyline_hits_rect(line, moved_rect));
                        if collides_card || collides_routed {
                            continue;
                        }
                        let candidate =
                            evaluate_best_route(next.nodes(), u_idx, v_idx, &routed_lines);
                        if candidate.hits < choice.hits {
                            choice = candidate;
                            solved = true;
                            break;
                        }
                    }
                    if solved && choice.hits == 0 {
                        break;
                    }
                }
                if !solved {
                    next.nodes_mut()[blocker_idx].x = orig_x;
                    next.nodes_mut()[blocker_idx].y = orig_y;
                }
                if choice.hits == 0 {
                    break;
                }
            }
        }

        let from_id = next.nodes()[u_idx].id.clone();
        let to_id = next.nodes()[v_idx].id.clone();
        let mut edge = Edge::new(fresh_id(&next, "edge"), from_id, to_id);
        edge.from_side = Some(choice.from_side);
        edge.to_side = Some(choice.to_side);
        if choice.shape == RouteShape::Elbow {
            apply_auto_edge_shape(&mut edge, RouteShape::Elbow);
        }
        next.edges_mut().push(edge);
        routed_lines.push(choice.pts);
        added_edges += 1;
    }

    // 5) 若需要自动外包分组，按最终坐标创建分组框置于底层
    let mut group_id = None;
    if let Some(raw_label) = &options.group_label {
        let mut min_x = i64::MAX;
        let mut min_y = i64::MAX;
        let mut max_x = i64::MIN;
        let mut max_y = i64::MIN;
        for &idx in &inserted_indices {
            let n = &next.nodes()[idx];
            min_x = min_x.min(n.x);
            min_y = min_y.min(n.y);
            max_x = max_x.max(n.x + n.width);
            max_y = max_y.max(n.y + n.height);
        }
        if min_x < max_x && min_y < max_y {
            let gid = fresh_id(&next, "group");
            let label = raw_label.trim();
            let group_node = Node::new(
                gid.clone(),
                min_x - padding,
                min_y - padding - GROUP_TITLE_HEIGHT,
                (max_x - min_x) + padding * 2,
                (max_y - min_y) + padding * 2 + GROUP_TITLE_HEIGHT,
                NodeKind::Group {
                    label: (!label.is_empty()).then(|| label.to_owned()),
                    background: None,
                    background_style: None,
                },
            );
            next.nodes_mut().insert(0, group_node);
            group_id = Some(gid);
        }
    }

    Some((
        next,
        SmartDropSummary {
            added_edges,
            group_id,
        },
    ))
}

fn is_node_locked(node: &Node) -> bool {
    node.extra
        .get("locked")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || node
            .extra
            .get("excalidraw")
            .and_then(|v| v.get("locked"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
}

/// 判定节点 `inner_idx` 是否几何上包含于分组 `group_idx` 内部（对齐 `crates/arrange` 同框分组规则）。
fn node_in_group(nodes: &[Node], group_idx: usize, inner_idx: usize) -> bool {
    if group_idx == inner_idx {
        return false;
    }
    let group = &nodes[group_idx];
    if !matches!(group.kind, NodeKind::Group { .. }) {
        return false;
    }
    let inner = &nodes[inner_idx];
    if matches!(inner.kind, NodeKind::Group { .. })
        && group_idx > inner_idx
        && group.x == inner.x
        && group.y == inner.y
        && group.width == inner.width
        && group.height == inner.height
    {
        return false;
    }
    inner.x >= group.x
        && inner.y >= group.y
        && inner.x.saturating_add(inner.width) <= group.x.saturating_add(group.width)
        && inner.y.saturating_add(inner.height) <= group.y.saturating_add(group.height)
}

fn evaluate_best_fixed_route(
    nodes: &[Node],
    u_idx: usize,
    v_idx: usize,
    routed_lines: &[Vec<[f64; 2]>],
    fixed: FixedEdgeShape,
) -> RouteChoice {
    let from = RectF::from_node(&nodes[u_idx]);
    let to = RectF::from_node(&nodes[v_idx]);
    let from_inner = from.shrunk(4.0);
    let to_inner = to.shrunk(4.0);
    let obstacles: Vec<(usize, RectF)> = nodes
        .iter()
        .enumerate()
        .filter(|&(i, n)| i != u_idx && i != v_idx && !matches!(n.kind, NodeKind::Group { .. }))
        .map(|(i, n)| (i, RectF::from_node(n).expanded(CARD_CLEARANCE)))
        .collect();

    let mut best: Option<RouteChoice> = None;
    for &from_side in &ALL_SIDES {
        for &to_side in &ALL_SIDES {
            let pts = match fixed {
                FixedEdgeShape::Straight => sample_straight(from, to, from_side, to_side),
                FixedEdgeShape::Wavy => sample_curve(from, to, from_side, to_side),
            };
            let mut hit_indices = Vec::new();
            for &(obs_idx, obs_rect) in &obstacles {
                if polyline_hits_rect(&pts, obs_rect) {
                    hit_indices.push(obs_idx);
                }
            }
            let self_hits = if pts.len() > 3 {
                let mid = &pts[1..pts.len() - 1];
                usize::from(polyline_hits_rect(mid, from_inner))
                    + usize::from(polyline_hits_rect(mid, to_inner))
            } else {
                0
            };
            let hits = hit_indices.len() + self_hits;
            let crossings: usize = routed_lines
                .iter()
                .map(|line| polylines_cross_count(&pts, line))
                .sum();
            let length = polyline_length(&pts);
            let dir_pen = flow_direction_penalty(from, to, from_side, to_side);
            let score = (hits as f64) * 1_000_000.0 + (crossings as f64) * 650.0 + length + dir_pen;
            if best.as_ref().is_none_or(|cur| score < cur.score) {
                best = Some(RouteChoice {
                    from_side,
                    to_side,
                    shape: RouteShape::Curve,
                    pts,
                    hits,
                    hit_indices,
                    score,
                });
            }
        }
    }
    best.expect("16 种端口组合必然产生至少一个候选")
}

/// 针对已选中对象（多选或单选分组）执行「优化布局」：
/// 1. 依据画布已有连线关系做跨层虚拟走廊拓扑排布，消除连线穿卡；
/// 2. 联动面板间距、内边距、列数、顺序及单组自动适配组框；
/// 3. 重算所有关联已有连线（选区内连线及跨界连线）的最佳防穿卡端口与折线样式。
pub fn optimize_layout(
    canvas: &Canvas,
    selected_ids: &[String],
    options: &OptimizeLayoutOptions,
) -> Option<(Canvas, OptimizeSummary)> {
    if selected_ids.is_empty() {
        return None;
    }

    let orig_nodes = canvas.nodes();
    let id_to_idx: HashMap<&str, usize> = orig_nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.as_str(), i))
        .collect();

    let mut unique_selected: Vec<usize> = Vec::with_capacity(selected_ids.len());
    let mut seen_sel: HashSet<usize> = HashSet::with_capacity(selected_ids.len());
    for id in selected_ids {
        if let Some(&idx) = id_to_idx.get(id.as_str())
            && seen_sel.insert(idx)
        {
            unique_selected.push(idx);
        }
    }
    if unique_selected.is_empty() {
        return None;
    }

    let gap = options.gap.clamp(0, 512);
    let layer_gap = gap.max(96);
    let cross_gap = gap.max(36);
    let component_gap = gap.max(48);
    let padding = options.padding.clamp(0, 512);

    // 1) 解析选区：区分单选未锁定分组（组内优化）与多选模式
    let outer_group = if unique_selected.len() == 1 {
        let idx = unique_selected[0];
        if matches!(orig_nodes[idx].kind, NodeKind::Group { .. }) && !is_node_locked(&orig_nodes[idx])
        {
            Some(idx)
        } else {
            None
        }
    } else {
        None
    };

    let candidate_pool: Vec<usize> = if let Some(g_idx) = outer_group {
        (0..orig_nodes.len())
            .filter(|&i| node_in_group(orig_nodes, g_idx, i))
            .collect()
    } else {
        unique_selected.clone()
    };

    // 识别候选池中的子分组，被池内子分组包围的节点随其子分组刚体移动，不单独拆出
    let pool_groups: Vec<usize> = candidate_pool
        .iter()
        .copied()
        .filter(|&i| matches!(orig_nodes[i].kind, NodeKind::Group { .. }))
        .collect();

    let mut top_candidates: Vec<usize> = Vec::new();
    for &idx in &candidate_pool {
        let enclosed_by_pool_group = pool_groups
            .iter()
            .any(|&g| g != idx && node_in_group(orig_nodes, g, idx));
        if !enclosed_by_pool_group {
            top_candidates.push(idx);
        }
    }

    let mut roots: Vec<usize> = top_candidates
        .iter()
        .copied()
        .filter(|&i| !is_node_locked(&orig_nodes[i]))
        .collect();

    // 2) 按面板排列顺序排序 roots
    match options.order.as_str() {
        "layer" => roots.sort_unstable(),
        "reverse" => {
            roots.sort_unstable_by_key(|&i| (orig_nodes[i].y, orig_nodes[i].x, i));
            roots.reverse();
        }
        _ => {
            roots.sort_unstable_by_key(|&i| (orig_nodes[i].y, orig_nodes[i].x, i));
        }
    }
    let ordered_roots = roots;

    // 记录每个作为 root 的子分组原本包含的全部画布子节点（含嵌套），供整体位移随动
    let mut group_children: HashMap<usize, Vec<usize>> = HashMap::new();
    for &r_idx in &ordered_roots {
        if matches!(orig_nodes[r_idx].kind, NodeKind::Group { .. }) {
            let children: Vec<usize> = (0..orig_nodes.len())
                .filter(|&i| node_in_group(orig_nodes, r_idx, i))
                .collect();
            group_children.insert(r_idx, children);
        }
    }

    // 构建节点到 root 局部下标的映射（子组内节点的边归属到对应顶层子组）
    let mut node_to_root_local: HashMap<usize, usize> = HashMap::new();
    for (local, &r_idx) in ordered_roots.iter().enumerate() {
        node_to_root_local.insert(r_idx, local);
        if let Some(children) = group_children.get(&r_idx) {
            for &c_idx in children {
                node_to_root_local.entry(c_idx).or_insert(local);
            }
        }
    }

    let mut moving_set: HashSet<usize> = HashSet::new();
    for &r_idx in &ordered_roots {
        moving_set.insert(r_idx);
        if let Some(children) = group_children.get(&r_idx) {
            moving_set.extend(children.iter().copied());
        }
    }
    if let Some(g_idx) = outer_group {
        moving_set.insert(g_idx);
    }

    let selected_scope: HashSet<usize> = if moving_set.is_empty() {
        unique_selected.iter().copied().collect()
    } else {
        moving_set.clone()
    };

    let mut next = canvas.clone();

    // 3) 收集内部边与跨界边偏置，并感知原有主轴流向
    let mut internal_edges: Vec<(usize, usize)> = Vec::new();
    let mut internal_dx_sum = 0.0_f64;
    let mut internal_dy_sum = 0.0_f64;
    let mut ext_bias_x: Vec<(f64, usize)> = vec![(0.0, 0); ordered_roots.len()];
    let mut ext_bias_y: Vec<(f64, usize)> = vec![(0.0, 0); ordered_roots.len()];

    for e in canvas.edges() {
        if e.from_node == e.to_node {
            continue;
        }
        let (Some(&u_idx), Some(&v_idx)) = (
            id_to_idx.get(e.from_node.as_str()),
            id_to_idx.get(e.to_node.as_str()),
        ) else {
            continue;
        };
        match (
            node_to_root_local.get(&u_idx).copied(),
            node_to_root_local.get(&v_idx).copied(),
        ) {
            (Some(lu), Some(lv)) if lu != lv => {
                internal_edges.push((lu, lv));
                let cu = RectF::from_node(&orig_nodes[ordered_roots[lu]]).center();
                let cv = RectF::from_node(&orig_nodes[ordered_roots[lv]]).center();
                internal_dx_sum += (cv[0] - cu[0]).abs();
                internal_dy_sum += (cv[1] - cu[1]).abs();
            }
            (Some(lu), None) => {
                let c = RectF::from_node(&orig_nodes[v_idx]).center();
                ext_bias_x[lu].0 += c[0];
                ext_bias_x[lu].1 += 1;
                ext_bias_y[lu].0 += c[1];
                ext_bias_y[lu].1 += 1;
            }
            (None, Some(lv)) => {
                let c = RectF::from_node(&orig_nodes[u_idx]).center();
                ext_bias_x[lv].0 += c[0];
                ext_bias_x[lv].1 += 1;
                ext_bias_y[lv].0 += c[1];
                ext_bias_y[lv].1 += 1;
            }
            _ => {}
        }
    }

    let vertical = !internal_edges.is_empty()
        && options.columns == 0
        && internal_dy_sum > internal_dx_sum * 1.35;

    let external_bias: Vec<Option<f64>> = (0..ordered_roots.len())
        .map(|i| {
            let (sum, cnt) = if vertical { ext_bias_x[i] } else { ext_bias_y[i] };
            (cnt > 0).then_some(sum / cnt as f64)
        })
        .collect();

    // 4) 当有 >= 2 个顶层可排布目标时计算最优拓扑/紧凑坐标
    let orig_root_pos: Vec<(i64, i64)> = ordered_roots
        .iter()
        .map(|&idx| (orig_nodes[idx].x, orig_nodes[idx].y))
        .collect();

    if ordered_roots.len() >= 2 {
        let sizes: Vec<(i64, i64)> = ordered_roots
            .iter()
            .map(|&idx| {
                let n = &orig_nodes[idx];
                (n.width.max(1), n.height.max(1))
            })
            .collect();

        let pick_pack_mode = |subset: &[usize]| -> &'static str {
            if options.columns == 1 || subset.len() < 4 {
                return "grid";
            }
            let min_h = subset.iter().map(|&i| sizes[i].1).min().unwrap_or(1).max(1) as f64;
            let max_h = subset.iter().map(|&i| sizes[i].1).max().unwrap_or(1) as f64;
            if max_h / min_h > 1.8 {
                "masonry"
            } else {
                "grid"
            }
        };

        let anchor = if let Some(g_idx) = outer_group {
            let g = &orig_nodes[g_idx];
            (g.x + padding, g.y + padding + GROUP_TITLE_HEIGHT)
        } else {
            let min_x = ordered_roots
                .iter()
                .map(|&idx| orig_nodes[idx].x)
                .min()
                .unwrap_or(0);
            let min_y = ordered_roots
                .iter()
                .map(|&idx| orig_nodes[idx].y)
                .min()
                .unwrap_or(0);
            (min_x, min_y)
        };

        let mut combined = vec![(0_i64, 0_i64); ordered_roots.len()];

        if !internal_edges.is_empty() {
            // 构建无向邻接表并拆分弱连通分量（保持 ordered_roots 稳定次序）
            let m = ordered_roots.len();
            let mut undir = vec![Vec::<usize>::new(); m];
            for &(u, v) in &internal_edges {
                undir[u].push(v);
                undir[v].push(u);
            }
            let mut visited = vec![false; m];
            let mut components: Vec<Vec<usize>> = Vec::new();
            let mut isolated: Vec<usize> = Vec::new();
            for start in 0..m {
                if visited[start] {
                    continue;
                }
                if undir[start].is_empty() {
                    visited[start] = true;
                    isolated.push(start);
                    continue;
                }
                let mut comp = Vec::new();
                let mut stack = vec![start];
                visited[start] = true;
                while let Some(cur) = stack.pop() {
                    comp.push(cur);
                    for &nb in &undir[cur] {
                        if !visited[nb] {
                            visited[nb] = true;
                            stack.push(nb);
                        }
                    }
                }
                comp.sort_unstable();
                components.push(comp);
            }

            let mut stack_cursor = 0_i64;
            for comp in &components {
                let mut remap = HashMap::with_capacity(comp.len());
                for (pos, &li) in comp.iter().enumerate() {
                    remap.insert(li, pos);
                }
                let sub_sizes: Vec<(i64, i64)> = comp.iter().map(|&li| sizes[li]).collect();
                let sub_bias: Vec<Option<f64>> =
                    comp.iter().map(|&li| external_bias[li]).collect();
                let sub_edges: Vec<(usize, usize)> = internal_edges
                    .iter()
                    .filter_map(|&(a, b)| Some((*remap.get(&a)?, *remap.get(&b)?)))
                    .collect();
                let pos = layout_linked_dag(
                    &sub_sizes,
                    &sub_edges,
                    &sub_bias,
                    layer_gap,
                    cross_gap,
                    vertical,
                );
                let mut comp_w = 0_i64;
                let mut comp_h = 0_i64;
                for (&li, &(rx, ry)) in comp.iter().zip(pos.iter()) {
                    let (gx, gy) = if vertical {
                        (stack_cursor + rx, ry)
                    } else {
                        (rx, stack_cursor + ry)
                    };
                    combined[li] = (gx, gy);
                    comp_w = comp_w.max(rx + sizes[li].0);
                    comp_h = comp_h.max(ry + sizes[li].1);
                }
                stack_cursor += if vertical { comp_w } else { comp_h } + component_gap;
            }

            if !isolated.is_empty() {
                let iso_sizes: Vec<(i64, i64)> = isolated.iter().map(|&li| sizes[li]).collect();
                let iso_mode = pick_pack_mode(&isolated);
                let iso_pos = pack_simple(&iso_sizes, iso_mode, gap, options.columns);
                for (&li, &(rx, ry)) in isolated.iter().zip(iso_pos.iter()) {
                    combined[li] = if vertical {
                        (stack_cursor + rx, ry)
                    } else {
                        (rx, stack_cursor + ry)
                    };
                }
            }
        } else {
            let mut seq: Vec<usize> = (0..ordered_roots.len()).collect();
            if external_bias.iter().any(Option::is_some) {
                seq.sort_by(|&a, &b| {
                    let ba = external_bias[a].unwrap_or(f64::INFINITY);
                    let bb = external_bias[b].unwrap_or(f64::INFINITY);
                    ba.total_cmp(&bb).then_with(|| a.cmp(&b))
                });
            }
            let seq_sizes: Vec<(i64, i64)> = seq.iter().map(|&i| sizes[i]).collect();
            let mode = pick_pack_mode(&seq);
            let packed = pack_simple(&seq_sizes, mode, gap, options.columns);
            for (&orig_local, p) in seq.iter().zip(packed) {
                combined[orig_local] = p;
            }
        }

        for (&global_idx, &(rx, ry)) in ordered_roots.iter().zip(combined.iter()) {
            let n = &mut next.nodes_mut()[global_idx];
            n.x = anchor.0 + rx;
            n.y = anchor.1 + ry;
        }

        // 自由画布多选模式：若新排布与外部未选中卡片或外部旧连线碰撞，整体寻找最近净空偏移
        if outer_group.is_none() {
            let static_cards: Vec<RectF> = next
                .nodes()
                .iter()
                .enumerate()
                .filter(|&(i, n)| {
                    !moving_set.contains(&i) && !matches!(n.kind, NodeKind::Group { .. })
                })
                .map(|(_, n)| RectF::from_node(n).expanded(PLACEMENT_CARD_MARGIN))
                .collect();

            let mut static_edges: Vec<Vec<[f64; 2]>> = Vec::new();
            for e in next.edges() {
                if e.from_node == e.to_node {
                    continue;
                }
                let (Some(&u_idx), Some(&v_idx)) = (
                    id_to_idx.get(e.from_node.as_str()),
                    id_to_idx.get(e.to_node.as_str()),
                ) else {
                    continue;
                };
                if moving_set.contains(&u_idx) || moving_set.contains(&v_idx) {
                    continue;
                }
                let rf = RectF::from_node(&next.nodes()[u_idx]);
                let rt = RectF::from_node(&next.nodes()[v_idx]);
                let (s, t) = default_sides(rf, rt, e.from_side, e.to_side);
                static_edges.push(sample_edge_with_sides(e, rf, rt, s, t));
            }

            let (shift_x, shift_y) = find_clear_placement(
                next.nodes(),
                &ordered_roots,
                &static_cards,
                &static_edges,
                None,
            );
            if shift_x != 0 || shift_y != 0 {
                for &idx in &ordered_roots {
                    let n = &mut next.nodes_mut()[idx];
                    n.x += shift_x;
                    n.y += shift_y;
                }
            }
        }

        // 同步平移所有被移动子分组内部的成员节点
        for (&r_idx, &(ox, oy)) in ordered_roots.iter().zip(orig_root_pos.iter()) {
            let dx = next.nodes()[r_idx].x - ox;
            let dy = next.nodes()[r_idx].y - oy;
            if (dx != 0 || dy != 0)
                && let Some(children) = group_children.get(&r_idx)
            {
                for &c_idx in children {
                    let c = &mut next.nodes_mut()[c_idx];
                    c.x += dx;
                    c.y += dy;
                }
            }
        }
    }

    let fit_outer_group = |canvas_mut: &mut Canvas| {
        let Some(g_idx) = outer_group else { return };
        if !options.fit || candidate_pool.is_empty() {
            return;
        }
        let mut min_x = i64::MAX;
        let mut min_y = i64::MAX;
        let mut max_x = i64::MIN;
        let mut max_y = i64::MIN;
        for &m_idx in &candidate_pool {
            let n = &canvas_mut.nodes()[m_idx];
            min_x = min_x.min(n.x);
            min_y = min_y.min(n.y);
            max_x = max_x.max(n.x + n.width);
            max_y = max_y.max(n.y + n.height);
        }
        if min_x < max_x && min_y < max_y {
            let g = &mut canvas_mut.nodes_mut()[g_idx];
            g.x = min_x - padding;
            g.y = min_y - padding - GROUP_TITLE_HEIGHT;
            g.width = (max_x - min_x) + padding * 2;
            g.height = (max_y - min_y) + padding * 2 + GROUP_TITLE_HEIGHT;
        }
    };
    fit_outer_group(&mut next);

    // 5) 对所有受影响的已有连线（选区内边 + 跨界边）重算零穿卡最佳端口与折线样式
    let movable_top_cards: HashSet<usize> = ordered_roots
        .iter()
        .copied()
        .filter(|&i| !matches!(next.nodes()[i].kind, NodeKind::Group { .. }))
        .collect();

    let mut affected_edges: Vec<(usize, usize, usize)> = Vec::new();
    let mut routed_lines: Vec<Vec<[f64; 2]>> = Vec::new();

    for (edge_idx, e) in next.edges().iter().enumerate() {
        if e.from_node == e.to_node {
            continue;
        }
        let (Some(&u_idx), Some(&v_idx)) = (
            id_to_idx.get(e.from_node.as_str()),
            id_to_idx.get(e.to_node.as_str()),
        ) else {
            continue;
        };
        if selected_scope.contains(&u_idx) || selected_scope.contains(&v_idx) {
            affected_edges.push((edge_idx, u_idx, v_idx));
        } else {
            let rf = RectF::from_node(&next.nodes()[u_idx]);
            let rt = RectF::from_node(&next.nodes()[v_idx]);
            let (s, t) = default_sides(rf, rt, e.from_side, e.to_side);
            routed_lines.push(sample_edge_with_sides(e, rf, rt, s, t));
        }
    }

    // 短边优先锁定顺直端口，跨层长边后路由以便避开短边与中间卡片
    affected_edges.sort_by(|&(ei1, u1, v1), &(ei2, u2, v2)| {
        let d1 = dist2(
            RectF::from_node(&next.nodes()[u1]).center(),
            RectF::from_node(&next.nodes()[v1]).center(),
        );
        let d2 = dist2(
            RectF::from_node(&next.nodes()[u2]).center(),
            RectF::from_node(&next.nodes()[v2]).center(),
        );
        d1.total_cmp(&d2).then_with(|| ei1.cmp(&ei2))
    });

    let mut nudged_any = false;
    for (edge_idx, u_idx, v_idx) in affected_edges {
        let fixed_shape = fixed_edge_shape(&next.edges()[edge_idx]);
        if let Some(fixed) = fixed_shape {
            let choice =
                evaluate_best_fixed_route(next.nodes(), u_idx, v_idx, &routed_lines, fixed);
            let e = &mut next.edges_mut()[edge_idx];
            e.from_side = Some(choice.from_side);
            e.to_side = Some(choice.to_side);
            routed_lines.push(choice.pts);
            continue;
        }

        let mut choice = evaluate_best_route(next.nodes(), u_idx, v_idx, &routed_lines);
        if choice.hits > 0 {
            let blockers: Vec<usize> = choice
                .hit_indices
                .iter()
                .copied()
                .filter(|idx| movable_top_cards.contains(idx))
                .collect();
            for blocker_idx in blockers {
                let orig_x = next.nodes()[blocker_idx].x;
                let orig_y = next.nodes()[blocker_idx].y;
                let mut solved = false;
                for mag in [44_i64, 88, 136, 188, 248] {
                    let deltas = if vertical {
                        [(mag, 0), (-mag, 0), (0, mag), (0, -mag)]
                    } else {
                        [(0, mag), (0, -mag), (mag, 0), (-mag, 0)]
                    };
                    for (dx, dy) in deltas {
                        next.nodes_mut()[blocker_idx].x = orig_x + dx;
                        next.nodes_mut()[blocker_idx].y = orig_y + dy;
                        let moved_rect =
                            RectF::from_node(&next.nodes()[blocker_idx]).expanded(CARD_CLEARANCE);
                        let collides_card = next.nodes().iter().enumerate().any(|(i, n)| {
                            i != blocker_idx
                                && !matches!(n.kind, NodeKind::Group { .. })
                                && moved_rect.intersects(RectF::from_node(n))
                        });
                        let collides_routed = routed_lines
                            .iter()
                            .any(|line| polyline_hits_rect(line, moved_rect));
                        if collides_card || collides_routed {
                            continue;
                        }
                        let candidate =
                            evaluate_best_route(next.nodes(), u_idx, v_idx, &routed_lines);
                        if candidate.hits < choice.hits {
                            choice = candidate;
                            solved = true;
                            nudged_any = true;
                            break;
                        }
                    }
                    if solved && choice.hits == 0 {
                        break;
                    }
                }
                if !solved {
                    next.nodes_mut()[blocker_idx].x = orig_x;
                    next.nodes_mut()[blocker_idx].y = orig_y;
                }
                if choice.hits == 0 {
                    break;
                }
            }
        }

        let e = &mut next.edges_mut()[edge_idx];
        e.from_side = Some(choice.from_side);
        e.to_side = Some(choice.to_side);
        apply_auto_edge_shape(e, choice.shape);
        routed_lines.push(choice.pts);
    }

    if nudged_any {
        fit_outer_group(&mut next);
    }

    let moved_nodes = canvas
        .nodes()
        .iter()
        .zip(next.nodes().iter())
        .filter(|(a, b)| {
            a.x != b.x || a.y != b.y || a.width != b.width || a.height != b.height
        })
        .count();
    let rerouted_edges = canvas
        .edges()
        .iter()
        .zip(next.edges().iter())
        .filter(|(a, b)| {
            a.from_side != b.from_side
                || a.to_side != b.to_side
                || a.extra.get("lineType") != b.extra.get("lineType")
                || a.extra.get("styleAttributes") != b.extra.get("styleAttributes")
        })
        .count();

    Some((
        next,
        OptimizeSummary {
            moved_nodes,
            rerouted_edges,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file_node(id: &str, file: &str, x: i64, y: i64) -> Node {
        Node::new(
            id,
            x,
            y,
            320,
            200,
            NodeKind::File {
                file: file.to_owned(),
                subpath: None,
            },
        )
    }

    /// 精确检测整张画布上是否存在任何「连线穿过非端点卡片」的几何碰撞。
    fn count_edge_card_collisions(canvas: &Canvas) -> usize {
        let by_id: HashMap<&str, &Node> =
            canvas.nodes().iter().map(|n| (n.id.as_str(), n)).collect();
        let mut hits = 0usize;
        for e in canvas.edges() {
            let (Some(&from), Some(&to)) = (
                by_id.get(e.from_node.as_str()),
                by_id.get(e.to_node.as_str()),
            ) else {
                continue;
            };
            let rf = RectF::from_node(from);
            let rt = RectF::from_node(to);
            let (s, t) = default_sides(rf, rt, e.from_side, e.to_side);
            let pts = sample_edge_with_sides(e, rf, rt, s, t);
            for n in canvas.nodes() {
                if n.id == e.from_node
                    || n.id == e.to_node
                    || matches!(n.kind, NodeKind::Group { .. })
                {
                    continue;
                }
                if polyline_hits_rect(&pts, RectF::from_node(n).expanded(4.0)) {
                    hits += 1;
                }
            }
        }
        hits
    }

    #[test]
    fn cross_layer_shortcut_never_cuts_through_middle_note() {
        // A -> B -> C 且 A -> C（跨层长边，普通分层会让 B 挡在 A->C 之间）
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            file_node("a", "A.md", 0, 0),
            file_node("b", "B.md", 0, 0),
            file_node("c", "C.md", 0, 0),
        ]);
        let mut resolved = HashMap::new();
        resolved.insert("A.md".to_owned(), vec!["B.md".to_owned(), "C.md".to_owned()]);
        resolved.insert("B.md".to_owned(), vec!["C.md".to_owned()]);

        let (out, summary) = smart_drop_layout(
            &canvas,
            &["a".into(), "b".into(), "c".into()],
            &HashMap::new(),
            &resolved,
            &SmartDropOptions {
                arrange_mode: "grid".into(),
                auto_link: true,
                gap: 24,
                columns: 0,
                padding: 24,
                group_label: None,
                anchor_x: 100,
                anchor_y: 100,
            },
        )
        .expect("应成功生成双链与防穿卡布局");

        assert_eq!(summary.added_edges, 3);
        assert_eq!(
            count_edge_card_collisions(&out),
            0,
            "跨层长边 A->C 不应穿过中间卡片 B"
        );
    }

    #[test]
    fn cyclic_and_branching_wikilinks_avoid_all_card_collisions() {
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            file_node("n1", "notes/1.md", 0, 0),
            file_node("n2", "notes/2.md", 0, 0),
            file_node("n3", "notes/3.md", 0, 0),
            file_node("n4", "notes/4.md", 0, 0),
            file_node("n5", "notes/5.md", 0, 0),
        ]);
        let mut texts = HashMap::new();
        texts.insert("notes/1.md".into(), "参见 [[2]] 和 [[3]] 和 [[4]]".into());
        texts.insert("notes/2.md".into(), "继续 [[3]]，回指 [[1]]".into());
        texts.insert("notes/3.md".into(), "汇总 [[4]]".into());
        texts.insert("notes/5.md".into(), "孤立笔记无双链".into());

        let (out, summary) = smart_drop_layout(
            &canvas,
            &["n1".into(), "n2".into(), "n3".into(), "n4".into(), "n5".into()],
            &texts,
            &HashMap::new(),
            &SmartDropOptions {
                arrange_mode: "grid".into(),
                auto_link: true,
                gap: 24,
                columns: 0,
                padding: 24,
                group_label: Some("研究资料".into()),
                anchor_x: 0,
                anchor_y: 0,
            },
        )
        .expect("应成功排版带环图并建组");

        assert_eq!(summary.added_edges, 6);
        assert!(summary.group_id.is_some());
        assert_eq!(count_edge_card_collisions(&out), 0);

        // 验证外包分组位于最底层（索引 0）并完整覆盖所有 5 张新卡片
        let group = &out.nodes()[0];
        assert!(matches!(group.kind, NodeKind::Group { .. }));
        for n in &out.nodes()[1..] {
            assert!(n.x >= group.x && n.x + n.width <= group.x + group.width);
            assert!(n.y >= group.y && n.y + n.height <= group.y + group.height);
        }
    }

    #[test]
    fn existing_cards_stay_pinned_and_dropped_cards_avoid_existing_edges() {
        // 画布上已有 old1(0,0) -> old2(700,0) 一条横穿中部的连线，用户把新卡片拖在 (320, 0) 连线正上方！
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            file_node("old1", "Old1.md", 0, 0),
            file_node("old2", "Old2.md", 700, 0),
            file_node("new1", "New1.md", 320, 0),
            file_node("new2", "New2.md", 320, 0),
        ]);
        let mut old_edge = Edge::new("old-e1", "old1", "old2");
        old_edge.from_side = Some(Side::Right);
        old_edge.to_side = Some(Side::Left);
        canvas.edges_mut().push(old_edge);

        // New1 链接到 Old1，New1 链接到 New2
        let mut resolved = HashMap::new();
        resolved.insert(
            "New1.md".to_owned(),
            vec!["Old1.md".to_owned(), "New2.md".to_owned()],
        );

        let (out, summary) = smart_drop_layout(
            &canvas,
            &["new1".into(), "new2".into()],
            &HashMap::new(),
            &resolved,
            &SmartDropOptions {
                arrange_mode: "grid".into(),
                auto_link: true,
                gap: 24,
                columns: 0,
                padding: 24,
                group_label: None,
                anchor_x: 320,
                anchor_y: 0,
            },
        )
        .expect("应成功避让旧线并连上旧卡片");

        assert_eq!(summary.added_edges, 2);
        // 旧卡片坐标 1px 都不动
        let old1 = out.nodes().iter().find(|n| n.id == "old1").unwrap();
        let old2 = out.nodes().iter().find(|n| n.id == "old2").unwrap();
        assert_eq!((old1.x, old1.y), (0, 0));
        assert_eq!((old2.x, old2.y), (700, 0));

        // 整张画布（包括原有旧边 old1->old2 以及新建边）零线穿卡、零卡压线！
        assert_eq!(
            count_edge_card_collisions(&out),
            0,
            "新拖入卡片不得压在旧连线上，且跨新旧双链边不得穿过任何卡片"
        );
    }

    #[test]
    fn optimize_layout_untangles_cross_card_edges_for_selected_cards() {
        // 复现用户截图同款场景：3 张横向并排卡片（3、2、Task 高卡）+ 跨中间卡穿卡连线 + 反拧旧端口
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            Node::new("n3", 0, 0, 300, 90, NodeKind::Text { text: "3".into() }),
            Node::new("n2", 330, 0, 300, 90, NodeKind::Text { text: "2".into() }),
            Node::new(
                "ntask",
                660,
                0,
                360,
                280,
                NodeKind::Text {
                    text: "Task In Canvas".into(),
                },
            ),
        ]);
        let mut e1 = Edge::new("e1", "n3", "n2");
        e1.from_side = Some(Side::Bottom);
        e1.to_side = Some(Side::Bottom);
        let mut e2 = Edge::new("e2", "n2", "ntask");
        e2.from_side = Some(Side::Right);
        e2.to_side = Some(Side::Left);
        let mut e3 = Edge::new("e3", "n3", "ntask");
        e3.from_side = Some(Side::Right);
        e3.to_side = Some(Side::Left);
        canvas.edges_mut().extend([e1, e2, e3]);

        // 优化前跨层边 e3 (n3 -> ntask) 直接横穿中间卡片 n2
        assert!(count_edge_card_collisions(&canvas) > 0);

        let (out, summary) = optimize_layout(
            &canvas,
            &["n3".into(), "n2".into(), "ntask".into()],
            &OptimizeLayoutOptions {
                gap: 24,
                padding: 24,
                columns: 0,
                fit: true,
                order: "visual".into(),
            },
        )
        .expect("应成功执行优化布局");

        assert!(summary.moved_nodes > 0);
        assert!(summary.rerouted_edges > 0);
        assert_eq!(
            count_edge_card_collisions(&out),
            0,
            "优化布局后跨节点连线不应穿过中间卡片"
        );
    }

    #[test]
    fn optimize_layout_fits_single_selected_group_and_preserves_special_line_type() {
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            Node::new(
                "g1",
                100,
                100,
                900,
                400,
                NodeKind::Group {
                    label: Some("流程组".into()),
                    background: None,
                    background_style: None,
                },
            ),
            Node::new("a", 130, 160, 220, 100, NodeKind::Text { text: "A".into() }),
            Node::new("b", 380, 160, 220, 100, NodeKind::Text { text: "B".into() }),
            Node::new("c", 630, 160, 220, 100, NodeKind::Text { text: "C".into() }),
        ]);
        let mut e1 = Edge::new("ea", "a", "b");
        e1.from_side = Some(Side::Left);
        e1.to_side = Some(Side::Right);
        e1.extra
            .insert("lineType".to_owned(), json!("cs-line-straight"));
        let mut e2 = Edge::new("eb", "b", "c");
        e2.from_side = Some(Side::Right);
        e2.to_side = Some(Side::Left);
        let mut e3 = Edge::new("ec", "a", "c");
        e3.from_side = Some(Side::Right);
        e3.to_side = Some(Side::Left);
        canvas.edges_mut().extend([e1, e2, e3]);

        let (out, summary) = optimize_layout(
            &canvas,
            &["g1".into()],
            &OptimizeLayoutOptions {
                gap: 24,
                padding: 28,
                columns: 0,
                fit: true,
                order: "visual".into(),
            },
        )
        .expect("单选分组应优化组内布局并适配组框");

        assert!(summary.moved_nodes > 0);
        assert_eq!(count_edge_card_collisions(&out), 0);
        // 保留用户显式直线样式
        let out_e1 = out.edges().iter().find(|e| e.id == "ea").unwrap();
        assert_eq!(
            out_e1.extra.get("lineType").and_then(|v| v.as_str()),
            Some("cs-line-straight")
        );
        // 组框完整包住所有组内卡片且保留 padding + 标题高度
        let group = out.nodes().iter().find(|n| n.id == "g1").unwrap();
        for id in ["a", "b", "c"] {
            let n = out.nodes().iter().find(|x| x.id == id).unwrap();
            assert!(n.x >= group.x + 28);
            assert!(n.y >= group.y + 28 + GROUP_TITLE_HEIGHT);
            assert!(n.x + n.width <= group.x + group.width - 28);
            assert!(n.y + n.height <= group.y + group.height - 28);
        }
    }
}
