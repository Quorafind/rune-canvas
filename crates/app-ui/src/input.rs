use animation::{Point, Spring};
use canvas_schema::NodeKind;
use rune::{Cursor, Drag, El, Key, KeyEvent, Phase, PointerButton, Tx};

use crate::state::{Action, Click, State, Tool};

const CONTEXT_SLOP: f32 = 3.;

impl State {
    pub fn change_tool(&mut self, tool: Tool) {
        self.context_menu = None;
        self.input.last_click = None;
        self.finish_edit();
        self.cancel_drag();
        if self.input.tool != tool {
            (self.stroke_width, self.stroke_opacity) = match tool {
                Tool::Pen => (4., 1.),
                Tool::Pencil => (2., 0.82),
                Tool::Highlighter => (20., 0.34),
                Tool::Eraser => (24., 1.),
                t if t.shape().is_some() => (2., 1.),
                _ => (self.stroke_width, self.stroke_opacity),
            };
        }
        self.input.tool = tool;
        match tool {
            Tool::Rectangle | Tool::Ellipse | Tool::Diamond => self.last_shape = tool,
            Tool::Arrow | Tool::Line => self.last_connector = tool,
            Tool::Pen | Tool::Pencil | Tool::Highlighter => self.last_brush = tool,
            _ => {}
        }
        if tool != Tool::Select {
            self.color_brush = false;
        }
        if tool.brush() || tool.shape().is_some() {
            self.ink.clear_selection();
            self.scene.clear_selection();
        }
    }

    pub fn zoom(&mut self, at: Point, factor: f64) {
        self.zoom_with_immediate(at, factor, false);
    }

    pub fn zoom_with_immediate(&mut self, at: Point, factor: f64, immediate: bool) {
        if self.dragging() {
            return;
        }
        self.manual();
        self.context_menu = None;
        self.input.last_click = None;
        let anchor = if self.zoom_to_pointer {
            at
        } else {
            self.viewport * 0.5
        };
        if immediate {
            self.camera.zoom_at_immediate(anchor, factor);
        } else {
            self.camera.zoom_at(anchor, factor);
        }
    }

    pub fn hover(&mut self, p: Point) -> bool {
        self.input.pointer = Some(p);
        let world = self.camera.screen_to_world(p);
        let zoom = self.camera.zoom();
        let mut hit = self.scene.hit_at(world, zoom);
        // 指针滑向边缘连线端口或脑图折叠按钮时，在容差与桥接走廊内保持原悬停节点，防止按钮闪烁消失。
        if hit.is_none()
            && let Some(prev) = self.input.hovered
            && prev < self.scene.canvas.nodes().len()
            && !self.scene.hidden(prev)
        {
            let r = self.scene.rect(prev);
            let pad = 11. / zoom;
            let padded = animation::Rect::new(
                r.x - pad,
                r.y - pad,
                r.width + pad * 2.,
                r.height + pad * 2.,
            );
            if padded.contains(world) || crate::paint::mindmap_toggle_hover_contains(self, prev, p)
            {
                hit = Some(prev);
            }
        }
        if hit.is_none() {
            hit = crate::paint::mindmap_toggle_at(self, p);
        }
        self.scene.set_hovered(hit);
        if self.input.hovered == hit {
            return false;
        }
        if let Some(i) = self.input.hovered
            && let Some(track) = self.input.hover.get_mut(&i)
        {
            track.set_target(0.);
        }
        self.input.hovered = hit;
        if let Some(i) = hit {
            self.input
                .hover
                .entry(i)
                .or_insert_with(|| Spring::new(0.))
                .set_target(1.);
        }
        true
    }

    fn show_context(&mut self, screen: Point, tx: &mut Tx) {
        if !self.ready
            || self.exporting
            || self.embed_editor.is_some()
            || self.prompt.is_some()
            || self.confirm_close
            || self.dragging()
        {
            return;
        }
        self.finish_edit();
        self.manual();
        self.camera.stop();
        self.input.pointer = Some(screen);
        self.input.last_click = None;
        self.close_popovers();
        self.context_menu = Some(screen);
        tx.blur();

        let world = self.camera.screen_to_world(screen);
        let zoom = self.camera.zoom();
        // 端口、缩放手柄也属于当前选区。右击已选对象时保留混合多选。
        if self.scene.control_at(world, zoom)
            || crate::drawing::selection_screen(self)
                .is_some_and(|r| screen.distance(Point::new(r.x + r.width, r.y + r.height)) <= 9.)
        {
            return;
        }
        if let Some(i) = self.ink.hit(world, 4. / zoom) {
            if !self.ink.selected(i) {
                self.scene.clear_selection();
                self.ink.select(i, false);
            }
            return;
        }
        let node = self.scene.hit_at(world, zoom);
        if node.is_none_or(|i| matches!(self.scene.canvas.nodes()[i].kind, NodeKind::Group { .. }))
            && let Some(edge) = self.scene.hit_edge(world, zoom)
        {
            self.ink.clear_selection();
            self.scene.select_edge(edge);
        } else if let Some(i) = node {
            if !self.scene.selected(i) {
                self.ink.clear_selection();
                self.scene.select(i);
            }
        } else {
            self.scene.clear_selection();
            self.ink.clear_selection();
        }
    }

