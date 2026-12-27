use std::collections::{HashMap, HashSet};

use animation::Point;
use canvas_schema::{Color, Edge, End, Node, NodeKind};

use crate::{
    Change, Scene, Selection,
    history::{ListEdit, Marks},
    hit,
    transform::{bounds as raw_bounds, encloses},
};

/// 内部剪贴板只包含文档字段与折叠关系。文件节点仍引用同一附件。
#[derive(Clone)]
pub struct Clipboard {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    marks: Marks,
    center: Point,
}

impl Clipboard {
    /// 跨画布粘贴时把文件引用改写成目标画布可解析的相对路径。
    pub fn remap_files(&mut self, map: &HashMap<String, String>) -> usize {
        let mut changed = 0;
        for node in &mut self.nodes {
            if let NodeKind::File { file, .. } = &mut node.kind
                && let Some(next) = map.get(file)
            {
                *file = next.clone();
                changed += 1;
            }
        }
        changed
    }

    pub fn node_files(&self) -> impl Iterator<Item = &str> {
        self.nodes.iter().filter_map(|node| match &node.kind {
            NodeKind::File { file, .. } => Some(file.as_str()),
            _ => None,
        })
    }
}

/// 用 i128 计算包围盒，防止极端坐标下的边界加法溢出。
fn extent<'a>(nodes: impl Iterator<Item = &'a Node>) -> [i128; 4] {
    let mut bounds = [i128::MAX, i128::MAX, i128::MIN, i128::MIN];
    for n in nodes {
        let original = raw_bounds(n);
        let projected = hit::projected(n, original);
        if projected != original {
            bounds[0] = bounds[0].min(projected.x.floor() as i128);
            bounds[1] = bounds[1].min(projected.y.floor() as i128);
            bounds[2] = bounds[2].max((projected.x + projected.width).ceil() as i128);
            bounds[3] = bounds[3].max((projected.y + projected.height).ceil() as i128);
            continue;
        }
        let (x, y) = (i128::from(n.x), i128::from(n.y));
        let (r, b) = (x + i128::from(n.width), y + i128::from(n.height));
        bounds[0] = bounds[0].min(x.min(r));
        bounds[1] = bounds[1].min(y.min(b));
        bounds[2] = bounds[2].max(x.max(r));
        bounds[3] = bounds[3].max(y.max(b));
    }
    bounds
}

impl Scene {
    pub fn add(&mut self, node: Node) -> usize {
        self.insert(node, self.canvas.nodes().len())
    }

    pub fn add_group(&mut self, node: Node) -> usize {
        self.insert(node, 0)
    }

    fn insert(&mut self, mut node: Node, index: usize) -> usize {
        self.cancel();
        if self.indices.contains_key(&node.id) {
            let prefix = node.id.clone();
            let mut suffix = 1;
            while self.indices.contains_key(&node.id) {
                node.id = format!("{prefix}-{suffix}");
                suffix += 1;
            }
        }
        let mut marks = self.marks(|i| Some(i + usize::from(i >= index)));
        marks.selected = Selection::from([index]);
        marks.edge = None;
        self.layout(ListEdit::Insert(vec![(index, node)]), ListEdit::Keep, marks);
        index
    }

    /// 仅删除显式选中的对象。移除折叠容器时释放其成员，不隐式删除隐藏内容。
    pub fn delete_selected(&mut self) -> bool {
        self.delete_selected_with_contents(false).0
    }

