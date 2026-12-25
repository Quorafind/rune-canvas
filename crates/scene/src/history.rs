//! 每个操作可以原地变成逆操作。只保留变更字段、被移走的对象和索引映射。

use std::mem;

use canvas_schema::{Canvas, Color, Edge, End, Node, NodeKind, Side};

use crate::{HISTORY_LIMIT, Scene, Selection, Tracks, transform::Pose};

/// 索引始终升序。插入和删除采用一次归并，避免逐项移动整个数组。
pub(super) enum ListEdit<T> {
    Keep,
    Insert(Vec<(usize, T)>),
    Remove { indices: Vec<usize>, absent: bool },
    Reorder(Vec<usize>),
}

impl<T> ListEdit<T> {
    pub fn remove(indices: Vec<usize>) -> Self {
        if indices.is_empty() {
            Self::Keep
        } else {
            Self::Remove {
                indices,
                absent: false,
            }
        }
    }

    pub fn append(start: usize, values: Vec<T>) -> Self {
        if values.is_empty() {
            Self::Keep
        } else {
            Self::Insert((start..).zip(values).collect())
        }
    }

    pub(super) fn flip_for_commit(&mut self, list: &mut Option<Vec<T>>) {
        self.flip(list);
    }

    fn flip(&mut self, list: &mut Option<Vec<T>>) {
        match mem::replace(self, Self::Keep) {
            Self::Keep => {}
            Self::Insert(items) => {
                let absent = list.is_none();
                let old = list.get_or_insert_default();
                let mut indices = Vec::with_capacity(items.len());
                if items.first().is_some_and(|(i, _)| *i == old.len()) {
                    old.reserve(items.len());
                    for (i, item) in items {
                        indices.push(i);
                        old.push(item);
                    }
                } else {
                    let mut result = Vec::with_capacity(old.len() + items.len());
                    let mut source = mem::take(old).into_iter();
                    for (i, item) in items {
                        indices.push(i);
                        result.extend(source.by_ref().take(i - result.len()));
                        result.push(item);
                    }
                    result.extend(source);
                    *old = result;
                }
                *self = Self::Remove { indices, absent };
            }
            Self::Remove { indices, absent } => {
                let mut removed = Vec::with_capacity(indices.len());
                let source = list.take().unwrap_or_default();
                let mut kept = Vec::with_capacity(source.len() - indices.len());
                let mut indices = indices.into_iter().peekable();
                for (i, item) in source.into_iter().enumerate() {
                    if indices.next_if_eq(&i).is_some() {
                        removed.push((i, item));
                    } else {
                        kept.push(item);
                    }
                }
                if !absent || !kept.is_empty() {
                    *list = Some(kept);
                }
                *self = Self::Insert(removed);
            }
            Self::Reorder(mut order) => {
                let items = list.get_or_insert_default();
                let mut inverse = vec![0; order.len()];
                for (old, &new) in order.iter().enumerate() {
                    inverse[new] = old;
                }
                // 置换环原地交换，节点内的文本、附件路径和扩展字段都不复制。
                for i in 0..order.len() {
                    while order[i] != i {
                        let j = order[i];
                        items.swap(i, j);
                        order.swap(i, j);
                    }
                }
                *self = Self::Reorder(inverse);
            }
        }
    }
}

#[derive(Clone, Default)]
pub(super) struct Marks {
    pub selected: Selection,
    pub edge: Option<usize>,
    pub folds: Tracks<usize>,
    pub parents: Vec<(usize, usize)>,
}

pub(super) struct Layout {
    nodes: ListEdit<Node>,
    edges: ListEdit<Edge>,
    marks: Marks,
    added: Vec<String>,
}

pub(super) enum Change {
    Layout(Box<Layout>),
    Replace {
        node: Box<Node>,
        groups: Option<Box<Marks>>,
    },
    ReplaceCanvas {
        canvas: Box<Canvas>,
        marks: Box<Marks>,
    },
    Geometry(Vec<Pose>),
    MoveAndEdges {
        poses: Vec<Pose>,
        remove: ListEdit<Edge>,
        add: ListEdit<Edge>,
        applied: bool,
    },
    Colors(Vec<(usize, Option<Color>)>),
    Title {
        id: String,
        value: Option<String>,
    },
    Edges {
        edit: ListEdit<Edge>,
        selected: Option<usize>,
    },
    EdgeColor(usize, Option<Color>),
    Label(usize, Option<String>),
    Ends(usize, Option<End>, Option<End>),
    Reconnect {
        index: usize,
        start: bool,
        id: String,
        side: Option<Side>,
    },
}

