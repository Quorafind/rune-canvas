use crate::{
    paint::{accent, ink, outline},
    state::{State, Tool},
};
use animation::Point;
use canvas_schema::{Color, End, Node, NodeKind};
use rune::{Cursor, El, TextEdit, TextStyle, Tx, col, el, row, text, text_input};
use std::collections::VecDeque;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Tool(Tool),
    New,
    NewTab,
    CloseTab,
    Open,
    RevealCurrentFile,
    CopyCurrentPath,
    RevealSelectedFile,
    OpenSelectedFile,
    NewMarkdownNote,
    SetAssetRoot,
    ClearAssetRoot,
    OpenSettings,
    OpenHistory,
    Help,
    ResetZoom,
    Save,
    SaveAsCanvas,
    SaveAsExcalidraw,
    SaveAsExcalidrawMd,
    Formula,
    Mermaid,
    Pdf,
    Import,
    Link,
    Note,
    Group,
    Undo,
    Redo,
    Palette,
    Pin,
    PinSelection,
    Record,
    Edit,
    Duplicate,
    Delete,
    Front,
    Back,
    ArrowStart,
    ArrowEnd,
    EdgeShape(scene::EdgeShape),
    EdgeDash(Option<scene::EdgeDash>),
    EdgeThickness(Option<scene::EdgeThickness>),
    RegionSavePng,
    CardSavePng,
    CardCopyPng,
    CardCopyReference,
    CardAddReference,
    CardShareCopy,
    CardShareMirror,
    Backlinks,
    SaveQuit,
    SelectAll,
    GroupSelection,
    GroupFrame,
    OptimizeLayout,
    Fit,
    Minimap,
    Copy,
    Cut,
    Paste,
    MindmapToggle,
    MindmapChild,
    MindmapSibling,
    MindmapCollapse,
    MindmapLayout,
    MindmapSelectSubtree,
    MindmapSplitHeadings,
    MindmapExportMd,
    MindmapExportSubtreeMd,
    Search,
    CardFold,
    CardFoldAll,
    CardExpandAll,
    FitContent,
    AutoLink,
    ColorBrush,
    ToggleLayers,
    ToggleUi,
    ShowAllHidden,
    FoldGroup,
    HideSelection,
}

impl Tool {
    pub fn brush(self) -> bool {
        matches!(
            self,
            Self::Pen | Self::Pencil | Self::Highlighter | Self::Eraser
        )
    }
    pub fn shape(self) -> Option<&'static str> {
        match self {
            Self::Rectangle => Some("rectangle"),
            Self::Ellipse => Some("ellipse"),
            Self::Diamond => Some("diamond"),
            Self::Line => Some("line"),
            Self::Arrow => Some("arrow"),
            _ => None,
        }
    }
}

#[derive(Clone)]
struct TimelineStep {
    nodes: bool,
    ink: bool,
    nested: Option<crate::nested::NestedMove>,
}

// 协调笔迹、节点与跨子画布移出的可逆编辑栈，一次混合选区操作只消耗一次撤销。
#[derive(Default)]
pub struct Timeline {
    undo: VecDeque<TimelineStep>,
    redo: Vec<TimelineStep>,
}

#[derive(Clone, Copy)]
enum Field {
    Link(Point),
    Title(usize),
    MarkdownNote(Point),
}
pub struct Prompt {
    field: Field,
    title: &'static str,
    value: TextEdit,
}

impl State {
    pub fn center(&self) -> Point {
        self.camera.screen_to_world(self.viewport * 0.5)
    }
    pub fn dragging(&self) -> bool {
        self.ink.dragging()
            || self.scene.dragging()
            || self.input.sketch.is_some()
            || self.input.region_box.is_some()
            || self.input.pan.is_some()
            || self.extracting.is_some()
    }
    pub fn commit(&mut self, scene: bool, ink: bool) {
        if !(scene || ink) {
            return;
        }
        self.record(scene, ink);
        self.changed();
    }
    pub fn record(&mut self, scene: bool, ink: bool) {
        if self.timeline.undo.len() >= 64 {
            self.timeline.undo.pop_front();
        }
        self.timeline.undo.push_back(TimelineStep {
            nodes: scene,
            ink,
            nested: None,
        });
        self.timeline.redo.clear();
    }

    pub(crate) fn attach_last_nested_move(&mut self, moved: crate::nested::NestedMove) {
        if let Some(last) = self.timeline.undo.back_mut() {
            last.nested = Some(moved);
        }
    }

    pub(crate) fn record_nested_only(&mut self, moved: crate::nested::NestedMove) {
        if self.timeline.undo.len() >= 64 {
            self.timeline.undo.pop_front();
        }
        self.timeline.undo.push_back(TimelineStep {
            nodes: false,
            ink: false,
            nested: Some(moved),
        });
        self.timeline.redo.clear();
        self.changed();
    }

    fn history(&mut self, redo: bool) {
        self.finish_edit();
        if self.dragging() {
            self.cancel_drag();
            return;
        }
        let Some(step) = (if redo {
            self.timeline.redo.pop()
        } else {
            self.timeline.undo.pop_back()
        }) else {
            return;
        };
        let moved_nodes = step.nodes
            && if redo {
                self.scene.redo()
            } else {
                self.scene.undo()
            };
        let moved_ink = step.ink
            && if redo {
                self.ink.redo()
            } else {
                self.ink.undo()
            };
        if moved_ink || moved_nodes || step.nested.is_some() {
            let nested = step.nested;
            if let Some(m) = nested.as_ref() {
                let is_in = m.direction == crate::nested::NestedMoveDir::In;
                let remove_from_child = if is_in { !redo } else { redo };
                let res = if remove_from_child {
                    crate::nested::remove_from_canvas_file(
                        &m.source_path,
                        &m.source_ids,
                        &m.source_stroke_ids,
                    )
                } else {
                    crate::nested::restore_to_canvas_file(
                        &m.source_path,
                        &m.nodes,
                        &m.edges,
                        &m.strokes,
                    )
                };
                match res {
                    Ok(()) => {
                        self.nesting.refresh_card(&m.source_path);
                        let count = m.nodes.len() + m.strokes.len();
                        self.message = Some(match (is_in, redo) {
                            (true, false) => format!("已撤销移入并从子画布移除 {count} 项内容"),
                            (true, true) => format!("已重做移入 {count} 项内容到子画布"),
                            (false, false) => format!("已撤销移出并恢复 {count} 项内容到子画布"),
                            (false, true) => format!("已重做移出 {count} 项内容到当前画布"),
                        });
                    }
                    Err(err) => {
                        self.message = Some(format!("同步子画布撤销状态失败：{err}"));
                    }
                }
            }
            let next_step = TimelineStep {
                nodes: moved_nodes,
                ink: moved_ink,
                nested,
            };
            if redo {
                self.timeline.undo.push_back(next_step);
            } else {
                self.timeline.redo.push(next_step);
            }
            if moved_nodes {
                self.reset_indices();
                self.sync_theme_grid();
            }
            self.changed();
        }
    }

    pub fn reset_indices(&mut self) {
        self.input.last_click = None;
        self.input.hovered = None;
        self.input.hover.clear();
        self.editing.emphasis.clear();
        self.previews
            .retain(|id, _| self.scene.index_of(id).is_some());
        for i in 0..self.scene.canvas.nodes().len() {
            if let Some(value) = self.source(i)
                && self
                    .previews
                    .get(&self.scene.canvas.nodes()[i].id)
                    .is_none_or(|p| p.source.as_ref() != value)
            {
                self.parse(i);
            }
        }
    }