    /// 删除当前选区；`include_group_contents` 为 true 时，若选中分组则级联删除其内部卡片与子分组。
    /// 返回 `(是否变更, 级联额外删除的组内节点数)`。
    pub fn delete_selected_with_contents(&mut self, include_group_contents: bool) -> (bool, usize) {
        if let Some(index) = self.selected_edge {
            return (
                self.commit(Change::Edges {
                    edit: ListEdit::remove(vec![index]),
                    selected: None,
                }),
                0,
            );
        }
        let explicit: Vec<usize> = self.selected_indices().collect();
        if explicit.is_empty() {
            return (false, 0);
        }
        if !include_group_contents {
            return (self.remove_nodes(explicit, Vec::new()), 0);
        }
        let nodes = self.canvas.nodes();
        let mut to_remove: HashSet<usize> = explicit.iter().copied().collect();
        // 递归展开选中分组及其包含的所有后代（兼顾未折叠的几何包含与已折叠的父链归属）。
        loop {
            let before = to_remove.len();
            let active_groups: Vec<usize> = to_remove
                .iter()
                .copied()
                .filter(|&i| matches!(nodes[i].kind, NodeKind::Group { .. }))
                .collect();
            if active_groups.is_empty() {
                break;
            }
            for i in 0..nodes.len() {
                if to_remove.contains(&i) {
                    continue;
                }
                let by_parent = self.parents.get(i).and_then(|p| *p).is_some_and(|p| to_remove.contains(&p));
                let by_enclose = active_groups
                    .iter()
                    .any(|&g| !self.collapsed(g) && encloses(nodes, g, i));
                if by_parent || by_enclose {
                    to_remove.insert(i);
                }
            }
            if to_remove.len() == before {
                break;
            }
        }
        let mut removed: Vec<usize> = to_remove.into_iter().collect();
        removed.sort_unstable();
        let cascaded = removed.len().saturating_sub(explicit.len());
        (self.remove_nodes(removed, Vec::new()), cascaded)
    }

    /// 返回当前显式选中的分组（及其嵌套子分组）在世界坐标中的原始包围盒，供上层同步收集组内自由笔迹。
    pub fn selected_group_bounds(&self) -> Vec<animation::Rect> {
        let nodes = self.canvas.nodes();
        self.selected_indices()
            .filter(|&i| matches!(nodes[i].kind, NodeKind::Group { .. }))
            .map(|i| raw_bounds(&nodes[i]))
            .collect()
    }

    /// 只解除显式选中的组，释放出的同层内容留在选区。未选中的内层组保留折叠状态。
    pub fn ungroup_selected(&mut self) -> bool {
        let groups: Vec<_> = self
            .selected_indices()
            .filter(|&i| matches!(self.canvas.nodes()[i].kind, NodeKind::Group { .. }))
            .collect();
        if groups.is_empty() || self.dragging() {
            return false;
        }
        self.remove_nodes(groups, self.family())
    }

    /// 编辑组内容时只展开当前容器。折叠后的新重叠节点不属于冻结的成员集。
    pub fn select_contents(&mut self) -> bool {
        let Some(&group) = self.selection.first() else {
            return false;
        };
        let nodes = self.canvas.nodes();
        if self.dragging()
            || self.selection.len() != 1
            || !matches!(nodes[group].kind, NodeKind::Group { .. })
        {
            return false;
        }
        let folded = self.collapsed(group);
        let content: Selection = (0..nodes.len())
            .filter(|&i| {
                if folded {
                    self.parents[i] == Some(group)
                } else {
                    i != group && !self.hidden(i) && encloses(nodes, group, i)
                }
            })
            .collect();
        if content.is_empty() {
            return false;
        }
        if folded {
            self.toggle_group(group);
        }
        self.set_selection(content);
        true
    }

    // 删除和解组复用一次索引重排，撤销时同时恢复端点、折叠树和原始选区。
    fn remove_nodes(&mut self, removed: Vec<usize>, released: Vec<usize>) -> bool {
        if removed.is_empty() || self.dragging() {
            return false;
        }
        let mut discard = removed.iter().copied().peekable();
        let mut kept = 0;
        let map: Vec<_> = (0..self.canvas.nodes().len())
            .map(|i| {
                if discard.next_if_eq(&i).is_some() {
                    None
                } else {
                    kept += 1;
                    Some(kept - 1)
                }
            })
            .collect();
        let edges = self
            .canvas
            .edges()
            .iter()
            .enumerate()
            .filter_map(|(i, edge)| {
                let incident = [&edge.from_node, &edge.to_node]
                    .into_iter()
                    .any(|id| self.indices.get(id).is_some_and(|&n| map[n].is_none()));
                incident.then_some(i)
            })
            .collect();
        let mut marks = self.marks(|i| map[i]);
        marks.selected.extend(
            released
                .into_iter()
                .filter(|&i| self.parents[i].is_none_or(|p| map[p].is_none()))
                .filter_map(|i| map[i]),
        );
        self.layout(ListEdit::remove(removed), ListEdit::remove(edges), marks)
    }