    fn drag(&mut self, d: &mut Drag, tx: &mut Tx) {
        if !self.ready || self.exporting || self.embed_editor.is_some() {
            return;
        }
        if d.phase == Phase::Up {
            self.finish_navigation_motion();
        }
        let p = Point::new(d.x.into(), d.y.into());
        let at = self.camera.screen_to_world(p);
        let zoom = self.camera.zoom();
        self.input.pointer = Some(p);
        let secondary = tx.button() == PointerButton::Secondary;
        // Rune 仍会把次键拖动传给祖先。在输入框内部保留编辑和选区，让原生文字菜单接收右击。
        if secondary
            && self.editing.index.is_some_and(|i| {
                self.screen_rect(i)
                    .contains(Point::new(d.start_x.into(), d.start_y.into()))
            })
        {
            self.input.last_click = None;
            return;
        }
        if d.phase == Phase::Down {
            self.context_menu = None;
            self.pending_wire = None;
            self.pending_region = None;
            if tx.button() == PointerButton::Primary
                && !self.input.space
                && self.input.tool == Tool::Select
                && crate::paint::mindmap_toggle_at(self, p).is_some()
            {
                self.input.click_candidate = false;
                self.input.last_click = None;
                return;
            }
            self.input.click_candidate = self.input.tool == Tool::Select
                && tx.button() == PointerButton::Primary
                && !self.input.space
                && d.press_mods().is_empty()
                && !self.scene.control_at(at, zoom);
        } else if d.cancelled() || d.dx.hypot(d.dy) >= 3. {
            // 曾经拖出点击范围后再回到原点，仍是一段拖动。
            self.input.click_candidate = false;
        }
        if !self.input.click_candidate {
            self.input.last_click = None;
        }
        if d.phase != Phase::Down {
            let mods = tx.mods();
            self.shift_down = mods.shift;
            self.scene.set_drag_modifiers(
                mods.cmd && mods.alt,
                mods.shift && !mods.cmd,
                mods.shift,
                mods.alt,
            );
        }
        if d.phase != Phase::Down {
            let mods = tx.mods();
            if self.extracting.is_some() {
                self.update_nested_extract(at, mods.shift);
                if d.phase == Phase::Up {
                    self.finish_nested_extract(!d.cancelled());
                }
                return;
            }
            if self.ink.dragging() {
                if d.phase == Phase::Up
                    && !d.cancelled()
                    && let Some(mut target) = self.inject_target.take()
                    && mods.cmd
                    && mods.alt
                {
                    target.copy = mods.shift;
                    self.drag_duplicate = false;
                    self.finish_nested_inject(target);
                    self.hover(p);
                    return;
                }
                let moving_ink = self.ink.moving_strokes();
                let ink = crate::drawing::drag(self, at, d, tx);
                if d.phase == Phase::Move
                    && moving_ink
                    && mods.cmd
                    && mods.alt
                    && d.dx.hypot(d.dy) >= 3.
                {
                    let stroke_indices: Vec<usize> = self.ink.selected_indices().collect();
                    self.inject_target = self.probe_nested_inject(
                        p,
                        at,
                        mods.shift,
                        Vec::new(),
                        stroke_indices,
                    );
                } else if d.phase != Phase::Move || !(mods.cmd && mods.alt) {
                    self.inject_target = None;
                }
                self.commit(false, ink);
                return;
            }
            if let Some((_start, end)) = self.input.region_box.as_mut() {
                *end = at;
                if d.phase == Phase::Up {
                    let (a, b) = self.input.region_box.take().unwrap();
                    let rect = animation::Rect::new(
                        a.x.min(b.x),
                        a.y.min(b.y),
                        (b.x - a.x).abs(),
                        (b.y - a.y).abs(),
                    );
                    if !d.cancelled() && rect.width >= 12. / zoom && rect.height >= 12. / zoom {
                        self.pending_region = Some(rect);
                        self.context_menu = Some(p);
                        self.input.last_click = None;
                    }
                }
                return;
            }
            if self.input.sketch.is_some() {
                self.extend_shape(at, mods.shift);
                if d.phase == Phase::Up {
                    if !d.cancelled()
                        && let Some(node) = self.draft_node()
                    {
                        self.scene.add(node);
                        self.commit(true, false);
                    }
                    self.change_tool(Tool::Select);
                }
                return;
            }
        }
        match d.phase {
            Phase::Down => {
                self.close_popovers();
                self.drag_link = Default::default();
                self.drag_duplicate = false;
                self.finish_edit();
                self.manual();
                self.camera.stop();
                if self.input.space
                    || self.input.tool == Tool::Hand
                    || tx.button() != PointerButton::Primary
                {
                    if self.input.space {
                        self.input.space_panned = true;
                    }
                    self.input.pan = Some((p, d.time()));
                    self.camera.begin_pan();
                } else {
                    let press = d.press_mods();
                    if press.cmd
                        && press.alt
                        && self.input.tool == Tool::Select
                        && self.begin_nested_extract(p, at, press.shift)
                    {
                        return;
                    }
                    if self.color_brush && self.input.tool == Tool::Select && self.brush_color_at(at, zoom) {
                        if self.input.click_candidate {
                            if let Some(edge_idx) = self.scene.selected_edge() {
                                let double = self.input.last_click.take().is_some_and(|last| {
                                    last.edge == Some(edge_idx)
                                        && last.screen.distance(p) <= 6.
                                        && (0.0..=0.42).contains(&(d.time() - last.time))
                                });
                                if double {
                                    self.begin_edit_edge(edge_idx, tx);
                                } else {
                                    self.input.last_click = Some(Click {
                                        node: None,
                                        edge: Some(edge_idx),
                                        screen: p,
                                        time: d.time(),
                                    });
                                }
                            } else if let Some(node_idx) = self.scene.hit_at(at, zoom) {
                                self.clicked(Some(node_idx), p, at, d.time(), tx);
                            }
                        }
                        return;
                    }
                    if crate::drawing::down(self, at, d, tx) {
                        return;
                    }
                    if self.input.tool.shape().is_some() {
                        self.input.sketch = Some((at, at));
                        return;
                    }
                    if press.cmd
                        && !press.shift
                        && !press.alt
                        && self.input.tool == Tool::Select
                        && !self.scene.control_at(at, zoom)
                        && self.ink.hit(at, 4. / zoom).is_none()
                        && self.scene.hit_at(at, zoom).is_none()
                        && self.scene.hit_edge(at, zoom).is_none()
                    {
                        self.input.region_box = Some((at, at));
                        return;
                    }
                    let additive = (press.shift || press.cmd) && !press.alt;
                    let reconnect = press.shift && !press.cmd && !press.alt;
                    crate::drawing::node_down(self, at, zoom, additive, reconnect);
                }
            }
            Phase::Move | Phase::Up if self.input.pan.is_some() => {
                // 与 Rune 的 click_slop 保持一致。达到阈值前不启动位移和惯性，
                // 一旦超出，拖回原点也仍按平移处理。
                if secondary && d.data == 0. {
                    if d.dx.abs().max(d.dy.abs()) <= CONTEXT_SLOP {
                        if d.phase == Phase::Up {
                            self.input.pan = None;
                            self.camera.stop();
                        }
                        return;
                    }
                    d.data = 1.;
                }
                let (pos, time) = self.input.pan.replace((p, d.time())).unwrap();
                if p != pos {
                    self.camera.pan_by(p - pos, d.time() - time);
                }
                if d.phase == Phase::Up {
                    self.input.pan = None;
                    if d.cancelled() || d.time() - time > 0.08 {
                        self.camera.stop();
                    } else {
                        self.camera.end_pan();
                    }
                }
            }
            Phase::Move => {
                self.scene.move_to(at, zoom);
                let active_move = d.dx.hypot(d.dy) >= 3.;
                let mods = tx.mods();
                if let Some(area) = self.scene.marquee() {
                    let additive = d.press_mods().shift || d.press_mods().cmd;
                    self.ink.preview_select_rect(
                        &self.marquee_ink_base,
                        Some(area),
                        additive,
                        self.scene.marquee_intersect(),
                    );
                }
                self.update_drag_link(mods.shift, mods.cmd, mods.alt, active_move);
                self.inject_target = if mods.cmd && mods.alt && active_move {
                    self.scene.moving_node_indices().and_then(|ids| {
                        let strokes = crate::drawing::carried_indices(self);
                        self.probe_nested_inject(p, at, mods.shift, ids, strokes)
                    })
                } else {
                    None
                };
            }
            Phase::Up if d.cancelled() => {
                let was_marquee = self.scene.marquee().is_some();
                self.inject_target = None;
                self.drag_link = Default::default();
                self.drag_duplicate = false;
                self.scene.cancel();
                if was_marquee {
                    self.ink.restore_selection(self.marquee_ink_base.clone());
                }
                crate::drawing::finish_nodes(self, false);
            }
            Phase::Up => {
                if !self.scene.dragging() {
                    self.inject_target = None;
                    self.drag_link = Default::default();
                    self.drag_duplicate = false;
                    return;
                }
                let mods = tx.mods();
                if let Some(mut target) = self.inject_target.take()
                    && mods.cmd
                    && mods.alt
                {
                    self.drag_link = Default::default();
                    self.drag_duplicate = false;
                    target.copy = mods.shift;
                    self.finish_nested_inject(target);
                    self.hover(p);
                    return;
                }
                let active_move = d.dx.hypot(d.dy) >= 3.;
                if self.drag_duplicate && active_move && mods.alt && !mods.cmd {
                    self.scene.move_to(at, zoom);
                    let delta = self.scene.moving_delta();
                    let dx = delta.x.round() as i64;
                    let dy = delta.y.round() as i64;
                    let moving = self.scene.moving_node_indices().unwrap_or_default();
                    self.drag_link = Default::default();
                    self.drag_duplicate = false;
                    self.scene.cancel();
                    if dx != 0 || dy != 0 {
                        let nodes_dup = self.scene.duplicate_indices_by(&moving, dx, dy);
                        let ink_dup = crate::drawing::finish_nodes_duplicate(self, dx, dy);
                        if nodes_dup {
                            self.reset_indices();
                        }
                        self.input.last_click = None;
                        self.commit(nodes_dup, ink_dup);
                    } else {
                        crate::drawing::finish_nodes(self, false);
                    }
                    self.hover(p);
                    return;
                }
                self.drag_duplicate = false;
                if let Some(area) = self.scene.marquee() {
                    self.ink.preview_select_rect(
                        &self.marquee_ink_base,
                        Some(area),
                        d.press_mods().shift || d.press_mods().cmd,
                        self.scene.marquee_intersect(),
                    );
                }
                let loose_wire = self.scene.pending_new_wire();
                let mm_cfg = self.mindmap_config();
                let had_reparent = self.drag_link.auto_link.is_some();
                let had_detach = !self.drag_link.detach_edges.is_empty();
                let moving_ids: Vec<String> = self
                    .scene
                    .moving_node_indices()
                    .map(|idxs| {
                        idxs.into_iter()
                            .filter_map(|i| self.scene.canvas.nodes().get(i).map(|n| n.id.clone()))
                            .collect()
                    })
                    .unwrap_or_default();
                let (remove_edges, add_edge) = self.drag_link_edge_edits();
                self.drag_link = Default::default();
                let moved = self.scene.up_with_edges(at, zoom, remove_edges, add_edge);
                let carried = crate::drawing::finish_nodes(self, moved);
                if moved {
                    if !had_detach
                        && !moving_ids.is_empty()
                        && (mm_cfg.enabled || had_reparent)
                        && let Some(synced) = crate::mindmap::sync_after_drag(
                            &self.scene.canvas,
                            &moving_ids,
                            mm_cfg,
                            had_reparent,
                        )
                    {
                        let selected_ids: Vec<String> = self
                            .scene
                            .selected_indices()
                            .filter_map(|i| self.scene.canvas.nodes().get(i).map(|n| n.id.clone()))
                            .collect();
                        // 将拖拽位移与脑图翻边/重排合并为单步撤销记录。
                        self.scene.undo();
                        if !self
                            .scene
                            .replace_canvas_with_selection(synced, &selected_ids)
                        {
                            self.scene.redo();
                        }
                        self.reset_indices();
                    }
                    self.input.last_click = None;
                    self.commit(true, carried);
                } else if let Some((from_id, from_side)) = loose_wire
                    && d.dx.hypot(d.dy) >= 12.
                {
                    let to_side = self
                        .scene
                        .index_of(&from_id)
                        .map(|idx| {
                            let r = self.scene.rect(idx);
                            let side_s = match from_side {
                                canvas_schema::Side::Left => animation::Side::Left,
                                canvas_schema::Side::Right => animation::Side::Right,
                                canvas_schema::Side::Top => animation::Side::Top,
                                canvas_schema::Side::Bottom => animation::Side::Bottom,
                            };
                            let start = r.anchor(side_s);
                            let dx = at.x - start.x;
                            let dy = at.y - start.y;
                            if dx.abs() >= dy.abs() {
                                if dx >= 0. {
                                    canvas_schema::Side::Left
                                } else {
                                    canvas_schema::Side::Right
                                }
                            } else if dy >= 0. {
                                canvas_schema::Side::Top
                            } else {
                                canvas_schema::Side::Bottom
                            }
                        })
                        .unwrap_or(canvas_schema::Side::Left);
                    self.pending_wire = Some(crate::state::PendingWire {
                        from_id,
                        from_side,
                        to_side,
                        world: at,
                    });
                    self.context_menu = Some(p);
                    self.input.last_click = None;
                } else if self.input.click_candidate {
                    if let Some(edge_idx) = self.scene.selected_edge() {
                        let double = self.input.last_click.take().is_some_and(|last| {
                            last.edge == Some(edge_idx)
                                && last.screen.distance(p) <= 6.
                                && (0.0..=0.42).contains(&(d.time() - last.time))
                        });
                        if double {
                            self.begin_edit_edge(edge_idx, tx);
                        } else {
                            self.input.last_click = Some(Click {
                                node: None,
                                edge: Some(edge_idx),
                                screen: p,
                                time: d.time(),
                            });
                        }
                    } else {
                        let node = self.scene.hit_at(at, zoom);
                        if node.is_some_and(|i| self.scene.selected(i))
                            || (node.is_none()
                                && self.scene.selected_indices().next().is_none()
                                && self.scene.hit_edge(at, zoom).is_none()
                                && self.ink.hit(at, 4. / zoom).is_none())
                        {
                            self.clicked(node, p, at, d.time(), tx);
                        } else {
                            self.input.last_click = None;
                        }
                    }
                } else {
                    self.input.last_click = None;
                }
            }
        }
        self.hover(p);
    }