    pub fn apply_color(&mut self, color: Option<Color>) {
        let th = self.theme();
        self.stroke_color = crate::paint::tint_with(color.as_ref(), &th.palette, th.accent()).hex();
        self.stroke_color.truncate(7);
        let a = if self.scene.selected_edge().is_none()
            && self.mindmap_config().inherit_color
            && self.scene.selected_indices().next().is_some()
            && !self.scene.canvas.edges().is_empty()
        {
            let selected_ids: Vec<String> = self
                .scene
                .selected_indices()
                .map(|i| self.scene.canvas.nodes()[i].id.clone())
                .collect();
            let mut next = self.scene.canvas.clone();
            let mut changed = false;
            for n in next.nodes_mut() {
                if selected_ids.contains(&n.id) && n.color != color {
                    n.color = color.clone();
                    changed = true;
                }
            }
            for e in next.edges_mut() {
                if selected_ids.contains(&e.from_node) && e.color != color {
                    e.color = color.clone();
                    changed = true;
                }
            }
            changed && self.scene.replace_canvas_with_selection(next, &selected_ids)
        } else {
            self.scene.set_color(color)
        };
        let b = self.ink.recolor(&self.stroke_color);
        self.commit(a, b);
    }
    pub fn apply_width(&mut self, value: f64) {
        self.stroke_width = value.clamp(0.5, 48.);
        let changed = self.ink.set_width(self.stroke_width);
        self.commit(false, changed);
    }
    pub fn apply_opacity(&mut self, value: f64) {
        self.stroke_opacity = value.clamp(0.02, 1.);
        let changed = self.ink.set_opacity(self.stroke_opacity);
        self.commit(false, changed);
    }
    pub fn cancel_drag(&mut self) {
        self.scene.cancel();
        crate::drawing::finish_nodes(self, false);
        self.ink.cancel();
        self.input.sketch = None;
        self.input.region_box = None;
        self.input.pan = None;
        self.extracting = None;
        self.inject_target = None;
        self.drag_link = Default::default();
        self.drag_duplicate = false;
        self.camera.stop();
    }

    pub fn should_enter_finish(&self) -> bool {
        match self.edit_enter_mode {
            crate::state::EditEnterMode::Newline => false,
            crate::state::EditEnterMode::MindmapFinish => self.mindmap_config().enabled,
            crate::state::EditEnterMode::Finish => true,
        }
    }

    #[cfg(test)]
    pub fn cycle_edit_enter_mode(&mut self) {
        self.edit_enter_mode = self.edit_enter_mode.next();
        self.persist_preferences();
    }

    /// 统一删除选中对象：根据 `delete_group_contents` 决定是否级联移除分组内卡片与自由笔迹，
    /// 保证单步原子可撤销且不污染笔迹选区。
    fn delete_selection_respecting_group_pref(&mut self) -> (bool, bool) {
        let include = self.delete_group_contents;
        let group_rects = if include {
            self.scene.selected_group_bounds()
        } else {
            Vec::new()
        };
        let had_group = !group_rects.is_empty();
        let (nodes_deleted, node_cascaded) = self.scene.delete_selected_with_contents(include);
        let (ink_deleted, ink_cascaded) = if had_group {
            let mut ink_cascaded = 0usize;
            let mut kept = Vec::with_capacity(self.ink.strokes().len());
            for (i, stroke) in self.ink.strokes().iter().enumerate() {
                let selected = self.ink.selected(i);
                let in_group = !selected
                    && group_rects
                        .iter()
                        .any(|r| r.contains_rect(stroke.bounds()));
                if in_group {
                    ink_cascaded += 1;
                }
                if !selected && !in_group {
                    kept.push(stroke.clone());
                }
            }
            let deleted = self.ink.replace_strokes(kept);
            (deleted, ink_cascaded)
        } else {
            (self.ink.delete_selected(), 0)
        };
        let total_cascaded = node_cascaded + ink_cascaded;
        if had_group && total_cascaded > 0 {
            self.message = Some(format!(
                "已删除分组及组内 {total_cascaded} 个对象（Ctrl+Z 可撤销）"
            ));
        }
        (nodes_deleted, ink_deleted)
    }

    fn collect_mindmap_subtree(&self, roots: &[usize]) -> Vec<usize> {
        let forest = crate::mindmap::Forest::build(&self.scene.canvas);
        let edges = self.scene.canvas.edges();
        let mut seen = std::collections::HashSet::new();
        let mut stack = roots.to_vec();
        let mut out = Vec::new();
        while let Some(u) = stack.pop() {
            if !seen.insert(u) {
                continue;
            }
            out.push(u);
            if let Some(edge_indices) = forest.children.get(u) {
                for &ei in edge_indices {
                    if let Some(edge) = edges.get(ei)
                        && let Some(&child) = forest.by_id.get(&edge.to_node)
                        && !seen.contains(&child)
                    {
                        stack.push(child);
                    }
                }
            }
        }
        out
    }

    fn horizontal_anim_side(parent: animation::Rect, child: animation::Rect) -> animation::Side {
        if child.center().x < parent.center().x {
            animation::Side::Left
        } else {
            animation::Side::Right
        }
    }

    fn opposite_anim_side(side: animation::Side) -> animation::Side {
        match side {
            animation::Side::Left => animation::Side::Right,
            animation::Side::Right => animation::Side::Left,
            animation::Side::Top => animation::Side::Bottom,
            animation::Side::Bottom => animation::Side::Top,
        }
    }

    fn inherited_bi_anim_side(
        forest: &crate::mindmap::Forest,
        canvas: &canvas_schema::Canvas,
        mut idx: usize,
    ) -> Option<animation::Side> {
        let mut seen = std::collections::HashSet::from([idx]);
        while let Some((p, pei)) = forest.parent_node(canvas, idx) {
            if let Some(side) = canvas.edges().get(pei).and_then(|e| e.from_side) {
                match side {
                    canvas_schema::Side::Left => return Some(animation::Side::Left),
                    canvas_schema::Side::Right => return Some(animation::Side::Right),
                    _ => {}
                }
            }
            if !seen.insert(p) {
                break;
            }
            idx = p;
        }
        None
    }