    pub fn group_selected(&mut self) -> bool {
        if self.dragging() {
            return false;
        }
        let members = self.family();
        let Some(&index) = members.first() else {
            return false;
        };
        let [l, t, r, b] = extent(members.iter().map(|&i| &self.canvas.nodes()[i]));
        let [Ok(x), Ok(y), Ok(w), Ok(h)] =
            [l - 28, t - 56, r - l + 56, b - t + 84].map(i64::try_from)
        else {
            return false;
        };
        let group = Node::new(
            "group",
            x,
            y,
            w,
            h,
            NodeKind::Group {
                label: Some("新分组".into()),
                background: None,
                background_style: None,
            },
        );
        // 紧贴最底层成员插入，保持其他节点间的原始顺序。
        self.insert(group, index);
        true
    }

    pub fn bring_to_front(&mut self) -> bool {
        self.reorder(true)
    }

    pub fn send_to_back(&mut self) -> bool {
        self.reorder(false)
    }

    fn reorder(&mut self, front: bool) -> bool {
        let selected = self.family();
        let len = self.canvas.nodes().len();
        if selected.is_empty() || selected.len() == len {
            return false;
        }
        let mut selected = selected.into_iter().peekable();
        let mut next = if front {
            [0, len - selected.len()]
        } else {
            [selected.len(), 0]
        };
        let order: Vec<_> = (0..len)
            .map(|i| {
                let slot = &mut next[usize::from(selected.next_if_eq(&i).is_some())];
                let index = *slot;
                *slot += 1;
                index
            })
            .collect();
        if order.iter().copied().eq(0..len) {
            return false;
        }
        let marks = self.marks(|i| Some(order[i]));
        self.layout(ListEdit::Reorder(order), ListEdit::Keep, marks)
    }

    pub fn copy_selection(&self) -> Option<Clipboard> {
        let family = self.family();
        if family.is_empty() {
            return None;
        }
        let map: HashMap<_, _> = family
            .iter()
            .copied()
            .enumerate()
            .map(|(i, old)| (old, i))
            .collect();
        let nodes: Vec<_> = family
            .into_iter()
            .map(|i| self.canvas.nodes()[i].clone())
            .collect();
        let contains = |id: &str| self.indices.get(id).is_some_and(|i| map.contains_key(i));
        let edges = self
            .canvas
            .edges()
            .iter()
            .filter(|e| e.from_node != e.to_node && contains(&e.from_node) && contains(&e.to_node))
            .cloned()
            .collect();
        let [l, t, r, b] = extent(nodes.iter());
        let center = Point::new((r + l) as f64 / 2.0, (t + b) as f64 / 2.0);
        let marks = self.marks(|i| map.get(&i).copied());
        Some(Clipboard {
            nodes,
            edges,
            center,
            marks,
        })
    }

    pub fn duplicate_selected(&mut self) -> bool {
        let Some(clip) = self.copy_selection() else {
            return false;
        };
        let at = clip.center + Point::new(40.0, 40.0);
        self.paste_owned(clip, at)
    }

    /// 原地拖拽复制指定节点集合（可含脑图子树或分组后代）并精确偏移 (dx, dy)，
    /// 保留内部连线、扩展字段与折叠关系，将选区切换到新副本并仅产生一条撤销记录。
    pub fn duplicate_indices_by(&mut self, indices: &[usize], dx: i64, dy: i64) -> bool {
        if self.dragging() || indices.is_empty() {
            return false;
        }
        let len = self.canvas.nodes().len();
        let mut members: Vec<usize> = indices.iter().copied().filter(|&i| i < len).collect();
        members.sort_unstable();
        members.dedup();
        if members.is_empty() {
            return false;
        }
        let map: HashMap<usize, usize> = members
            .iter()
            .copied()
            .enumerate()
            .map(|(new_i, old_i)| (old_i, new_i))
            .collect();
        let nodes: Vec<_> = members
            .iter()
            .map(|&i| self.canvas.nodes()[i].clone())
            .collect();
        let contains = |id: &str| self.indices.get(id).is_some_and(|i| map.contains_key(i));
        let edges = self
            .canvas
            .edges()
            .iter()
            .filter(|e| e.from_node != e.to_node && contains(&e.from_node) && contains(&e.to_node))
            .cloned()
            .collect();
        let [l, t, r, b] = extent(nodes.iter());
        let center = Point::new((r + l) as f64 / 2.0, (t + b) as f64 / 2.0);
        let mut marks = self.marks(|i| map.get(&i).copied());
        if marks.selected.is_empty() {
            marks.selected = (0..nodes.len()).collect();
        }
        let clip = Clipboard {
            nodes,
            edges,
            center,
            marks,
        };
        self.paste_owned(clip, center + Point::new(dx as f64, dy as f64))
    }

