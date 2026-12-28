//! 统一脑图模式引擎（Desktop 与 WASM 共用的单一真相源）：
//! 无环生成森林、五向紧凑布局、子树折叠、兄弟重排、删除焦点交接、树优先+空间最近邻导航、
//! 多级 Markdown 标题拆分与 Markdown 大纲导出。
use std::collections::{HashMap, HashSet, VecDeque};

use canvas_schema::{Canvas, Color, Edge, End, Node, NodeKind, Side, ext};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::fresh_id;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum Direction {
    #[default]
    #[serde(rename = "LR")]
    Lr,
    #[serde(rename = "RL")]
    Rl,
    #[serde(rename = "BI")]
    Bi,
    #[serde(rename = "TB")]
    Tb,
    #[serde(rename = "BT")]
    Bt,
}

impl Direction {
    pub const ALL: [Self; 5] = [Self::Lr, Self::Rl, Self::Bi, Self::Tb, Self::Bt];

    pub fn code(self) -> &'static str {
        match self {
            Self::Lr => "LR",
            Self::Rl => "RL",
            Self::Bi => "BI",
            Self::Tb => "TB",
            Self::Bt => "BT",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Lr => "向右",
            Self::Rl => "向左",
            Self::Bi => "双向",
            Self::Tb => "向下",
            Self::Bt => "向上",
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        match code.to_ascii_uppercase().as_str() {
            "LR" => Some(Self::Lr),
            "RL" => Some(Self::Rl),
            "BI" => Some(Self::Bi),
            "TB" => Some(Self::Tb),
            "BT" => Some(Self::Bt),
            _ => None,
        }
    }

    pub fn from_side(side: Side) -> Self {
        match side {
            Side::Right => Self::Lr,
            Side::Left => Self::Rl,
            Side::Bottom => Self::Tb,
            Side::Top => Self::Bt,
        }
    }

    pub fn sides(self) -> (Side, Side) {
        match self {
            Self::Rl => (Side::Left, Side::Right),
            Self::Tb => (Side::Bottom, Side::Top),
            Self::Bt => (Side::Top, Side::Bottom),
            Self::Lr | Self::Bi => (Side::Right, Side::Left),
        }
    }
}

pub fn opposite_side(side: Side) -> Side {
    match side {
        Side::Left => Side::Right,
        Side::Right => Side::Left,
        Side::Top => Side::Bottom,
        Side::Bottom => Side::Top,
    }
}

pub fn parse_side(raw: &str) -> Option<Side> {
    match raw.to_ascii_lowercase().as_str() {
        "left" => Some(Side::Left),
        "right" => Some(Side::Right),
        "top" | "up" => Some(Side::Top),
        "bottom" | "down" => Some(Side::Bottom),
        _ => None,
    }
}

pub fn side_code(side: Side) -> &'static str {
    match side {
        Side::Left => "left",
        Side::Right => "right",
        Side::Top => "top",
        Side::Bottom => "bottom",
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub direction: Direction,
    #[serde(default = "default_true")]
    pub auto_layout: bool,
    #[serde(default = "default_h_gap")]
    pub horizontal_gap: i64,
    #[serde(default = "default_v_gap")]
    pub vertical_gap: i64,
    #[serde(default = "default_true")]
    pub inherit_color: bool,
    #[serde(default = "default_node_w")]
    pub node_width: i64,
    #[serde(default = "default_node_h")]
    pub node_height: i64,
}

fn default_true() -> bool {
    true
}
fn default_h_gap() -> i64 {
    180
}
fn default_v_gap() -> i64 {
    36
}
fn default_node_w() -> i64 {
    240
}
fn default_node_h() -> i64 {
    84
}

impl Default for Config {
    fn default() -> Self {
        Self {
            enabled: false,
            direction: Direction::Lr,
            auto_layout: true,
            horizontal_gap: 180,
            vertical_gap: 36,
            inherit_color: true,
            node_width: 240,
            node_height: 84,
        }
    }
}

impl Config {
    pub fn clamp(self) -> Self {
        Self {
            horizontal_gap: self.horizontal_gap.clamp(40, 480),
            vertical_gap: self.vertical_gap.clamp(12, 240),
            node_width: self.node_width.clamp(120, 640),
            node_height: self.node_height.clamp(48, 420),
            ..self
        }
    }

    pub fn from_canvas(canvas: &Canvas, fallback: Self) -> Self {
        let Some(obj) = canvas.extra.get(ext::RUNE_MINDMAP).and_then(Value::as_object) else {
            return fallback.clamp();
        };
        Self {
            enabled: obj
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(fallback.enabled),
            direction: obj
                .get("direction")
                .and_then(Value::as_str)
                .and_then(Direction::from_code)
                .unwrap_or(fallback.direction),
            auto_layout: obj
                .get("autoLayout")
                .and_then(Value::as_bool)
                .unwrap_or(fallback.auto_layout),
            horizontal_gap: obj
                .get("horizontalGap")
                .and_then(Value::as_i64)
                .unwrap_or(fallback.horizontal_gap),
            vertical_gap: obj
                .get("verticalGap")
                .and_then(Value::as_i64)
                .unwrap_or(fallback.vertical_gap),
            inherit_color: obj
                .get("inheritColor")
                .and_then(Value::as_bool)
                .unwrap_or(fallback.inherit_color),
            node_width: obj
                .get("nodeWidth")
                .and_then(Value::as_i64)
                .unwrap_or(fallback.node_width),
            node_height: obj
                .get("nodeHeight")
                .and_then(Value::as_i64)
                .unwrap_or(fallback.node_height),
        }
        .clamp()
    }

    pub fn write_to_canvas(self, canvas: &mut Canvas) {
        let c = self.clamp();
        canvas.extra.insert(
            ext::RUNE_MINDMAP.into(),
            json!({
                "enabled": c.enabled,
                "direction": c.direction.code(),
                "autoLayout": c.auto_layout,
                "horizontalGap": c.horizontal_gap,
                "verticalGap": c.vertical_gap,
                "inheritColor": c.inherit_color,
                "nodeWidth": c.node_width,
                "nodeHeight": c.node_height,
            }),
        );
    }
}

pub fn is_collapsed(node: &Node) -> bool {
    ext::get_bool(&node.extra, ext::NODE_COLLAPSED)
}

fn set_collapsed(node: &mut Node, collapsed: bool) {
    ext::set_bool(&mut node.extra, ext::NODE_COLLAPSED, collapsed);
}

pub struct Forest {
    pub by_id: HashMap<String, usize>,
    pub parent_edge: HashMap<usize, usize>,
    pub children: Vec<Vec<usize>>,
}