    /// 拖动节点期间实时计算：
    /// - 脑图模式下默认携带子树（仅 Ctrl+Alt 单移父节点不带子树）；
    /// - Alt（无 Ctrl）原地拖拽复制（可叠加 Shift 正交复制）；
    /// - Ctrl/Cmd 靠近自动连线（脑图模式改接父节点，双向模式支持同根换侧）；
    /// - Ctrl/Cmd+Shift 断开既有连线（脑图模式脱离父节点）；
    /// - 双向脑图直接拖动根节点的一级分支跨过中心时，实时预览翻转后的新侧连线。
    pub fn update_drag_link(&mut self, shift: bool, cmd: bool, alt: bool, active: bool) {
        let Some(focus) = self.scene.moving_focus_index() else {
            self.drag_link = Default::default();
            self.drag_duplicate = false;
            return;
        };
        let mod_alt = cmd && alt;
        let alt_dup = alt && !cmd;
        let is_detach = active && cmd && shift && !alt;
        let is_auto = active && cmd && !shift && !alt;
        let mm_cfg = self.mindmap_config();
        let mm_on = mm_cfg.enabled;
        let bi_mode = mm_on && mm_cfg.direction == crate::mindmap::Direction::Bi;

        self.drag_duplicate = active && alt_dup;

        if mm_on && !mod_alt {
            let roots: Vec<usize> = self.scene.selected_indices().collect();
            let extra = self.collect_mindmap_subtree(&roots);
            self.scene.set_drag_extra_nodes(&extra);
        } else {
            self.scene.set_drag_extra_nodes(&[]);
        }

        let Some(moving_vec) = self.scene.moving_node_indices() else {
            self.drag_link = Default::default();
            return;
        };
        let moving_set: std::collections::HashSet<usize> = moving_vec.iter().copied().collect();
        let nodes = self.scene.canvas.nodes();
        let edges = self.scene.canvas.edges();

        let primary_idx = if moving_set.contains(&focus) {
            focus
        } else {
            moving_vec
                .iter()
                .copied()
                .find(|&i| !matches!(nodes[i].kind, NodeKind::Group { .. }))
                .unwrap_or(focus)
        };

        if !is_auto && !is_detach {
            let mut mindmap_flip = None;
            if active
                && !alt_dup
                && self.inject_target.is_none()
                && bi_mode
                && !self.scene.hidden(primary_idx)
                && !matches!(nodes[primary_idx].kind, NodeKind::Group { .. })
            {
                let forest = crate::mindmap::Forest::build(&self.scene.canvas);
                if let Some((parent_idx, pei)) = forest.parent_node(&self.scene.canvas, primary_idx)
                    && !moving_set.contains(&parent_idx)
                    && !self.scene.hidden(parent_idx)
                    && forest.parent_node(&self.scene.canvas, parent_idx).is_none()
                {
                    let old_side = match edges[pei].from_side {
                        Some(canvas_schema::Side::Left) => animation::Side::Left,
                        Some(canvas_schema::Side::Right) => animation::Side::Right,
                        _ => {
                            let orig_child = self
                                .scene
                                .moving_initial_rect(primary_idx)
                                .unwrap_or_else(|| self.scene.rect(primary_idx));
                            Self::horizontal_anim_side(self.scene.rect(parent_idx), orig_child)
                        }
                    };
                    let new_side = Self::horizontal_anim_side(
                        self.scene.rect(parent_idx),
                        self.scene.rect(primary_idx),
                    );
                    if new_side != old_side {
                        mindmap_flip = Some(crate::state::DragMindmapFlip {
                            parent_idx,
                            moving_idx: primary_idx,
                            edge_idx: pei,
                            from_side: new_side,
                            to_side: Self::opposite_anim_side(new_side),
                        });
                    }
                }
            }
            self.drag_link = crate::state::DragLinkState {
                detach_edges: Vec::new(),
                detach_mindmap: false,
                auto_link: None,
                mindmap_flip,
            };
            return;
        }

        if is_detach {
            let mut detach_edges = Vec::new();
            for (ei, edge) in edges.iter().enumerate() {
                if edge.from_node == edge.to_node {
                    continue;
                }
                let (Some(a), Some(b)) = (
                    self.scene.index_of(&edge.from_node),
                    self.scene.index_of(&edge.to_node),
                ) else {
                    continue;
                };
                let from_in = moving_set.contains(&a);
                let to_in = moving_set.contains(&b);
                if mm_on {
                    if to_in && !from_in {
                        detach_edges.push(ei);
                    }
                } else if from_in != to_in {
                    detach_edges.push(ei);
                }
            }
            self.drag_link = crate::state::DragLinkState {
                detach_edges,
                detach_mindmap: mm_on,
                auto_link: None,
                mindmap_flip: None,
            };
            return;
        }

        // Ctrl/Cmd + 拖动：自动吸附连线到附近节点
        if self.scene.hidden(primary_idx) {
            self.drag_link = Default::default();
            return;
        }
        let primary_rect = self.scene.rect(primary_idx);
        let mut excluded = moving_set.clone();
        if mm_on {
            for idx in self.collect_mindmap_subtree(&[primary_idx]) {
                excluded.insert(idx);
            }
        }
        let forest = bi_mode.then(|| crate::mindmap::Forest::build(&self.scene.canvas));
        let mut already_linked = std::collections::HashSet::new();
        let mut replace_edges = Vec::new();
        let mut parent_from_idx = None;
        for (ei, edge) in edges.iter().enumerate() {
            if edge.from_node == edge.to_node {
                continue;
            }
            let (Some(a), Some(b)) = (
                self.scene.index_of(&edge.from_node),
                self.scene.index_of(&edge.to_node),
            ) else {
                continue;
            };
            if mm_on {
                if b == primary_idx && !moving_set.contains(&a) {
                    if parent_from_idx.is_none() {
                        parent_from_idx = Some(a);
                    }
                    replace_edges.push(ei);
                    let allow_switch_side = if let Some(ref f) = forest
                        && f.parent_node(&self.scene.canvas, a).is_none()
                    {
                        let old_side = match edge.from_side {
                            Some(canvas_schema::Side::Left) => animation::Side::Left,
                            Some(canvas_schema::Side::Right) => animation::Side::Right,
                            _ => {
                                let orig_child = self
                                    .scene
                                    .moving_initial_rect(primary_idx)
                                    .unwrap_or(primary_rect);
                                Self::horizontal_anim_side(self.scene.rect(a), orig_child)
                            }
                        };
                        let new_side = Self::horizontal_anim_side(self.scene.rect(a), primary_rect);
                        new_side != old_side
                    } else {
                        false
                    };
                    if !allow_switch_side {
                        already_linked.insert(a);
                    }
                }
            } else if a == primary_idx {
                already_linked.insert(b);
            } else if b == primary_idx {
                already_linked.insert(a);
            }
        }
        let max_dist = 140. / self.camera.zoom().max(0.05);
        let mut best: Option<(usize, f64)> = None;
        for i in (0..nodes.len()).rev() {
            if excluded.contains(&i) || already_linked.contains(&i) || self.scene.hidden(i) {
                continue;
            }
            if !self.visible(i) {
                continue;
            }
            let r = self.scene.rect(i);
            if matches!(nodes[i].kind, NodeKind::Group { .. })
                && !self.scene.collapsed(i)
                && r.contains_rect(primary_rect)
            {
                continue;
            }
            let dx = (primary_rect.x - (r.x + r.width))
                .max(r.x - (primary_rect.x + primary_rect.width))
                .max(0.0);
            let dy = (primary_rect.y - (r.y + r.height))
                .max(r.y - (primary_rect.y + primary_rect.height))
                .max(0.0);
            let gap = dx.hypot(dy);
            if gap > max_dist {
                continue;
            }
            if best.is_none_or(|(_, d)| gap < d) {
                best = Some((i, gap));
            }
        }
        let auto_link = best.map(|(target_idx, _)| {
            let (from_side, to_side) = if let Some(ref f) = forest {
                let side = Self::inherited_bi_anim_side(f, &self.scene.canvas, target_idx)
                    .unwrap_or_else(|| {
                        Self::horizontal_anim_side(self.scene.rect(target_idx), primary_rect)
                    });
                (side, Self::opposite_anim_side(side))
            } else {
                let b = animation::Bezier::between(
                    self.scene.rect(target_idx),
                    None,
                    primary_rect,
                    None,
                );
                (b.from_side, b.to_side)
            };
            let title = canvas_kit::fold::card_title(&nodes[target_idx]);
            crate::state::DragAutoLink {
                target_idx,
                moving_idx: primary_idx,
                from_side,
                to_side,
                title,
                replace_edges: if mm_on { replace_edges } else { Vec::new() },
                switch_side: bi_mode && parent_from_idx == Some(target_idx),
            }
        });
        self.drag_link = crate::state::DragLinkState {
            detach_edges: Vec::new(),
            detach_mindmap: false,
            auto_link,
            mindmap_flip: None,
        };
    }