    fn clicked(&mut self, target: Option<usize>, p: Point, world: Point, time: f64, tx: &mut Tx) {
        let double = self.input.last_click.take().is_some_and(|last| {
            last.edge.is_none()
                && last.node == target
                && last.screen.distance(p) <= 5.
                && (0.0..=0.42).contains(&(time - last.time))
        });
        if !double {
            self.input.last_click = Some(Click {
                node: target,
                edge: None,
                screen: p,
                time,
            });
        }
        let Some(i) = target else {
            if double {
                self.add_at(false, world, tx);
            }
            return;
        };
        let r = self.scene.rect(i);
        let offset = world - Point::new(r.x, r.y);
        let node = &self.scene.canvas.nodes()[i];
        let mut line = 0;
        if let Some(preview) = self.previews.get(&node.id) {
            let mut y = if matches!(node.kind, NodeKind::File { .. }) {
                49.
            } else {
                19.
            };
            for row in &preview.lines {
                line = row.index;
                y += crate::notes::line_height(row.kind, row.range.is_empty()) as f64;
                if offset.y <= y {
                    break;
                }
            }
        }
        if matches!(node.kind, NodeKind::Group { .. })
            && (double || offset.x < 40. && offset.y < 42.)
        {
            self.input.last_click = None;
            self.toggle_group_fold(i);
        } else if double && let NodeKind::Link { url } = &node.kind {
            if let Err(error) = tx.open_url_redacted(url) {
                self.message = Some(error.to_string());
            }
        } else if double {
            self.begin_edit(i, line, tx);
        }
    }

