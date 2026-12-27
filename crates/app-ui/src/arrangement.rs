//! 仅将几何数据交给排列计算。媒体句柄、文本及画笔样本始终由原文档持有。
use crate::state::State;
use animation::Point;
use arrange::{Item, Mode, Update};
use canvas_schema::NodeKind;
use std::sync::mpsc::{self, Receiver, TryRecvError};

type Plan = Result<Vec<Update>, String>;
pub struct Pending {
    rx: Receiver<Plan>,
    revision: u64,
    nodes: Vec<usize>,
    strokes: Vec<usize>,
}

fn ink_item(s: &State, i: usize) -> Item {
    let b = s.ink.strokes()[i].bounds();
    let x = b.x.floor() as i64;
    let y = b.y.floor() as i64;
    Item {
        x,
        y,
        width: ((b.x + b.width).ceil() as i64).saturating_sub(x).max(1),
        height: ((b.y + b.height).ceil() as i64).saturating_sub(y).max(1),
        selected: s.ink.selected(i),
        fixed: true,
        ..Item::default()
    }
}

impl State {
    pub fn select_contents(&mut self) {
        self.arrange_open = false;
        if self.dragging() {
            return;
        }
        let Some(index) = self.scene.selected_indices().next() else {
            return;
        };
        let n = &self.scene.canvas.nodes()[index];
        if !matches!(n.kind, NodeKind::Group { .. }) {
            return;
        }
        let r = animation::Rect::new(n.x as f64, n.y as f64, n.width as f64, n.height as f64);
        let any = self.scene.select_contents();
        self.ink.select_rect(r, false);
        if !any && self.ink.has_selection() {
            if self.scene.collapsed(index) {
                self.scene.toggle_group(index);
            }
            self.scene.clear_selection();
        }
    }

    pub fn ungroup_selection(&mut self) {
        self.arrange_open = false;
        if self.dragging() || self.exporting {
            return;
        }
        self.finish_edit();
        if self.scene.ungroup_selected() {
            self.reset_indices();
            self.commit(true, false);
        } else if self.ink.ungroup_selected() {
            self.commit(false, true);
        }
    }

    pub fn apply_arrangement(&mut self, mode: Mode) {
        self.arrange_open = false;
        if self.dragging() || self.exporting || !self.ready || self.arranging.is_some() {
            return;
        }
        self.finish_edit();
        self.message = None;
        self.arrange_options.mode = mode;
        let options = self.arrange_options;
        let nodes = self.scene.canvas.nodes();
        let mut items = Vec::with_capacity(nodes.len() + self.ink.strokes().len());
        items.extend(nodes.iter().enumerate().map(|(i, n)| {
            let ex = n.extra.get("excalidraw");
            Item {
                x: n.x,
                y: n.y,
                width: n.width,
                height: n.height,
                selected: self.scene.selected(i),
                group: matches!(n.kind, NodeKind::Group { .. }),
                locked: ex.is_some_and(|v| v["locked"] == true)
                    || n.extra.get("locked").is_some_and(|v| v == true),
                angle: ex.and_then(|v| v["angle"].as_f64()).unwrap_or(0.),
                fixed: false,
            }
        }));
        items.extend((0..self.ink.strokes().len()).map(|i| ink_item(self, i)));
        let mut links = Vec::new();
        if matches!(mode, Mode::FlowRight | Mode::FlowDown) {
            links.extend(self.scene.canvas.edges().iter().filter_map(|e| {
                Some([
                    self.scene.index_of(&e.from_node)?,
                    self.scene.index_of(&e.to_node)?,
                ])
            }));
        }
        if items.len() < 1024 && links.len() < 2048 {
            self.apply_changes(arrange::plan(&items, &links, options));
            return;
        }
        // 大图仅允许一份任务在途。用户可以继续拖动，旧文档或旧选区的结果作废。
        let (tx, rx) = mpsc::sync_channel(1);
        match std::thread::Builder::new()
            .name("canvas-layout".into())
            .spawn(move || {
                let _ = tx.send(arrange::plan(&items, &links, options));
            }) {
            Ok(_) => {
                self.arranging = Some(Pending {
                    rx,
                    revision: self.revision,
                    nodes: self.scene.selected_indices().collect(),
                    strokes: self.ink.selected_indices().collect(),
                })
            }
            Err(e) => self.message = Some(format!("无法启动排列任务，{e}")),
        }
    }