    pub fn drag_link_edge_edits(&self) -> (Vec<usize>, Option<canvas_schema::Edge>) {
        if let Some(al) = &self.drag_link.auto_link {
            let nodes = self.scene.canvas.nodes();
            if al.target_idx < nodes.len() && al.moving_idx < nodes.len() {
                let to_port = |s: animation::Side| match s {
                    animation::Side::Left => canvas_schema::Side::Left,
                    animation::Side::Right => canvas_schema::Side::Right,
                    animation::Side::Top => canvas_schema::Side::Top,
                    animation::Side::Bottom => canvas_schema::Side::Bottom,
                };
                let mut edge = canvas_schema::Edge::new(
                    self.scene.fresh_edge_id(),
                    nodes[al.target_idx].id.clone(),
                    nodes[al.moving_idx].id.clone(),
                );
                edge.from_side = Some(to_port(al.from_side));
                edge.to_side = Some(to_port(al.to_side));
                if let Some(prev) = al
                    .replace_edges
                    .first()
                    .and_then(|&ei| self.scene.canvas.edges().get(ei))
                {
                    edge.color = prev.color.clone();
                    edge.from_end = prev.from_end;
                    edge.to_end = prev.to_end;
                } else if self.mindmap_config().enabled {
                    edge.to_end = Some(End::None);
                }
                return (al.replace_edges.clone(), Some(edge));
            }
        }
        (self.drag_link.detach_edges.clone(), None)
    }

    pub fn next_id(&self) -> String {
        let mut n = self.scene.canvas.nodes().len() + 1;
        loop {
            let id = format!("rune-{n}");
            if self.scene.index_of(&id).is_none() {
                return id;
            }
            n += 1;
        }
    }

    pub fn draft_node(&self) -> Option<Node> {
        let (a, b) = self.input.sketch?;
        let tool = self.input.tool;
        let kind = tool.shape()?;
        let mut delta = b - a;
        if delta.length() * self.camera.zoom() < 3. {
            delta = if matches!(tool, Tool::Line | Tool::Arrow) {
                Point::new(180., 0.)
            } else {
                Point::new(168., 108.)
            };
        }
        let mut node = exchange::make_shape(
            self.next_id(),
            kind,
            a.x.round() as i64,
            a.y.round() as i64,
            delta.x.round() as i64,
            delta.y.round() as i64,
            &self.stroke_color,
        );
        if let Some(meta) = node.extra.get_mut("excalidraw") {
            meta["strokeWidth"] = self.stroke_width.min(20.).into();
            meta["opacity"] = (100. * self.stroke_opacity).round().into();
            meta["roughness"] = 1.into();
        }
        Some(node)
    }

    pub fn extend_shape(&mut self, mut p: Point, constrain: bool) {
        if let Some((start, end)) = &mut self.input.sketch {
            if constrain {
                let v = p - *start;
                let unit = std::f64::consts::FRAC_PI_4;
                let angle = (v.y.atan2(v.x) / unit).round() * unit;
                p = *start
                    + if matches!(self.input.tool, Tool::Line | Tool::Arrow) {
                        Point::new(angle.cos(), angle.sin()) * v.length()
                    } else {
                        Point::new(v.x.signum(), v.y.signum()) * v.x.abs().max(v.y.abs())
                    };
            }
            *end = p;
        }
    }

    fn prompt(&mut self, field: Field, title: &'static str, value: &str, tx: &mut Tx) {
        self.prompt = Some(Prompt {
            field,
            title,
            value: TextEdit::new(value),
        });
        tx.focus_when_shown("property", false);
    }
    pub fn begin_edit_edge(&mut self, index: usize, tx: &mut Tx) {
        self.finish_edit();
        let Some(edge) = self.scene.canvas.edges().get(index) else {
            return;
        };
        let initial = edge.label.clone().unwrap_or_default();
        let buffer = TextEdit::new(&initial);
        self.scene.select_edge(index);
        self.editing_edge = Some(crate::state::EdgeLabelEdit { index, buffer });
        tx.focus_when_shown("edge-label-editor", true);
    }

    pub fn commit_edge_edit(&mut self, tx: &mut Tx) {
        self.finish_edit();
        tx.blur();
    }

    pub fn cancel_edge_edit(&mut self, tx: &mut Tx) {
        self.editing_edge = None;
        tx.blur();
    }

    pub fn begin_edit_shape(&mut self, index: usize, tx: &mut Tx) {
        self.finish_edit();
        let Some(node) = self.scene.canvas.nodes().get(index) else {
            return;
        };
        if !crate::shapes::is_textbox_shape(node) {
            return;
        }
        let initial = match &node.kind {
            NodeKind::Text { text } => text.clone(),
            _ => String::new(),
        };
        let mut buffer = TextEdit::new(&initial);
        buffer.set_caret(initial.len());
        self.camera.stop();
        self.scene.select(index);
        self.editing_shape = Some(crate::state::ShapeTextEdit {
            index,
            buffer,
            initial,
        });
        tx.focus_when_shown("shape-text-editor", true);
    }

    pub fn commit_shape_edit(&mut self, tx: &mut Tx) {
        self.finish_edit();
        tx.blur();
    }

    pub fn cancel_shape_edit(&mut self, tx: &mut Tx) {
        self.editing_shape = None;
        tx.blur();
    }

    pub fn set_edge_thickness(&mut self, thickness: Option<scene::EdgeThickness>) -> bool {
        let Some(index) = self.scene.selected_edge() else {
            return false;
        };
        let Some(edge) = self.scene.canvas.edges().get(index) else {
            return false;
        };
        let mut style = scene::EdgeStyle::of(edge);
        let next_thickness = thickness.unwrap_or_else(|| style.thickness.next());
        if style.thickness == next_thickness
            && edge
                .extra
                .get("excalidraw")
                .and_then(|v| v.get("strokeWidth"))
                .is_none()
        {
            return false;
        }
        style.thickness = next_thickness;
        let mut next = self.scene.canvas.clone();
        let target = &mut next.edges_mut()[index];
        style.write_to(target);
        if let Some(serde_json::Value::Object(map)) = target.extra.get_mut("excalidraw") {
            map.remove("strokeWidth");
        }
        let changed = self.scene.replace_canvas_with_selection(next, &[]);
        self.scene.select_edge(index);
        changed
    }