    pub fn key(&mut self, e: &KeyEvent, tx: &mut Tx) -> bool {
        self.update_alt_hover(self.input.pointer, e.mods.cmd && e.mods.alt, e.mods.shift);
        if self.scene.dragging() {
            self.scene.set_drag_modifiers(
                e.mods.cmd && e.mods.alt,
                e.mods.shift && !e.mods.cmd,
                e.mods.shift,
                e.mods.alt,
            );
            if self.scene.moving_node_indices().is_some() {
                self.update_drag_link(e.mods.shift, e.mods.cmd, e.mods.alt, true);
            }
        }
        if self.context_menu.is_some() {
            if e.key == Key::Escape {
                self.context_menu = None;
                self.pending_wire = None;
                self.pending_region = None;
                return true;
            }
            return false;
        }
        if self.confirm_close
            || self.tabs.confirm_close_tab.is_some()
            || self.exporting
            || self.prompt.is_some()
            || self.embed_editor.is_some()
            || matches!(
                tx.focused(),
                Some(
                    "ink-hex"
                        | "canvas-search-input"
                        | "layers-search"
                        | "settings-note-subfolder"
                        | "settings-note-folder"
                )
            )
        {
            return false;
        }
        let action = match &e.key {
            Key::Command('\\') if !e.mods.shift && !e.mods.alt => Action::ToggleUi,
            Key::Text(ch)
                if e.mods.cmd && !e.mods.shift && !e.mods.alt && matches!(ch.as_str(), "\\" | "、") =>
            {
                Action::ToggleUi
            }
            Key::Command(',') if !e.mods.shift && !e.mods.alt => {
                if self.settings_open {
                    self.settings_open = false;
                    self.open_dropdown = None;
                } else {
                    self.ui_hidden = false;
                    self.close_popovers();
                    self.backlinks.close();
                    self.settings_open = true;
                }
                return true;
            }
            Key::Command('r') if e.mods.shift && !e.mods.alt => Action::RevealCurrentFile,
            Key::Command('t') if !e.mods.shift && !e.mods.alt => Action::NewTab,
            Key::Command('w') if !e.mods.shift && !e.mods.alt => Action::CloseTab,
            Key::Tab if e.mods.cmd && !e.mods.alt => {
                self.cycle_tab(if e.mods.shift { -1 } else { 1 });
                return true;
            }
            Key::Command(ch @ '1'..='9') if !e.mods.shift && !e.mods.alt => {
                let idx = (*ch as u8 - b'1') as usize;
                if idx < self.tab_count() {
                    self.switch_tab(idx);
                }
                return true;
            }
            Key::Command('s') if e.mods.shift => Action::SaveAsCanvas,
            Key::Command('s') => Action::Save,
            Key::Escape => {
                if self.open_dropdown.is_some() {
                    self.open_dropdown = None;
                } else if self.active_choice_group.is_some() {
                    self.active_choice_group = None;
                } else if !self.open_doc_menu_path.is_empty() {
                    self.open_doc_menu_path.pop();
                } else if self.search_open {
                    self.close_search(tx);
                } else if self.shape_pop_open || self.connector_pop_open || self.brush_pop_open {
                    self.shape_pop_open = false;
                    self.connector_pop_open = false;
                    self.brush_pop_open = false;
                } else if self.color_brush {
                    self.color_brush = false;
                    self.message = Some("已退出连续刷色模式".into());
                } else if self.settings_open || self.arrange_open || self.history_open {
                    self.settings_open = false;
                    self.open_dropdown = None;
                    self.arrange_open = false;
                    self.history_open = false;
                } else if self.help {
                    self.help = false;
                } else if self.menu_open {
                    self.close_doc_menu();
                } else if self.editing.index.is_some()
                    || self.editing_edge.is_some()
                    || self.editing_shape.is_some()
                {
                    self.finish_edit();
                    tx.blur();
                } else if self.dragging() {
                    self.cancel_drag();
                } else if self.nesting.entering() {
                    self.nesting.cancel_entry();
                    self.message = None;
                } else if self.nesting.animating() {
                    if self.nesting.expanding() {
                        self.leave_nested();
                    } else {
                        self.finish_navigation_motion();
                    }
                } else if self.palette_open
                    || self.input.tool != Tool::Select
                    || self.ink.has_selection()
                    || self.scene.selected_indices().next().is_some()
                    || self.scene.selected_edge().is_some()
                    || self.message.is_some()
                {
                    self.palette_open = false;
                    self.change_tool(Tool::Select);
                    self.ink.clear_selection();
                    self.scene.clear_selection();
                    self.message = None;
                } else if self.nesting.depth() > 0 {
                    self.leave_nested();
                }
                return true;
            }
            _ if self.editing.index.is_some()
                || self.editing_edge.is_some()
                || self.editing_shape.is_some() =>
            {
                return false;
            }
            Key::Tab if !e.mods.cmd && !e.mods.alt && !e.mods.shift => {
                if let Some(i) = self.single_selected_index()
                    && !self.ink.has_selection()
                    && !matches!(self.scene.canvas.nodes()[i].kind, NodeKind::Group { .. })
                {
                    self.mindmap_create_child(None, tx);
                    return true;
                }
                return false;
            }
            Key::Function(2) if !e.mods.cmd && !e.mods.alt => Action::Edit,
            Key::Command('/') if !e.mods.alt && !e.mods.shift => {
                self.mindmap_toggle_collapse();
                return true;
            }
            Key::Left | Key::Right | Key::Up | Key::Down if e.mods.alt && !e.mods.cmd => {
                let side = match e.key {
                    Key::Left => canvas_schema::Side::Left,
                    Key::Right => canvas_schema::Side::Right,
                    Key::Up => canvas_schema::Side::Top,
                    _ => canvas_schema::Side::Bottom,
                };
                if e.mods.shift {
                    let delta = if matches!(e.key, Key::Up | Key::Left) { -1 } else { 1 };
                    self.mindmap_move_sibling(delta);
                    return true;
                }
                if self.mindmap_navigate(side) {
                    return true;
                }
                if e.key == Key::Left && self.nesting.depth() > 0 {
                    self.leave_nested();
                    return true;
                }
                return false;
            }
            Key::Text(ch)
                if e.mods.alt && !e.mods.cmd && !e.mods.shift && ch.eq_ignore_ascii_case("m") =>
            {
                self.mindmap_toggle_mode();
                return true;
            }
            Key::Text(ch)
                if e.mods.alt && !e.mods.cmd && !e.mods.shift && ch.eq_ignore_ascii_case("l") =>
            {
                self.layers_open = !self.layers_open;
                if self.layers_open {
                    self.ui_hidden = false;
                }
                return true;
            }
            Key::Text(ch)
                if e.mods.alt && !e.mods.cmd && !e.mods.shift && ch.eq_ignore_ascii_case("b") =>
            {
                self.toggle_backlinks();
                if self.backlinks.open {
                    self.ui_hidden = false;
                }
                return true;
            }
            Key::Command('g') if e.mods.shift => {
                self.ungroup_selection();
                return true;
            }
            Key::Command('l') if e.mods.shift => {
                let next = !self.arrange_open;
                self.close_popovers();
                self.arrange_open = next;
                if self.arrange_open {
                    self.ui_hidden = false;
                }
                return true;
            }
            Key::Left | Key::Right | Key::Up | Key::Down if e.mods.cmd && !e.mods.alt => {
                let side = match e.key {
                    Key::Left => canvas_schema::Side::Left,
                    Key::Right => canvas_schema::Side::Right,
                    Key::Up => canvas_schema::Side::Top,
                    _ => canvas_schema::Side::Bottom,
                };
                if e.mods.shift {
                    if self.mindmap_config().enabled
                        && let Some(i) = self.single_selected_index()
                        && !self.ink.has_selection()
                        && !matches!(self.scene.canvas.nodes()[i].kind, NodeKind::Group { .. })
                    {
                        self.mindmap_create_child(Some(side), tx);
                        return true;
                    }
                    self.apply_arrangement(match e.key {
                        Key::Left => arrange::Mode::Left,
                        Key::Right => arrange::Mode::Right,
                        Key::Up => arrange::Mode::Top,
                        _ => arrange::Mode::Bottom,
                    });
                    return true;
                }
                self.mindmap_create_floating(side, tx);
                return true;
            }
            Key::Text(ch)
                if e.mods.alt && !e.mods.cmd && matches!(ch.as_str(), "h" | "H" | "v" | "V") =>
            {
                self.apply_arrangement(if ch.eq_ignore_ascii_case("h") {
                    arrange::Mode::DistributeX
                } else {
                    arrange::Mode::DistributeY
                });
                return true;
            }
            Key::Command('o') => Action::Open,
            Key::Command('n') => Action::New,
            Key::Command('f') if !e.mods.alt && !e.mods.shift => Action::Search,
            Key::Command('i') => Action::Import,
            Key::Command('g') => Action::GroupSelection,
            Key::Command('k') => Action::Link,
            Key::Command('a') => Action::SelectAll,
            Key::Command('c') => Action::Copy,
            Key::Command('x') if !e.mods.shift && !e.mods.alt => Action::Cut,
            Key::Command('v') => Action::Paste,
            Key::Command('d') => Action::Duplicate,
            Key::Command('z') if !e.mods.shift => Action::Undo,
            Key::Command('z' | 'y') => Action::Redo,
            Key::Delete | Key::Backspace => Action::Delete,
            Key::Enter if !e.mods.cmd && !e.mods.alt => {
                if let Some(i) = self.single_selected_index()
                    && !self.ink.has_selection()
                {
                    if matches!(self.scene.canvas.nodes()[i].kind, NodeKind::Group { .. }) {
                        self.toggle_group_fold(i);
                        return true;
                    }
                    if self.mindmap_config().enabled {
                        if crate::mindmap::has_parent(&self.scene.canvas, i) {
                            self.mindmap_create_sibling(e.mods.shift, tx);
                        } else {
                            self.mindmap_create_child(None, tx);
                        }
                        return true;
                    }
                }
                Action::Edit
            }
            Key::Text(ch) if !e.mods.cmd && !e.mods.alt => match ch.to_ascii_lowercase().as_str() {
                " " => {
                    if !self.input.space {
                        self.input.space = true;
                        self.input.space_panned = false;
                    }
                    return true;
                }
                "v" => Action::Tool(Tool::Select),
                "h" => Action::Tool(Tool::Hand),
                "p" => Action::Tool(Tool::Pen),
                "b" => Action::Tool(Tool::Pencil),
                "m" => Action::Tool(Tool::Highlighter),
                "e" => Action::Tool(Tool::Eraser),
                "c" => Action::Palette,
                "r" => Action::Tool(Tool::Rectangle),
                "o" => Action::Tool(Tool::Ellipse),
                "d" => Action::Tool(Tool::Diamond),
                "l" => Action::Tool(Tool::Line),
                "a" => Action::Tool(Tool::Arrow),
                "t" => Action::Note,
                "g" => Action::Group,
                "f" => Action::Fit,
                "0" if !e.mods.shift => {
                    self.camera.stop();
                    self.zoom(self.viewport * 0.5, 1. / self.camera.zoom());
                    return true;
                }
                "=" | "+" => {
                    self.zoom(self.viewport * 0.5, 1.25);
                    return true;
                }
                "-" => {
                    self.zoom(self.viewport * 0.5, 0.8);
                    return true;
                }
                "?" => {
                    self.help = !self.help;
                    if self.help {
                        self.ui_hidden = false;
                    }
                    return true;
                }
                _ => return false,
            },
            _ => return false,
        };
        self.act(action, tx);
        true
    }
}