impl Forest {
    pub fn build(canvas: &Canvas) -> Self {
        let nodes = canvas.nodes();
        let n_len = nodes.len();
        let mut by_id = HashMap::with_capacity(n_len);
        for (i, n) in nodes.iter().enumerate() {
            by_id.insert(n.id.clone(), i);
        }
        let mut outgoing: Vec<Vec<(usize, usize)>> = vec![Vec::new(); n_len];
        let mut incoming_non_group: Vec<Vec<(usize, bool)>> = vec![Vec::new(); n_len];
        for (ei, e) in canvas.edges().iter().enumerate() {
            if e.from_node == e.to_node {
                continue;
            }
            let (Some(&a), Some(&b)) = (by_id.get(&e.from_node), by_id.get(&e.to_node)) else {
                continue;
            };
            outgoing[a].push((b, ei));
            if !matches!(nodes[a].kind, NodeKind::Group { .. }) {
                incoming_non_group[b].push((a, e.from_side.is_some() && e.to_side.is_some()));
            }
        }
        let mut visited = vec![false; n_len];
        let mut parent_edge = HashMap::new();
        let mut children = vec![Vec::new(); n_len];

        let bfs = |root: usize,
                   visited: &mut [bool],
                   parent_edge: &mut HashMap<usize, usize>,
                   children: &mut [Vec<usize>]| {
            if visited[root] {
                return;
            }
            visited[root] = true;
            let mut q = VecDeque::from([root]);
            while let Some(u) = q.pop_front() {
                for &(v, ei) in &outgoing[u] {
                    if visited[v] || matches!(nodes[v].kind, NodeKind::Group { .. }) {
                        continue;
                    }
                    visited[v] = true;
                    parent_edge.insert(v, ei);
                    children[u].push(ei);
                    q.push_back(v);
                }
            }
        };

        for (i, n) in nodes.iter().enumerate() {
            if !matches!(n.kind, NodeKind::Group { .. }) && incoming_non_group[i].is_empty() {
                bfs(i, &mut visited, &mut parent_edge, &mut children);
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
            bfs(i, &mut visited, &mut parent_edge, &mut children);
        }

        Self {
            by_id,
            parent_edge,
            children,
        }
    }

    pub fn parent_node(&self, canvas: &Canvas, idx: usize) -> Option<(usize, usize)> {
        let ei = *self.parent_edge.get(&idx)?;
        let from = *self.by_id.get(&canvas.edges()[ei].from_node)?;
        Some((from, ei))
    }

    pub fn root_of(&self, canvas: &Canvas, start: usize) -> usize {
        let mut cur = start;
        let mut seen = HashSet::from([start]);
        while let Some((p, _)) = self.parent_node(canvas, cur) {
            if !seen.insert(p) {
                break;
            }
            cur = p;
        }
        cur
    }

    pub fn subtree(&self, canvas: &Canvas, root: usize) -> HashSet<usize> {
        let mut out = HashSet::from([root]);
        let mut stack = vec![root];
        while let Some(u) = stack.pop() {
            for &ei in &self.children[u] {
                if let Some(&v) = self.by_id.get(&canvas.edges()[ei].to_node)
                    && out.insert(v)
                {
                    stack.push(v);
                }
            }
        }
        out
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollapsedState {
    pub hidden: HashMap<String, String>,
    pub counts: HashMap<String, usize>,
    pub parents: HashMap<String, String>,
}

pub fn collapsed_state(canvas: &Canvas) -> CollapsedState {
    let forest = Forest::build(canvas);
    let nodes = canvas.nodes();
    let mut out = CollapsedState::default();

    for (i, n) in nodes.iter().enumerate() {
        if matches!(n.kind, NodeKind::Group { .. }) || forest.children[i].is_empty() {
            continue;
        }
        let mut counts = [0usize; 4]; // R, L, B, T
        for &ei in &forest.children[i] {
            let side = canvas.edges()[ei].from_side.unwrap_or_else(|| {
                if let Some(&ci) = forest.by_id.get(&canvas.edges()[ei].to_node) {
                    let c = &nodes[ci];
                    let dx = (c.x + c.width / 2) - (n.x + n.width / 2);
                    let dy = (c.y + c.height / 2) - (n.y + n.height / 2);
                    if dx.abs() >= dy.abs() {
                        if dx >= 0 { Side::Right } else { Side::Left }
                    } else if dy >= 0 {
                        Side::Bottom
                    } else {
                        Side::Top
                    }
                } else {
                    Side::Right
                }
            });
            match side {
                Side::Right => counts[0] += 1,
                Side::Left => counts[1] += 1,
                Side::Bottom => counts[2] += 1,
                Side::Top => counts[3] += 1,
            }
        }
        let best_side = [
            (counts[0], Side::Right),
            (counts[1], Side::Left),
            (counts[2], Side::Bottom),
            (counts[3], Side::Top),
        ]
        .into_iter()
        .max_by_key(|&(c, _)| c)
        .map_or(Side::Right, |(_, s)| s);
        out.parents.insert(n.id.clone(), side_code(best_side).into());

        if is_collapsed(n) {
            let sub = forest.subtree(canvas, i);
            let mut hidden_cnt = 0usize;
            for desc in sub {
                if desc == i {
                    continue;
                }
                hidden_cnt += 1;
                out.hidden
                    .entry(nodes[desc].id.clone())
                    .or_insert_with(|| n.id.clone());
            }
            if hidden_cnt > 0 {
                out.counts.insert(n.id.clone(), hidden_cnt);
            }
        }
    }
    out
}

struct TreeNode {
    index: usize,
    width: i64,
    height: i64,
    span: i64,
    x: i64,
    y: i64,
    children: Vec<(usize, TreeNode)>,
}

fn sort_children(
    canvas: &Canvas,
    kids: &mut [(usize, usize)],
    vertical: bool,
    order: Option<&Vec<usize>>,
) {
    if let Some(order) = order {
        kids.sort_by_key(|&(_, i)| order.iter().position(|&n| n == i).unwrap_or(usize::MAX));
        return;
    }
    // 换向前按旧生长轴的横截面读兄弟顺序，再沿新轴排布。
    let old_axis = kids.iter().filter_map(|&(edge, _)| {
        canvas.edges()[edge].from_side.map(|side| matches!(side, Side::Top | Side::Bottom))
    }).next();
    let vertical = old_axis.filter(|&axis| kids.iter().all(|&(edge, _)| {
        canvas.edges()[edge].from_side.is_some_and(|side| matches!(side, Side::Top | Side::Bottom) == axis)
    })).unwrap_or(vertical);
    kids.sort_by_key(|&(edge, i)| {
        let n = &canvas.nodes()[i];
        let (x, y) = (i128::from(n.x) * 2 + i128::from(n.width), i128::from(n.y) * 2 + i128::from(n.height));
        (if vertical { x } else { y }, edge)
    });
}

fn build_tree_node(
    canvas: &Canvas,
    forest: &Forest,
    idx: usize,
    vertical: bool,
    order_override: Option<&HashMap<usize, Vec<usize>>>,
) -> TreeNode {
    let node = &canvas.nodes()[idx];
    let mut kids: Vec<(usize, usize)> = if is_collapsed(node) {
        Vec::new()
    } else {
        forest.children[idx]
            .iter()
            .filter_map(|&ei| Some((ei, *forest.by_id.get(&canvas.edges()[ei].to_node)?)))
            .collect()
    };
    sort_children(canvas, &mut kids, vertical, order_override.and_then(|m| m.get(&idx)));
    let children = kids
        .into_iter()
        .map(|(ei, ci)| (ei, build_tree_node(canvas, forest, ci, vertical, order_override)))
        .collect();
    TreeNode {
        index: idx,
        width: node.width.max(1),
        height: node.height.max(1),
        span: 0,
        x: node.x,
        y: node.y,
        children,
    }
}

fn measure_span(tree: &mut TreeNode, vertical: bool, minor_gap: i64) -> i64 {
    let own = if vertical { tree.width } else { tree.height };
    if tree.children.is_empty() {
        tree.span = own;
        return own;
    }
    let mut total = 0i64;
    for (_, child) in &mut tree.children {
        total += measure_span(child, vertical, minor_gap);
    }
    total += minor_gap * (tree.children.len() as i64 - 1);
    tree.span = own.max(total);
    tree.span
}

fn place_subtree(
    tree: &mut TreeNode,
    dir: Direction,
    major_gap: i64,
    minor_gap: i64,
    positions: &mut HashMap<usize, (i64, i64)>,
    edge_sides: &mut HashMap<usize, (Side, Side)>,
) {
    if tree.children.is_empty() {
        return;
    }
    let (from_side, to_side) = dir.sides();
    let vertical = matches!(dir, Direction::Tb | Direction::Bt);
    let children_span: i64 = tree.children.iter().map(|(_, c)| c.span).sum::<i64>()
        + minor_gap * (tree.children.len() as i64 - 1);
    let mut cursor = if vertical {
        tree.x + tree.width / 2 - children_span / 2
    } else {
        tree.y + tree.height / 2 - children_span / 2
    };
    for (ei, child) in &mut tree.children {
        edge_sides.insert(*ei, (from_side, to_side));
        match dir {
            Direction::Lr | Direction::Bi => {
                child.x = tree.x + tree.width + major_gap;
                child.y = cursor + (child.span - child.height) / 2;
            }
            Direction::Rl => {
                child.x = tree.x - major_gap - child.width;
                child.y = cursor + (child.span - child.height) / 2;
            }
            Direction::Tb => {
                child.x = cursor + (child.span - child.width) / 2;
                child.y = tree.y + tree.height + major_gap;
            }
            Direction::Bt => {
                child.x = cursor + (child.span - child.width) / 2;
                child.y = tree.y - major_gap - child.height;
            }
        }
        positions.insert(child.index, (child.x, child.y));
        place_subtree(child, dir, major_gap, minor_gap, positions, edge_sides);
        cursor += child.span + minor_gap;
    }
}

pub fn layout_tree(
    canvas: &mut Canvas,
    root_idx: usize,
    cfg: Config,
    preserve_sides: bool,
    order_override: Option<&HashMap<usize, Vec<usize>>>,
) -> bool {
    let cfg = cfg.clamp();
    if root_idx >= canvas.nodes().len() {
        return false;
    }
    let forest = Forest::build(canvas);
    let mut positions = HashMap::new();
    let mut edge_sides = HashMap::new();
    let h_gap = cfg.horizontal_gap;
    let v_gap = cfg.vertical_gap;

    if cfg.direction == Direction::Bi {
        let root = &canvas.nodes()[root_idx];
        let raw_kids: Vec<(usize, usize)> = if is_collapsed(root) {
            Vec::new()
        } else {
            forest.children[root_idx]
                .iter()
                .filter_map(|&ei| Some((ei, *forest.by_id.get(&canvas.edges()[ei].to_node)?)))
                .collect()
        };
        let mut right_raw = Vec::new();
        let mut left_raw = Vec::new();
        let mut unassigned = Vec::new();
        if preserve_sides {
            for (ei, ci) in raw_kids {
                match canvas.edges()[ei].from_side {
                    Some(Side::Left) => left_raw.push((ei, ci)),
                    Some(Side::Right) => right_raw.push((ei, ci)),
                    _ => unassigned.push((ei, ci)),
                }
            }
        } else {
            unassigned = raw_kids;
        }
        let sort_list = |list: &mut Vec<(usize, usize)>| {
            sort_children(canvas, list, false, order_override.and_then(|m| m.get(&root_idx)));
        };
        sort_list(&mut right_raw);
        sort_list(&mut left_raw);
        sort_list(&mut unassigned);

        let mut make_branch = |(ei, ci)| {
            let mut tree = build_tree_node(canvas, &forest, ci, false, order_override);
            measure_span(&mut tree, false, v_gap);
            (ei, tree)
        };
        let mut right_branches: Vec<_> = right_raw.into_iter().map(&mut make_branch).collect();
        let mut left_branches: Vec<_> = left_raw.into_iter().map(&mut make_branch).collect();
        let mut right_h: i64 = right_branches.iter().map(|(_, t)| t.span).sum::<i64>()
            + (right_branches.len() as i64 - 1).max(0) * v_gap;
        let mut left_h: i64 = left_branches.iter().map(|(_, t)| t.span).sum::<i64>()
            + (left_branches.len() as i64 - 1).max(0) * v_gap;

        for pair in unassigned {
            let branch = make_branch(pair);
            if right_h <= left_h {
                right_h += if right_branches.is_empty() { 0 } else { v_gap } + branch.1.span;
                right_branches.push(branch);
            } else {
                left_h += if left_branches.is_empty() { 0 } else { v_gap } + branch.1.span;
                left_branches.push(branch);
            }
        }

        let mut root_right = TreeNode {
            index: root_idx,
            width: root.width.max(1),
            height: root.height.max(1),
            span: 0,
            x: root.x,
            y: root.y,
            children: right_branches,
        };
        let mut root_left = TreeNode {
            index: root_idx,
            width: root.width.max(1),
            height: root.height.max(1),
            span: 0,
            x: root.x,
            y: root.y,
            children: left_branches,
        };
        place_subtree(&mut root_right, Direction::Lr, h_gap, v_gap, &mut positions, &mut edge_sides);
        place_subtree(&mut root_left, Direction::Rl, h_gap, v_gap, &mut positions, &mut edge_sides);
    } else {
        let vertical = matches!(cfg.direction, Direction::Tb | Direction::Bt);
        let (major_gap, minor_gap) = if vertical { (v_gap, h_gap) } else { (h_gap, v_gap) };
        let mut tree = build_tree_node(canvas, &forest, root_idx, vertical, order_override);
        measure_span(&mut tree, vertical, minor_gap);
        place_subtree(&mut tree, cfg.direction, major_gap, minor_gap, &mut positions, &mut edge_sides);
    }

    let mut changed = false;
    for (idx, (x, y)) in positions {
        let n = &mut canvas.nodes_mut()[idx];
        if n.x != x || n.y != y {
            n.x = x;
            n.y = y;
            changed = true;
        }
    }
    for (ei, (from_side, to_side)) in edge_sides {
        let e = &mut canvas.edges_mut()[ei];
        if e.from_side != Some(from_side) || e.to_side != Some(to_side) {
            e.from_side = Some(from_side);
            e.to_side = Some(to_side);
            changed = true;
        }
    }
    changed
}

pub fn layout_all(canvas: &mut Canvas, cfg: Config, preserve_sides: bool) -> bool {
    let forest = Forest::build(canvas);
    let roots: Vec<usize> = (0..canvas.nodes().len())
        .filter(|&i| {
            !matches!(canvas.nodes()[i].kind, NodeKind::Group { .. })
                && !forest.parent_edge.contains_key(&i)
                && !forest.children[i].is_empty()
        })
        .collect();
    let mut changed = false;
    for r in roots {
        changed |= layout_tree(canvas, r, cfg, preserve_sides, None);
    }
    changed
}

fn branch_color(canvas: &Canvas, forest: &Forest, parent_idx: usize, cfg: Config) -> Option<Color> {
    if !cfg.inherit_color {
        return None;
    }
    if let Some(c) = &canvas.nodes()[parent_idx].color {
        return Some(c.clone());
    }
    if !forest.parent_edge.contains_key(&parent_idx) {
        let slot = (forest.children[parent_idx].len() % 6) + 1;
        return Color::try_from(slot.to_string()).ok();
    }
    None
}

fn choose_child_side(
    canvas: &Canvas,
    forest: &Forest,
    parent_idx: usize,
    cfg: Config,
    override_side: Option<Side>,
) -> Side {
    if let Some(s) = override_side {
        return s;
    }
    if cfg.direction == Direction::Bi {
        if let Some((_, pei)) = forest.parent_node(canvas, parent_idx)
            && let Some(s @ (Side::Left | Side::Right)) = canvas.edges()[pei].from_side
        {
            return s;
        }
        let mut left = 0usize;
        let mut right = 0usize;
        for &ei in &forest.children[parent_idx] {
            if canvas.edges()[ei].from_side == Some(Side::Left) {
                left += 1;
            } else {
                right += 1;
            }
        }
        return if right <= left { Side::Right } else { Side::Left };
    }
    cfg.direction.sides().0
}

pub fn has_parent(canvas: &Canvas, idx: usize) -> bool {
    let forest = Forest::build(canvas);
    forest.parent_edge.contains_key(&idx)
}

pub fn has_children(canvas: &Canvas, idx: usize) -> bool {
    let forest = Forest::build(canvas);
    idx < forest.children.len() && !forest.children[idx].is_empty()
}

pub fn find_root_id(canvas: &Canvas, node_id: &str) -> Option<String> {
    let forest = Forest::build(canvas);
    let &idx = forest.by_id.get(node_id)?;
    let root = forest.root_of(canvas, idx);
    Some(canvas.nodes()[root].id.clone())
}

pub fn subtree_ids(canvas: &Canvas, node_id: &str) -> Vec<String> {
    let forest = Forest::build(canvas);
    let Some(&idx) = forest.by_id.get(node_id) else {
        return Vec::new();
    };
    let mut ids: Vec<usize> = forest.subtree(canvas, idx).into_iter().collect();
    ids.sort_unstable();
    ids.into_iter().map(|i| canvas.nodes()[i].id.clone()).collect()
}

pub fn create_child(
    canvas: &Canvas,
    parent_idx: usize,
    cfg: Config,
    override_side: Option<Side>,
) -> Option<(Canvas, String)> {
    let cfg = cfg.clamp();
    let parent = canvas.nodes().get(parent_idx)?;
    if matches!(parent.kind, NodeKind::Group { .. }) {
        return None;
    }
    let forest = Forest::build(canvas);
    let from_side = choose_child_side(canvas, &forest, parent_idx, cfg, override_side);
    let to_side = opposite_side(from_side);
    let w = if cfg.enabled { cfg.node_width } else { parent.width.max(120) };
    let h = if cfg.enabled { cfg.node_height } else { parent.height.max(48) };
    let color = branch_color(canvas, &forest, parent_idx, cfg);

    let (x, y) = match from_side {
        Side::Right => (parent.x + parent.width + cfg.horizontal_gap, parent.y + (parent.height - h) / 2),
        Side::Left => (parent.x - cfg.horizontal_gap - w, parent.y + (parent.height - h) / 2),
        Side::Bottom => (parent.x + (parent.width - w) / 2, parent.y + parent.height + cfg.vertical_gap),
        Side::Top => (parent.x + (parent.width - w) / 2, parent.y - cfg.vertical_gap - h),
    };

    let mut next = canvas.clone();
    set_collapsed(&mut next.nodes_mut()[parent_idx], false);
    let parent_id = next.nodes()[parent_idx].id.clone();
    let new_id = fresh_id(&next, "mm");
    let mut node = Node::new(new_id.clone(), x, y, w, h, NodeKind::Text { text: String::new() });
    node.color = color.clone();
    let mut edge = Edge::new(fresh_id(&next, "edge"), parent_id, new_id.clone());
    edge.from_side = Some(from_side);
    edge.to_side = Some(to_side);
    edge.color = color;
    if cfg.enabled {
        edge.to_end = Some(End::None);
    }
    next.nodes_mut().push(node);
    next.edges_mut().push(edge);

    if cfg.auto_layout {
        let root_idx = forest.root_of(&next, parent_idx);
        let eff_dir = if let Some(s) = override_side {
            if cfg.direction == Direction::Bi && matches!(s, Side::Left | Side::Right) {
                Direction::Bi
            } else {
                Direction::from_side(s)
            }
        } else {
            cfg.direction
        };
        let eff_cfg = Config { direction: eff_dir, ..cfg };
        layout_tree(&mut next, root_idx, eff_cfg, eff_dir == Direction::Bi, None);
    }
    Some((next, new_id))
}

pub fn create_sibling(
    canvas: &Canvas,
    node_idx: usize,
    cfg: Config,
    before: bool,
) -> Option<(Canvas, String)> {
    let cfg = cfg.clamp();
    let current = canvas.nodes().get(node_idx)?;
    if matches!(current.kind, NodeKind::Group { .. }) {
        return None;
    }
    let forest = Forest::build(canvas);
    let (parent_idx, pei) = forest.parent_node(canvas, node_idx)?;
    let pe = &canvas.edges()[pei];
    let from_side = pe.from_side.unwrap_or_else(|| cfg.direction.sides().0);
    let to_side = pe.to_side.unwrap_or_else(|| opposite_side(from_side));
    let vertical = matches!(from_side, Side::Top | Side::Bottom);
    let w = if cfg.enabled { cfg.node_width } else { current.width.max(120) };
    let h = if cfg.enabled { cfg.node_height } else { current.height.max(48) };
    let color = if cfg.inherit_color {
        branch_color(canvas, &forest, parent_idx, cfg).or_else(|| current.color.clone())
    } else {
        None
    };

    let (x, y) = if vertical {
        (
            if before { current.x - cfg.horizontal_gap - w } else { current.x + current.width + cfg.horizontal_gap },
            current.y,
        )
    } else {
        (
            current.x,
            if before { current.y - cfg.vertical_gap - h } else { current.y + current.height + cfg.vertical_gap },
        )
    };

    let mut siblings: Vec<usize> = forest.children[parent_idx]
        .iter()
        .filter(|&&ei| cfg.direction != Direction::Bi || canvas.edges()[ei].from_side == Some(from_side))
        .filter_map(|&ei| forest.by_id.get(&canvas.edges()[ei].to_node).copied())
        .collect();
    siblings.sort_by(|&a, &b| {
        let (na, nb) = (&canvas.nodes()[a], &canvas.nodes()[b]);
        if vertical {
            na.x.cmp(&nb.x).then_with(|| na.y.cmp(&nb.y))
        } else {
            na.y.cmp(&nb.y).then_with(|| na.x.cmp(&nb.x))
        }
    });

    let mut next = canvas.clone();
    let new_idx = next.nodes().len();
    let parent_id = next.nodes()[parent_idx].id.clone();
    let new_id = fresh_id(&next, "mm");
    let mut node = Node::new(new_id.clone(), x, y, w, h, NodeKind::Text { text: String::new() });
    node.color = color.clone();
    let mut edge = Edge::new(fresh_id(&next, "edge"), parent_id, new_id.clone());
    edge.from_side = Some(from_side);
    edge.to_side = Some(to_side);
    edge.color = color;
    if cfg.enabled {
        edge.to_end = Some(End::None);
    }
    next.nodes_mut().push(node);
    next.edges_mut().push(edge);

    if let Some(pos) = siblings.iter().position(|&i| i == node_idx) {
        siblings.insert(if before { pos } else { pos + 1 }, new_idx);
    } else {
        siblings.push(new_idx);
    }
    let mut override_map = HashMap::new();
    override_map.insert(parent_idx, siblings);

    if cfg.auto_layout {
        let root_idx = forest.root_of(&next, parent_idx);
        let eff_dir = if cfg.direction == Direction::Bi {
            Direction::Bi
        } else {
            Direction::from_side(from_side)
        };
        let eff_cfg = Config { direction: eff_dir, ..cfg };
        layout_tree(&mut next, root_idx, eff_cfg, eff_dir == Direction::Bi, Some(&override_map));
    }
    Some((next, new_id))
}

pub fn create_floating(
    canvas: &Canvas,
    ref_idx: usize,
    side: Side,
    cfg: Config,
) -> Option<(Canvas, String)> {
    let cfg = cfg.clamp();
    let r = canvas.nodes().get(ref_idx)?;
    let w = r.width.max(120);
    let h = r.height.max(48);
    let gap_x = (cfg.horizontal_gap / 2).max(50);
    let gap_y = (cfg.vertical_gap * 3 / 2).max(50);
    let (x, y) = match side {
        Side::Left => (r.x - w - gap_x, r.y),
        Side::Right => (r.x + r.width + gap_x, r.y),
        Side::Top => (r.x, r.y - h - gap_y),
        Side::Bottom => (r.x, r.y + r.height + gap_y),
    };
    let mut next = canvas.clone();
    let new_id = fresh_id(&next, "mm");
    next.nodes_mut()
        .push(Node::new(new_id.clone(), x, y, w, h, NodeKind::Text { text: String::new() }));
    Some((next, new_id))
}

pub fn toggle_collapse(canvas: &Canvas, idx: usize, cfg: Config) -> Option<(Canvas, bool)> {
    let cfg = cfg.clamp();
    let node = canvas.nodes().get(idx)?;
    if matches!(node.kind, NodeKind::Group { .. }) {
        return None;
    }
    let forest = Forest::build(canvas);
    if forest.children[idx].is_empty() && !is_collapsed(node) {
        return None;
    }
    let next_collapsed = !is_collapsed(node);
    let mut next = canvas.clone();
    set_collapsed(&mut next.nodes_mut()[idx], next_collapsed);
    if cfg.auto_layout {
        let root_idx = forest.root_of(&next, idx);
        layout_tree(&mut next, root_idx, cfg, cfg.direction == Direction::Bi, None);
    }
    Some((next, next_collapsed))
}

pub fn reorder_sibling(canvas: &Canvas, idx: usize, delta: isize, cfg: Config) -> Option<Canvas> {
    if delta == 0 {
        return None;
    }
    let cfg = cfg.clamp();
    let forest = Forest::build(canvas);
    let (parent_idx, pei) = forest.parent_node(canvas, idx)?;
    let from_side = canvas.edges()[pei].from_side.unwrap_or(Side::Right);
    let vertical = matches!(from_side, Side::Top | Side::Bottom);
    let mut siblings: Vec<usize> = forest.children[parent_idx]
        .iter()
        .filter(|&&ei| cfg.direction != Direction::Bi || canvas.edges()[ei].from_side == Some(from_side))
        .filter_map(|&ei| forest.by_id.get(&canvas.edges()[ei].to_node).copied())
        .collect();
    siblings.sort_by(|&a, &b| {
        let (na, nb) = (&canvas.nodes()[a], &canvas.nodes()[b]);
        if vertical {
            na.x.cmp(&nb.x).then_with(|| na.y.cmp(&nb.y))
        } else {
            na.y.cmp(&nb.y).then_with(|| na.x.cmp(&nb.x))
        }
    });
    let pos = siblings.iter().position(|&i| i == idx)?;
    let target = if delta < 0 { pos.checked_sub(1)? } else { pos + 1 };
    if target >= siblings.len() {
        return None;
    }
    siblings.swap(pos, target);
    let mut override_map = HashMap::new();
    override_map.insert(parent_idx, siblings);

    let mut next = canvas.clone();
    let root_idx = forest.root_of(&next, parent_idx);
    let eff_dir = if cfg.direction == Direction::Bi {
        Direction::Bi
    } else {
        Direction::from_side(from_side)
    };
    let eff_cfg = Config { direction: eff_dir, ..cfg };
    layout_tree(&mut next, root_idx, eff_cfg, eff_dir == Direction::Bi, Some(&override_map))
        .then_some(next)
}

pub fn delete_node(canvas: &Canvas, idx: usize, cfg: Config) -> Option<(Canvas, Option<String>)> {
    let cfg = cfg.clamp();
    let node = canvas.nodes().get(idx)?;
    let forest = Forest::build(canvas);
    let parent_info = forest.parent_node(canvas, idx);
    let next_focus = if let Some((parent_idx, pei)) = parent_info {
        let from_side = canvas.edges()[pei].from_side.unwrap_or(Side::Right);
        let vertical = matches!(from_side, Side::Top | Side::Bottom);
        let mut siblings: Vec<usize> = forest.children[parent_idx]
            .iter()
            .filter_map(|&ei| forest.by_id.get(&canvas.edges()[ei].to_node).copied())
            .collect();
        siblings.sort_by(|&a, &b| {
            let (na, nb) = (&canvas.nodes()[a], &canvas.nodes()[b]);
            if vertical {
                na.x.cmp(&nb.x).then_with(|| na.y.cmp(&nb.y))
            } else {
                na.y.cmp(&nb.y).then_with(|| na.x.cmp(&nb.x))
            }
        });
        let pick = siblings
            .iter()
            .position(|&i| i == idx)
            .and_then(|pos| siblings.get(pos + 1).or_else(|| pos.checked_sub(1).and_then(|p| siblings.get(p))))
            .copied()
            .unwrap_or(parent_idx);
        Some(canvas.nodes()[pick].id.clone())
    } else {
        None
    };

    let removed_indices: HashSet<usize> = if is_collapsed(node) {
        forest.subtree(canvas, idx)
    } else {
        HashSet::from([idx])
    };
    let removed_ids: HashSet<String> = removed_indices
        .iter()
        .map(|&i| canvas.nodes()[i].id.clone())
        .collect();

    let mut next = canvas.clone();
    next.nodes_mut().retain(|n| !removed_ids.contains(&n.id));
    next.edges_mut()
        .retain(|e| !removed_ids.contains(&e.from_node) && !removed_ids.contains(&e.to_node));

    if let Some((parent_idx, _)) = parent_info
        && cfg.auto_layout
    {
        let parent_id = &canvas.nodes()[parent_idx].id;
        if let Some(new_parent_idx) = next.nodes().iter().position(|n| n.id == *parent_id) {
            let next_forest = Forest::build(&next);
            let root_idx = next_forest.root_of(&next, new_parent_idx);
            layout_tree(&mut next, root_idx, cfg, cfg.direction == Direction::Bi, None);
        }
    }
    Some((next, next_focus))
}

fn set_subtree_edge_sides(
    canvas: &mut Canvas,
    forest: &Forest,
    sub_root: usize,
    side: Side,
) -> bool {
    let to_side = opposite_side(side);
    let mut changed = false;
    let mut visited = HashSet::from([sub_root]);
    let mut stack = vec![sub_root];
    while let Some(u) = stack.pop() {
        for &ei in &forest.children[u] {
            let child_idx = forest.by_id.get(&canvas.edges()[ei].to_node).copied();
            let e = &mut canvas.edges_mut()[ei];
            if e.from_side != Some(side) || e.to_side != Some(to_side) {
                e.from_side = Some(side);
                e.to_side = Some(to_side);
                changed = true;
            }
            if let Some(ci) = child_idx
                && visited.insert(ci)
            {
                stack.push(ci);
            }
        }
    }
    changed
}

fn horizontal_side_relative(parent: &Node, child: &Node) -> Side {
    let parent_cx = i128::from(parent.x) * 2 + i128::from(parent.width);
    let child_cx = i128::from(child.x) * 2 + i128::from(child.width);
    if child_cx < parent_cx {
        Side::Left
    } else {
        Side::Right
    }
}

fn inherited_bi_side(canvas: &Canvas, forest: &Forest, mut idx: usize) -> Option<Side> {
    let mut seen = HashSet::from([idx]);
    while let Some((p, pei)) = forest.parent_node(canvas, idx) {
        if let Some(s @ (Side::Left | Side::Right)) = canvas.edges()[pei].from_side {
            return Some(s);
        }
        if !seen.insert(p) {
            break;
        }
        idx = p;
    }
    None
}

/// 脑图模式下节点拖拽落位（含直接拖动与 Ctrl 改接父节点）后的统一侧边同步与重排：
/// - 双向模式（`Direction::Bi`）：
///   - 拖动根节点的一级分支跨过根节点中心时，自动翻转父边及全部子孙边方向；
///   - 改接父节点时，挂到根节点按相对中心 X 决定左右侧，挂到子分支继承其所在侧边方向；
///   - 若开启 `auto_layout`，保留左右归属按新纵序重排整棵树；否则仅将翻转后的子树按新侧展开。
/// - 单向模式：改接父节点时同步边与子树方向，并在 `auto_layout` 开启时重排受影响的树。
pub fn sync_after_drag(
    canvas: &Canvas,
    moved_ids: &[String],
    cfg: Config,
    reparented: bool,
) -> Option<Canvas> {
    let cfg = cfg.clamp();
    if moved_ids.is_empty() || (!cfg.enabled && !reparented) {
        return None;
    }
    let forest = Forest::build(canvas);
    let moved_set: HashSet<usize> = moved_ids
        .iter()
        .filter_map(|id| forest.by_id.get(id).copied())
        .filter(|&i| !matches!(canvas.nodes()[i].kind, NodeKind::Group { .. }))
        .collect();
    if moved_set.is_empty() {
        return None;
    }
    let mut top_moved: Vec<usize> = moved_set
        .iter()
        .copied()
        .filter(|&i| {
            forest
                .parent_node(canvas, i)
                .is_none_or(|(p, _)| !moved_set.contains(&p))
        })
        .collect();
    top_moved.sort_unstable();

    let mut next = canvas.clone();
    let mut changed = false;
    let mut relayout_roots: Vec<usize> = Vec::new();
    let mut flipped_subtrees: Vec<(usize, Side)> = Vec::new();

    for idx in top_moved {
        let Some((parent_idx, pei)) = forest.parent_node(&next, idx) else {
            continue;
        };
        let root_idx = forest.root_of(&next, parent_idx);
        let desired_side = if cfg.direction == Direction::Bi {
            if parent_idx == root_idx {
                Some(horizontal_side_relative(
                    &next.nodes()[parent_idx],
                    &next.nodes()[idx],
                ))
            } else if reparented {
                Some(inherited_bi_side(&next, &forest, parent_idx).unwrap_or_else(|| {
                    horizontal_side_relative(&next.nodes()[parent_idx], &next.nodes()[idx])
                }))
            } else {
                None
            }
        } else if reparented {
            Some(cfg.direction.sides().0)
        } else {
            None
        };

        let Some(side) = desired_side else {
            continue;
        };
        let target_to = opposite_side(side);
        let side_changed = {
            let e = &mut next.edges_mut()[pei];
            if e.from_side != Some(side) || e.to_side != Some(target_to) {
                e.from_side = Some(side);
                e.to_side = Some(target_to);
                changed = true;
                true
            } else {
                false
            }
        };
        if side_changed || reparented {
            if set_subtree_edge_sides(&mut next, &forest, idx, side) {
                changed = true;
            }
            if cfg.auto_layout {
                if !relayout_roots.contains(&root_idx) {
                    relayout_roots.push(root_idx);
                }
            } else if !forest.children[idx].is_empty() {
                flipped_subtrees.push((idx, side));
            }
        }
    }

    for root_idx in relayout_roots {
        changed |= layout_tree(&mut next, root_idx, cfg, cfg.direction == Direction::Bi, None);
    }
    for (sub_idx, side) in flipped_subtrees {
        let sub_cfg = Config {
            direction: Direction::from_side(side),
            ..cfg
        };
        changed |= layout_tree(&mut next, sub_idx, sub_cfg, false, None);
    }

    changed.then_some(next)
}

pub fn navigate(
    canvas: &Canvas,
    current_idx: usize,
    side: Side,
    hidden: impl Fn(usize) -> bool,
) -> Option<usize> {
    let current = canvas.nodes().get(current_idx)?;
    if hidden(current_idx) {
        return None;
    }
    let forest = Forest::build(canvas);
    let cur_cx = current.x as f64 + current.width as f64 * 0.5;
    let cur_cy = current.y as f64 + current.height as f64 * 0.5;

    let in_dir = |n: &Node| {
        let cx = n.x as f64 + n.width as f64 * 0.5;
        let cy = n.y as f64 + n.height as f64 * 0.5;
        match side {
            Side::Left => cx < cur_cx - 1.0,
            Side::Right => cx > cur_cx + 1.0,
            Side::Top => cy < cur_cy - 1.0,
            Side::Bottom => cy > cur_cy + 1.0,
        }
    };

    if let Some((parent_idx, pei)) = forest.parent_node(canvas, current_idx)
        && !hidden(parent_idx)
    {
        let pe = &canvas.edges()[pei];
        if pe.to_side == Some(side)
            || (in_dir(&canvas.nodes()[parent_idx])
                && pe.from_side.is_some_and(|s| opposite_side(s) == side))
        {
            return Some(parent_idx);
        }
    }
    if !is_collapsed(current) {
        let mut kids: Vec<usize> = forest.children[current_idx]
            .iter()
            .filter_map(|&ei| {
                let ci = *forest.by_id.get(&canvas.edges()[ei].to_node)?;
                if hidden(ci) {
                    return None;
                }
                let e = &canvas.edges()[ei];
                let matches = e.from_side == Some(side)
                    || (e.from_side.is_none() && in_dir(&canvas.nodes()[ci]));
                matches.then_some(ci)
            })
            .collect();
        if !kids.is_empty() {
            kids.sort_by(|&a, &b| {
                let (na, nb) = (&canvas.nodes()[a], &canvas.nodes()[b]);
                let da = if matches!(side, Side::Left | Side::Right) {
                    ((na.y as f64 + na.height as f64 * 0.5) - cur_cy).abs()
                } else {
                    ((na.x as f64 + na.width as f64 * 0.5) - cur_cx).abs()
                };
                let db = if matches!(side, Side::Left | Side::Right) {
                    ((nb.y as f64 + nb.height as f64 * 0.5) - cur_cy).abs()
                } else {
                    ((nb.x as f64 + nb.width as f64 * 0.5) - cur_cx).abs()
                };
                da.total_cmp(&db)
            });
            return Some(kids[0]);
        }
    }
    if let Some((parent_idx, pei)) = forest.parent_node(canvas, current_idx) {
        let from_side = canvas.edges()[pei].from_side;
        let vertical = matches!(from_side, Some(Side::Top | Side::Bottom));
        let sibling_nav = if vertical {
            matches!(side, Side::Left | Side::Right)
        } else {
            matches!(side, Side::Top | Side::Bottom)
        };
        if sibling_nav {
            let mut siblings: Vec<usize> = forest.children[parent_idx]
                .iter()
                .filter_map(|&ei| {
                    let e = &canvas.edges()[ei];
                    if from_side.is_some() && e.from_side.is_some() && e.from_side != from_side {
                        return None;
                    }
                    let ci = *forest.by_id.get(&e.to_node)?;
                    (!hidden(ci)).then_some(ci)
                })
                .collect();
            siblings.sort_by(|&a, &b| {
                let (na, nb) = (&canvas.nodes()[a], &canvas.nodes()[b]);
                if vertical {
                    na.x.cmp(&nb.x).then_with(|| na.y.cmp(&nb.y))
                } else {
                    na.y.cmp(&nb.y).then_with(|| na.x.cmp(&nb.x))
                }
            });
            if let Some(pos) = siblings.iter().position(|&i| i == current_idx) {
                let next_pos = if matches!(side, Side::Top | Side::Left) {
                    pos.checked_sub(1)
                } else {
                    Some(pos + 1)
                };
                if let Some(idx) = next_pos.and_then(|p| siblings.get(p).copied()) {
                    return Some(idx);
                }
            }
        }
    }

    let mut best: Option<(usize, f64)> = None;
    for (i, n) in canvas.nodes().iter().enumerate() {
        if i == current_idx || matches!(n.kind, NodeKind::Group { .. }) || hidden(i) || !in_dir(n) {
            continue;
        }
        let cx = n.x as f64 + n.width as f64 * 0.5;
        let cy = n.y as f64 + n.height as f64 * 0.5;
        let dx = (cx - cur_cx).abs();
        let dy = (cy - cur_cy).abs();
        let (primary, cross) = if matches!(side, Side::Left | Side::Right) {
            (dx, dy)
        } else {
            (dy, dx)
        };
        let score = primary + cross * 2.5;
        if best.is_none_or(|(_, s)| score < s) {
            best = Some((i, score));
        }
    }
    best.map(|(i, _)| i)
}

#[derive(Debug)]
struct HeadingItem {
    level: usize,
    title: String,
    body: Vec<String>,
    children: Vec<HeadingItem>,
}

fn parse_headings(markdown: &str) -> Vec<HeadingItem> {
    let mut roots: Vec<HeadingItem> = Vec::new();
    let mut stack: Vec<HeadingItem> = Vec::new();
    let mut fence: Option<char> = None;

    let flush_to = |stack: &mut Vec<HeadingItem>, roots: &mut Vec<HeadingItem>, min_level: usize| {
        while stack.last().is_some_and(|top| top.level >= min_level) {
            let item = stack.pop().unwrap();
            if let Some(parent) = stack.last_mut() {
                parent.children.push(item);
            } else {
                roots.push(item);
            }
        }
    };

    for raw_line in markdown.lines() {
        let trimmed = raw_line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let ch = trimmed.chars().next().unwrap();
            if fence.is_none() {
                fence = Some(ch);
            } else if fence == Some(ch) {
                fence = None;
            }
            if let Some(cur) = stack.last_mut() {
                cur.body.push(raw_line.to_owned());
            }
            continue;
        }
        if fence.is_some() {
            if let Some(cur) = stack.last_mut() {
                cur.body.push(raw_line.to_owned());
            }
            continue;
        }
        let hashes = raw_line.bytes().take_while(|&b| b == b'#').count();
        if (1..=6).contains(&hashes) && raw_line.as_bytes().get(hashes) == Some(&b' ') {
            let title = raw_line[hashes + 1..].trim().trim_end_matches('#').trim();
            if !title.is_empty() {
                flush_to(&mut stack, &mut roots, hashes);
                stack.push(HeadingItem {
                    level: hashes,
                    title: title.to_owned(),
                    body: Vec::new(),
                    children: Vec::new(),
                });
                continue;
            }
        }
        if let Some(cur) = stack.last_mut() {
            cur.body.push(raw_line.to_owned());
        }
    }
    flush_to(&mut stack, &mut roots, 0);
    roots
}

pub fn split_markdown_headings(
    canvas: &Canvas,
    source_idx: usize,
    markdown: &str,
    cfg: Config,
) -> Option<(Canvas, Vec<String>)> {
    let cfg = cfg.clamp();
    let source_node = canvas.nodes().get(source_idx)?;
    let tree = parse_headings(markdown);
    if tree.is_empty() {
        return None;
    }
    let mut next = canvas.clone();
    set_collapsed(&mut next.nodes_mut()[source_idx], false);
    let source_id = source_node.id.clone();
    let source_color = source_node.color.clone();
    let (from_side, to_side) = if cfg.direction == Direction::Bi {
        Direction::Lr.sides()
    } else {
        cfg.direction.sides()
    };
    let mut added_ids = Vec::new();

    #[allow(clippy::too_many_arguments)]
    fn emit(
        items: &[HeadingItem],
        parent_id: &str,
        branch_color: Option<Color>,
        from_side: Side,
        to_side: Side,
        cfg: Config,
        next: &mut Canvas,
        added_ids: &mut Vec<String>,
    ) {
        for (i, item) in items.iter().enumerate() {
            let color = branch_color.clone().or_else(|| {
                cfg.inherit_color
                    .then(|| Color::try_from(((i % 6) + 1).to_string()).ok())
                    .flatten()
            });
            let id = fresh_id(next, "mm");
            let body = item.body.join("\n").trim().to_owned();
            let text = if body.is_empty() {
                format!("{} {}", "#".repeat(item.level.min(6)), item.title)
            } else {
                format!("{} {}\n\n{body}", "#".repeat(item.level.min(6)), item.title)
            };
            let extra_lines = if body.is_empty() {
                0
            } else {
                body.lines().count().min(4) as i64
            };
            let h = (cfg.node_height + extra_lines * 20).clamp(cfg.node_height, 220);
            let mut node = Node::new(id.clone(), 0, 0, cfg.node_width, h, NodeKind::Text { text });
            node.color = color.clone();
            let mut edge = Edge::new(fresh_id(next, "edge"), parent_id.to_owned(), id.clone());
            edge.from_side = Some(from_side);
            edge.to_side = Some(to_side);
            edge.color = color.clone();
            if cfg.enabled {
                edge.to_end = Some(End::None);
            }
            next.nodes_mut().push(node);
            next.edges_mut().push(edge);
            added_ids.push(id.clone());
            if !item.children.is_empty() {
                emit(&item.children, &id, color, from_side, to_side, cfg, next, added_ids);
            }
        }
    }

    emit(
        &tree,
        &source_id,
        source_color,
        from_side,
        to_side,
        cfg,
        &mut next,
        &mut added_ids,
    );
    let forest = Forest::build(&next);
    let root_idx = forest.root_of(&next, source_idx);
    layout_tree(&mut next, root_idx, cfg, false, None);
    Some((next, added_ids))
}

fn outline_label(node: &Node, note_texts: &HashMap<String, String>) -> String {
    match &node.kind {
        NodeKind::Text { text } => text
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .map(|l| l.trim_start_matches('#').trim())
            .filter(|l| !l.is_empty())
            .unwrap_or("（空节点）")
            .to_owned(),
        NodeKind::File { file, .. } => {
            if let Some(body) = note_texts.get(file).or_else(|| note_texts.get(&node.id))
                && let Some(first) = body
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                    .map(|l| l.trim_start_matches('#').trim())
                    .filter(|l| !l.is_empty())
            {
                return first.to_owned();
            }
            format!("[[{file}]]")
        }
        NodeKind::Link { url } => url.clone(),
        NodeKind::Group { label, .. } => label.clone().unwrap_or_else(|| "分组".into()),
    }
}

/// 将指定子树或全画布脑图导出为规范 Markdown 缩进大纲。
pub fn export_markdown_outline(
    canvas: &Canvas,
    root_id: Option<&str>,
    note_texts: &HashMap<String, String>,
) -> String {
    let forest = Forest::build(canvas);
    let nodes = canvas.nodes();
    let roots: Vec<usize> = if let Some(rid) = root_id {
        forest.by_id.get(rid).copied().into_iter().collect()
    } else {
        let mut list: Vec<usize> = (0..nodes.len())
            .filter(|&i| !matches!(nodes[i].kind, NodeKind::Group { .. }) && !forest.parent_edge.contains_key(&i))
            .collect();
        let has_trees = list.iter().any(|&i| !forest.children[i].is_empty());
        if has_trees {
            list.retain(|&i| !forest.children[i].is_empty());
        }
        list.sort_by(|&a, &b| nodes[a].y.cmp(&nodes[b].y).then_with(|| nodes[a].x.cmp(&nodes[b].x)));
        list
    };
    if roots.is_empty() {
        return String::new();
    }

    let mut lines = Vec::new();
    let mut visited = HashSet::new();
    fn walk(
        canvas: &Canvas,
        forest: &Forest,
        idx: usize,
        depth: usize,
        note_texts: &HashMap<String, String>,
        visited: &mut HashSet<usize>,
        lines: &mut Vec<String>,
    ) {
        if !visited.insert(idx) {
            return;
        }
        let node = &canvas.nodes()[idx];
        let label = outline_label(node, note_texts);
        if depth == 0 {
            lines.push(format!("# {label}"));
        } else {
            lines.push(format!("{}- {label}", "  ".repeat(depth - 1)));
        }
        let mut kids: Vec<usize> = forest.children[idx]
            .iter()
            .filter_map(|&ei| forest.by_id.get(&canvas.edges()[ei].to_node).copied())
            .collect();
        kids.sort_by(|&a, &b| {
            let (na, nb) = (&canvas.nodes()[a], &canvas.nodes()[b]);
            na.y.cmp(&nb.y).then_with(|| na.x.cmp(&nb.x))
        });
        for ci in kids {
            walk(canvas, forest, ci, depth + 1, note_texts, visited, lines);
        }
    }

    for (i, r) in roots.into_iter().enumerate() {
        if i > 0 {
            lines.push(String::new());
        }
        walk(canvas, &forest, r, 0, note_texts, &mut visited, &mut lines);
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{fold, links, resize, search};

    #[test]
    fn kit_end_to_end_mindmap_search_fold_resize_and_links() {
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            Node::new("r", 100, 100, 220, 80, NodeKind::Text { text: "# 产品路线\n[[架构设计]]".into() }),
            Node::new("f1", 440, 100, 220, 160, NodeKind::File { file: "docs/架构设计.md".into(), subpath: None }),
            Node::new("f2", 440, 320, 220, 160, NodeKind::File { file: "docs/发布计划.md".into(), subpath: None }),
        ]);

        // 1) 双链自动连线 + 8 方位端口
        let mut notes = HashMap::new();
        notes.insert("docs/架构设计.md".into(), "参见 [[发布计划]] 与细节说明".into());
        let (linked, added) = links::auto_link_nodes(&canvas, &[], &notes, &HashMap::new()).unwrap();
        assert_eq!(added, 2);
        assert_eq!(linked.edges().len(), 2);

        // 2) 画布全文模糊检索（含关联笔记正文）
        let hits = search::search_canvas(&linked, "细节说明", &notes, search::SearchOptions::default());
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "f1");

        // 3) 单卡片自身折叠与展开
        let (folded, count) = fold::fold_cards(&linked, &["f1".into()], Some(true)).unwrap();
        assert_eq!(count, 1);
        assert_eq!(folded.nodes().iter().find(|n| n.id == "f1").unwrap().height, fold::FOLDED_HEIGHT);
        let (expanded, _) = fold::fold_cards(&folded, &["f1".into()], Some(false)).unwrap();
        assert_eq!(expanded.nodes().iter().find(|n| n.id == "f1").unwrap().height, 160);

        // 4) 卡片自适应扩展并推开下方邻居
        let pushed = resize::resize_with_push(&expanded, "f1", 220, 320, resize::ResizeOptions::default()).unwrap();
        let f2_after = pushed.nodes().iter().find(|n| n.id == "f2").unwrap();
        assert!(f2_after.y >= 100 + 320 + 24, "扩大 f1 应推开下方 f2");

        // 5) 选中关联子图聚焦
        let sub = links::connected_subgraph(&linked, &["f1".into()]);
        assert_eq!(sub.outgoing_edges.len(), 1);
        assert_eq!(sub.incoming_edges.len(), 1);
        assert_eq!(sub.neighbor_nodes, vec!["f2".to_string(), "r".to_string()]);

        // 6) 脑图大纲导出
        let md = export_markdown_outline(&linked, Some("r"), &notes);
        assert!(md.contains("# 产品路线"));
    }