    /// 将世界矩形离屏光栅化为 2× PNG，最多 2048 像素边。
    pub fn region_png(&self, rect: animation::Rect) -> image::RgbaImage {
        let scale = (2.0_f64).min(2048.0 / rect.width.max(rect.height).max(1.0)).max(0.5);
        let img_w = (rect.width * scale).round().clamp(1.0, 2048.0) as u32;
        let img_h = (rect.height * scale).round().clamp(1.0, 2048.0) as u32;
        let th = self.theme();
        let to_rgba = |c: rune::Color| -> image::Rgba<u8> {
            image::Rgba([
                (c.r.clamp(0., 1.) * 255.).round() as u8,
                (c.g.clamp(0., 1.) * 255.).round() as u8,
                (c.b.clamp(0., 1.) * 255.).round() as u8,
                (c.a.clamp(0., 1.) * 255.).round() as u8,
            ])
        };
        let blend = |dst: &mut image::Rgba<u8>, src: image::Rgba<u8>| {
            let a = src[3] as f32 / 255.;
            let inv = 1. - a;
            dst[0] = (src[0] as f32 * a + dst[0] as f32 * inv).round() as u8;
            dst[1] = (src[1] as f32 * a + dst[1] as f32 * inv).round() as u8;
            dst[2] = (src[2] as f32 * a + dst[2] as f32 * inv).round() as u8;
            dst[3] = 255;
        };
        let fill_rect = |img: &mut image::RgbaImage, x0: i32, y0: i32, x1: i32, y1: i32, c: image::Rgba<u8>| {
            let sx = x0.max(0) as u32;
            let sy = y0.max(0) as u32;
            let ex = x1.min(img.width() as i32).max(0) as u32;
            let ey = y1.min(img.height() as i32).max(0) as u32;
            for py in sy..ey {
                for px in sx..ex {
                    blend(img.get_pixel_mut(px, py), c);
                }
            }
        };
        let draw_seg = |img: &mut image::RgbaImage, p0: Point, p1: Point, thick: f64, c: image::Rgba<u8>| {
            let steps = ((p1.x - p0.x).hypot(p1.y - p0.y).ceil() as usize).max(1);
            let r = (thick * 0.5).max(0.75);
            for k in 0..=steps {
                let t = k as f64 / steps as f64;
                let cx = p0.x + (p1.x - p0.x) * t;
                let cy = p0.y + (p1.y - p0.y) * t;
                fill_rect(
                    img,
                    (cx - r).floor() as i32,
                    (cy - r).floor() as i32,
                    (cx + r).ceil() as i32,
                    (cy + r).ceil() as i32,
                    c,
                );
            }
        };
        let map = |wpt: Point| Point::new((wpt.x - rect.x) * scale, (wpt.y - rect.y) * scale);

        let mut img = image::RgbaImage::from_pixel(img_w, img_h, to_rgba(th.paper()));
        if self.grid_visible {
            let step = self.scene.snap.grid_size.clamp(4, 160) as f64;
            let dot_c = to_rgba(rune::Color::srgb(th.dot).alpha(0.55));
            let mut gx = (rect.x / step).floor() * step;
            while gx <= rect.x + rect.width {
                let mut gy = (rect.y / step).floor() * step;
                while gy <= rect.y + rect.height {
                    let sp = map(Point::new(gx, gy));
                    fill_rect(&mut img, sp.x as i32 - 1, sp.y as i32 - 1, sp.x as i32 + 1, sp.y as i32 + 1, dot_c);
                    gy += step;
                }
                gx += step;
            }
        }
        // 节点底板与描边
        for (i, node) in self.scene.canvas.nodes().iter().enumerate() {
            if self.scene.hidden(i) {
                continue;
            }
            let nr = self.scene.rect(i);
            if !nr.intersects(rect) {
                continue;
            }
            let p0 = map(Point::new(nr.x, nr.y));
            let p1 = map(Point::new(nr.x + nr.width, nr.y + nr.height));
            let group = matches!(node.kind, NodeKind::Group { .. });
            let tint = crate::paint::tint_with(
                node.color.as_ref(),
                &th.palette,
                if group { th.accent() } else { th.line() },
            );
            let fill = if group {
                tint.alpha(0.1)
            } else if node.color.is_some() {
                th.card().mix(tint, 0.1)
            } else {
                th.card()
            };
            let (x0, y0, x1, y1) = (p0.x.round() as i32, p0.y.round() as i32, p1.x.round() as i32, p1.y.round() as i32);
            fill_rect(&mut img, x0, y0, x1, y1, to_rgba(fill));
            let border_c = to_rgba(tint.alpha(0.85));
            let bw = (1.5 * scale).round().max(1.) as i32;
            fill_rect(&mut img, x0, y0, x1, y0 + bw, border_c);
            fill_rect(&mut img, x0, y1 - bw, x1, y1, border_c);
            fill_rect(&mut img, x0, y0, x0 + bw, y1, border_c);
            fill_rect(&mut img, x1 - bw, y0, x1, y1, border_c);
        }
        // 连线
        let wire_default = th.dim().mix(th.line(), 0.25);
        for (i, edge) in self.scene.canvas.edges().iter().enumerate() {
            let Some(b) = self.scene.edge(i) else { continue };
            let style = scene::EdgeStyle::of(edge);
            let color = to_rgba(crate::paint::tint_with(edge.color.as_ref(), &th.palette, wire_default));
            let thick = 2.0 * scale * style.thickness.width_scale() as f64;
            let pts: Vec<Point> = if let Some(route) = self.scene.native_route(edge, b) {
                route.into_iter().map(map).collect()
            } else {
                (0..=32).map(|k| map(b.sample(k as f64 / 32.))).collect()
            };
            for pair in pts.windows(2) {
                draw_seg(&mut img, pair[0], pair[1], thick, color);
            }
        }
        // 笔迹
        for (i, stroke) in self.ink.strokes().iter().enumerate() {
            if self.stroke_hidden(i) {
                continue;
            }
            if !stroke.bounds().intersects(rect) {
                continue;
            }
            let hex = stroke.color.trim_start_matches('#');
            let base = u32::from_str_radix(hex, 16).map_or_else(|_| th.ink(), rune::Color::srgb);
            let color = to_rgba(base.alpha(stroke.opacity as f32));
            let thick = (stroke.width * scale).max(1.5);
            let pts: Vec<Point> = stroke.samples.iter().map(|s| map(s.point())).collect();
            for pair in pts.windows(2) {
                draw_seg(&mut img, pair[0], pair[1], thick, color);
            }
        }

        img
    }

    pub fn export_region_png(&mut self, rect: animation::Rect) -> Result<std::path::PathBuf, String> {
        let img = self.region_png(rect);
        let dir = if self.dir.as_os_str().is_empty() {
            std::env::temp_dir()
        } else {
            self.dir.clone()
        };
        self.save_png(img, &dir, "region")
    }

    /// 将单张卡片按可视区域导出为 PNG，供右键直接复制/保存为图片。
    pub fn export_card_png(&self, index: usize) -> Result<std::path::PathBuf, String> {
        let name = self.scene.canvas.nodes().get(index).map(|n| n.id.clone()).unwrap_or_default();
        if self.scene.hidden(index) {
            return Err(format!("卡片 {name} 已隐藏"));
        }
        let rect = self.scene.rect(index);
        let dir = if self.dir.as_os_str().is_empty() {
            std::env::temp_dir()
        } else {
            self.dir.clone()
        };
        self.save_png(self.region_png(rect), &dir, "card")
    }

    fn save_png(
        &self,
        img: image::RgbaImage,
        dir: &std::path::Path,
        suffix: &str,
    ) -> Result<std::path::PathBuf, String> {
        let stem: String = self
            .title
            .chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let out = dir.join(format!("{stem}-{suffix}-{ts}.png"));
        img.save(&out).map_err(|e| format!("保存 PNG 失败：{e}"))?;
        Ok(out)
    }

    pub fn set_edge_shape(&mut self, shape: scene::EdgeShape) -> bool {
        let Some(index) = self.scene.selected_edge() else {
            return false;
        };
        let Some(edge) = self.scene.canvas.edges().get(index) else {
            return false;
        };
        let mut style = scene::EdgeStyle::of(edge);
        if style.shape == shape && edge.extra.get("excalidraw").and_then(|v| v.get("elbowed")).is_none() {
            return false;
        }
        style.shape = shape;
        let mut next = self.scene.canvas.clone();
        let target = &mut next.edges_mut()[index];
        style.write_to(target);
        if let Some(serde_json::Value::Object(map)) = target.extra.get_mut("excalidraw") {
            map.remove("elbowed");
        }
        let changed = self.scene.replace_canvas_with_selection(next, &[]);
        self.scene.select_edge(index);
        changed
    }

    pub fn set_edge_dash(&mut self, dash: Option<scene::EdgeDash>) -> bool {
        let Some(index) = self.scene.selected_edge() else {
            return false;
        };
        let Some(edge) = self.scene.canvas.edges().get(index) else {
            return false;
        };
        let mut style = scene::EdgeStyle::of(edge);
        let next_dash = dash.unwrap_or_else(|| style.dash.next());
        if style.dash == next_dash && edge.extra.get("excalidraw").and_then(|v| v.get("strokeStyle")).is_none() {
            return false;
        }
        style.dash = next_dash;
        let mut next = self.scene.canvas.clone();
        let target = &mut next.edges_mut()[index];
        style.write_to(target);
        if let Some(serde_json::Value::Object(map)) = target.extra.get_mut("excalidraw") {
            map.remove("strokeStyle");
        }
        let changed = self.scene.replace_canvas_with_selection(next, &[]);
        self.scene.select_edge(index);
        changed
    }

