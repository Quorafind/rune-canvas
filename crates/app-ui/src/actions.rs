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
    Open,
    SetAssetRoot,
    ClearAssetRoot,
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
    SaveQuit,
    SelectAll,
    GroupSelection,
    GroupFrame,
    Fit,
    Copy,
    Paste,
    MindmapToggle,
    MindmapChild,
    MindmapSibling,
    MindmapCollapse,
    MindmapLayout,
    MindmapSelectSubtree,
    MindmapSplitHeadings,
    Search,
    CardFold,
    CardFoldAll,
    CardExpandAll,
    FitContent,
    AutoLink,
    ColorBrush,
    ToggleLayers,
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
        self.input.pan = None;
        self.extracting = None;
        self.inject_target = None;
        self.drag_link = Default::default();
        self.camera.stop();
    }

    pub fn should_enter_finish(&self) -> bool {
        match self.edit_enter_mode {
            crate::state::EditEnterMode::Newline => false,
            crate::state::EditEnterMode::MindmapFinish => self.mindmap_config().enabled,
            crate::state::EditEnterMode::Finish => true,
        }
    }

    pub fn cycle_edit_enter_mode(&mut self) {
        self.edit_enter_mode = self.edit_enter_mode.next();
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

    /// 拖动节点期间实时计算：脑图子树随行、Shift 断开连线集合、Ctrl/Cmd 附近自动连线目标。
    pub fn update_drag_link(&mut self, shift: bool, cmd: bool, alt: bool, active: bool) {
        let Some(focus) = self.scene.moving_focus_index() else {
            self.drag_link = Default::default();
            return;
        };
        let is_alt = alt && !cmd;
        let is_auto = active && !is_alt && cmd;
        let is_detach = active && !is_alt && !is_auto && shift;
        let mm_on = self.mindmap_config().enabled;

        if mm_on && (is_detach || is_auto) {
            let roots: Vec<usize> = self.scene.selected_indices().collect();
            let extra = self.collect_mindmap_subtree(&roots);
            self.scene.set_drag_extra_nodes(&extra);
        } else {
            self.scene.set_drag_extra_nodes(&[]);
        }

        if !is_auto && !is_detach {
            self.drag_link = Default::default();
            return;
        }
        let Some(moving_vec) = self.scene.moving_node_indices() else {
            self.drag_link = Default::default();
            return;
        };
        let moving_set: std::collections::HashSet<usize> = moving_vec.iter().copied().collect();
        let nodes = self.scene.canvas.nodes();
        let edges = self.scene.canvas.edges();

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
            };
            return;
        }

        // Ctrl/Cmd + 拖动：自动吸附连线到附近节点
        let primary_idx = if moving_set.contains(&focus) {
            focus
        } else {
            moving_vec
                .iter()
                .copied()
                .find(|&i| !matches!(nodes[i].kind, NodeKind::Group { .. }))
                .unwrap_or(focus)
        };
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
        let mut already_linked = std::collections::HashSet::new();
        let mut replace_edges = Vec::new();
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
                    already_linked.insert(a);
                    replace_edges.push(ei);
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
            let b = animation::Bezier::between(
                self.scene.rect(target_idx),
                None,
                primary_rect,
                None,
            );
            let title = canvas_kit::fold::card_title(&nodes[target_idx]);
            crate::state::DragAutoLink {
                target_idx,
                moving_idx: primary_idx,
                from_side: b.from_side,
                to_side: b.to_side,
                title,
                replace_edges: if mm_on { replace_edges } else { Vec::new() },
            }
        });
        self.drag_link = crate::state::DragLinkState {
            detach_edges: Vec::new(),
            detach_mindmap: false,
            auto_link,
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
        let changed = match prompt.field {
            Field::Title(i) => self.scene.set_title(i, value),
            Field::Link(at) if !value.is_empty() => {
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
                true
            }
            _ => false,
        };
        self.commit(changed, false);
    }

    pub fn act(&mut self, action: Action, tx: &mut Tx) {
        use Action::*;
        let at = self.menu_world();
        self.context_menu = None;
        if !matches!(action, Note | Group | Link | Import | Formula | Mermaid | Pdf) {
            self.pending_wire = None;
        }
        self.menu_open = false;
        self.arrange_open = false;
        self.settings_open = false;
        self.history_open = false;
        self.shape_pop_open = false;
        self.connector_pop_open = false;
        self.brush_pop_open = false;
        if self.exporting {
            return;
        }
        if !self.ready && !matches!(action, New | Open | SetAssetRoot | ClearAssetRoot | Pin) {
            return;
        }
        if self.dragging() {
            self.cancel_drag();
        }
        if !matches!(action, Save | SaveQuit | Fit | Pin) {
            self.finish_edit();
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
            Open => {
                self.open_dialog(tx);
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
            Save | SaveQuit => {
                if self.path.is_none() {
                    self.save_dialog("canvas", action == SaveQuit, tx);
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
            EdgeShape(shape) => (self.set_edge_shape(shape), false),
            EdgeDash(dash) => (self.set_edge_dash(dash), false),
            Duplicate => (
                self.scene.duplicate_selected(),
                self.ink.duplicate_selected(),
            ),
            Delete => {
                if self.mindmap_delete_selected() {
                    return;
                }
                (self.scene.delete_selected(), self.ink.delete_selected())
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
            Back => (self.scene.send_to_back(), self.ink.send_to_back()),
            Front => (self.scene.bring_to_front(), self.ink.bring_to_front()),
            Copy => {
                self.clipboard = self.scene.copy_selection();
                self.copied_ink = self.ink.copy_selected();
                return;
            }
            Paste => {
                let p = at.unwrap_or_else(|| {
                    self.input
                        .pointer
                        .map_or_else(|| self.center(), |p| self.camera.screen_to_world(p))
                });
                (
                    self.clipboard
                        .as_ref()
                        .is_some_and(|clip| self.scene.paste(clip, p)),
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