    pub fn poll_arrangement(&mut self) -> bool {
        let Some(p) = &self.arranging else {
            return false;
        };
        let result = match p.rx.try_recv() {
            Ok(plan) => plan,
            Err(TryRecvError::Empty) => return false,
            Err(TryRecvError::Disconnected) => Err("排列任务已中断".into()),
        };
        let valid = p.revision == self.revision
            && !self.dragging()
            && !self.exporting
            && self.editing.index.is_none()
            && self.scene.selected_indices().eq(p.nodes.iter().copied())
            && self.ink.selected_indices().eq(p.strokes.iter().copied());
        self.arranging = None;
        if valid {
            self.apply_changes(result);
        }
        true
    }

    fn apply_changes(&mut self, result: Plan) {
        let changes = match result {
            Ok(c) => c,
            Err(e) => {
                self.message = Some(e);
                return;
            }
        };
        if changes.is_empty() {
            return;
        }
        let split = self.scene.canvas.nodes().len();
        let mut poses = Vec::new();
        let mut strokes = Vec::new();
        for c in changes {
            if c.index < split {
                poses.push((c.index, [c.x, c.y, c.width, c.height]));
            } else {
                let j = c.index - split;
                let old = ink_item(self, j);
                strokes.push((
                    j,
                    Point::new(c.x as f64 - old.x as f64, c.y as f64 - old.y as f64),
                ));
            }
        }
        let single = if self.scene.selected_indices().count() == 1 && !self.ink.has_selection() {
            self.scene.selected_indices().next()
        } else {
            None
        };
        let nodes = self.scene.apply_geometry(&poses);
        if !poses.is_empty() && !nodes {
            self.message = Some("节点尺寸无效，已取消排列".into());
            return;
        }
        let ink = self.ink.move_strokes(&strokes);
        if let Some(index) = single
            && self.scene.collapsed(index)
        {
            self.scene.toggle_group(index);
        }
        self.commit(nodes, ink);
    }

    /// 复用共享内核 `canvas_kit::smart_drop::optimize_layout` 优化选中节点/分组布局并避障重排连线。
    pub fn optimize_selected_layout(&mut self) {
        self.arrange_open = false;
        if self.dragging() || self.exporting || !self.ready || self.arranging.is_some() {
            return;
        }
        self.finish_edit();
        self.message = None;
        let ids: Vec<String> = self
            .scene
            .selected_indices()
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        if ids.is_empty() {
            return;
        }
        let order = match self.arrange_options.order {
            arrange::Order::Visual => "visual",
            arrange::Order::Layer => "layer",
            arrange::Order::Reverse => "reverse",
        };
        let opts = canvas_kit::smart_drop::OptimizeLayoutOptions {
            gap: self.arrange_options.gap,
            padding: self.arrange_options.padding,
            columns: self.arrange_options.columns,
            fit: self.arrange_options.fit,
            order: order.to_owned(),
        };
        let Some((next, summary)) =
            canvas_kit::smart_drop::optimize_layout(&self.scene.canvas, &ids, &opts)
        else {
            self.message = Some("当前布局与连线已处于较优状态".into());
            return;
        };
        if summary.moved_nodes == 0 && summary.rerouted_edges == 0 {
            self.message = Some("当前布局与连线已处于较优状态".into());
            return;
        }
        if self.scene.replace_canvas_with_selection(next, &ids) {
            self.reset_indices();
            self.commit(true, false);
            self.message = Some(format!(
                "已优化布局：调整 {} 张卡片、重排 {} 条连线",
                summary.moved_nodes, summary.rerouted_edges
            ));
        }
    }
}
