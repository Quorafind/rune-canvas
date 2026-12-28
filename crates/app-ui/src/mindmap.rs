//! 桌面端脑图与画布增强交互胶水：全部核心算法复用共享 Rust crate `canvas_kit`。
use std::collections::HashMap;

pub use canvas_kit::mindmap::{
    Config, Direction, Forest, create_child, create_floating, create_sibling, delete_node,
    has_children, has_parent, layout_all, layout_tree, navigate, reorder_sibling,
    split_markdown_headings, sync_after_drag, toggle_collapse,
};
use canvas_schema::{Canvas, NodeKind, Side};
use rune::Tx;

use crate::state::State;

impl State {
    pub fn mindmap_config(&self) -> Config {
        Config::from_canvas(&self.scene.canvas, self.mindmap)
    }

    pub(crate) fn apply_mindmap_canvas(&mut self, canvas: Canvas, selected: &[String]) -> bool {
        if !self.scene.replace_canvas_with_selection(canvas, selected) {
            return false;
        }
        self.reset_indices();
        self.commit(true, false);
        true
    }

    pub(crate) fn focus_node_index(&mut self, index: usize) {
        if index < self.scene.canvas.nodes().len() {
            self.manual();
            let rect = self.scene.rect(index);
            self.camera.focus_rect(rect, self.viewport, 96.);
        }
    }

    pub(crate) fn single_selected_index(&self) -> Option<usize> {
        let mut iter = self.scene.selected_indices();
        match (iter.next(), iter.next()) {
            (Some(idx), None) => Some(idx),
            _ => None,
        }
    }

