//! 画布的世界坐标交互。显示状态和撤销记录与标准 JSON Canvas 文档分离。
#![forbid(unsafe_code)]

mod commands;
mod history;
mod hit;
mod link;
mod route;
mod snap;
mod transform;

use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::hash::Hash;

use animation::{Point, Rect, Spring, nearest_anchor};
use canvas_schema::{Canvas, NodeKind, Side as SchemaSide};
pub use commands::Clipboard;
use history::Change;
use link::{Anchor, Wire};
pub use route::round_corners;
pub use snap::SnapSettings;
use transform::{Transform, bounds, encloses};

const HISTORY_LIMIT: usize = 64;
const HANDLE_RADIUS: f64 = 9.0;
const TAP_DISTANCE: f64 = 3.0;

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
    Marquee { area: Option<Rect>, additive: bool },
    Wire(Wire),
    Press,
}

struct Gesture {
    origin: Point,
    before: Selection,
    before_edge: Option<usize>,
    bypass_snap: bool,
    action: Action,
}

enum Handle {
    Corner(usize),
    Port(Anchor),
}

#[derive(Default)]
pub struct Scene {
    /// 可直接修改文字、颜色等内容。新增节点用 add；替换文档时重新构造 Scene。
    pub canvas: Canvas,
    pub snap: SnapSettings,
    indices: HashMap<String, usize>,
    selection: Selection,
    selected_edge: Option<usize>,
    emphasis: Tracks<usize>,
    folds: Tracks<usize>,
    magnets: Tracks<Anchor>,
    parents: Vec<Option<usize>>,
    owners: Vec<usize>,
    mm_hidden: HashMap<usize, usize>,
    mm_counts: HashMap<usize, usize>,
    mm_sides: HashMap<usize, Vec<SchemaSide>>,
    gesture: Option<Gesture>,
    history: VecDeque<Change>,
    future: VecDeque<Change>,
    animating: bool,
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
        scene.sync_mindmap_folds();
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
            .is_some_and(|n| n.extra.get("collapsed").and_then(|v| v.as_bool()) == Some(true))
    }

    pub fn mindmap_hidden_count(&self, index: usize) -> usize {
        self.mm_counts.get(&index).copied().unwrap_or(0)
    }

    pub fn mindmap_parent_sides(&self, index: usize) -> &[SchemaSide] {
        self.mm_sides.get(&index).map_or(&[], Vec::as_slice)
    }

    /// 根据 JSON Canvas 节点扩展字段 `collapsed: true` 构建无环森林，同步脑图子树折叠映射。
    pub fn sync_mindmap_folds(&mut self) {
        self.mm_hidden.clear();
        self.mm_counts.clear();
        self.mm_sides.clear();
        let nodes = self.canvas.nodes();
        let n_len = nodes.len();
        if n_len == 0 {
            return;
        }
        let mut outgoing: Vec<Vec<(usize, Option<SchemaSide>)>> = vec![Vec::new(); n_len];
        let mut incoming_non_group: Vec<Vec<(usize, bool)>> = vec![Vec::new(); n_len];
        for e in self.canvas.edges() {
            if e.from_node == e.to_node {
                continue;
            }
            let (Some(&a), Some(&b)) =
                (self.indices.get(&e.from_node), self.indices.get(&e.to_node))
            else {
                continue;
            };
            outgoing[a].push((b, e.from_side));
            if !matches!(nodes[a].kind, NodeKind::Group { .. }) {
                incoming_non_group[b].push((a, e.from_side.is_some() && e.to_side.is_some()));
            }
        }
        // 构建无环生成森林
        let mut visited = vec![false; n_len];
        let mut parent: Vec<Option<usize>> = vec![None; n_len];
        let mut children: Vec<Vec<(usize, Option<SchemaSide>)>> = vec![Vec::new(); n_len];
        let bfs = |root: usize,
                   visited: &mut [bool],
                   parent: &mut [Option<usize>],
                   children: &mut [Vec<(usize, Option<SchemaSide>)>]| {
            if visited[root] {
                return;
            }
            visited[root] = true;
            let mut q = VecDeque::from([root]);
            while let Some(u) = q.pop_front() {
                for &(v, side) in &outgoing[u] {
                    if visited[v] || matches!(nodes[v].kind, NodeKind::Group { .. }) {
                        continue;
                    }
                    visited[v] = true;
                    parent[v] = Some(u);
                    children[u].push((v, side));
                    q.push_back(v);
                }
            }
        };
        for (i, node) in nodes.iter().enumerate() {
            if !matches!(node.kind, NodeKind::Group { .. }) && incoming_non_group[i].is_empty() {
                bfs(i, &mut visited, &mut parent, &mut children);
            }
        }
        let mut rem: Vec<usize> = (0..n_len)
            .filter(|&i| !visited[i] && !matches!(nodes[i].kind, NodeKind::Group { .. }))
            .collect();
        rem.sort_by(|&a, &b| {
            let ad = incoming_non_group[a].iter().any(|&(_, d)| d);
            let bd = incoming_non_group[b].iter().any(|&(_, d)| d);
            ad.cmp(&bd)
                .then_with(|| nodes[a].x.cmp(&nodes[b].x))
                .then_with(|| nodes[a].y.cmp(&nodes[b].y))
        });
        for i in rem {
            bfs(i, &mut visited, &mut parent, &mut children);
        }

        for (i, kids) in children.iter().enumerate() {
            if kids.is_empty() || matches!(nodes[i].kind, NodeKind::Group { .. }) {
                continue;
            }
            let mut sides = Vec::new();
            for &(child, explicit) in kids {
                let side = explicit.unwrap_or_else(|| {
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
                || children[i].is_empty()
            {
                continue;
            }
            let mut desc = HashSet::new();
            let mut stack: Vec<usize> = children[i].iter().map(|&(c, _)| c).collect();
            while let Some(u) = stack.pop() {
                if desc.insert(u) {
                    for &(c, _) in &children[u] {
                        stack.push(c);
                    }
                }
            }
            self.mm_counts.insert(i, desc.len());
            let mut depth = 0usize;
            let mut cur = i;
            while let Some(p) = parent[cur] {
                depth += 1;
                cur = p;
            }
            folded.push((depth, i));
        }
        folded.sort_by_key(|&(depth, _)| depth);
        for (_, ancestor) in folded {
            let mut stack: Vec<usize> = children[ancestor].iter().map(|&(c, _)| c).collect();
            while let Some(u) = stack.pop() {
                self.mm_hidden.entry(u).or_insert(ancestor);
                for &(c, _) in &children[u] {
                    stack.push(c);
                }
            }
        }
    }

    // 线性计算最外层代理组，复用已走过的父链，连线每帧只需两次索引查找。
    fn update_owners(&mut self) {
        self.sync_mindmap_folds();
        self.owners.clear();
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
        self.owner(index) != index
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
            if !self.collapsed(i)
                && at.distance(Point::new(r.x + r.width, r.y + r.height)) <= radius
            {
                return Some(Handle::Corner(i));
            }
            if let Some(side) = nearest_anchor(r, at, radius)
                && (!line || r.center().distance(r.anchor(side)) > radius)
            {
                return Some(Handle::Port((i, side)));
            }
        }
        None
    }

    pub fn control_at(&self, at: Point, zoom: f64) -> bool {
        self.handle(at, zoom).is_some()
    }

    fn action(&self) -> Option<&Action> {
        self.gesture.as_ref().map(|g| &g.action)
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

    /// 参考线均为世界坐标。竖线固定 x，横线固定 y，末两项为另一轴上的起终点。
    pub fn guides(&self) -> impl Iterator<Item = (bool, f64, f64, f64)> + '_ {
        let guides = match self.action() {
            Some(Action::Transform(t)) => t.guides.as_slice(),
            _ => &[],
        };
        guides.iter().flatten().copied()
    }

    /// 每次移动或松开指针前更新临时开关。手势结束时自动销毁，不影响用户偏好。
    pub fn bypass_snap(&mut self, bypass: bool) {
        if let Some(drag) = &mut self.gesture {
            drag.bypass_snap = bypass;
        }
    }

    /// 调用方处理相机平移。这里的坐标都是世界坐标，交互半径按屏幕点计算。
    pub fn down(&mut self, at: Point, zoom: f64, shift: bool) {
        self.cancel();
        if !at.is_finite() || !zoom.is_finite() || zoom <= 0.0 {
            return;
        }
        let before = self.selection.clone();
        let before_edge = self.selected_edge;
        let hit = self.hit_at(at, zoom);
        let action = match (self.handle(at, zoom), hit) {
            (Some(Handle::Corner(i)), _) => Action::Transform(Transform::new(self, i, true)),
            (Some(Handle::Port(pin)), _) => Action::Wire(Wire::new(self, pin, at, shift)),
            (None, node)
                if node.is_none_or(|i| {
                    matches!(self.canvas.nodes()[i].kind, NodeKind::Group { .. })
                }) && let Some(edge) = self.hit_edge(at, zoom) =>
            {
                self.select_edge(edge);
                Action::Press
            }
            (None, node) => match node {
                Some(i) if shift && self.selected(i) => {
                    let mut next = before.clone();
                    next.remove(&i);
                    self.set_selection(next);
                    Action::Press
                }
                Some(i) => {
                    if shift {
                        let mut next = before.clone();
                        next.insert(i);
                        self.set_selection(next);
                    } else if !self.selected(i) {
                        self.select(i);
                    }
                    Action::Transform(Transform::new(self, i, false))
                }
                None => {
                    if !shift {
                        self.clear_selection();
                    }
                    Action::Marquee {
                        area: None,
                        additive: shift,
                    }
                }
            },
        };
        self.gesture = Some(Gesture {
            origin: at,
            before,
            before_edge,
            bypass_snap: false,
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
                );
            }
            Action::Marquee { area, additive } => {
                *area = moved.then(|| Rect::new(drag.origin.x, drag.origin.y, delta.x, delta.y));
                let mut next = if *additive {
                    drag.before.clone()
                } else {
                    Selection::new()
                };
                if let Some(rect) = area {
                    next.extend(
                        (0..self.canvas.nodes().len()).filter(|&i| {
                            !self.hidden(i) && rect.contains_rect(self.visual_bounds(i))
                        }),
                    );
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
        if !at.is_finite() || !zoom.is_finite() || zoom <= 0.0 {
            self.cancel();
            return false;
        }
        self.move_to(at, zoom);
        let Some(drag) = self.gesture.take() else {
            return false;
        };
        match drag.action {
            Action::Transform(t) if t.changed(&self.canvas) => {
                self.record(Change::Geometry(t.initial));
                true
            }
            Action::Wire(w) => w.commit(
                self,
                zoom,
                (at - drag.origin).length() * zoom >= TAP_DISTANCE,
            ),
            _ => false,
        }
    }

    pub fn cancel(&mut self) {
        let Some(drag) = self.gesture.take() else {
            return;
        };
        match drag.action {
            Action::Transform(mut t) => transform::Pose::swap(&mut self.canvas, &mut t.initial),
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
        active |= step(&mut self.folds, dt_secs);
        active |= step(&mut self.magnets, dt_secs);
        if let Some(drag) = &mut self.gesture {
            match &mut drag.action {
                Action::Transform(t) => active |= t.tick(dt_secs),
                Action::Wire(w) => active |= w.tick(dt_secs),
                _ => {}
            }
        }
        self.animating = active;
        active
    }
}
