//! 画布的世界坐标交互。显示状态和撤销记录与标准 JSON Canvas 文档分离。
#![forbid(unsafe_code)]

mod commands;
mod history;
mod hit;
mod link;
mod route;
mod snap;
mod spatial;
mod transform;

use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::hash::Hash;

use animation::{Point, Rect, Spring, nearest_anchor};
use canvas_schema::{Canvas, NodeKind, Side as SchemaSide, ext};
pub use commands::Clipboard;
use history::Change;
use link::{Anchor, Wire};
pub use route::{
    CSM_LINE_STYLE_KEY, CSM_LINE_THICKNESS_KEY, CSM_LINE_TYPE_KEY, EDGE_STYLE_KEY, EdgeDash,
    EdgeShape, EdgeStyle, EdgeThickness, polyline_midpoint, round_corners,
};
pub use snap::{GuideKind, GuideLine, SnapSettings};
use transform::{Transform, bounds, encloses};

const HISTORY_LIMIT: usize = 64;
const HANDLE_RADIUS: f64 = 9.0;
const TAP_DISTANCE: f64 = 3.0;

pub const NODE_HIDDEN_KEY: &str = ext::RUNE_HIDDEN;
pub const GROUP_FOLDED_KEY: &str = ext::RUNE_GROUP_FOLDED;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ResizeMode {
    #[default]
    All,
    Corner,
}