    pub fn group_selection(&mut self, force_canvas_group: bool) -> (bool, bool) {
        let has_nodes = self.scene.selected_indices().next().is_some();
        let has_ink = self.ink.has_selection();
        if !force_canvas_group && !has_nodes && has_ink {
            return (false, self.ink.group_selected());
        }
        if has_nodes && !has_ink && !force_canvas_group {
            return (self.scene.group_selected(), false);
        }
        // 画笔与节点混合编组，或用户显式选择「用画布分组框住笔迹」
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for i in self.scene.selected_indices() {
            let r = self.scene.rect(i);
            min_x = min_x.min(r.x);
            min_y = min_y.min(r.y);
            max_x = max_x.max(r.x + r.width);
            max_y = max_y.max(r.y + r.height);
        }
        if let Some(ib) = self.ink.selection_bounds() {
            min_x = min_x.min(ib.x);
            min_y = min_y.min(ib.y);
            max_x = max_x.max(ib.x + ib.width);
            max_y = max_y.max(ib.y + ib.height);
        }
        if !min_x.is_finite() {
            return (false, false);
        }
        let id = self.next_id();
        let group = Node::new(
            id,
            (min_x - 28.).round() as i64,
            (min_y - 56.).round() as i64,
            ((max_x - min_x) + 56.).round().max(120.) as i64,
            ((max_y - min_y) + 84.).round().max(96.) as i64,
            NodeKind::Group {
                label: Some("新分组".into()),
                background: None,
                background_style: None,
            },
        );
        self.scene.add_group(group);
        self.ink.clear_selection();
        (true, false)
    }

    fn edit_selected(&mut self, tx: &mut Tx) {
        if let Some(e) = self.scene.selected_edge() {
            self.begin_edit_edge(e, tx);
            return;
        }
        let Some(i) = self.scene.selected_indices().next() else {
            return;
        };
        match &self.scene.canvas.nodes()[i].kind {
            NodeKind::Group { label, .. } => {
                let text = label.clone().unwrap_or_default();
                self.prompt(Field::Title(i), "分组名称", &text, tx);
            }
            NodeKind::Link { url } => {
                let url = url.clone();
                self.prompt(Field::Title(i), "编辑网址", &url, tx);
            }
            _ => self.begin_edit(i, 0, tx),
        }
    }
    fn accept_prompt(&mut self, tx: &mut Tx) {
        let Some(prompt) = self.prompt.take() else {
            return;
        };
        let value = prompt.value.text.trim().to_owned();
        tx.blur();
        match prompt.field {
            Field::MarkdownNote(at) => {
                if !value.is_empty() {
                    self.create_markdown_note_at(&value, at, tx);
                }
            }
            Field::Title(i) => {
                let changed = self.scene.set_title(i, value);
                self.commit(changed, false);
            }
            Field::Link(at) => {
                if !value.is_empty() {
                    self.add_node_maybe_wired(
                        Node::new(
                            self.next_id(),
                            (at.x - 145.) as i64,
                            (at.y - 50.) as i64,
                            290,
                            100,
                            NodeKind::Link { url: value },
                        ),
                        false,
                    );
                    self.commit(true, false);
                }
            }
        }
    }