    pub fn mindmap_set_mode(&mut self, enabled: bool) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        let mut cfg = self.mindmap_config();
        if cfg.enabled == enabled {
            return;
        }
        self.finish_edit();
        cfg.enabled = enabled;
        self.mindmap = cfg;
        let mut next = self.scene.canvas.clone();
        cfg.write_to_canvas(&mut next);
        let selected: Vec<String> = self
            .scene
            .selected_indices()
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        self.apply_mindmap_canvas(next, &selected);
        self.message = Some(if cfg.enabled {
            "已切换到脑图模式（Tab 子节点 · Enter 兄弟/子节点 · Space 编辑）".into()
        } else {
            "已切换到自由画布模式（Enter 编辑卡片 · Tab 仍可快捷新建关联子卡）".into()
        });
    }

    pub fn mindmap_toggle_mode(&mut self) {
        let next = !self.mindmap_config().enabled;
        self.mindmap_set_mode(next);
    }

    pub fn mindmap_set_direction(&mut self, dir: Direction) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        self.finish_edit();
        let mut cfg = self.mindmap_config();
        cfg.direction = dir;
        cfg.enabled = true;
        self.mindmap = cfg;
        let mut next = self.scene.canvas.clone();
        cfg.write_to_canvas(&mut next);
        layout_all(&mut next, cfg, false);
        let selected: Vec<String> = self
            .scene
            .selected_indices()
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        self.apply_mindmap_canvas(next, &selected);
    }

    pub fn mindmap_create_child(&mut self, override_side: Option<Side>, tx: &mut Tx) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        let Some(idx) = self.single_selected_index() else {
            return;
        };
        self.finish_edit();
        let cfg = self.mindmap_config();
        if let Some((next, new_id)) = create_child(&self.scene.canvas, idx, cfg, override_side)
            && self.apply_mindmap_canvas(next, std::slice::from_ref(&new_id))
            && let Some(new_idx) = self.scene.index_of(&new_id)
        {
            self.focus_node_index(new_idx);
            self.begin_edit(new_idx, 0, tx);
        }
    }

    pub fn mindmap_create_sibling(&mut self, before: bool, tx: &mut Tx) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        let Some(idx) = self.single_selected_index() else {
            return;
        };
        self.finish_edit();
        let cfg = self.mindmap_config();
        if let Some((next, new_id)) = create_sibling(&self.scene.canvas, idx, cfg, before)
            && self.apply_mindmap_canvas(next, std::slice::from_ref(&new_id))
            && let Some(new_idx) = self.scene.index_of(&new_id)
        {
            self.focus_node_index(new_idx);
            self.begin_edit(new_idx, 0, tx);
        }
    }

    pub fn mindmap_create_floating(&mut self, side: Side, tx: &mut Tx) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        let Some(idx) = self.single_selected_index() else {
            return;
        };
        self.finish_edit();
        let cfg = self.mindmap_config();
        if let Some((next, new_id)) = create_floating(&self.scene.canvas, idx, side, cfg)
            && self.apply_mindmap_canvas(next, std::slice::from_ref(&new_id))
            && let Some(new_idx) = self.scene.index_of(&new_id)
        {
            self.focus_node_index(new_idx);
            self.begin_edit(new_idx, 0, tx);
        }
    }

    pub fn mindmap_toggle_collapse_at(&mut self, idx: usize) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        self.finish_edit();
        let cfg = self.mindmap_config();
        let Some(target_id) = self.scene.canvas.nodes().get(idx).map(|n| n.id.clone()) else {
            return;
        };
        if let Some((next, _)) = toggle_collapse(&self.scene.canvas, idx, cfg) {
            self.apply_mindmap_canvas(next, std::slice::from_ref(&target_id));
        }
    }

    pub fn mindmap_toggle_collapse(&mut self) {
        if let Some(idx) = self.single_selected_index() {
            self.mindmap_toggle_collapse_at(idx);
        }
    }

    pub fn mindmap_layout(&mut self) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        self.finish_edit();
        let cfg = self.mindmap_config();
        let preserve_sides = cfg.direction == Direction::Bi;
        let mut next = self.scene.canvas.clone();
        let changed = if let Some(idx) = self.scene.selected_indices().next()
            && !matches!(next.nodes()[idx].kind, NodeKind::Group { .. })
        {
            let forest = Forest::build(&next);
            let root = forest.root_of(&next, idx);
            layout_tree(&mut next, root, cfg, preserve_sides, None)
        } else {
            layout_all(&mut next, cfg, preserve_sides)
        };
        if changed {
            let selected: Vec<String> = self
                .scene
                .selected_indices()
                .map(|i| self.scene.canvas.nodes()[i].id.clone())
                .collect();
            self.apply_mindmap_canvas(next, &selected);
            self.message = Some("已按当前方向重新整理脑图布局".into());
        } else {
            self.message = Some("脑图布局已是最新状态".into());
        }
    }

    pub fn mindmap_select_subtree(&mut self) {
        if !self.ready || self.dragging() {
            return;
        }
        let Some(idx) = self.scene.selected_indices().next() else {
            return;
        };
        if matches!(self.scene.canvas.nodes()[idx].kind, NodeKind::Group { .. }) {
            return;
        }
        let forest = Forest::build(&self.scene.canvas);
        let sub = forest.subtree(&self.scene.canvas, idx);
        let ids: Vec<String> = sub
            .into_iter()
            .filter(|&i| !self.scene.hidden(i))
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        self.scene.clear_selection();
        for id in ids {
            if let Some(i) = self.scene.index_of(&id) {
                self.scene.select_add(i);
            }
        }
    }

    pub fn mindmap_move_sibling(&mut self, delta: isize) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        let Some(idx) = self.single_selected_index() else {
            return;
        };
        self.finish_edit();
        let cfg = self.mindmap_config();
        let id = self.scene.canvas.nodes()[idx].id.clone();
        if let Some(next) = reorder_sibling(&self.scene.canvas, idx, delta, cfg)
            && self.apply_mindmap_canvas(next, std::slice::from_ref(&id))
            && let Some(new_idx) = self.scene.index_of(&id)
        {
            self.focus_node_index(new_idx);
        }
    }

    pub fn mindmap_navigate(&mut self, side: Side) -> bool {
        if !self.ready || self.dragging() {
            return false;
        }
        let Some(idx) = self.single_selected_index() else {
            return false;
        };
        let Some(next) = navigate(&self.scene.canvas, idx, side, |i| self.scene.hidden(i)) else {
            return false;
        };
        self.ink.clear_selection();
        self.scene.select(next);
        self.focus_node_index(next);
        true
    }

    pub fn mindmap_delete_selected(&mut self) -> bool {
        let Some(idx) = self.single_selected_index() else {
            return false;
        };
        if self.ink.has_selection() || self.scene.selected_edge().is_some() {
            return false;
        }
        let cfg = self.mindmap_config();
        if !has_parent(&self.scene.canvas, idx) || !(cfg.enabled || cfg.auto_layout) {
            return false;
        }
        if let Some((next, next_focus)) = delete_node(&self.scene.canvas, idx, cfg) {
            let sel: Vec<String> = next_focus.into_iter().collect();
            if self.apply_mindmap_canvas(next, &sel) {
                if let Some(first) = sel.first().and_then(|id| self.scene.index_of(id)) {
                    self.focus_node_index(first);
                }
                return true;
            }
        }
        false
    }

    pub fn mindmap_split_headings(&mut self) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        let Some(idx) = self.single_selected_index() else {
            self.message = Some("请先选中一张文本或 Markdown 卡片".into());
            return;
        };
        let Some(source) = self.source(idx).map(str::to_owned) else {
            self.message = Some("请先选中一张文本或 Markdown 卡片".into());
            return;
        };
        self.finish_edit();
        let cfg = self.mindmap_config();
        let id = self.scene.canvas.nodes()[idx].id.clone();
        if let Some((next, added)) = split_markdown_headings(&self.scene.canvas, idx, &source, cfg) {
            let count = added.len();
            self.apply_mindmap_canvas(next, std::slice::from_ref(&id));
            self.message = Some(format!("已按 Markdown 标题拆分生成 {count} 个脑图节点"));
        } else {
            self.message = Some("当前卡片中未找到 Markdown 标题（# ~ ######）".into());
        }
    }

    /// 导出整棵脑图或当前子树为 Markdown 缩进大纲并写入系统剪贴板。
    pub fn mindmap_export_markdown(&mut self, subtree_only: bool, tx: &mut Tx) {
        if !self.ready {
            return;
        }
        let root_id = if subtree_only {
            self.single_selected_index()
                .map(|i| self.scene.canvas.nodes()[i].id.clone())
        } else {
            None
        };
        if subtree_only && root_id.is_none() {
            self.message = Some("请先选中一个脑图节点再导出子树大纲".into());
            return;
        }
        let notes = self.note_text_map();
        let outline = canvas_kit::mindmap::export_markdown_outline(
            &self.scene.canvas,
            root_id.as_deref(),
            &notes,
        );
        if outline.trim().is_empty() {
            self.message = Some("当前画布没有可导出的脑图节点".into());
            return;
        }
        let scope = if subtree_only { "子树" } else { "脑图" };
        tx.copy_then(outline, move |s: &mut State, res, _| {
            s.message = Some(match res {
                Ok(()) => format!("已将{scope} Markdown 大纲复制到剪贴板"),
                Err(err) => format!("复制 Markdown 大纲失败：{err}"),
            });
        });
    }

    /// 收集当前已加载的所有文本/笔记快照供 `canvas_kit` 搜索、贴合尺寸与双链分析使用。
    pub(crate) fn note_text_map(&self) -> HashMap<String, String> {
        let mut out = HashMap::new();
        for (i, node) in self.scene.canvas.nodes().iter().enumerate() {
            if let Some(src) = self.source(i) {
                out.insert(node.id.clone(), src.to_owned());
                if let NodeKind::File { file, .. } = &node.kind {
                    out.insert(file.clone(), src.to_owned());
                }
            }
        }
        out
    }

    pub fn fold_selected_cards(&mut self, target: Option<bool>, all: bool) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        self.finish_edit();
        let ids: Vec<String> = if all {
            Vec::new()
        } else {
            self.scene
                .selected_indices()
                .map(|i| self.scene.canvas.nodes()[i].id.clone())
                .collect()
        };
        if !all && ids.is_empty() {
            return;
        }
        if let Some((next, changed)) = canvas_kit::fold::fold_cards(&self.scene.canvas, &ids, target) {
            self.apply_mindmap_canvas(next, &ids);
            self.message = Some(format!("已更新 {changed} 张卡片的折叠状态"));
        }
    }

    pub fn fit_selected_nodes(&mut self) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        self.finish_edit();
        let ids: Vec<String> = self
            .scene
            .selected_indices()
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        if ids.is_empty() {
            return;
        }
        let notes = self.note_text_map();
        if let Some((next, changed)) = canvas_kit::resize::fit_nodes_to_content(
            &self.scene.canvas,
            &ids,
            &notes,
            canvas_kit::resize::ResizeOptions::default(),
        ) {
            self.apply_mindmap_canvas(next, &ids);
            self.message = Some(format!("已将 {changed} 张卡片贴合内容尺寸"));
        }
    }

    pub fn auto_link_canvas_nodes(&mut self) {
        if !self.ready || self.dragging() || self.exporting {
            return;
        }
        self.finish_edit();
        let ids: Vec<String> = self
            .scene
            .selected_indices()
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        let notes = self.note_text_map();
        if let Some((next, added)) = canvas_kit::links::auto_link_nodes(
            &self.scene.canvas,
            &ids,
            &notes,
            &HashMap::new(),
        ) {
            self.apply_mindmap_canvas(next, &ids);
            self.message = Some(format!("已按双链自动建立 {added} 条连线"));
        } else {
            self.message = Some("未发现可自动建立的新双链连线".into());
        }
    }

    pub fn open_search(&mut self, tx: &mut Tx) {
        self.palette_open = false;
        self.shape_pop_open = false;
        self.connector_pop_open = false;
        self.brush_pop_open = false;
        self.search_open = true;
        self.run_search(false);
        tx.focus_when_shown("canvas-search-input", false);
    }

    pub fn close_search(&mut self, tx: &mut Tx) {
        self.search_open = false;
        self.search_hits.clear();
        self.search_index = 0;
        tx.blur();
    }

    pub fn run_search(&mut self, jump: bool) {
        let query = self.search_query.text.trim().to_owned();
        if query.is_empty() {
            self.search_hits.clear();
            self.search_index = 0;
            return;
        }
        let notes = self.note_text_map();
        let opts = canvas_kit::search::SearchOptions {
            include_groups: self.search_include_groups,
            include_edges: self.search_include_edges,
            limit: 200,
        };
        self.search_hits = canvas_kit::search::search_canvas(&self.scene.canvas, &query, &notes, opts);
        self.search_index = 0;
        if jump {
            self.focus_search_hit();
        }
    }

    pub fn step_search(&mut self, delta: isize) {
        if self.search_hits.is_empty() {
            self.run_search(true);
            return;
        }
        let len = self.search_hits.len() as isize;
        self.search_index = ((self.search_index as isize + delta).rem_euclid(len)) as usize;
        self.focus_search_hit();
    }

    fn focus_search_hit(&mut self) {
        let Some(hit) = self.search_hits.get(self.search_index).cloned() else {
            return;
        };
        if hit.kind == "node" {
            if let Some(idx) = self.scene.index_of(&hit.id)
                && !self.scene.hidden(idx)
            {
                self.ink.clear_selection();
                self.scene.select(idx);
                self.focus_node_index(idx);
            }
        } else if hit.kind == "edge"
            && let Some(edge_idx) = self.scene.canvas.edges().iter().position(|e| e.id == hit.id)
        {
            self.ink.clear_selection();
            self.scene.select_edge(edge_idx);
            if let Some(curve) = self.scene.edge(edge_idx) {
                let min_x = curve.start.x.min(curve.end.x);
                let min_y = curve.start.y.min(curve.end.y);
                let w = (curve.start.x - curve.end.x).abs().max(80.);
                let h = (curve.start.y - curve.end.y).abs().max(60.);
                self.manual();
                self.camera
                    .focus_rect(animation::Rect::new(min_x, min_y, w, h), self.viewport, 96.);
            }
        }
    }

    /// 连续刷色模式点击命中节点或连线时直接上色（点击节点同时联动其出边）。
    pub fn brush_color_at(&mut self, world: animation::Point, zoom: f64) -> bool {
        let color: Option<canvas_schema::Color> = self.stroke_color.parse().ok();
        let Some(color) = color else {
            return false;
        };
        if let Some(idx) = self.scene.hit_at(world, zoom) {
            let node_id = self.scene.canvas.nodes()[idx].id.clone();
            let sub = canvas_kit::links::connected_subgraph(&self.scene.canvas, std::slice::from_ref(&node_id));
            let mut next = self.scene.canvas.clone();
            let mut changed = false;
            if let Some(n) = next.nodes_mut().get_mut(idx)
                && n.color.as_ref() != Some(&color)
            {
                n.color = Some(color.clone());
                changed = true;
            }
            for e in next.edges_mut() {
                if sub.outgoing_edges.iter().any(|id| id == &e.id) && e.color.as_ref() != Some(&color) {
                    e.color = Some(color.clone());
                    changed = true;
                }
            }
            if changed {
                self.apply_mindmap_canvas(next, std::slice::from_ref(&node_id));
            } else {
                self.scene.select(idx);
            }
            return true;
        }
        if let Some(edge_idx) = self.scene.hit_edge(world, zoom) {
            self.scene.select_edge(edge_idx);
            let changed = self.scene.set_color(Some(color));
            self.commit(changed, false);
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_schema::{Edge, Node};
    use rune::{Env, Key, KeyEvent, Mods, Runtime};

    fn overlaps(a: &Node, b: &Node) -> bool {
        a.x < b.x + b.width
            && a.x + a.width > b.x
            && a.y < b.y + b.height
            && a.y + a.height > b.y
    }

    #[test]
    fn five_directions_layout_without_overlap_and_keep_root() {
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            Node::new("r", 400, 300, 200, 80, NodeKind::Text { text: "根".into() }),
            Node::new("a", 400, 300, 210, 90, NodeKind::Text { text: "A".into() }),
            Node::new("b", 400, 300, 190, 110, NodeKind::Text { text: "B".into() }),
            Node::new("c", 400, 300, 200, 70, NodeKind::Text { text: "C".into() }),
            Node::new("a1", 400, 300, 160, 60, NodeKind::Text { text: "A1".into() }),
            Node::new("a2", 400, 300, 160, 60, NodeKind::Text { text: "A2".into() }),
        ]);
        canvas.edges_mut().extend([
            Edge::new("e1", "r", "a"),
            Edge::new("e2", "r", "b"),
            Edge::new("e3", "r", "c"),
            Edge::new("e4", "a", "a1"),
            Edge::new("e5", "a", "a2"),
        ]);

        for dir in Direction::ALL {
            let mut copy = canvas.clone();
            let cfg = Config {
                direction: dir,
                ..Config::default()
            };
            layout_tree(&mut copy, 0, cfg, false, None);
            assert_eq!((copy.nodes()[0].x, copy.nodes()[0].y), (400, 300));
            for i in 0..copy.nodes().len() {
                for j in (i + 1)..copy.nodes().len() {
                    assert!(
                        !overlaps(&copy.nodes()[i], &copy.nodes()[j]),
                        "{dir:?} 方向下节点 {} 与 {} 重叠",
                        copy.nodes()[i].id,
                        copy.nodes()[j].id
                    );
                }
            }
        }
    }

    #[test]
    fn collapse_is_cycle_safe_and_splits_markdown_headings() {
        let mut canvas = Canvas::default();
        canvas.nodes_mut().extend([
            Node::new("r", 0, 0, 200, 80, NodeKind::Text { text: "根".into() }),
            Node::new("c1", 300, 0, 200, 80, NodeKind::Text { text: "C1".into() }),
            Node::new("g1", 600, 0, 200, 80, NodeKind::Text { text: "G1".into() }),
        ]);
        canvas.edges_mut().extend([
            Edge::new("e1", "r", "c1"),
            Edge::new("e2", "c1", "g1"),
            Edge::new("loop", "g1", "r"),
        ]);
        let (collapsed, is_now) = toggle_collapse(&canvas, 1, Config::default()).unwrap();
        assert!(is_now);
        let sc = scene::Scene::new(collapsed);
        assert!(sc.hidden(2));
        assert!(!sc.hidden(0));
        assert_eq!(sc.mindmap_hidden_count(1), 1);

        let md = "# 阶段一\n介绍\n## 子任务 1\n```md\n# 代码内假标题\n```\n## 子任务 2\n# 阶段二";
        let (split, added) = split_markdown_headings(&canvas, 0, md, Config::default()).unwrap();
        assert_eq!(added.len(), 4);
        assert_eq!(split.nodes().len(), 7);
    }

    #[test]
    fn desktop_shortcuts_create_child_sibling_collapse_and_undo() {
        let mut state = State::open(crate::state::DEMO.into());
        state.ready = true;
        state.scene = scene::Scene::new(Canvas {
            nodes: Some(vec![Node::new(
                "root",
                200,
                200,
                220,
                84,
                NodeKind::Text { text: "中心主题".into() },
            )]),
            edges: Some(vec![]),
            extra: Default::default(),
        });
        state.scene.select(0);
        state.mindmap.enabled = true;
        // 不挂载后台 DEMO 加载轮询，避免外部磁盘文件异步覆盖内存测试画布。
        let mut rt = Runtime::new(state, crate::view, (1280., 800.), Env::new(false, 1.0));
        rt.on_key = Some(State::key);
        rt.frame(1. / 60.);

        let send = |rt: &mut Runtime<State>, key: Key, mods: Mods| {
            rt.key(KeyEvent { key, mods });
            rt.frame(1. / 60.);
        };

        send(&mut rt, Key::Tab, Mods::default());
        assert_eq!(rt.state.scene.canvas.nodes().len(), 2);
        assert_eq!(rt.state.scene.canvas.edges().len(), 1);
        assert!(rt.state.editing.index.is_some());

        send(&mut rt, Key::Escape, Mods::default());
        assert!(rt.state.editing.index.is_none());

        send(&mut rt, Key::Enter, Mods::default());
        assert_eq!(rt.state.scene.canvas.nodes().len(), 3);
        send(&mut rt, Key::Escape, Mods::default());

        send(&mut rt, Key::Left, Mods { alt: true, ..Mods::default() });
        assert_eq!(rt.state.scene.selected_indices().collect::<Vec<_>>(), vec![0]);

        send(&mut rt, Key::Command('/'), Mods { cmd: true, ..Mods::default() });
        assert!(rt.state.scene.mindmap_collapsed(0));
        assert_eq!(rt.state.scene.mindmap_hidden_count(0), 2);

        send(&mut rt, Key::Command('z'), Mods { cmd: true, ..Mods::default() });
        assert!(!rt.state.scene.mindmap_collapsed(0));
    }

    #[test]
    fn desktop_mode_switch_search_fold_fit_autolink_and_color_brush() {
        let mut state = State::open(crate::state::DEMO.into());
        state.ready = true;
        state.scene = scene::Scene::new(Canvas {
            nodes: Some(vec![
                Node::new(
                    "a",
                    100,
                    100,
                    220,
                    180,
                    NodeKind::Text {
                        text: "# 项目规划\n请参考 [[设计稿]] 进行评审\n补充行一\n补充行二\n补充行三\n补充行四\n补充行五\n补充行六".into(),
                    },
                ),
                Node::new(
                    "b",
                    460,
                    120,
                    220,
                    140,
                    NodeKind::File {
                        file: "docs/设计稿.md".into(),
                        subpath: None,
                    },
                ),
            ]),
            edges: Some(vec![]),
            extra: Default::default(),
        });
        let mut rt = Runtime::new(state, crate::view, (1280., 800.), Env::new(false, 1.0));
        rt.on_key = Some(State::key);
        rt.frame(1. / 60.);

        // 顶部独立模式胶囊切换脑图模式
        let (mx, my) = rt.find("mode-mindmap").expect("应显示顶部脑图模式胶囊");
        rt.pointer_down(mx, my);
        rt.pointer_up(mx, my);
        rt.frame(1. / 60.);
        assert!(rt.state.mindmap_config().enabled);
        assert!(rt.find("mindmap-bar").is_some());

        // 切回自由画布模式
        let (cx, cy) = rt.find("mode-canvas").expect("应显示顶部自由画布模式胶囊");
        rt.pointer_down(cx, cy);
        rt.pointer_up(cx, cy);
        rt.frame(1. / 60.);
        assert!(!rt.state.mindmap_config().enabled);

        // Ctrl+F 打开画布内搜索并模糊命中
        rt.key(KeyEvent {
            key: Key::Command('f'),
            mods: Mods { cmd: true, ..Mods::default() },
        });
        rt.frame(1. / 60.);
        assert!(rt.state.search_open);
        assert!(rt.find("search-panel").is_some());
        rt.state.search_query.text = "规划".into();
        rt.state.run_search(true);
        assert_eq!(rt.state.search_hits.len(), 1);
        assert_eq!(rt.state.search_hits[0].id, "a");

        // 双链自动补齐连线
        rt.state.auto_link_canvas_nodes();
        assert_eq!(rt.state.scene.canvas.edges().len(), 1);
        assert_eq!(rt.state.scene.canvas.edges()[0].from_node, "a");
        assert_eq!(rt.state.scene.canvas.edges()[0].to_node, "b");

        // 单卡片自身折叠与展开（展开单张卡片会自动提升到最前，按 id 查询校验）
        rt.state.scene.select(0);
        rt.state.fold_selected_cards(None, false);
        let node_a = rt.state.scene.canvas.nodes().iter().find(|n| n.id == "a").unwrap();
        assert!(canvas_kit::fold::is_card_folded(node_a));
        assert_eq!(node_a.height, canvas_kit::fold::FOLDED_HEIGHT);
        rt.state.fold_selected_cards(None, false);
        let node_a = rt.state.scene.canvas.nodes().iter().find(|n| n.id == "a").unwrap();
        assert!(!canvas_kit::fold::is_card_folded(node_a));
        assert_eq!(node_a.height, 180);
        assert_eq!(rt.state.scene.canvas.nodes().last().unwrap().id, "a");

        // 一键贴合内容尺寸
        rt.state.fit_selected_nodes();
        let node_a = rt.state.scene.canvas.nodes().iter().find(|n| n.id == "a").unwrap();
        assert!(node_a.height > 180);
    }

    #[test]
    fn hovering_node_and_moving_to_mindmap_toggle_stays_clickable() {
        let mut state = State::open(crate::state::DEMO.into());
        state.ready = true;
        state.auto_fit = false;
        state.mindmap.enabled = false;
        state.scene = scene::Scene::new(Canvas {
            nodes: Some(vec![
                Node::new(
                    "parent",
                    160,
                    220,
                    220,
                    120,
                    NodeKind::Text {
                        text: "父节点".into(),
                    },
                ),
                Node::new(
                    "child",
                    480,
                    220,
                    220,
                    120,
                    NodeKind::Text {
                        text: "子节点".into(),
                    },
                ),
            ]),
            edges: Some(vec![Edge::new("e1", "parent", "child")]),
            extra: Default::default(),
        });
        let mut rt = Runtime::new(state, crate::view, (1280., 800.), Env::new(false, 1.0));
        rt.frame(1. / 60.);

        // 未选中且未开启脑图模式时，悬停父节点出现紧贴右侧的折叠按钮
        let parent_rect = rt.state.screen_rect(0);
        let inside_x = (parent_rect.x + parent_rect.width - 10.) as f32;
        let center_y = (parent_rect.y + parent_rect.height * 0.5) as f32;
        rt.pointer_move(inside_x, center_y);
        rt.frame(1. / 60.);
        assert_eq!(rt.state.input.hovered, Some(0));

        let toggle_rect = rt
            .presented("mm-toggle-parent-Right")
            .expect("悬停父节点后应显示右侧折叠按钮")
            .0;
        let edge_x = (parent_rect.x + parent_rect.width) as f32;
        assert!(
            toggle_rect[0] - edge_x <= 5.0,
            "折叠按钮应紧贴节点边缘，不应离节点过远: edge={edge_x}, toggle={toggle_rect:?}"
        );

        // 光标逐步离开节点边缘并移入折叠按钮中心，按钮不得在途中消失
        let btn_cx = toggle_rect[0] + toggle_rect[2] * 0.5;
        let btn_cy = toggle_rect[1] + toggle_rect[3] * 0.5;
        for step in [2.0_f32, 6.0, 10.0, 14.0] {
            let x = (edge_x + step).min(btn_cx);
            rt.pointer_move(x, btn_cy);
            rt.frame(1. / 60.);
            assert_eq!(
                rt.state.input.hovered,
                Some(0),
                "光标移向折叠按钮途中 (x={x}) 应保持悬停状态"
            );
            assert!(
                rt.presented("mm-toggle-parent-Right").is_some(),
                "光标移向折叠按钮途中 (x={x}) 按钮不应消失"
            );
        }
        rt.pointer_move(btn_cx, btn_cy);
        rt.frame(1. / 60.);
        assert!(rt.presented("mm-toggle-parent-Right").is_some());

        // 点击按钮靠近端口的内侧边缘也应触发折叠，不误启动连线拖拽
        let near_edge_x = toggle_rect[0] + 1.5;
        rt.pointer_down(near_edge_x, btn_cy);
        rt.pointer_up(near_edge_x, btn_cy);
        rt.frame(1. / 60.);
        assert!(
            rt.state.scene.mindmap_collapsed(0),
            "点击折叠按钮后应折叠父节点的子树"
        );
        assert!(rt.state.scene.hidden(1));
        assert!(!rt.state.scene.dragging());

        let (tx2, ty2) = rt
            .find("mm-toggle-parent-Right")
            .expect("折叠态应持续显示 +1 展开按钮");
        rt.pointer_down(tx2, ty2);
        rt.pointer_up(tx2, ty2);
        rt.frame(1. / 60.);
        assert!(!rt.state.scene.mindmap_collapsed(0));
        assert!(!rt.state.scene.hidden(1));
    }

    #[test]
    fn bi_mindmap_drag_switches_sides_with_single_step_undo_and_ctrl_reparent() {
        let mut state = State::open(crate::state::DEMO.into());
        state.ready = true;
        state.auto_fit = false;
        state.mindmap = Config {
            enabled: true,
            direction: Direction::Bi,
            auto_layout: true,
            ..Config::default()
        };
        let mut canvas = Canvas {
            nodes: Some(vec![
                Node::new("root", 420, 320, 200, 80, NodeKind::Text { text: "中心".into() }),
                Node::new("c1", 720, 320, 180, 72, NodeKind::Text { text: "右分支".into() }),
                Node::new("g1", 980, 320, 160, 64, NodeKind::Text { text: "孙节点".into() }),
            ]),
            edges: Some(vec![
                {
                    let mut e = Edge::new("e1", "root", "c1");
                    e.from_side = Some(Side::Right);
                    e.to_side = Some(Side::Left);
                    e
                },
                {
                    let mut e = Edge::new("e2", "c1", "g1");
                    e.from_side = Some(Side::Right);
                    e.to_side = Some(Side::Left);
                    e
                },
            ]),
            extra: Default::default(),
        };
        state.mindmap.write_to_canvas(&mut canvas);
        state.scene = scene::Scene::new(canvas);
        state.camera = animation::Camera::new(animation::Point::ZERO, 1.0);

        let mut rt = Runtime::new(state, crate::view, (1280., 800.), Env::new(false, 1.0));
        rt.frame(1. / 60.);

        // 1) 直接拖动右侧一级节点 c1 跨过根节点中心到左侧
        let c1_rect = rt.state.screen_rect(1);
        let sx = (c1_rect.x + c1_rect.width * 0.5) as f32;
        let sy = (c1_rect.y + c1_rect.height * 0.5) as f32;
        let dx = 180.0_f32;
        rt.pointer_down(sx, sy);
        rt.pointer_move(dx, sy);
        rt.frame(1. / 60.);
        let flip = rt
            .state
            .drag_link
            .mindmap_flip
            .as_ref()
            .expect("拖动跨过双向脑图根中心时应实时生成翻边预览");
        assert_eq!(flip.from_side, animation::Side::Left);

        rt.pointer_up(dx, sy);
        rt.frame(1. / 60.);
        let e1 = rt.state.scene.canvas.edges().iter().find(|e| e.id == "e1").unwrap();
        let e2 = rt.state.scene.canvas.edges().iter().find(|e| e.id == "e2").unwrap();
        assert_eq!(e1.from_side, Some(Side::Left));
        assert_eq!(e1.to_side, Some(Side::Right));
        assert_eq!(e2.from_side, Some(Side::Left));
        assert_eq!(e2.to_side, Some(Side::Right));

        // 2) 一键整理后保留左侧归属，不弹回右侧
        rt.state.mindmap_layout();
        let e1_laid = rt.state.scene.canvas.edges().iter().find(|e| e.id == "e1").unwrap();
        assert_eq!(e1_laid.from_side, Some(Side::Left));

        // 3) Ctrl+拖动同一分支到根节点右侧，验证支持同根换侧改接
        let c1_left = rt.state.screen_rect(1);
        let lx = (c1_left.x + c1_left.width * 0.5) as f32;
        let ly = (c1_left.y + c1_left.height * 0.5) as f32;
        let root_r = rt.state.screen_rect(0);
        let rx = (root_r.x + root_r.width + 80.) as f32;
        rt.physical_input(rune::PhysicalInput::Modifiers(rune::Mods::CMD));
        rt.pointer_down(lx, ly);
        rt.pointer_move(rx, ly);
        rt.frame(1. / 60.);
        let al = rt
            .state
            .drag_link
            .auto_link
            .as_ref()
            .expect("Ctrl 拖动到根节点另一侧应允许同根换侧改接");
        assert!(al.switch_side);
        assert_eq!(al.from_side, animation::Side::Right);
        rt.pointer_up(rx, ly);
        rt.physical_input(rune::PhysicalInput::Modifiers(rune::Mods::NONE));
        rt.frame(1. / 60.);
        let new_parent_edge = rt
            .state
            .scene
            .canvas
            .edges()
            .iter()
            .find(|e| e.from_node == "root" && e.to_node == "c1")
            .unwrap();
        assert_eq!(new_parent_edge.from_side, Some(Side::Right));

        // 4) 单步撤销一次即从右侧退回左侧
        rt.update(|s, tx| s.act(crate::state::Action::Undo, tx));
        rt.frame(1. / 60.);
        let undone_edge = rt
            .state
            .scene
            .canvas
            .edges()
            .iter()
            .find(|e| e.from_node == "root" && e.to_node == "c1")
            .unwrap();
        assert_eq!(undone_edge.from_side, Some(Side::Left));
    }
}