    #[test]
    fn bi_mindmap_sync_after_drag_flips_branch_and_subtree_and_preserves_sides() {
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            Node::new("root", 400, 300, 200, 80, NodeKind::Text { text: "中心".into() }),
            Node::new("b1", 720, 260, 180, 72, NodeKind::Text { text: "分支1".into() }),
            Node::new("b1_1", 980, 260, 160, 64, NodeKind::Text { text: "孙子1".into() }),
            Node::new("b2", 120, 300, 180, 72, NodeKind::Text { text: "分支2".into() }),
        ]);
        let mut e1 = Edge::new("e1", "root", "b1");
        e1.from_side = Some(Side::Right);
        e1.to_side = Some(Side::Left);
        let mut e11 = Edge::new("e11", "b1", "b1_1");
        e11.from_side = Some(Side::Right);
        e11.to_side = Some(Side::Left);
        let mut e2 = Edge::new("e2", "root", "b2");
        e2.from_side = Some(Side::Left);
        e2.to_side = Some(Side::Right);
        canvas.edges_mut().extend([e1, e11, e2]);

        let cfg = Config {
            enabled: true,
            direction: Direction::Bi,
            auto_layout: true,
            ..Config::default()
        };

        // 1) 将右侧分支 b1（携子孙 b1_1）拖动到根节点左侧
        let mut dragged = canvas.clone();
        dragged.nodes_mut()[1].x = 80;
        dragged.nodes_mut()[2].x = 340;
        let synced = sync_after_drag(&dragged, &["b1".into(), "b1_1".into()], cfg, false)
            .expect("跨根中心拖动应触发翻边与重排");
        let e1_after = synced.edges().iter().find(|e| e.id == "e1").unwrap();
        let e11_after = synced.edges().iter().find(|e| e.id == "e11").unwrap();
        assert_eq!(e1_after.from_side, Some(Side::Left));
        assert_eq!(e1_after.to_side, Some(Side::Right));
        assert_eq!(e11_after.from_side, Some(Side::Left));
        assert_eq!(e11_after.to_side, Some(Side::Right));
        let root_n = synced.nodes().iter().find(|n| n.id == "root").unwrap();
        let b1_n = synced.nodes().iter().find(|n| n.id == "b1").unwrap();
        let b11_n = synced.nodes().iter().find(|n| n.id == "b1_1").unwrap();
        assert!(b1_n.x + b1_n.width <= root_n.x, "b1 应排在根节点左侧");
        assert!(b11_n.x + b11_n.width <= b1_n.x, "孙子节点应自动朝左展开");

        // 2) 保留侧别整理不应把 b1 弹回右侧
        let mut relaid = synced.clone();
        layout_tree(&mut relaid, 0, cfg, true, None);
        assert_eq!(
            relaid.edges().iter().find(|e| e.id == "e1").unwrap().from_side,
            Some(Side::Left)
        );

        // 3) 关闭 auto_layout 时，用户松手位置保持不变，但边与子孙朝新侧翻转展开
        let manual_cfg = Config {
            auto_layout: false,
            ..cfg
        };
        let mut manual_drag = canvas.clone();
        manual_drag.nodes_mut()[1].x = 55;
        manual_drag.nodes_mut()[1].y = 140;
        let synced_manual =
            sync_after_drag(&manual_drag, &["b1".into(), "b1_1".into()], manual_cfg, false)
                .expect("关闭自动排版也应翻边并展开子树");
        let b1_manual = synced_manual.nodes().iter().find(|n| n.id == "b1").unwrap();
        let b11_manual = synced_manual.nodes().iter().find(|n| n.id == "b1_1").unwrap();
        assert_eq!((b1_manual.x, b1_manual.y), (55, 140));
        assert!(b11_manual.x < b1_manual.x);
    }
}