impl Change {
    fn flip(&mut self, scene: &mut Scene) {
        match self {
            Self::Layout(edit) => {
                let marks = mem::replace(&mut edit.marks, scene.marks(Some));
                edit.nodes.flip(&mut scene.canvas.nodes);
                edit.edges.flip(&mut scene.canvas.edges);
                scene.install(marks);
            }
            Self::Replace { node, groups } => {
                let index = scene.indices[&node.id];
                mem::swap(&mut scene.canvas.nodes_mut()[index], node.as_mut());
                if let Some(marks) = groups {
                    let next = mem::replace(marks.as_mut(), scene.marks(Some));
                    scene.install_marks(next);
                } else {
                    scene.update_owners();
                }
            }
            Self::ReplaceCanvas { canvas, marks } => {
                let next = mem::replace(marks.as_mut(), scene.marks(Some));
                mem::swap(&mut scene.canvas, canvas.as_mut());
                scene.install(next);
                scene.sync_persisted_group_folds(false);
            }
            Self::Geometry(poses) => Pose::swap(&mut scene.canvas, poses),
            Self::MoveAndEdges {
                poses,
                remove,
                add,
                applied,
            } => {
                Pose::swap(&mut scene.canvas, poses);
                if *applied {
                    add.flip(&mut scene.canvas.edges);
                    remove.flip(&mut scene.canvas.edges);
                } else {
                    remove.flip(&mut scene.canvas.edges);
                    add.flip(&mut scene.canvas.edges);
                }
                *applied = !*applied;
                scene.update_owners();
            }
            Self::Colors(colors) => {
                for (i, value) in colors {
                    mem::swap(&mut scene.canvas.nodes_mut()[*i].color, value);
                }
            }
            Self::Title { id, value } => {
                let index = scene.indices[id.as_str()];
                match &mut scene.canvas.nodes_mut()[index].kind {
                    NodeKind::Group { label, .. } => mem::swap(label, value),
                    NodeKind::Text { text } | NodeKind::Link { url: text } => {
                        mem::swap(text, value.get_or_insert_default());
                    }
                    NodeKind::File { .. } => unreachable!("文件节点不通过标题操作修改路径"),
                }
            }
            Self::Edges { edit, selected } => {
                edit.flip(&mut scene.canvas.edges);
                scene.update_owners();
                mem::swap(selected, &mut scene.selected_edge);
                if let Some(i) = scene.selected_edge.take() {
                    scene.select_edge(i);
                }
            }
            Self::Label(i, value) => mem::swap(&mut scene.canvas.edges_mut()[*i].label, value),
            Self::EdgeColor(i, value) => mem::swap(&mut scene.canvas.edges_mut()[*i].color, value),
            Self::Ends(i, from, to) => {
                let edge = &mut scene.canvas.edges_mut()[*i];
                mem::swap(&mut edge.from_end, from);
                mem::swap(&mut edge.to_end, to);
            }
            Self::Reconnect {
                index,
                start,
                id,
                side,
            } => {
                let edge = &mut scene.canvas.edges_mut()[*index];
                let (node, end) = if *start {
                    (&mut edge.from_node, &mut edge.from_side)
                } else {
                    (&mut edge.to_node, &mut edge.to_side)
                };
                mem::swap(node, id);
                mem::swap(end, side);
            }
        }
    }
}

impl Scene {
    pub(super) fn marks(&self, remap: impl Fn(usize) -> Option<usize>) -> Marks {
        let parents = if self.folds.is_empty() {
            Vec::new()
        } else {
            self.parents
                .iter()
                .enumerate()
                .filter_map(|(i, &p)| Some((remap(i)?, remap(p?)?)))
                .collect()
        };
        Marks {
            selected: self.selected_indices().filter_map(&remap).collect(),
            edge: self.selected_edge,
            folds: self
                .folds
                .iter()
                .filter_map(|(&i, &spring)| Some((remap(i)?, spring)))
                .collect(),
            parents,
        }
    }

    fn install(&mut self, marks: Marks) {
        self.indices.clear();
        self.indices.extend(
            self.canvas
                .nodes()
                .iter()
                .enumerate()
                .map(|(i, n)| (n.id.clone(), i)),
        );
        self.install_marks(marks);
    }

    fn install_marks(&mut self, marks: Marks) {
        self.folds = marks.folds;
        self.parents.clear();
        self.parents.resize(self.canvas.nodes().len(), None);
        for (i, parent) in marks.parents {
            self.parents[i] = Some(parent);
        }
        self.selection.clear();
        self.emphasis.clear();
        self.magnets.clear();
        self.update_owners();
        self.set_selection(marks.selected);
        self.selected_edge = marks.edge.filter(|&i| self.edge(i).is_some());
        self.animating = true;
    }