    pub fn act(&mut self, action: Action, tx: &mut Tx) {
        use Action::*;
        let at = self.menu_world();
        self.context_menu = None;
        if !matches!(
            action,
            Note | Group | Link | Import | Formula | Mermaid | Pdf | NewMarkdownNote
        ) {
            self.pending_wire = None;
        }
        if !matches!(
            action,
            Note | Group
                | Link
                | Import
                | Formula
                | Mermaid
                | Pdf
                | NewMarkdownNote
                | RegionSavePng
        ) {
            self.pending_region = None;
        }
        let palette_was_open = self.palette_open;
        self.close_popovers();
        self.palette_open = palette_was_open;
        if self.exporting {
            return;
        }
        if !self.ready
            && !matches!(
                action,
                New | NewTab
                    | CloseTab
                    | Open
                    | RevealCurrentFile
                    | CopyCurrentPath
                    | SetAssetRoot
                    | ClearAssetRoot
                    | OpenSettings
                    | Pin
            )
        {
            return;
        }
        if self.dragging() {
            self.cancel_drag();
        }
        if !matches!(
            action,
            Save | SaveQuit
                | Fit
                | ResetZoom
                | Pin
                | Minimap
                | ToggleUi
                | OpenSettings
                | OpenHistory
                | Help
                | RevealCurrentFile
                | CopyCurrentPath
        ) {
            self.finish_edit();
        }
        if self.ui_hidden
            && matches!(
                action,
                OpenSettings | OpenHistory | Help | Palette | Search | ToggleLayers | Backlinks
            )
        {
            self.ui_hidden = false;
        }
        let (a, b) = match action {
            Tool(t) => {
                self.change_tool(t);
                self.palette_open = t.brush();
                return;
            }
            New => {
                self.new_file();
                return;
            }
            NewTab => {
                self.new_tab();
                return;
            }
            CloseTab => {
                let idx = self.tabs.active;
                self.request_close_tab(idx, tx);
                return;
            }
            Open => {
                self.open_dialog(tx);
                return;
            }
            RevealCurrentFile => {
                self.reveal_current_file(tx);
                return;
            }
            CopyCurrentPath => {
                self.copy_current_path(tx);
                return;
            }
            RevealSelectedFile => {
                self.reveal_selected_file(tx);
                return;
            }
            OpenSelectedFile => {
                self.open_selected_file(tx);
                return;
            }
            NewMarkdownNote => {
                self.change_tool(crate::state::Tool::Select);
                self.prompt(
                    Field::MarkdownNote(at.unwrap_or_else(|| self.center())),
                    "新建 Markdown 笔记名称",
                    "",
                    tx,
                );
                return;
            }
            SetAssetRoot => {
                self.asset_root_dialog(tx);
                return;
            }
            ClearAssetRoot => {
                self.set_asset_root(None);
                return;
            }
            OpenSettings => {
                self.backlinks.close();
                self.settings_open = true;
                self.open_dropdown = None;
                return;
            }
            OpenHistory => {
                self.backlinks.close();
                self.history_open = !self.history_open;
                return;
            }
            Help => {
                self.help = true;
                return;
            }
            ResetZoom => {
                self.camera.stop();
                self.zoom(self.viewport * 0.5, 1. / self.camera.zoom());
                return;
            }
            Save | SaveQuit => {
                if self.path.is_none() {
                    self.save_dialog(self.new_format.extension(), action == SaveQuit, tx);
                } else {
                    self.save(action == SaveQuit);
                }
                return;
            }
            SaveAsCanvas => {
                self.save_dialog("canvas", false, tx);
                return;
            }
            SaveAsExcalidraw => {
                self.save_dialog("excalidraw", false, tx);
                return;
            }
            SaveAsExcalidrawMd => {
                self.save_dialog("excalidraw.md", false, tx);
                return;
            }
            Import => {
                self.import_dialog(at, tx);
                return;
            }
            Formula | Mermaid => {
                self.change_tool(crate::state::Tool::Select);
                let spec = if action == Formula {
                    exchange::Embed::Latex {
                        source: r"\int_0^1 x^2\,dx = \frac{1}{3}".into(),
                    }
                } else {
                    exchange::Embed::Mermaid {
                        source: "flowchart LR\n    A[构思] --> B[绘制]\n    B --> C[交付]".into(),
                    }
                };
                crate::embed_editor::open(self, None, spec, tx);
                if let Some(editor) = self.embed_editor.as_mut() {
                    editor.anchor = at;
                }
                return;
            }
            Pdf => {
                self.pdf_dialog(at, tx);
                return;
            }
            Pin => {
                crate::pin::toggle(self, tx);
                return;
            }
            PinSelection => {
                crate::pin::selected(self, tx);
                return;
            }
            Record => {
                if self.audio.active() {
                    self.audio.stop();
                } else if let Err(error) = self.audio.start(&self.dir) {
                    self.message = Some(error);
                }
                return;
            }
            Palette => {
                self.palette_open = !self.palette_open;
                return;
            }
            Minimap => {
                self.minimap_visible = !self.minimap_visible;
                self.minimap_drag = None;
                self.persist_preferences();
                return;
            }
            Link => {
                self.change_tool(crate::state::Tool::Select);
                self.prompt(
                    Field::Link(at.unwrap_or_else(|| self.center())),
                    "添加网页链接",
                    "https://",
                    tx,
                );
                return;
            }
            Note | Group => {
                self.change_tool(crate::state::Tool::Select);
                if let Some(point) = at {
                    self.add_at(action == Group, point, tx);
                } else {
                    self.add(action == Group, tx);
                }
                return;
            }
            Edit => {
                self.edit_selected(tx);
                return;
            }
            Fit => {
                self.fit();
                return;
            }
            Undo | Redo => {
                self.history(action == Redo);
                return;
            }
            SelectAll => {
                self.scene.select_all();
                self.ink.select_all();
                return;
            }
            GroupSelection => self.group_selection(false),
            GroupFrame => self.group_selection(true),
            OptimizeLayout => {
                self.optimize_selected_layout();
                return;
            }
            EdgeShape(shape) => (self.set_edge_shape(shape), false),
            EdgeDash(dash) => (self.set_edge_dash(dash), false),
            EdgeThickness(thickness) => (self.set_edge_thickness(thickness), false),
            RegionSavePng => {
                if let Some(rect) = self.pending_region.take() {
                    match self.export_region_png(rect) {
                        Ok(path) => {
                            self.message = Some(format!(
                                "已保存选中区域截图：{}",
                                crate::storage::display_path(&path)
                            ));
                        }
                        Err(err) => self.message = Some(err),
                    }
                }
                return;
            }
            Duplicate => (
                self.scene.duplicate_selected(),
                self.ink.duplicate_selected(),
            ),
            Delete => {
                if self.mindmap_delete_selected() {
                    return;
                }
                self.delete_selection_respecting_group_pref()
            }
            MindmapToggle => {
                self.mindmap_toggle_mode();
                return;
            }
            MindmapChild => {
                self.mindmap_create_child(None, tx);
                return;
            }
            MindmapSibling => {
                self.mindmap_create_sibling(false, tx);
                return;
            }
            MindmapCollapse => {
                self.mindmap_toggle_collapse();
                return;
            }
            MindmapLayout => {
                self.mindmap_layout();
                return;
            }
            MindmapSelectSubtree => {
                self.mindmap_select_subtree();
                return;
            }
            MindmapSplitHeadings => {
                self.mindmap_split_headings();
                return;
            }
            MindmapExportMd => {
                self.mindmap_export_markdown(false, tx);
                return;
            }
            MindmapExportSubtreeMd => {
                self.mindmap_export_markdown(true, tx);
                return;
            }
            Search => {
                self.open_search(tx);
                return;
            }
            CardFold => {
                self.fold_selected_cards(None, false);
                return;
            }
            CardFoldAll => {
                self.fold_selected_cards(Some(true), true);
                return;
            }
            CardExpandAll => {
                self.fold_selected_cards(Some(false), true);
                return;
            }
            FitContent => {
                self.fit_selected_nodes();
                return;
            }
            AutoLink => {
                self.auto_link_canvas_nodes();
                return;
            }
            ToggleLayers => {
                self.layers_open = !self.layers_open;
                return;
            }
            ToggleUi => {
                self.ui_hidden = !self.ui_hidden;
                if self.ui_hidden {
                    self.close_popovers();
                    self.palette_open = false;
                    self.search_open = false;
                    self.layers_open = false;
                    self.backlinks.close();
                    self.context_menu = None;
                    self.message =
                        Some("已隐藏界面（按 Ctrl+\\ 或点击右下角按钮恢复）".into());
                } else {
                    self.message = Some("已恢复显示界面".into());
                }
                return;
            }
            ShowAllHidden => {
                self.show_all_hidden();
                return;
            }
            FoldGroup => {
                let group_idx = self
                    .scene
                    .selected_indices()
                    .find(|&i| matches!(self.scene.canvas.nodes()[i].kind, NodeKind::Group { .. }));
                if let Some(i) = group_idx {
                    self.toggle_group_fold(i);
                }
                return;
            }
            HideSelection => {
                self.hide_selection();
                return;
            }
            ColorBrush => {
                self.color_brush = !self.color_brush;
                if self.color_brush {
                    self.change_tool(crate::state::Tool::Select);
                    self.color_brush = true;
                    self.message = Some("连续刷色模式已开启：点击节点或连线即可着色，按 Esc 退出".into());
                } else {
                    self.message = Some("已退出连续刷色模式".into());
                }
                return;
            }
            CardSavePng => {
                let Some(index) = self.scene.selected_indices().next() else {
                    return;
                };
                match self.export_card_png(index) {
                    Ok(path) => {
                        self.message = Some(format!(
                            "已保存卡片图片：{}",
                            crate::storage::display_path(&path)
                        ))
                    }
                    Err(err) => self.message = Some(err),
                }
                return;
            }
            CardCopyPng => {
                self.copy_card_image(tx);
                return;
            }
            CardCopyReference => {
                self.copy_card_reference(tx);
                return;
            }
            CardAddReference => {
                self.add_card_reference();
                return;
            }
            CardShareCopy => {
                self.share_card(false, tx);
                return;
            }
            CardShareMirror => {
                self.share_card(true, tx);
                return;
            }
            Backlinks => {
                self.toggle_backlinks();
                return;
            }
            Back => (self.scene.send_to_back(), self.ink.send_to_back()),
            Front => (self.scene.bring_to_front(), self.ink.bring_to_front()),
            Copy => {
                self.copy_selection_to_clipboard();
                return;
            }
            Cut => {
                self.copy_selection_to_clipboard();
                if self.mindmap_delete_selected() {
                    return;
                }
                self.delete_selection_respecting_group_pref()
            }
            Paste => {
                let p = at.unwrap_or_else(|| {
                    self.input
                        .pointer
                        .map_or_else(|| self.center(), |p| self.camera.screen_to_world(p))
                });
                // 画布内副本优先；内部剪贴板为空时才读取系统剪贴板里的双链或纯文本。
                if self.clipboard.is_none() && self.copied_ink.is_empty() {
                    self.paste_at = Some(p);
                    tx.read_clipboard(|s: &mut State, content, _| {
                        s.paste_card_text(content.text().to_owned());
                    });
                    return;
                }
                let mut clip = self.clipboard.clone();
                if let Some(clip) = clip.as_mut() {
                    self.remap_copied_files(clip);
                }
                (
                    clip.as_ref().is_some_and(|clip| self.scene.paste(clip, p)),
                    !self.copied_ink.is_empty() && self.ink.paste(&self.copied_ink, p),
                )
            }
            ArrowStart | ArrowEnd => {
                let Some(i) = self.scene.selected_edge() else {
                    return;
                };
                let edge = &self.scene.canvas.edges()[i];
                let flip = |e| {
                    Some(if e == End::Arrow {
                        End::None
                    } else {
                        End::Arrow
                    })
                };
                let pair = if action == ArrowStart {
                    (flip(edge.from_end()), edge.to_end)
                } else {
                    (edge.from_end, flip(edge.to_end()))
                };
                (self.scene.set_edge_ends(pair.0, pair.1), false)
            }
        };
        if a {
            self.reset_indices();
        }
        self.commit(a, b);
    }