impl ResizeMode {
    pub fn label(self) -> &'static str {
        match self {
            Self::All => "四边与四角自由缩放",
            Self::Corner => "仅右下角手柄",
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Corner => "corner",
        }
    }

    pub fn from_code(raw: &str) -> Option<Self> {
        match raw {
            "all" => Some(Self::All),
            "corner" => Some(Self::Corner),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResizeEdge {
    N,
    S,
    E,
    W,
    Nw,
    Ne,
    Sw,
    Se,
}

impl ResizeEdge {
    /// 返回 `(hx, hy)`：`-1` 表示移动左/上边，`1` 表示移动右/下边，`0` 表示该轴不变。
    pub const fn axes(self) -> (i8, i8) {
        match self {
            Self::N => (0, -1),
            Self::S => (0, 1),
            Self::E => (1, 0),
            Self::W => (-1, 0),
            Self::Nw => (-1, -1),
            Self::Ne => (1, -1),
            Self::Sw => (-1, 1),
            Self::Se => (1, 1),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum MarqueeMode {
    #[default]
    Contain,
    Intersect,
    Direction,
}

impl MarqueeMode {
    pub fn next(self) -> Self {
        match self {
            Self::Contain => Self::Intersect,
            Self::Intersect => Self::Direction,
            Self::Direction => Self::Contain,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Contain => "完全包围",
            Self::Intersect => "触碰相交",
            Self::Direction => "按方向",
        }
    }

    /// 结合拖框水平方向与 Alt 临时反转标志，判定本次框选是否按相交命中。
    pub fn effective_intersect(self, drag_dx: f64, invert: bool) -> bool {
        let base = match self {
            Self::Contain => false,
            Self::Intersect => true,
            Self::Direction => drag_dx < 0.0,
        };
        base ^ invert
    }
}

type Selection = BTreeSet<usize>;
type Tracks<K> = HashMap<K, Spring>;

fn retarget<K: Copy + Eq + Hash>(tracks: &mut Tracks<K>, key: K, on: bool) {
    tracks
        .entry(key)
        .or_insert_with(|| Spring::new(0.0))
        .set_target(u8::from(on) as f64);
}

fn step<K>(tracks: &mut Tracks<K>, dt: f64) -> bool {
    let mut running = false;
    tracks.retain(|_, motion| {
        let active = motion.tick(dt);
        running |= active;
        active || motion.target() > 0.0
    });
    running
}

enum Action {
    Transform(Transform),
    Marquee {
        area: Option<Rect>,
        additive: bool,
        intersect: bool,
    },
    Wire(Wire),
    Press,
}

struct Gesture {
    origin: Point,
    before: Selection,
    before_edge: Option<usize>,
    bypass_snap: bool,
    axis_lock: bool,
    keep_aspect: bool,
    marquee_invert: bool,
    toggle_on_click: Option<usize>,
    action: Action,
}

enum Handle {
    Resize(usize, ResizeEdge),
    Port(Anchor),
}

#[derive(Default)]
struct SpatialCache {
    grid: spatial::SpatialGrid,
    valid: bool,
    max_extra_pad: f64,
    scratch: Vec<usize>,
}

#[derive(Default)]
pub struct Scene {
    /// 可直接修改文字、颜色等内容。新增节点用 add；替换文档时重新构造 Scene。
    pub canvas: Canvas,
    pub snap: SnapSettings,
    pub marquee_mode: MarqueeMode,
    pub resize_mode: ResizeMode,
    indices: HashMap<String, usize>,
    selection: Selection,
    hovered: Option<usize>,
    selected_edge: Option<usize>,
    emphasis: Tracks<usize>,
    folds: Tracks<usize>,
    magnets: Tracks<Anchor>,
    parents: Vec<Option<usize>>,
    owners: Vec<usize>,
    explicit_hidden: HashSet<usize>,
    own_hidden_count: usize,
    fold_gen: u64,
    group_folded_counts: HashMap<usize, usize>,
    mm_hidden: HashMap<usize, usize>,
    mm_counts: HashMap<usize, usize>,
    mm_sides: HashMap<usize, Vec<SchemaSide>>,
    gesture: Option<Gesture>,
    history: VecDeque<Change>,
    future: VecDeque<Change>,
    animating: bool,
    spatial: RefCell<SpatialCache>,
}

impl Scene {
    pub fn new(canvas: Canvas) -> Self {
        let indices = canvas
            .nodes()
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.clone(), i))
            .collect();
        let mut scene = Self {
            parents: vec![None; canvas.nodes().len()],
            canvas,
            indices,
            ..Self::default()
        };
        scene.sync_persisted_group_folds(false);
        scene
    }

    pub fn selected(&self, index: usize) -> bool {
        self.selection.contains(&index)
    }

    pub fn index_of(&self, id: &str) -> Option<usize> {
        self.indices.get(id).copied()
    }

    pub fn selected_indices(&self) -> impl Iterator<Item = usize> + '_ {
        self.selection.iter().copied()
    }

    pub fn clear_selection(&mut self) {
        self.set_selection(Selection::new());
    }

    pub fn select_all(&mut self) {
        self.set_selection(
            (0..self.canvas.nodes().len())
                .filter(|&i| !self.hidden(i))
                .collect(),
        );
    }

    pub fn select_edge(&mut self, index: usize) {
        if self.edge(index).is_some() {
            self.clear_selection();
            self.selected_edge = Some(index);
        }
    }

    pub fn selected_edge(&self) -> Option<usize> {
        self.selected_edge
    }

    pub fn fresh_edge_id(&self) -> String {
        let ids: HashSet<_> = self.canvas.edges().iter().map(|e| e.id.as_str()).collect();
        let mut number = ids.len() + 1;
        let mut key = format!("edge-{number}");
        while ids.contains(key.as_str()) || self.indices.contains_key(&key) {
            number += 1;
            key = format!("edge-{number}");
        }
        key
    }

    pub fn select(&mut self, index: usize) {
        if index < self.canvas.nodes().len() && !self.hidden(index) {
            self.set_selection(Selection::from([index]));
        }
    }

    pub fn select_add(&mut self, index: usize) {
        if index < self.canvas.nodes().len() && !self.hidden(index) {
            let mut next = self.selection.clone();
            next.insert(index);
            self.set_selection(next);
        }
    }

    pub fn toggle_select(&mut self, index: usize) {
        if index < self.canvas.nodes().len() && !self.hidden(index) {
            let mut next = self.selection.clone();
            if !next.remove(&index) {
                next.insert(index);
            }
            self.set_selection(next);
        }
    }

    fn set_selection(&mut self, next: Selection) {
        self.selected_edge = None;
        for &i in self.selection.symmetric_difference(&next) {
            retarget(&mut self.emphasis, i, next.contains(&i));
            self.animating = true;
        }
        self.selection = next;
    }

    pub fn emphasis(&self, index: usize) -> f64 {
        self.emphasis.get(&index).map_or(0.0, Spring::value)
    }

    pub fn collapsed(&self, index: usize) -> bool {
        self.folds.get(&index).is_some_and(|s| s.target() > 0.0)
    }

    pub fn node_own_hidden(&self, index: usize) -> bool {
        self.canvas
            .nodes()
            .get(index)
            .is_some_and(|n| n.extra.get(NODE_HIDDEN_KEY).and_then(|v| v.as_bool()) == Some(true))
    }

    pub fn group_persisted_folded(&self, index: usize) -> bool {
        self.canvas.nodes().get(index).is_some_and(|n| {
            matches!(n.kind, NodeKind::Group { .. })
                && n.extra
                    .get(GROUP_FOLDED_KEY)
                    .and_then(|v| v.as_bool())
                    == Some(true)
        })
    }

    pub fn explicitly_hidden(&self, index: usize) -> bool {
        self.explicit_hidden.contains(&index)
    }

    pub fn own_hidden_count(&self) -> usize {
        self.own_hidden_count
    }

    pub fn fold_generation(&self) -> u64 {
        self.fold_gen
    }

    /// 查询与世界坐标矩形 `area` 相交且未隐藏的节点索引，并严格按文档 Z-order 升序返回。
    pub fn query_visible_indices(&self, area: Rect, out: &mut Vec<usize>) {
        out.clear();
        let len = self.canvas.nodes().len();
        if len == 0 {
            return;
        }
        if len <= 256 {
            for i in 0..len {
                if !self.hidden(i) && self.visual_bounds(i).intersects(area) {
                    out.push(i);
                }
            }
            return;
        }
        self.ensure_spatial();
        let mut cache = self.spatial.borrow_mut();
        cache.grid.query_rect(area, out);
        drop(cache);
        out.retain(|&i| !self.hidden(i) && self.visual_bounds(i).intersects(area));
        out.sort_unstable();
    }

    pub fn group_folded_count(&self, index: usize) -> usize {
        self.group_folded_counts.get(&index).copied().unwrap_or(0)
    }

    /// 依据文档中节点扩展字段 `runeGroupFolded` 重建群组折叠状态与几何归属（加载、替换、撤销/重做调用）。
    pub fn sync_persisted_group_folds(&mut self, animate: bool) {
        let nodes = self.canvas.nodes();
        let mut folded_groups: Vec<(usize, i64)> = nodes
            .iter()
            .enumerate()
            .filter_map(|(i, n)| {
                (matches!(n.kind, NodeKind::Group { .. })
                    && n.extra
                        .get(GROUP_FOLDED_KEY)
                        .and_then(|v| v.as_bool())
                        == Some(true))
                .then_some((i, n.width.max(0) * n.height.max(0)))
            })
            .collect();
        // 先按外层（面积更大）处理，再允许内层群组保留嵌套父链
        folded_groups.sort_by_key(|a| std::cmp::Reverse(a.1));
        self.parents.clear();
        self.parents.resize(nodes.len(), None);
        if animate {
            let folded_set: HashSet<usize> = folded_groups.iter().map(|&(i, _)| i).collect();
            for (&i, s) in &mut self.folds {
                if !folded_set.contains(&i) {
                    s.set_target(0.0);
                }
            }
            for &(gi, _) in &folded_groups {
                retarget(&mut self.folds, gi, true);
            }
            self.animating = true;
        } else {
            self.folds.clear();
            for &(gi, _) in &folded_groups {
                self.folds.insert(gi, Spring::new(1.0));
            }
        }
        // 子组先挂进更小包含组，再逐层向上（由 `update_owners` 计算最外层可见代理）
        let mut inner_first = folded_groups.clone();
        inner_first.reverse();
        for (gi, _) in inner_first {
            for (i, parent) in self.parents.iter_mut().enumerate() {
                if parent.is_none() && encloses(nodes, gi, i) {
                    *parent = Some(gi);
                }
            }
        }
        self.update_owners();
    }

    pub fn toggle_group(&mut self, index: usize) {
        if self.hidden(index)
            || !self
                .canvas
                .nodes()
                .get(index)
                .is_some_and(|n| matches!(n.kind, NodeKind::Group { .. }))
        {
            return;
        }
        self.cancel();
        let fold = !self.collapsed(index);
        // 只在折叠时记录几何包含关系。之后经过组原区域的节点仍然可见。
        // 只把当前可见的根节点挂到同样可见的组上，嵌套组可独立展开。
        let nodes = self.canvas.nodes();
        for (i, parent) in self.parents.iter_mut().enumerate() {
            if fold && parent.is_none() && encloses(nodes, index, i) {
                *parent = Some(index);
            } else if !fold && *parent == Some(index) {
                *parent = None;
            }
        }
        retarget(&mut self.folds, index, fold);
        self.animating = true;
        self.update_owners();
    }

    pub fn mindmap_collapsed(&self, index: usize) -> bool {
        self.canvas
            .nodes()
            .get(index)
            .is_some_and(|n| ext::get_bool(&n.extra, ext::NODE_COLLAPSED))
    }

    pub fn mindmap_hidden_count(&self, index: usize) -> usize {
        self.mm_counts.get(&index).copied().unwrap_or(0)
    }

    pub fn mindmap_parent_sides(&self, index: usize) -> &[SchemaSide] {
        self.mm_sides.get(&index).map_or(&[], Vec::as_slice)
    }

    /// 复用 `canvas_kit::mindmap::Forest` 无环森林，同步脑图子树折叠映射与挂件方向。
    pub fn sync_mindmap_folds(&mut self) {
        self.mm_hidden.clear();
        self.mm_counts.clear();
        self.mm_sides.clear();
        let nodes = self.canvas.nodes();
        let n_len = nodes.len();
        if n_len == 0 {
            return;
        }
        let edges = self.canvas.edges();
        let forest = canvas_kit::mindmap::Forest::build(&self.canvas);

        for (i, child_edges) in forest.children.iter().enumerate() {
            if child_edges.is_empty() || matches!(nodes[i].kind, NodeKind::Group { .. }) {
                continue;
            }
            let mut sides = Vec::new();
            for &ei in child_edges {
                let Some(edge) = edges.get(ei) else {
                    continue;
                };
                let Some(&child) = forest.by_id.get(&edge.to_node) else {
                    continue;
                };
                let side = edge.from_side.unwrap_or_else(|| {
                    let dx = (nodes[child].x + nodes[child].width / 2)
                        - (nodes[i].x + nodes[i].width / 2);
                    let dy = (nodes[child].y + nodes[child].height / 2)
                        - (nodes[i].y + nodes[i].height / 2);
                    if dx.abs() >= dy.abs() {
                        if dx >= 0 {
                            SchemaSide::Right
                        } else {
                            SchemaSide::Left
                        }
                    } else if dy >= 0 {
                        SchemaSide::Bottom
                    } else {
                        SchemaSide::Top
                    }
                });
                if !sides.contains(&side) {
                    sides.push(side);
                }
            }
            self.mm_sides.insert(i, sides);
        }

        // 按深度从外到内收集折叠后代
        let mut folded: Vec<(usize, usize)> = Vec::new();
        for i in 0..n_len {
            if matches!(nodes[i].kind, NodeKind::Group { .. })
                || !self.mindmap_collapsed(i)
                || forest.children[i].is_empty()
            {
                continue;
            }
            let sub = forest.subtree(&self.canvas, i);
            let desc_count = sub.len().saturating_sub(1);
            if desc_count == 0 {
                continue;
            }
            self.mm_counts.insert(i, desc_count);
            let mut depth = 0usize;
            let mut cur = i;
            while let Some(&pei) = forest.parent_edge.get(&cur) {
                let Some(p) = edges
                    .get(pei)
                    .and_then(|e| forest.by_id.get(&e.from_node).copied())
                else {
                    break;
                };
                depth += 1;
                cur = p;
            }
            folded.push((depth, i));
        }
        folded.sort_by_key(|&(depth, _)| depth);
        for (_, ancestor) in folded {
            for u in forest.subtree(&self.canvas, ancestor) {
                if u != ancestor {
                    self.mm_hidden.entry(u).or_insert(ancestor);
                }
            }
        }
    }

    fn sync_explicit_hidden(&mut self) {
        self.explicit_hidden.clear();
        self.own_hidden_count = 0;
        let nodes = self.canvas.nodes();
        let mut hidden_groups = Vec::new();
        for (i, n) in nodes.iter().enumerate() {
            if n.extra
                .get(NODE_HIDDEN_KEY)
                .and_then(|v| v.as_bool())
                == Some(true)
            {
                self.own_hidden_count += 1;
                self.explicit_hidden.insert(i);
                if matches!(n.kind, NodeKind::Group { .. }) {
                    hidden_groups.push(i);
                }
            }
        }
        if !hidden_groups.is_empty() {
            for i in 0..nodes.len() {
                if !self.explicit_hidden.contains(&i)
                    && hidden_groups.iter().any(|&gi| encloses(nodes, gi, i))
                {
                    self.explicit_hidden.insert(i);
                }
            }
        }
    }

    // 线性计算最外层代理组，复用已走过的父链，连线每帧只需两次索引查找。
    fn update_owners(&mut self) {
        self.fold_gen = self.fold_gen.wrapping_add(1);
        self.invalidate_spatial();
        self.sync_explicit_hidden();
        self.sync_mindmap_folds();
        self.owners.clear();
        self.group_folded_counts.clear();
        if self.folds.is_empty() {
            let visible_selection: Selection = self
                .selected_indices()
                .filter(|&i| !self.hidden(i))
                .collect();
            if visible_selection.len() != self.selection.len() {
                self.set_selection(visible_selection);
            }
            return;
        }
        self.owners.resize(self.parents.len(), usize::MAX);
        let mut path = Vec::new();
        for i in 0..self.parents.len() {
            let mut root = i;
            while self.owners[root] == usize::MAX {
                let Some(parent) = self.parents[root] else {
                    self.owners[root] = root;
                    break;
                };
                path.push(root);
                root = parent;
            }
            for child in path.drain(..) {
                self.owners[child] = self.owners[root];
            }
        }
        // 统计每个折叠群组包含的节点数
        let nodes = self.canvas.nodes();
        for (&gi, s) in &self.folds {
            if s.target() > 0.0 && gi < nodes.len() {
                let count = (0..nodes.len()).filter(|&i| encloses(nodes, gi, i)).count();
                self.group_folded_counts.insert(gi, count);
            }
        }
        self.set_selection(
            self.selected_indices()
                .filter(|&i| !self.hidden(i))
                .collect(),
        );
    }

    fn owner(&self, index: usize) -> usize {
        let group_owner = self.owners.get(index).copied().unwrap_or(index);
        if group_owner != index {
            return group_owner;
        }
        self.mm_hidden.get(&index).copied().unwrap_or(index)
    }

    pub fn hidden(&self, index: usize) -> bool {
        self.explicit_hidden.contains(&index) || self.owner(index) != index
    }

    pub fn rect(&self, index: usize) -> Rect {
        let Some(node) = self.canvas.nodes().get(index) else {
            return Rect::default();
        };
        let mut rect = bounds(node);
        if let Some(s) = self.folds.get(&index) {
            rect.height -= (rect.height - 40.0).max(0.0) * s.value();
        }
        if let Some(Action::Transform(t)) = self.action() {
            t.interpolate(index, &mut rect);
        }
        rect
    }

    pub fn set_hovered(&mut self, index: Option<usize>) {
        self.hovered = index.filter(|&i| i < self.canvas.nodes().len() && !self.hidden(i));
    }

    pub fn hovered(&self) -> Option<usize> {
        self.hovered
    }

    fn port_at(&self, i: usize, at: Point, zoom: f64) -> Option<Handle> {
        let r = self.rect(i);
        let line = hit::linear(&self.canvas.nodes()[i]);
        let extent = if line {
            r.width.max(r.height)
        } else {
            r.width.min(r.height)
        };
        let radius = (HANDLE_RADIUS / zoom).min(extent * 0.35);
        if let Some(side) = nearest_anchor(r, at, radius)
            && (!line || r.center().distance(r.anchor(side)) > radius)
        {
            return Some(Handle::Port((i, side)));
        }
        None
    }

    fn resize_on_node(&self, i: usize, at: Point, zoom: f64) -> Option<ResizeEdge> {
        let node = self.canvas.nodes().get(i)?;
        if self.collapsed(i)
            || node
                .extra
                .get(ext::RUNE_FOLDED)
                .and_then(|v| v.as_bool())
                == Some(true)
        {
            return None;
        }
        let r = self.rect(i);
        let line = hit::linear(node);
        let extent = if line {
            r.width.max(r.height)
        } else {
            r.width.min(r.height)
        };
        let radius = (HANDLE_RADIUS / zoom).min(extent * 0.35);
        // 先检查右下角（始终可用）
        if at.distance(Point::new(r.x + r.width, r.y + r.height)) <= radius {
            return Some(ResizeEdge::Se);
        }
        if self.resize_mode != ResizeMode::All || line {
            return None;
        }
        let show_all_corners = r.width.min(r.height) * zoom >= 28.0;
        if show_all_corners {
            for (pt, edge) in [
                (Point::new(r.x, r.y), ResizeEdge::Nw),
                (Point::new(r.x + r.width, r.y), ResizeEdge::Ne),
                (Point::new(r.x, r.y + r.height), ResizeEdge::Sw),
            ] {
                if at.distance(pt) <= radius {
                    return Some(edge);
                }
            }
        }
        // 四条边缘缩放热区（避开四边中点的连线端口，由调用方优先判定端口）。
        let band = (6.0 / zoom).min(r.width.min(r.height) * 0.22);
        let in_x = at.x >= r.x - band && at.x <= r.x + r.width + band;
        let in_y = at.y >= r.y - band && at.y <= r.y + r.height + band;
        if in_x && (at.y - r.y).abs() <= band {
            return Some(ResizeEdge::N);
        }
        if in_x && (at.y - (r.y + r.height)).abs() <= band {
            return Some(ResizeEdge::S);
        }
        if in_y && (at.x - r.x).abs() <= band {
            return Some(ResizeEdge::W);
        }
        if in_y && (at.x - (r.x + r.width)).abs() <= band {
            return Some(ResizeEdge::E);
        }
        None
    }

    /// 检测给定世界坐标是否命中已选节点的缩放手柄，供桌面端切换系统缩放光标。
    pub fn resize_handle_at(&self, at: Point, zoom: f64) -> Option<(usize, ResizeEdge)> {
        match self.handle(at, zoom) {
            Some(Handle::Resize(i, edge)) => Some((i, edge)),
            _ => None,
        }
    }

    fn handle(&self, at: Point, zoom: f64) -> Option<Handle> {
        for &i in self.selection.iter().rev() {
            let r = self.rect(i);
            // 缩小时保留节点中心用于移动，避免手柄遮住整个节点。
            let line = hit::linear(&self.canvas.nodes()[i]);
            let extent = if line {
                r.width.max(r.height)
            } else {
                r.width.min(r.height)
            };
            let radius = (HANDLE_RADIUS / zoom).min(extent * 0.35);
            // 优先匹配右下角与四个连线端口，避免四边缩放热区抢占端口拉线。
            if !self.collapsed(i)
                && self.canvas.nodes()[i]
                    .extra
                    .get(ext::RUNE_FOLDED)
                    .and_then(|v| v.as_bool())
                    != Some(true)
                && at.distance(Point::new(r.x + r.width, r.y + r.height)) <= radius
            {
                return Some(Handle::Resize(i, ResizeEdge::Se));
            }
            if let Some(side) = nearest_anchor(r, at, radius)
                && (!line || r.center().distance(r.anchor(side)) > radius)
            {
                return Some(Handle::Port((i, side)));
            }
            if let Some(edge) = self.resize_on_node(i, at, zoom) {
                return Some(Handle::Resize(i, edge));
            }
        }
        if let Some(i) = self.hovered
            && i < self.canvas.nodes().len()
            && !self.hidden(i)
            && !self.selection.contains(&i)
        {
            return self.port_at(i, at, zoom);
        }
        None
    }

    pub fn control_at(&self, at: Point, zoom: f64) -> bool {
        self.handle(at, zoom).is_some()
    }

    fn action(&self) -> Option<&Action> {
        self.gesture.as_ref().map(|g| &g.action)
    }

    pub(crate) fn invalidate_spatial(&self) {
        self.spatial.borrow_mut().valid = false;
    }

    pub(crate) fn ensure_spatial(&self) {
        let mut cache = self.spatial.borrow_mut();
        if cache.valid {
            return;
        }
        let nodes = self.canvas.nodes();
        let mut max_extra_pad = 0.0_f64;
        for (i, node) in nodes.iter().enumerate() {
            if !self.hidden(i) {
                max_extra_pad = max_extra_pad.max(hit::extra_hit_pad(node));
            }
        }
        cache.grid.rebuild(nodes.len(), |i| {
            (!self.hidden(i)).then(|| self.visual_bounds(i))
        });
        cache.max_extra_pad = max_extra_pad;
        cache.valid = true;
    }

    pub fn dragging(&self) -> bool {
        self.gesture.is_some()
    }

    pub fn marquee(&self) -> Option<Rect> {
        match self.action() {
            Some(Action::Marquee { area, .. }) => *area,
            _ => None,
        }
    }

    pub fn marquee_intersect(&self) -> bool {
        match self.action() {
            Some(Action::Marquee { intersect, .. }) => *intersect,
            _ => false,
        }
    }

    /// 参考线均为世界坐标。竖线固定 x，横线固定 y，末两项为另一轴上的起终点。
    pub fn guides(&self) -> impl Iterator<Item = (bool, f64, f64, f64)> + '_ {
        self.guides_detailed()
            .map(|g| (g.vertical, g.axis, g.start, g.end))
    }

    /// 带类型区分（边缘 / 中心 / 网格）的参考线，支持同轴边缘与中心同时展示。
    pub fn guides_detailed(&self) -> impl Iterator<Item = GuideLine> + '_ {
        let guides = match self.action() {
            Some(Action::Transform(t)) => t.guides.as_slice(),
            _ => &[],
        };
        guides.iter().flat_map(|list| list.iter().copied())
    }

    /// 每次移动或松开指针前更新临时开关。手势结束时自动销毁，不影响用户偏好。
    pub fn bypass_snap(&mut self, bypass: bool) {
        if let Some(drag) = &mut self.gesture {
            drag.bypass_snap = bypass;
        }
    }

    /// 更新当前拖拽手势的实时修饰键意图（绕过吸附、平移正交锁定、缩放等比锁定、框选相交反转）。
    pub fn set_drag_modifiers(
        &mut self,
        bypass_snap: bool,
        axis_lock: bool,
        keep_aspect: bool,
        marquee_invert: bool,
    ) {
        if let Some(drag) = &mut self.gesture {
            drag.bypass_snap = bypass_snap;
            drag.axis_lock = axis_lock;
            drag.keep_aspect = keep_aspect;
            drag.marquee_invert = marquee_invert;
        }
    }

    /// 调用方处理相机平移。这里的坐标都是世界坐标，交互半径按屏幕点计算。
    pub fn down(&mut self, at: Point, zoom: f64, shift: bool) {
        self.down_with_mods(at, zoom, shift, shift);
    }

    /// 区分累加多选（Shift/Ctrl）与端口重连（仅 Shift && !Ctrl），避免 Ctrl+拖端口误重连。
    pub fn down_with_mods(&mut self, at: Point, zoom: f64, additive: bool, reconnect: bool) {
        self.cancel();
        if !at.is_finite() || !zoom.is_finite() || zoom <= 0.0 {
            return;
        }
        let before = self.selection.clone();
        let before_edge = self.selected_edge;
        let hit = self.hit_at(at, zoom);
        let mut toggle_on_click = None;
        let action = match (self.handle(at, zoom), hit) {
            (Some(Handle::Resize(i, edge)), _) => {
                Action::Transform(Transform::new(self, i, Some(edge)))
            }
            (Some(Handle::Port(pin)), _) => Action::Wire(Wire::new(self, pin, at, reconnect)),
            (None, node)
                if node.is_none_or(|i| {
                    matches!(self.canvas.nodes()[i].kind, NodeKind::Group { .. })
                }) && let Some(edge) = self.hit_edge(at, zoom) =>
            {
                self.select_edge(edge);
                Action::Press
            }
            (None, node) => match node {
                Some(i) if additive && self.selected(i) => {
                    // 延后到松手未发生拖动时再反选，确保已选节点同样可直接 Shift/Ctrl 拖动。
                    toggle_on_click = Some(i);
                    Action::Transform(Transform::new(self, i, None))
                }
                Some(i) => {
                    if additive {
                        let mut next = before.clone();
                        next.insert(i);
                        self.set_selection(next);
                    } else if !self.selected(i) {
                        self.select(i);
                    }
                    Action::Transform(Transform::new(self, i, None))
                }
                None => {
                    if !additive {
                        self.clear_selection();
                    }
                    Action::Marquee {
                        area: None,
                        additive,
                        intersect: self.marquee_mode.effective_intersect(0.0, false),
                    }
                }
            },
        };
        self.gesture = Some(Gesture {
            origin: at,
            before,
            before_edge,
            bypass_snap: false,
            axis_lock: false,
            keep_aspect: false,
            marquee_invert: false,
            toggle_on_click,
            action,
        });
    }

    pub fn move_to(&mut self, at: Point, zoom: f64) {
        if !at.is_finite() || !zoom.is_finite() || zoom <= 0.0 {
            return;
        }
        let Some(mut drag) = self.gesture.take() else {
            return;
        };
        let delta = at - drag.origin;
        let moved = delta.length() * zoom >= TAP_DISTANCE;
        let settings = self.snap.effective(drag.bypass_snap);
        match &mut drag.action {
            Action::Transform(t) => {
                t.apply(
                    self,
                    if moved { delta } else { Point::ZERO },
                    zoom,
                    settings,
                    drag.axis_lock,
                    drag.keep_aspect,
                );
                self.invalidate_spatial();
            }
            Action::Marquee {
                area,
                additive,
                intersect,
            } => {
                *intersect = self
                    .marquee_mode
                    .effective_intersect(delta.x, drag.marquee_invert);
                *area = moved.then(|| Rect::new(drag.origin.x, drag.origin.y, delta.x, delta.y));
                let mut next = if *additive {
                    drag.before.clone()
                } else {
                    Selection::new()
                };
                if let Some(rect) = area {
                    let hit_intersect = *intersect;
                    let norm = Rect::new(
                        rect.x.min(rect.x + rect.width),
                        rect.y.min(rect.y + rect.height),
                        rect.width.abs(),
                        rect.height.abs(),
                    );
                    if self.canvas.nodes().len() >= 24 {
                        self.ensure_spatial();
                        let mut candidates = Vec::new();
                        {
                            let mut cache = self.spatial.borrow_mut();
                            cache.grid.query_rect(norm, &mut candidates);
                        }
                        next.extend(candidates.into_iter().filter(|&i| {
                            if self.hidden(i) {
                                return false;
                            }
                            let b = self.visual_bounds(i);
                            if hit_intersect {
                                norm.intersects(b)
                            } else {
                                norm.contains_rect(b)
                            }
                        }));
                    } else {
                        next.extend((0..self.canvas.nodes().len()).filter(|&i| {
                            if self.hidden(i) {
                                return false;
                            }
                            let b = self.visual_bounds(i);
                            if hit_intersect {
                                norm.intersects(b)
                            } else {
                                norm.contains_rect(b)
                            }
                        }));
                    }
                }
                self.set_selection(next);
            }
            Action::Wire(w) => w.update(self, at, zoom, moved, settings.snap_ports),
            Action::Press => {}
        }
        self.gesture = Some(drag);
        self.animating = true;
    }

    /// 仅实际写入文档时返回 true。一次连续拖动产生一条撤销记录。
    pub fn up(&mut self, at: Point, zoom: f64) -> bool {
        self.up_with_edges(at, zoom, Vec::new(), None)
    }

    /// 结束手势并在同一条撤销记录中原子应用连线断开/新增（用于拖动断线与拖动自动连线）。
    pub fn up_with_edges(
        &mut self,
        at: Point,
        zoom: f64,
        mut remove_edges: Vec<usize>,
        add_edge: Option<canvas_schema::Edge>,
    ) -> bool {
        if !at.is_finite() || !zoom.is_finite() || zoom <= 0.0 {
            self.cancel();
            return false;
        }
        self.move_to(at, zoom);
        let Some(drag) = self.gesture.take() else {
            return false;
        };
        let moved = (at - drag.origin).length() * zoom >= TAP_DISTANCE;
        match drag.action {
            Action::Transform(t) => {
                if !moved && let Some(i) = drag.toggle_on_click {
                    let mut next = self.selection.clone();
                    next.remove(&i);
                    self.set_selection(next);
                    return false;
                }
                let geom_changed = t.changed(&self.canvas);
                remove_edges.sort_unstable();
                remove_edges.dedup();
                remove_edges.retain(|&idx| idx < self.canvas.edges().len());
                let has_edge_edit = moved && (!remove_edges.is_empty() || add_edge.is_some());
                if !geom_changed && !has_edge_edit {
                    return false;
                }
                if !has_edge_edit {
                    self.record(Change::Geometry(t.initial));
                    return true;
                }
                let mut remove = history::ListEdit::remove(remove_edges);
                let mut removed_edge_list = self.canvas.edges.take();
                // 手动应用 remove + add，并把两者与位移合并到单条 MoveAndEdges 撤销记录中。
                let remove_edit = {
                    let mut list = removed_edge_list.take();
                    remove.flip_for_commit(&mut list);
                    removed_edge_list = list;
                    remove
                };
                let add_start = removed_edge_list.as_ref().map_or(0, Vec::len);
                let mut add = history::ListEdit::append(add_start, add_edge.into_iter().collect());
                add.flip_for_commit(&mut removed_edge_list);
                self.canvas.edges = removed_edge_list;
                self.update_owners();
                self.record(Change::MoveAndEdges {
                    poses: t.initial,
                    remove: remove_edit,
                    add,
                    applied: true,
                });
                true
            }
            Action::Wire(w) => w.commit(self, zoom, moved),
            _ => false,
        }
    }

    pub fn cancel(&mut self) {
        let Some(drag) = self.gesture.take() else {
            return;
        };
        match drag.action {
            Action::Transform(mut t) => {
                transform::Pose::swap(&mut self.canvas, &mut t.initial);
                self.invalidate_spatial();
            }
            Action::Wire(w) => self.release_magnet(w.target),
            _ => {}
        }
        self.set_selection(drag.before);
        self.selected_edge = drag.before_edge;
    }

    pub fn is_animating(&self) -> bool {
        self.animating
    }

    pub fn tick(&mut self, dt_secs: f64) -> bool {
        if !self.animating {
            return false;
        }
        let mut active = step(&mut self.emphasis, dt_secs);
        let folds_active = step(&mut self.folds, dt_secs);
        active |= folds_active;
        active |= step(&mut self.magnets, dt_secs);
        let mut transform_active = false;
        if let Some(drag) = &mut self.gesture {
            match &mut drag.action {
                Action::Transform(t) => {
                    transform_active = t.tick(dt_secs);
                    active |= transform_active;
                }
                Action::Wire(w) => active |= w.tick(dt_secs),
                _ => {}
            }
        }
        if folds_active || transform_active {
            self.invalidate_spatial();
        }
        self.animating = active;
        active
    }
}