fn resize_cursor(edge: scene::ResizeEdge) -> Cursor {
    match edge {
        scene::ResizeEdge::N | scene::ResizeEdge::S => Cursor::ResizeNs,
        scene::ResizeEdge::E | scene::ResizeEdge::W => Cursor::ResizeEw,
        scene::ResizeEdge::Nw | scene::ResizeEdge::Se => Cursor::ResizeNwse,
        scene::ResizeEdge::Ne | scene::ResizeEdge::Sw => Cursor::ResizeNesw,
    }
}

pub fn bind(view: El, state: &State) -> El {
    let hover_resize = if state.input.tool == Tool::Select
        && !state.input.space
        && !state.scene.dragging()
        && let Some(p) = state.input.pointer
    {
        let world = state.camera.screen_to_world(p);
        state.scene.resize_handle_at(world, state.camera.zoom())
    } else {
        None
    };
    let cursor = if let Some(edge) = state.scene.resizing_edge() {
        resize_cursor(edge)
    } else if state.input.pan.is_some()
        || state.scene.dragging()
        || state.ink.moving_strokes()
        || state.extracting.is_some()
    {
        Cursor::Grabbing
    } else if state.alt_hover.is_some() {
        Cursor::Pointer
    } else if state.input.tool == Tool::Hand || state.input.space {
        Cursor::Grab
    } else if state.input.tool == Tool::Eraser {
        Cursor::Hidden
    } else if state.input.tool.brush() || state.input.tool.shape().is_some() {
        Cursor::Crosshair
    } else if let Some((_, edge)) = hover_resize {
        resize_cursor(edge)
    } else if state.input.hovered.is_some() {
        Cursor::Move
    } else {
        Cursor::Default
    };
    view.cursor(cursor)
        .pointer_buttons([PointerButton::Middle, PointerButton::Secondary])
        .click_slop(CONTEXT_SLOP)
        .on_secondary_press_local(|s: &mut State, event, tx| {
            s.pending_wire = None;
            s.show_context(Point::new(event.x.into(), event.y.into()), tx);
        })
        .on_drag(State::drag)
        .on_hover_change(|s: &mut State, active, _| {
            if !active && !s.dragging() {
                s.input.pointer = None;
                s.input.hovered = None;
                s.scene.set_hovered(None);
                s.alt_hover = None;
            }
        })
        .on_pointer_move_local(|s: &mut State, ev, tx| {
            let pt = Point::new(ev.x.into(), ev.y.into());
            let prev_alt = s.alt_hover.clone();
            let hovered = s.hover(pt);
            let mods = tx.mods();
            s.update_alt_hover(Some(pt), mods.cmd && mods.alt, mods.shift);
            if !hovered && s.alt_hover == prev_alt && !s.input.tool.brush() {
                tx.live_only();
            }
        })
        .on_layout_tx(|s: &mut State, [_, _, w, h], tx| {
            s.resize(Point::new(w.into(), h.into()));
            tx.request_poll();
        })
        .on_wheel(|s: &mut State, e, _| {
            if s.dragging() {
                return true;
            }
            s.input.last_click = None;
            let zoom_mod = e.mods.ctrl || e.mods.cmd;
            let do_zoom = if zoom_mod {
                true
            } else {
                match s.wheel_mode {
                    crate::state::WheelMode::Pan => false,
                    crate::state::WheelMode::Zoom => !e.mods.shift && !e.mods.alt,
                    crate::state::WheelMode::Auto => {
                        !(e.touch || e.precise && !e.notch) && !e.mods.shift && !e.mods.alt
                    }
                }
            };
            if !do_zoom {
                // 触控板原生滚动已包含系统的惯性增量，避免重复叠加摩擦；Shift+垂直滚轮映射为左右滚动。
                let soft_pan = |v: f64| {
                    let a = v.abs();
                    if a <= 320.0 {
                        v
                    } else {
                        v.signum() * (320.0 + (a - 320.0) * 0.5)
                    }
                };
                let raw_dy = if e.dy.abs() < 1.0 {
                    e.ticks.map_or(f64::from(e.dy), |t| f64::from(t) * 56.0)
                } else {
                    f64::from(e.dy)
                };
                let speed = (s.wheel_speed.clamp(40, 250) as f64) / 100.0;
                let (dx, dy) = if e.mods.shift && e.dx == 0.0 {
                    (soft_pan(raw_dy * speed), 0.0)
                } else {
                    (
                        soft_pan(f64::from(e.dx) * speed),
                        soft_pan(raw_dy * speed),
                    )
                };
                s.manual();
                s.camera.pan_by(Point::new(dx, dy), 0.);
                s.camera.end_pan();
            } else {
                let speed = (s.wheel_speed.clamp(40, 250) as f64) / 100.0;
                let raw = e
                    .ticks
                    .map_or(f64::from(e.dy) * 0.003, |t| f64::from(t) * 0.22)
                    * speed;
                let delta = 1.4 * (raw / 1.4).tanh();
                let immediate = e.touch || (e.precise && !e.notch);
                s.wheel_zoom_with_immediate(
                    Point::new(e.x.into(), e.y.into()),
                    delta.exp(),
                    immediate,
                );
            }
            true
        })
        .on_magnify(|s: &mut State, e, _| {
            s.wheel_zoom_with_immediate(
                Point::new(e.x.into(), e.y.into()),
                1. + f64::from(e.delta),
                true,
            );
            true
        })
        .on_key_up(|s: &mut State, e, tx| {
            s.update_alt_hover(s.input.pointer, e.mods.cmd && e.mods.alt, e.mods.shift);
            if s.scene.dragging() {
                s.scene.set_drag_modifiers(
                    e.mods.cmd && e.mods.alt,
                    e.mods.shift && !e.mods.cmd,
                    e.mods.shift,
                    e.mods.alt,
                );
                if s.scene.moving_node_indices().is_some() {
                    s.update_drag_link(e.mods.shift, e.mods.cmd, e.mods.alt, true);
                }
            }
            if matches!(&e.key, Key::Text(ch) if ch == " ") && s.input.space {
                let panned = s.input.space_panned;
                s.input.space = false;
                s.input.space_panned = false;
                if !panned
                    && !s.dragging()
                    && s.editing.index.is_none()
                    && s.input.tool == Tool::Select
                    && !s.ink.has_selection()
                    && s.scene.selected_edge().is_none()
                    && let Some(i) = s.single_selected_index()
                    && s.source(i).is_some()
                {
                    s.begin_edit(i, 0, tx);
                }
                return true;
            }
            false
        })
}