    fn copy_selection_to_clipboard(&mut self) {
        self.clipboard = self.scene.copy_selection();
        self.copied_ink = self.ink.copy_selected();
        self.copied_files.clear();
        for index in self.scene.selected_indices() {
            if let NodeKind::File { file, .. } = &self.scene.canvas.nodes()[index].kind
                && let Some(path) = self.links.get(file)
            {
                self.copied_files.insert(file.clone(), path.clone());
            }
        }
    }
}

pub fn prompt_view(s: &State, w: f32, h: f32) -> Option<El> {
    let field = s.prompt.as_ref()?;
    let input = text_input(&field.value, TextStyle::new(15., 400.))
        .key("property")
        .w_full()
        .h(42.)
        .padding(9.)
        .border(1., outline())
        .radius(8.)
        .color(ink())
        .caret_color(accent())
        .single_line()
        .on_edit_opt(|s: &mut State| s.prompt.as_mut().map(|p| &mut p.value))
        .on_submit(State::accept_prompt);
    Some(
        col()
            .absolute((w - 404.) * 0.5, (h - 184.) * 0.5)
            .padding(22.)
            .gap(14.)
            .w(404.)
            .key("property-modal")
            .modal(true, |s: &mut State| {
                s.prompt = None;
                s.pending_wire = None;
            })
            .fill(rune::Color::WHITE)
            .border(1., outline())
            .shadow(10., 32., ink().alpha(0.18))
            .radius(18.)
            .child(
                text(field.title)
                    .color(ink())
                    .font(TextStyle::new(17., 600.)),
            )
            .child(input)
            .child(
                row()
                    .gap(9.)
                    .child(
                        el().size(82., 34.)
                            .radius(8.)
                            .center()
                            .cursor(Cursor::Pointer)
                            .on_press(|s: &mut State| {
                                s.prompt = None;
                                s.pending_wire = None;
                            })
                            .child(text("取消").color(ink())),
                    )
                    .child(
                        el().size(82., 34.)
                            .radius(8.)
                            .fill(accent())
                            .center()
                            .key("property-apply")
                            .cursor(Cursor::Pointer)
                            .on_press(State::accept_prompt)
                            .child(text("确定").color(rune::Color::WHITE)),
                    ),
            ),
    )
}

/// 在连线路由中点原地弹出的内联标签输入框（Enter 提交、Esc 取消、点击空白自动提交）。
pub fn edge_label_view(s: &State, w: f32, h: f32) -> Option<El> {
    let edit = s.editing_edge.as_ref()?;
    let edge = s.scene.canvas.edges().get(edit.index)?;
    let b = s.scene.edge(edit.index)?;
    let mid_world = if let Some(route) = s.scene.native_route(edge, b) {
        scene::polyline_midpoint(&route)
    } else {
        b.sample(0.5)
    };
    let mid = s.camera.world_to_screen(mid_world);
    let th = s.theme();
    let box_w = 196.0_f32;
    let box_h = 34.0_f32;
    let x = (mid.x as f32 - box_w * 0.5).clamp(12., (w - box_w - 12.).max(12.));
    let y = (mid.y as f32 - box_h * 0.5).clamp(12., (h - box_h - 12.).max(12.));
    let input = text_input(&edit.buffer, TextStyle::new(13., 560.).lh(24.))
        .key("edge-label-editor")
        .label("编辑连线标签")
        .placeholder("输入连线标签…", th.dim())
        .w_full()
        .h(24.)
        .color(th.ink())
        .caret(th.accent(), th.accent().alpha(0.18))
        .single_line()
        .on_edit_opt(|s: &mut State| s.editing_edge.as_mut().map(|e| &mut e.buffer))
        .on_submit(State::commit_edge_edit)
        .on_key(|s: &mut State, e, tx| {
            if e.key == rune::Key::Escape {
                s.cancel_edge_edit(tx);
                return true;
            }
            false
        });
    Some(
        row()
            .key("edge-label-inline")
            .absolute(x, y)
            .size(box_w, box_h)
            .px(10.)
            .items_center()
            .radius(10.)
            .fill(th.card())
            .border(1.6, th.accent())
            .shadow(6., 20., th.ink().alpha(0.18))
            .hit()
            .on_press(|_: &mut State| {})
            .child(input),
    )
}

/// 在闭合图形/方框几何中心原地弹出的透明居中多行编辑器。
pub fn shape_text_view(s: &State, _w: f32, _h: f32) -> Option<El> {
    let edit = s.editing_shape.as_ref()?;
    let node = s.scene.canvas.nodes().get(edit.index)?;
    let rect = s.screen_rect(edit.index);
    let z = s.camera.zoom() as f32;
    let raw = exchange::element(node)?;
    let kind = raw["type"].as_str().unwrap_or("rectangle");
    let ratio = match kind {
        "diamond" => 0.55_f32,
        "ellipse" => 0.71_f32,
        _ => 1.0_f32,
    };
    let pad = if kind == "text" || ratio < 1.0 { 0. } else { 8. * z };
    let box_w = (rect.width as f32 * ratio - 2. * pad).clamp(64., (rect.width as f32).max(64.));
    let box_h = (rect.height as f32 * ratio - 2. * pad).clamp(32., (rect.height as f32).max(32.));
    let cx = rect.x as f32 + rect.width as f32 * 0.5;
    let cy = rect.y as f32 + rect.height as f32 * 0.5;
    let th = s.theme();
    let style_src = if kind == "text" {
        raw
    } else {
        exchange::bound_text(node).unwrap_or(&serde_json::Value::Null)
    };
    let font_pt = style_src["fontSize"]
        .as_f64()
        .filter(|v| v.is_finite())
        .unwrap_or(20.)
        .clamp(8., 96.) as f32
        * z;
    let lh = font_pt * 1.25;
    let input = text_input(&edit.buffer, TextStyle::new(font_pt, 450.).lh(lh))
        .key("shape-text-editor")
        .label("编辑图形文字")
        .placeholder("输入文字…", th.dim())
        .w_full()
        .h(box_h)
        .color(th.ink())
        .caret(th.accent(), th.accent().alpha(0.2))
        .align(rune::Align::Center)
        .on_edit_opt(|s: &mut State| s.editing_shape.as_mut().map(|e| &mut e.buffer))
        .on_key(|s: &mut State, e, tx| {
            if e.key == rune::Key::Escape {
                s.cancel_shape_edit(tx);
                return true;
            }
            if e.key == rune::Key::Enter {
                let finish = e.mods.cmd || (!e.mods.shift && s.should_enter_finish());
                if finish {
                    s.commit_shape_edit(tx);
                    return true;
                }
            }
            false
        });
    Some(
        col()
            .key("shape-text-inline")
            .absolute(cx - box_w * 0.5, cy - box_h * 0.5)
            .size(box_w, box_h)
            .justify_center()
            .radius(6.)
            .border(1.4, th.accent().alpha(0.75))
            .fill(if matches!(kind, "line" | "arrow") {
                th.paper()
            } else {
                rune::Color::TRANSPARENT
            })
            .hit()
            .on_press(|_: &mut State| {})
            .child(input),
    )
}