    /// 用历史快照整体替换画布，整次替换作为一个可撤销步骤。
    pub fn replace_canvas(&mut self, canvas: Canvas) -> bool {
        self.replace_canvas_with_selection(canvas, &[])
    }

    /// 整体替换画布并选中指定节点 ID 集合，供脑图原子编辑与历史回档共用。
    pub fn replace_canvas_with_selection(
        &mut self,
        canvas: Canvas,
        selected_ids: &[String],
    ) -> bool {
        if self.dragging() || self.canvas == canvas || canvas.validate().is_err() {
            return false;
        }
        let selected: Selection = selected_ids
            .iter()
            .filter_map(|id| canvas.nodes().iter().position(|n| n.id == *id))
            .collect();
        self.commit(Change::ReplaceCanvas {
            canvas: Box::new(canvas),
            marks: Box::new(Marks {
                selected,
                ..Marks::default()
            }),
        })
    }

    /// 原位交换同 ID 的完整节点，源码、附件页码、尺寸与扩展元数据共用一个撤销步骤。
    pub fn replace_node(&mut self, index: usize, node: Node) -> bool {
        let Some(current) = self.canvas.nodes().get(index) else {
            return false;
        };
        if self.dragging() || current.id != node.id || *current == node {
            return false;
        }
        // ID 和边未变，仅校验候选节点的类型字段、扩展键和 subpath。
        let mut candidate = Canvas {
            nodes: Some(vec![node]),
            ..Canvas::default()
        };
        if candidate.validate().is_err() {
            return false;
        }
        let Some(node) = candidate.nodes_mut().pop() else {
            return false;
        };
        let was_group = matches!(current.kind, NodeKind::Group { .. });
        let is_group = matches!(node.kind, NodeKind::Group { .. });
        let groups = (was_group != is_group).then(|| {
            let mut next = self.marks(Some);
            if was_group {
                // 原折叠组改为普通节点时，直接成员恢复可见或归属原来的外层折叠组。
                next.folds.remove(&index);
                next.parents.retain_mut(|(_, parent)| {
                    if *parent != index {
                        return true;
                    }
                    let Some(outer) = self.parents[index] else {
                        return false;
                    };
                    *parent = outer;
                    true
                });
            }
            Box::new(next)
        });
        self.commit(Change::Replace {
            node: Box::new(node),
            groups,
        })
    }

    pub(super) fn layout(
        &mut self,
        nodes: ListEdit<Node>,
        edges: ListEdit<Edge>,
        marks: Marks,
    ) -> bool {
        let added = match &nodes {
            ListEdit::Insert(values) => values.iter().map(|(_, n)| n.id.clone()).collect(),
            _ => Vec::new(),
        };
        self.commit(Change::Layout(Box::new(Layout {
            nodes,
            edges,
            marks,
            added,
        })))
    }

    pub(super) fn commit(&mut self, mut edit: Change) -> bool {
        if self.dragging() {
            return false;
        }
        edit.flip(self);
        self.invalidate_spatial();
        self.record(edit);
        true
    }

    pub(super) fn record(&mut self, change: Change) {
        self.future.clear();
        if self.history.len() == HISTORY_LIMIT {
            self.history.pop_front();
        }
        self.history.push_back(change);
    }

    pub fn clear_history(&mut self) {
        self.history.clear();
        self.future.clear();
    }

    /// Rune 输入框维护独立的文字历史。使用稳定 ID 保护经过调层或成组的已编辑节点。
    pub fn protect_edited(&mut self, index: usize) {
        let Some(node) = self.canvas.nodes().get(index) else {
            return;
        };
        self.future.clear();
        if let Some(pos) = self.history.iter().rposition(|edit| match edit {
            Change::Layout(layout) => layout.added.contains(&node.id),
            Change::Replace { node: previous, .. } => previous.id == node.id,
            Change::Title { id, .. } => *id == node.id,
            _ => false,
        }) {
            self.history.drain(..=pos);
        }
    }

    pub fn can_undo(&self) -> bool {
        !self.history.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.future.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        if self.dragging() {
            self.cancel();
            return false;
        }
        let Some(mut change) = self.history.pop_back() else {
            return false;
        };
        change.flip(self);
        self.invalidate_spatial();
        self.future.push_back(change);
        true
    }

    pub fn redo(&mut self) -> bool {
        if self.dragging() {
            return false;
        }
        let Some(mut change) = self.future.pop_back() else {
            return false;
        };
        change.flip(self);
        self.invalidate_spatial();
        self.history.push_back(change);
        true
    }
}