    /// 使用世界坐标定位副本中心。每次粘贴为节点和内部连线分配一组独立 ID。
    pub fn paste(&mut self, clip: &Clipboard, at: Point) -> bool {
        self.paste_owned(clip.clone(), at)
    }

    fn paste_owned(&mut self, mut clip: Clipboard, at: Point) -> bool {
        if self.dragging() || !at.is_finite() {
            return false;
        }
        let offset = at - clip.center;
        let (dx, dy) = (offset.x.round() as i128, offset.y.round() as i128);
        let start = self.canvas.nodes().len();
        let edge_start = self.canvas.edges().len();
        let existing: HashSet<_> = self.canvas.edges().iter().map(|e| e.id.as_str()).collect();
        let mut serial = start + edge_start;
        let mut fresh = |kind: &str| loop {
            serial += 1;
            let id = format!("{kind}-{serial}");
            if !self.indices.contains_key(&id) && !existing.contains(id.as_str()) {
                break id;
            }
        };
        let mut ids = HashMap::with_capacity(clip.nodes.len());
        for node in &mut clip.nodes {
            let Ok(x) = i64::try_from(dx.saturating_add(i128::from(node.x))) else {
                return false;
            };
            let Ok(y) = i64::try_from(dy.saturating_add(i128::from(node.y))) else {
                return false;
            };
            let new = fresh("node");
            ids.insert(std::mem::replace(&mut node.id, new.clone()), new);
            (node.x, node.y) = (x, y);
        }
        for edge in &mut clip.edges {
            edge.id = fresh("edge");
            edge.from_node = ids[&edge.from_node].clone();
            edge.to_node = ids[&edge.to_node].clone();
        }
        let mut marks = self.marks(Some);
        marks.edge = None;
        marks.selected = clip.marks.selected.into_iter().map(|i| start + i).collect();
        marks
            .folds
            .extend(clip.marks.folds.into_iter().map(|(i, s)| (start + i, s)));
        marks.parents.extend(
            clip.marks
                .parents
                .into_iter()
                .map(|(i, p)| (start + i, start + p)),
        );
        self.layout(
            ListEdit::append(start, clip.nodes),
            ListEdit::append(edge_start, clip.edges),
            marks,
        )
    }

    pub fn set_title(&mut self, index: usize, text: String) -> bool {
        let Some(node) = self.canvas.nodes().get(index) else {
            return false;
        };
        let value = match &node.kind {
            NodeKind::Group { label, .. } if label.as_deref().unwrap_or_default() != text => {
                (!text.is_empty()).then_some(text)
            }
            NodeKind::Link { url: current } | NodeKind::Text { text: current }
                if *current != text =>
            {
                Some(text)
            }
            _ => return false,
        };
        self.commit(Change::Title {
            id: node.id.clone(),
            value,
        })
    }

    /// 编辑器逐键更新文档后，用进入编辑时的原文将整次输入记为一个撤销步骤。
    pub fn remember_text(&mut self, index: usize, before: String) -> bool {
        let Some(node) = self.canvas.nodes().get(index) else {
            return false;
        };
        if self.dragging() || !matches!(&node.kind, NodeKind::Text { text } if *text != before) {
            return false;
        }
        self.record(Change::Title {
            id: node.id.clone(),
            value: Some(before),
        });
        true
    }

    pub fn set_color(&mut self, color: Option<Color>) -> bool {
        if let Some(i) = self.selected_edge {
            return self.canvas.edges()[i].color != color
                && self.commit(Change::EdgeColor(i, color));
        }
        let changed: Vec<_> = self
            .selected_indices()
            .filter(|&i| self.canvas.nodes()[i].color != color)
            .map(|i| (i, color.clone()))
            .collect();
        !changed.is_empty() && self.commit(Change::Colors(changed))
    }

    pub fn set_edge_label(&mut self, label: Option<String>) -> bool {
        let Some(i) = self.selected_edge else {
            return false;
        };
        self.canvas.edges()[i].label != label && self.commit(Change::Label(i, label))
    }

    pub fn set_edge_ends(&mut self, from: Option<End>, to: Option<End>) -> bool {
        let Some(i) = self.selected_edge else {
            return false;
        };
        let e = &self.canvas.edges()[i];
        (e.from_end, e.to_end) != (from, to) && self.commit(Change::Ends(i, from, to))
    }
}
