//! 子画布仅在进入后才挂载可编辑文档。预览没有自己的事件循环、播放器或 I/O 线程。
use std::{
    collections::HashMap,
    mem,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};

use animation::{Camera, Point, Rect};
use canvas_schema::NodeKind;
use editor::Preview;
use media_engine::{Demand, MediaKind};
use rune::{Color, Cursor, El, Latest, TextStyle, Tx, Waker, el, icon, row, text};
use scene::Scene;

pub(crate) use crate::storage::is_canvas;
use crate::{
    actions::Timeline,
    diagrams::Diagrams,
    icons, nested_preview,
    pages::{Pages, Request},
    paint::{accent, ink, muted, paper},
    state::State,
    storage::{self, Document, Event, MAX_CANVAS_DEPTH, Storage},
};

const ENTER: f64 = 0.85;
const RETURN: f64 = 0.70;
const COOLDOWN: f64 = 0.28;
const TRAVEL: f64 = 0.38;
const REFRESH: Duration = Duration::from_millis(1100);
const MAX_PREVIEWS: usize = 256;
const LIMIT: &str = "已到第 5 层子画布，无法继续嵌套";
const LOOP: &str = "检测到画布循环引用，无法进入";

fn same_path(a: &Path, b: &Path) -> bool {
    a == b || cfg!(windows) && a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
}

fn check_path(depth: usize, path: &Path, ancestors: &[PathBuf]) -> Result<(), String> {
    if depth > MAX_CANVAS_DEPTH {
        return Err(LIMIT.into());
    }
    if ancestors.iter().any(|p| same_path(p, path)) {
        return Err(LOOP.into());
    }
    Ok(())
}

/// 暂存父文档的会话、未保存正文和撤销栈，返回时不重读磁盘，也不克隆整个文档。
struct Parent {
    card: Rect,
    title: String,
    path: Option<PathBuf>,
    dir: PathBuf,
    storage: Storage,
    scene: Scene,
    ink: ink::Ink,
    camera: Camera,
    fit_zoom: f64,
    timeline: Timeline,
    clipboard: Option<scene::Clipboard>,
    copied_ink: Vec<ink::Stroke>,
    links: HashMap<String, PathBuf>,
    markdown: HashMap<PathBuf, String>,
    drawings: HashMap<PathBuf, Arc<crate::draw_file::Drawing>>,
    previews: HashMap<String, Preview>,
    revision: u64,
    dirty: bool,
    cards: HashMap<PathBuf, Slot>,
}

struct Entry {
    storage: Storage,
    id: String,
    path: PathBuf,
}

/// 保留上一层实际元素和媒体句柄，离场期间不再重建它的文档或光栅化截图。
struct Passage {
    outgoing: El,
    media: Vec<Demand>,
    card: Rect,
    scale: f64,
    offset: Point,
    expanding: bool,
    progress: f64,
    started: f64,
    last: f64,
    warm: bool,
}

impl Passage {
    fn new(
        child: &State,
        card: Rect,
        outgoing: El,
        media: Vec<Demand>,
        now: f64,
        expanding: bool,
        progress: f64,
    ) -> Self {
        let bounds = content_bounds(&child.scene, child.ink.strokes());
        let ratio = (card.width / bounds.width.max(1.)).min(card.height / bounds.height.max(1.));
        let scale = (ratio / child.camera.zoom()).clamp(0.001, 32.);
        let offset = card.center() - child.camera.world_to_screen(bounds.center()) * scale;
        Self {
            outgoing,
            media,
            card,
            scale,
            offset,
            expanding,
            progress,
            started: now,
            last: now,
            warm: progress > 0. && progress < 1.,
        }
    }
}

#[derive(Default)]
pub struct Nesting {
    passage: Option<Box<Passage>>,
    parents: Vec<Parent>,
    entry: Option<Entry>,
    pub fit_zoom: f64,
    cooldown: f64,
    wake: Option<Waker>,
    cards: HashMap<PathBuf, Slot>,
    pub demands: Vec<Demand>,
    pub diagrams: Diagrams,
    pub pages: Pages,
}

impl Nesting {
    pub fn animating(&self) -> bool {
        self.passage.is_some()
    }
    pub fn expanding(&self) -> bool {
        self.passage.as_ref().is_some_and(|f| f.expanding)
    }
    pub fn finish_animation(&mut self) {
        self.passage = None;
    }
    pub fn kept_media(&self) -> impl Iterator<Item = &Demand> {
        self.passage.iter().flat_map(|p| p.media.iter())
    }
    pub fn advance(&mut self, now: f64, warming: bool) {
        let Some(p) = &mut self.passage else {
            return;
        };
        let dt = (now - p.last).clamp(0., 0.045);
        p.last = now;
        // 在上层可见时让子级排版、PDF 和纹理先进入提交队列。视频流会持续 busy，
        // 所以只等首批资源，不能因个别失败附件卡住导航。
        if !p.warm
            && now - p.started < 0.24
            && (warming
                || self.pages.busy()
                || self.diagrams.busy()
                || self.cards.values().any(|c| c.busy && c.visible.is_none()))
        {
            return;
        }
        p.warm = true;
        p.progress += if p.expanding {
            dt / TRAVEL
        } else {
            -dt / TRAVEL
        };
        if (p.expanding && p.progress >= 1.) || (!p.expanding && p.progress <= 0.) {
            self.finish_animation();
        }
    }

    pub fn composite(&self, active: El, size: Point) -> El {
        let (w, h) = (size.x as f32, size.y as f32);
        let root = el().key("canvas-layers").w_full().h_full().clip_soft(0.);
        let Some(p) = &self.passage else {
            return root.child(
                el().key("active-board")
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .child(active),
            );
        };
        // 时间轴由 Passage 控制。关闭 Rune 默认的挂载淡入和移除淡出，尤其是
        // 反向切换时两个分支会交换原父级，默认过渡会再绘制一份旧的半透明图层。
        let root = root.instant_changes().instant_entrances();
        let t = p.progress.clamp(0., 1.);
        let mix = t * t * (3. - 2. * t);
        let remaining = 1. - mix;
        let blur = (4. * mix * remaining) as f32;
        let parent = |layer: El, key| {
            el().key(key)
                .absolute(0., 0.)
                .size(w, h)
                .motion(rune::Spring::NONE)
                .blur(2.6 * blur)
                .child(layer)
        };
        let child = |layer: El, key| {
            let cw = (p.card.width * remaining + size.x * mix) as f32;
            let ch = (p.card.height * remaining + size.y * mix) as f32;
            // 羽化带向外扩展，卡片原始内容区始终完全不透明。
            let feather = (34. * blur).min(cw.min(ch) * 0.12);
            let x = (p.card.x * remaining) as f32 - feather;
            let y = (p.card.y * remaining) as f32 - feather;
            let scale = (p.scale * remaining + mix) as f32;
            let shift = p.offset * remaining;
            // 预热时保留完整父图；进入后只让边缘参与混合。独立底色覆盖等比缩放
            // 不能填满的边带，避免活动内容与父级卡片中的同一公式或标题叠印。
            el().key(key)
                .paint_order(if p.expanding && mix == 0. { -1 } else { 1 })
                .motion(rune::Spring::NONE)
                .absolute(x, y)
                .size(cw + 2. * feather, ch + 2. * feather)
                .clip_soft(feather)
                .child(
                    el().key("nested-page-surface")
                        .absolute(0., 0.)
                        .w_full()
                        .h_full()
                        .fill(paper())
                        .inert(),
                )
                .child(
                    layer
                        .absolute(shift.x as f32 - x, shift.y as f32 - y)
                        .size(w, h)
                        .origin(0., 0.)
                        .scale(scale)
                        .motion(rune::Spring::NONE),
                )
        };
        if p.expanding {
            root.child(child(active, "active-board"))
                .child(parent(p.outgoing.clone(), "leaving-board"))
        } else {
            root.child(parent(active, "active-board"))
                .child(child(p.outgoing.clone(), "leaving-board"))
        }
    }
    #[cfg(test)]
    pub fn preview(&self, path: &Path) -> Option<&Board> {
        self.cards
            .get(path)?
            .visible
            .as_ref()
            .map(|v| v.board.as_ref())
    }

    pub fn setup(&mut self, wake: Waker) {
        self.diagrams.set_waker(wake.clone());
        self.pages.set_waker(wake.clone());
        self.wake = Some(wake);
    }

    pub fn depth(&self) -> usize {
        self.parents.len()
    }
    pub fn ancestors(&self) -> Vec<&str> {
        self.parents.iter().map(|p| p.title.as_str()).collect()
    }
    pub fn dirty_ancestor(&self) -> bool {
        self.parents.iter().any(|p| p.dirty)
    }
    pub fn entering(&self) -> bool {
        self.entry.is_some()
    }
    pub fn cancel_entry(&mut self) {
        self.entry = None;
    }
}

pub struct ExtractDrag {
    pub source_path: PathBuf,
    pub source_rect: Rect,
    pub nodes: Vec<canvas_schema::Node>,
    pub edges: Vec<canvas_schema::Edge>,
    pub source_ids: Vec<String>,
    pub box_rect: Rect,
    pub title: String,
    pub cursor_world: Point,
    pub outside: bool,
    pub copy: bool,
    pub attachments: HashMap<String, PathBuf>,
    pub markdown: HashMap<PathBuf, String>,
}

impl Nesting {

    pub fn clear_previews(&mut self) {
        self.cards.clear();
        self.demands.clear();
        self.pages.update(Vec::new());
        self.diagrams.update(Vec::new());
    }

    pub fn reset(&mut self) {
        self.parents.clear();
        self.entry = None;
        self.cooldown = 0.;
    }
}

impl State {
    pub fn nested_file(&self, i: usize) -> Option<&str> {
        match &self.scene.canvas.nodes().get(i)?.kind {
            NodeKind::File { file, .. } if is_canvas(Path::new(file)) => Some(file),
            _ => None,
        }
    }

    fn trail(&self) -> Vec<PathBuf> {
        self.nesting
            .parents
            .iter()
            .filter_map(|p| p.path.clone())
            .chain(self.path.clone())
            .collect()
    }

    fn navigating_busy(&self) -> bool {
        self.saving
            || self.storage.busy()
            || self.audio.active()
            || self.dragging()
            || self.opening.is_some()
            || !self.imports.is_empty()
            || self.landing.is_some()
            || self.exporting
            || self.prompt.is_some()
            || self.embed_editor.is_some()
            || self.confirm_close
            || self.arranging.is_some()
    }

    pub fn enter_nested(&mut self, i: usize) {
        if self.nesting.entering() {
            return;
        }
        let Some(file) = self.nested_file(i) else {
            return;
        };
        if self.nesting.depth() >= MAX_CANVAS_DEPTH {
            self.message = Some(LIMIT.into());
            return;
        }
        let Some(path) = self.links.get(file).cloned() else {
            self.message = Some(format!("未找到子画布 · {file}"));
            return;
        };
        if let Err(e) = check_path(self.nesting.depth() + 1, &path, &self.trail()) {
            self.message = Some(e);
            return;
        }
        if self.path.is_some() && self.storage.is_temporary(&path) {
            self.message = Some("这是临时附件，请先将父画布另存为 .canvas 再进入".into());
            return;
        }
        if self.navigating_busy() {
            self.message = Some("请先完成当前操作，再进入子画布".into());
            return;
        }
        self.finish_edit();
        self.camera.stop();
        self.message = None;
        self.nesting.entry = Some(Entry {
            id: self.scene.canvas.nodes()[i].id.clone(),
            storage: Storage::open_with_root(&path, self.asset_root.clone()),
            path,
        });
    }

    pub fn poll_entry(&mut self, now: f64, tx: &mut Tx) -> bool {
        let Some(wait) = self.nesting.entry.as_mut() else {
            return false;
        };
        let Some(Event::Opened(result)) = wait.storage.try_recv() else {
            tx.wake_after(Duration::from_millis(16));
            return false;
        };
        let Some(entry) = self.nesting.entry.take() else {
            return false;
        };
        let doc = match result {
            Ok(doc) => doc,
            Err(error) => {
                self.message = Some(error);
                return true;
            }
        };
        let current = self
            .scene
            .index_of(&entry.id)
            .and_then(|i| self.attachment(i));
        if self.navigating_busy()
            || self.editing.index.is_some()
            || current != Some(&entry.path)
            || doc.path.as_ref() != Some(&entry.path)
        {
            self.message = Some("画布已改变，已取消进入".into());
            return true;
        }
        let i = self.scene.index_of(&entry.id).expect("已核对嵌入节点");
        let rect = self.screen_rect(i);
        let (head, w, h) = content(
            rect.width as f32,
            rect.height as f32,
            self.camera.zoom() as f32,
        );
        let mut center = rect.center();
        center.y += f64::from(head) * 0.5;
        let card = Rect::new(
            center.x - f64::from(w) * 0.5,
            center.y - f64::from(h) * 0.5,
            w.into(),
            h.into(),
        );
        let progress = self
            .nesting
            .passage
            .take()
            .filter(|p| !p.expanding && p.card == card)
            .map_or(0., |p| p.progress);
        let outgoing = crate::paint::viewport(self, false);
        let media = self.demands(tx.scale());
        let snap = self.scene.snap;
        let parent = Parent {
            card,
            title: mem::take(&mut self.title),
            path: self.path.take(),
            dir: mem::take(&mut self.dir),
            storage: mem::replace(&mut self.storage, entry.storage),
            scene: mem::take(&mut self.scene),
            ink: mem::take(&mut self.ink),
            camera: mem::take(&mut self.camera),
            fit_zoom: self.nesting.fit_zoom,
            timeline: mem::take(&mut self.timeline),
            clipboard: self.clipboard.take(),
            copied_ink: mem::take(&mut self.copied_ink),
            links: mem::take(&mut self.links),
            markdown: mem::take(&mut self.markdown),
            drawings: mem::take(&mut self.drawings),
            previews: mem::take(&mut self.previews),
            revision: self.revision,
            dirty: self.dirty,
            cards: mem::take(&mut self.nesting.cards),
        };
        self.nesting.parents.push(parent);
        self.nesting.cooldown = now + COOLDOWN;
        self.scene.snap = snap;
        self.loaded(*doc);
        self.nesting.passage = Some(Box::new(Passage::new(
            self, card, outgoing, media, now, true, progress,
        )));
        tx.blur();
        true
    }

    pub fn leave_nested(&mut self) {
        if self.nesting.depth() == 0 {
            return;
        }
        if self.navigating_busy() || self.nesting.entering() {
            self.message = Some("请先完成当前操作，再返回父画布".into());
            return;
        }
        self.sync_edit();
        if self.dirty {
            self.message = Some("子画布有未保存更改，请先按 Ctrl+S 保存后再返回".into());
            return;
        }
        let Some(parent) = self.nesting.parents.pop() else {
            return;
        };
        let progress = self
            .nesting
            .passage
            .take()
            .filter(|p| p.expanding)
            .map_or(1., |p| p.progress);
        let outgoing = crate::paint::viewport(self, false);
        let passage = Passage::new(
            self,
            parent.card,
            outgoing,
            self.demands(1.),
            self.last_time,
            false,
            progress,
        );
        let snap = self.scene.snap;
        self.clear_document();
        self.title = parent.title;
        self.path = parent.path;
        self.dir = parent.dir;
        self.storage = parent.storage;
        self.scene = parent.scene;
        self.scene.snap = snap;
        self.ink = parent.ink;
        self.camera = parent.camera;
        self.manual();
        self.timeline = parent.timeline;
        self.clipboard = parent.clipboard;
        self.copied_ink = parent.copied_ink;
        self.links = parent.links;
        self.markdown = parent.markdown;
        self.drawings = parent.drawings;
        self.previews = parent.previews;
        self.revision = parent.revision;
        self.dirty = parent.dirty;
        self.nesting.fit_zoom = parent.fit_zoom;
        self.nesting.cards = parent.cards;
        for slot in self.nesting.cards.values_mut() {
            slot.refresh();
        }
        self.nesting.cooldown = self.last_time + COOLDOWN;
        if progress > 0. {
            self.nesting.passage = Some(Box::new(passage));
        }
        self.message = None;
        self.reset_indices();
    }

    pub fn wheel_zoom(&mut self, at: Point, factor: f64) {
        if !factor.is_finite()
            || factor <= 0.
            || self.dragging()
            || self.nesting.entering()
            || self.last_time < self.nesting.cooldown
        {
            return;
        }
        // 以弹簧的最终倍率判断阈值，防止同一帧收到多次滚轮输入时丢掉最后一次意图。
        let mut projected = self.camera.clone();
        projected.zoom_at(at, factor);
        projected.tick(2.);
        let target = projected.zoom();
        if factor > 1.
            && let Some(i) = self
                .scene
                .hit_at(self.camera.screen_to_world(at), self.camera.zoom())
            && self.nested_file(i).is_some()
        {
            let r = self.scene.rect(i);
            if (r.width / self.viewport.x).max(r.height / self.viewport.y) * target >= ENTER {
                self.enter_nested(i);
                return;
            }
        } else if factor < 1.
            && self.nesting.depth() > 0
            && target <= (self.nesting.fit_zoom * RETURN).max(Camera::MIN_ZOOM)
        {
            self.leave_nested();
            return;
        }
        self.zoom(at, factor);
    }

    /// 按住 Alt 从子画布预览区直接拖出内部卡牌到当前画布（Alt 移出并保存子画布，Alt+Shift 复制）。
    pub fn begin_nested_extract(&mut self, screen: Point, world: Point, copy: bool) -> bool {
        if !self.ready || self.navigating_busy() || self.editing.index.is_some() {
            return false;
        }
        let Some(host_idx) = self.scene.hit_at(world, self.camera.zoom()) else {
            return false;
        };
        let Some(file) = self.nested_file(host_idx).map(str::to_owned) else {
            return false;
        };
        let Some(source_path) = self.links.get(&file).cloned() else {
            return false;
        };
        let rect = self.screen_rect(host_idx);
        let z = self.camera.zoom() as f32;
        let (title_h, pw, ph) = content(rect.width as f32, rect.height as f32, z);
        if pw <= 0. || ph <= 0. {
            return false;
        }
        let body_x = rect.x + f64::from(rect.width as f32 - pw) * 0.5;
        let body_y = rect.y + f64::from(title_h) + f64::from(rect.height as f32 - title_h - ph) * 0.5;
        let local = Point::new(screen.x - body_x, screen.y - body_y);
        if local.x < 0. || local.y < 0. || local.x > f64::from(pw) || local.y > f64::from(ph) {
            return false;
        }
        let Some(snapshot) = self
            .nesting
            .cards
            .get(&source_path)
            .and_then(|slot| slot.visible.as_ref())
        else {
            return false;
        };
        let board = &snapshot.board;
        let Some(hit_i) = nested_preview::hit_preview(board, pw, ph, local) else {
            return false;
        };
        let child_nodes = board.scene.canvas.nodes();
        let hit_node = &child_nodes[hit_i];
        let mut picked_indices = vec![hit_i];
        if matches!(hit_node.kind, NodeKind::Group { .. }) {
            let g_rect = board.scene.rect(hit_i);
            for (idx, item) in child_nodes.iter().enumerate() {
                if idx == hit_i || board.scene.hidden(idx) {
                    continue;
                }
                let r = board.scene.rect(idx);
                if r.x >= g_rect.x
                    && r.y >= g_rect.y
                    && r.x + r.width <= g_rect.x + g_rect.width
                    && r.y + r.height <= g_rect.y + g_rect.height
                {
                    let _ = item;
                    picked_indices.push(idx);
                }
            }
        }
        picked_indices.sort_unstable();
        picked_indices.dedup();
        let source_ids: Vec<String> = picked_indices
            .iter()
            .map(|&idx| child_nodes[idx].id.clone())
            .collect();
        let id_set: std::collections::HashSet<&str> = source_ids.iter().map(String::as_str).collect();
        let nodes: Vec<canvas_schema::Node> = picked_indices
            .iter()
            .map(|&idx| child_nodes[idx].clone())
            .collect();
        let edges: Vec<canvas_schema::Edge> = board
            .scene
            .canvas
            .edges()
            .iter()
            .filter(|e| {
                e.from_node != e.to_node
                    && id_set.contains(e.from_node.as_str())
                    && id_set.contains(e.to_node.as_str())
            })
            .cloned()
            .collect();
        let mut attachments = HashMap::new();
        let mut markdown = HashMap::new();
        for n in &nodes {
            let file_ref = match &n.kind {
                NodeKind::File { file, .. }
                | NodeKind::Group {
                    background: Some(file),
                    ..
                } => Some(file.as_str()),
                _ => None,
            };
            if let Some(f) = file_ref
                && let Some(resolved) = board.document.attachments.get(f)
            {
                attachments.insert(f.to_owned(), resolved.clone());
                if let Some(md) = board.document.markdown.get(resolved) {
                    markdown.insert(resolved.clone(), md.clone());
                }
            }
        }
        let mut low = Point::new(f64::INFINITY, f64::INFINITY);
        let mut high = -low;
        for n in &nodes {
            low.x = low.x.min(n.x as f64);
            low.y = low.y.min(n.y as f64);
            high.x = high.x.max((n.x + n.width) as f64);
            high.y = high.y.max((n.y + n.height) as f64);
        }
        let box_rect = Rect::new(low.x, low.y, (high.x - low.x).max(40.), (high.y - low.y).max(32.));
        let title = canvas_kit::fold::card_title(hit_node);
        let source_rect = self.scene.rect(host_idx);
        self.extracting = Some(ExtractDrag {
            source_path,
            source_rect,
            nodes,
            edges,
            source_ids,
            box_rect,
            title,
            cursor_world: world,
            outside: false,
            copy,
            attachments,
            markdown,
        });
        true
    }

    pub fn update_nested_extract(&mut self, world: Point, copy: bool) {
        if let Some(drag) = self.extracting.as_mut() {
            drag.cursor_world = world;
            drag.copy = copy;
            drag.outside = !drag.source_rect.contains(world);
        }
    }

    pub fn finish_nested_extract(&mut self, commit: bool) {
        let Some(drag) = self.extracting.take() else {
            return;
        };
        if !commit || !drag.outside || drag.nodes.is_empty() {
            return;
        }
        if let Some(self_path) = self.path.as_ref()
            && drag.nodes.iter().any(|n| {
                matches!(&n.kind, NodeKind::File { file, .. } if is_canvas(Path::new(file))
                    && drag.attachments.get(file).is_some_and(|p| same_path(p, self_path)))
            })
        {
            self.message = Some("不能将当前画布自身作为嵌套卡片拖出".into());
            return;
        }
        let dx = (drag.cursor_world.x - (drag.box_rect.x + drag.box_rect.width * 0.5)).round() as i64;
        let dy = (drag.cursor_world.y - (drag.box_rect.y + drag.box_rect.height * 0.5)).round() as i64;
        let mut next = self.scene.canvas.clone();
        let mut id_map = HashMap::new();
        let mut inserted_ids = Vec::with_capacity(drag.nodes.len());
        let mut seq = next.nodes().len() + 1;
        let mut alloc_node_id = |canvas: &canvas_schema::Canvas| {
            loop {
                let candidate = format!("rune-{seq}");
                seq += 1;
                if !canvas.nodes().iter().any(|n| n.id == candidate) {
                    return candidate;
                }
            }
        };
        for mut n in drag.nodes {
            let new_id = alloc_node_id(&next);
            id_map.insert(n.id.clone(), new_id.clone());
            n.id = new_id.clone();
            n.x += dx;
            n.y += dy;
            inserted_ids.push(new_id);
            next.nodes_mut().push(n);
        }
        let mut eseq = next.edges().len() + 1;
        for mut e in drag.edges {
            if let (Some(from), Some(to)) = (id_map.get(&e.from_node), id_map.get(&e.to_node)) {
                let edge_id = loop {
                    let candidate = format!("edge-{eseq}");
                    eseq += 1;
                    if !next.edges().iter().any(|ex| ex.id == candidate) {
                        break candidate;
                    }
                };
                e.id = edge_id;
                e.from_node = from.clone();
                e.to_node = to.clone();
                next.edges_mut().push(e);
            }
        }
        for (k, v) in drag.attachments {
            self.links.entry(k).or_insert(v);
        }
        for (k, v) in drag.markdown {
            self.markdown.entry(k).or_insert(v);
        }
        let count = inserted_ids.len();
        if !self.apply_mindmap_canvas(next, &inserted_ids) {
            return;
        }
        if drag.copy {
            self.message = Some(format!("已从子画布复制 {count} 张卡片到当前画布"));
            return;
        }
        match remove_nodes_from_canvas_file(&drag.source_path, &drag.source_ids) {
            Ok(()) => {
                if let Some(slot) = self.nesting.cards.get_mut(&drag.source_path) {
                    slot.refresh();
                }
                self.message = Some(format!("已从子画布移出 {count} 张卡片到当前画布（已保存子画布）"));
            }
            Err(err) => {
                self.message = Some(format!("已将卡片放入当前画布，但更新子画布失败：{err}"));
            }
        }
    }
}

fn remove_nodes_from_canvas_file(path: &Path, ids: &[String]) -> Result<(), String> {
    let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut canvas = canvas_schema::Canvas::from_json(&raw).map_err(|e| e.to_string())?;
    let remove: std::collections::HashSet<&str> = ids.iter().map(String::as_str).collect();
    canvas.nodes_mut().retain(|n| !remove.contains(n.id.as_str()));
    canvas
        .edges_mut()
        .retain(|e| !remove.contains(e.from_node.as_str()) && !remove.contains(e.to_node.as_str()));
    let json = canvas.to_json().map_err(|e| e.to_string())?;
    let parent = path.parent().ok_or_else(|| "子画布缺少父目录".to_string())?;
    let tmp = parent.join(format!(
        ".rune-extract-{}-{}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos())
    ));
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    Ok(())
}

type Stamp = Option<(SystemTime, u64)>;
type Watch = Vec<(PathBuf, Stamp)>;
type Child = Result<Box<Board>, String>;

fn stamp(path: &Path) -> Stamp {
    let meta = path.symlink_metadata().ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

struct Snapshot {
    board: Box<Board>,
    watch: Arc<Watch>,
}

pub struct Board {
    pub scene: Scene,
    pub document: Document,
    pub notes: HashMap<usize, Preview>,
    pub bounds: Rect,
    serial: u64,
    children: HashMap<PathBuf, Child>,
}

impl Board {
    pub fn key(&self, index: usize) -> String {
        format!("child/{}/{}", self.serial, index)
    }

    pub fn scale(&self, w: f32, h: f32) -> f64 {
        (f64::from(w) / self.bounds.width.max(1.)).min(f64::from(h) / self.bounds.height.max(1.))
    }

    fn child(&self, i: usize) -> Option<&Child> {
        let NodeKind::File { file, .. } = &self.scene.canvas.nodes()[i].kind else {
            return None;
        };
        self.children.get(self.document.attachments.get(file)?)
    }

    fn resources(&self, w: f32, h: f32, scale: f32, jobs: &mut Resources) {
        let z = self.scale(w, h);
        let pixels = |points: f32| (points * scale).ceil().max(1.) as u32;
        for (i, n) in self.scene.canvas.nodes().iter().enumerate() {
            let rect = self.scene.rect(i);
            let (w, h) = ((z * rect.width) as f32, (z * rect.height) as f32);
            if let Some(Ok(child)) = self.child(i) {
                child.resources(w, h, scale, jobs);
                continue;
            }
            if let Some(spec) = exchange::embed(n) {
                match spec {
                    exchange::Embed::Pdf { file, page, rect } => {
                        if let Some(path) = self.document.attachments.get(&file) {
                            jobs.pages.push(Request {
                                id: self.key(i),
                                path: path.clone(),
                                page,
                                rect,
                                side: pixels(w.max(h)),
                            });
                        }
                    }
                    _ => jobs.diagrams.push((self.key(i), spec)),
                }
                continue;
            }
            if let NodeKind::File { file, .. }
            | NodeKind::Group {
                background: Some(file),
                ..
            } = &n.kind
                && let Some(path) = self.document.attachments.get(file)
                && MediaKind::of(path).is_some()
            {
                jobs.media.push(Demand::new(path, pixels(w), pixels(h)));
            }
        }
    }
}

#[derive(Default)]
struct Resources {
    media: Vec<Demand>,
    pages: Vec<Request>,
    diagrams: Vec<(String, exchange::Embed)>,
}

fn content_bounds(scene: &Scene, strokes: &[ink::Stroke]) -> Rect {
    let mut low = Point::new(f64::INFINITY, f64::INFINITY);
    let mut high = -low;
    for r in (0..scene.canvas.nodes().len())
        .map(|i| scene.visual_bounds(i))
        .chain(strokes.iter().map(ink::Stroke::bounds))
    {
        low.x = low.x.min(r.x);
        low.y = low.y.min(r.y);
        high.x = high.x.max(r.x + r.width);
        high.y = high.y.max(r.y + r.height);
    }
    if !low.is_finite() {
        return Rect::new(0., 0., 1., 1.);
    }
    let pad = ((high.x - low.x).max(high.y - low.y) * 0.04).max(3.);
    Rect::new(
        low.x - pad,
        low.y - pad,
        high.x - low.x + 2. * pad,
        high.y - low.y + 2. * pad,
    )
}

/// 文件读取、Markdown 解析、笔迹轮廓和子级索引均在 Rune 工作池中生成。
struct Loader {
    trail: Vec<PathBuf>,
    asset_root: Option<PathBuf>,
    watch: Watch,
    remaining: usize,
}

impl Loader {
    fn load(&mut self, path: &Path, depth: usize) -> Child {
        static SERIAL: AtomicU64 = AtomicU64::new(1);
        check_path(depth, path, &self.trail)?;
        if self.remaining == 0 {
            return Err("嵌套预览较多，进入子画布继续查看".into());
        }
        self.remaining -= 1;
        self.watch.push((path.to_owned(), stamp(path)));
        let mut document =
            storage::read_embedded_canvas_with_root(path, self.asset_root.as_deref())?;
        if document.path.as_deref() != Some(path) {
            return Err("附件路径已变化，请重新打开父画布".into());
        }
        let scene = Scene::new(mem::take(&mut document.canvas));
        let bounds = content_bounds(&scene, document.ink.strokes());
        let mut children = HashMap::new();
        let mut notes = HashMap::new();
        self.trail.push(path.to_owned());
        for path in document.markdown.keys() {
            self.watch.push((path.clone(), stamp(path)));
        }
        for (i, n) in scene.canvas.nodes().iter().enumerate() {
            let source = match &n.kind {
                NodeKind::Text { text } if !crate::embeds::special(n) => text,
                NodeKind::File { file, .. } => {
                    let Some(attachment) = document.attachments.get(file) else {
                        continue;
                    };
                    if is_canvas(attachment) {
                        children
                            .entry(attachment.clone())
                            .or_insert_with(|| self.load(attachment, depth + 1));
                        continue;
                    }
                    if storage::is_draw_file(attachment) {
                        continue;
                    }
                    let Some(md) = document.markdown.get(attachment) else {
                        continue;
                    };
                    md
                }
                _ => continue,
            };
            notes.insert(
                i,
                Preview::parse(n.id.clone(), 0, Arc::from(source.as_str()), None),
            );
        }
        self.trail.pop();
        Ok(Box::new(Board {
            serial: SERIAL.fetch_add(1, Ordering::Relaxed),
            scene,
            document,
            notes,
            bounds,
            children,
        }))
    }
}

struct Slot {
    work: Latest<Result<Option<Snapshot>, String>>,
    busy: bool,
    next: Instant,
    size: [f32; 2],
    visible: Option<Snapshot>,
    error: Option<String>,
}

impl Slot {
    fn new(wake: Option<&Waker>) -> Self {
        let work = Latest::default();
        if let Some(wake) = wake {
            work.set_waker(wake.clone());
        }
        Self {
            work,
            busy: false,
            next: Instant::now(),
            size: [0.; 2],
            visible: None,
            error: None,
        }
    }

    fn refresh(&mut self) {
        self.work.cancel();
        self.busy = false;
        self.next = Instant::now();
    }

    fn poll(
        &mut self,
        path: &Path,
        depth: usize,
        trail: &[PathBuf],
        asset_root: Option<&Path>,
        now: Instant,
    ) -> bool {
        if self.busy {
            if self.work.is_pending() {
                return false;
            }
            self.busy = false;
            self.next = now + REFRESH;
            match self.work.take() {
                Some(Ok(Some(snapshot))) => {
                    self.error = None;
                    self.replace(Some(snapshot));
                }
                Some(Ok(None)) => return false,
                Some(Err(reason)) => {
                    if self.error.as_ref() == Some(&reason) {
                        return false;
                    }
                    self.error = Some(reason);
                }
                None => self.error = Some("预览任务未完成".into()),
            }
            return true;
        }
        if now >= self.next {
            let watch = self
                .visible
                .as_ref()
                .filter(|_| self.error.is_none())
                .map(|v| v.watch.clone());
            let trail = trail.to_vec();
            let asset_root = asset_root.map(Path::to_owned);
            self.work.request(path.to_owned(), move |path| {
                if watch.is_some_and(|files| files.iter().all(|(p, old)| stamp(p) == *old)) {
                    return Ok(None);
                }
                let mut loader = Loader {
                    trail,
                    asset_root,
                    watch: Vec::new(),
                    remaining: MAX_PREVIEWS,
                };
                let board = loader.load(&path, depth)?;
                Ok(Some(Snapshot {
                    board,
                    watch: Arc::new(loader.watch),
                }))
            });
            self.busy = true;
        }
        false
    }

    fn replace(&mut self, new: Option<Snapshot>) {
        // 预览可能持有临时附件；析构及其文件清理由工作线程完成。
        if let Some(old) = mem::replace(&mut self.visible, new) {
            let _ = rune::task::spawn("release canvas preview", move || drop(old));
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.replace(None);
    }
}

fn content(w: f32, h: f32, z: f32) -> (f32, f32, f32) {
    let title = (30. * z).min(h * 0.24);
    let pad = (7. * z).min(w.min(h) * 0.05);
    (
        title,
        (w - 2. * pad).max(0.),
        (h - title - 2. * pad).max(0.),
    )
}

impl State {
    pub fn poll_children(&mut self, replan: bool, scale: f32, tx: &mut Tx) -> bool {
        if replan {
            let mut active = HashMap::new();
            for i in 0..self.scene.canvas.nodes().len() {
                let Some(file) = self.nested_file(i) else {
                    continue;
                };
                let Some(path) = self.links.get(file) else {
                    continue;
                };
                if !self.visible(i) {
                    continue;
                }
                let rect = self.screen_rect(i);
                let (_, w, h) = content(
                    rect.width as f32,
                    rect.height as f32,
                    self.camera.zoom() as f32,
                );
                let size = active.entry(path.clone()).or_insert([0_f32; 2]);
                if w * h > size[0] * size[1] {
                    *size = [w, h];
                }
            }
            self.nesting
                .cards
                .retain(|path, _| active.contains_key(path));
            for (path, size) in active {
                self.nesting
                    .cards
                    .entry(path)
                    .or_insert_with(|| Slot::new(self.nesting.wake.as_ref()))
                    .size = size;
            }
        }
        if self.nesting.cards.is_empty() {
            if replan {
                self.nesting.clear_previews();
            }
            return false;
        }
        let now = Instant::now();
        let trail = self.trail();
        let depth = self.nesting.depth() + 1;
        let mut changed = false;
        let mut loading = false;
        let asset_root = self.asset_root.as_deref();
        for (path, slot) in &mut self.nesting.cards {
            changed |= slot.poll(path, depth, &trail, asset_root, now);
            loading |= slot.busy;
        }
        if changed || replan || self.nesting.pages.busy() || self.nesting.diagrams.busy() {
            let mut jobs = Resources::default();
            for slot in self.nesting.cards.values() {
                if let Some(snapshot) = &slot.visible {
                    snapshot
                        .board
                        .resources(slot.size[0], slot.size[1], scale, &mut jobs);
                }
            }
            self.nesting.demands = jobs.media;
            changed |= self.nesting.pages.update(jobs.pages);
            changed |= self.nesting.diagrams.update(jobs.diagrams);
        }
        tx.wake_after(
            if loading || self.nesting.pages.busy() || self.nesting.diagrams.busy() {
                Duration::from_millis(24)
            } else {
                REFRESH
            },
        );
        changed
    }
}

fn status(label: &str, w: f32, h: f32, error: bool) -> El {
    el().size(w, h).center().child(
        text(label.to_owned())
            .max_w((w - 10.).max(0.))
            .wrap()
            .font(TextStyle::new((h / 12.).clamp(8., 14.), 450.))
            .color(if error {
                Color::srgb(0xAC4B37)
            } else {
                muted()
            }),
    )
}

pub fn inner(s: &State, board: &Board, i: usize, w: f32, h: f32) -> El {
    match board.child(i) {
        Some(Ok(child)) => nested_preview::view(s, child, w, h),
        Some(Err(message)) => status(message, w, h, true),
        None => status("找不到子画布", w, h, true),
    }
}

pub fn card(s: &State, i: usize, file: &str, w: f32, h: f32, z: f32) -> El {
    let path = s.links.get(file);
    let slot = path.and_then(|p| s.nesting.cards.get(p));
    let (title, pw, ph) = content(w, h, z);
    let name = storage::display_title(Path::new(file));
    let issue = slot.and_then(|slot| slot.error.as_deref());
    let body = if s.nesting.depth() >= MAX_CANVAS_DEPTH {
        status(LIMIT, pw, ph, true)
    } else if let Some(snapshot) = slot.and_then(|slot| slot.visible.as_ref()) {
        let board = &snapshot.board;
        if board.scene.canvas.nodes().is_empty() && board.document.ink.strokes().is_empty() {
            status("空画布 · 双击进入", pw, ph, false)
        } else {
            nested_preview::view(s, board, pw, ph)
        }
    } else if let Some(error) = issue {
        status(error, pw, ph, true)
    } else if path.is_none() {
        status("未找到子画布附件", pw, ph, true)
    } else {
        status("正在读取子画布…", pw, ph, false)
    };
    let mut header = row()
        .size(w, title)
        .items_center()
        .px(11. * z)
        .gap(7. * z)
        .fill(accent().alpha(0.08))
        .child(icon(&icons::GROUP, 14. * z).color(accent()))
        .child(
            text(name)
                .font(TextStyle::new(13. * z, 600.))
                .color(ink())
                .truncate_middle()
                .grow(1.),
        );
    if path.is_some()
        && issue.is_none()
        && s.nesting.depth() < MAX_CANVAS_DEPTH
        && w >= 105. * z
        && title >= 20. * z
    {
        let mut enter = row()
            .key(format!("nested-enter-{i}"))
            .label("进入子画布")
            .role("button")
            .items_center()
            .gap(3. * z)
            .px(7. * z)
            .h(22. * z)
            .radius(6. * z)
            .fill(Color::WHITE.alpha(0.76))
            .child(
                text("进入")
                    .font(TextStyle::new(12. * z, 550.))
                    .color(accent()),
            )
            .child(icon(&icons::RIGHT, 13. * z).color(accent()));
        if s.input.tool == crate::state::Tool::Select && !s.input.space {
            enter = enter
                .focusable(true)
                .cursor(Cursor::Pointer)
                .hover(Color::WHITE)
                .help("点击进入，也可将指针移到卡片上滚轮放大")
                .on_press(move |s: &mut State| s.enter_nested(i));
        }
        header = header.child(enter);
    } else if issue.is_some() && slot.is_some_and(|slot| slot.visible.is_some()) {
        header = header.child(
            text("上次预览")
                .font(TextStyle::new(11. * z, 500.))
                .color(muted()),
        );
    }
    el().size(w, h)
        .fill(paper())
        .clip_soft(0.)
        .child(header.absolute(0., 0.))
        .child(
            body.absolute((w - pw) * 0.5, title + (h - title - ph) * 0.5)
                .inert(),
        )
}

#[cfg(test)]
mod extract_tests {
    use super::*;
    use canvas_schema::{Canvas, Edge, Node, NodeKind};

    #[test]
    fn alt_drag_extracts_card_from_nested_canvas_move_and_copy() {
        let dir = tempfile::tempdir().unwrap();
        let child_path = dir.path().join("child.canvas");
        let child_canvas = Canvas {
            nodes: Some(vec![
                Node::new(
                    "c1",
                    0,
                    0,
                    240,
                    140,
                    NodeKind::Text {
                        text: "子画布卡片一".into(),
                    },
                ),
                Node::new(
                    "c2",
                    320,
                    0,
                    240,
                    140,
                    NodeKind::Text {
                        text: "子画布卡片二".into(),
                    },
                ),
            ]),
            edges: Some(vec![Edge::new("ce1", "c1", "c2")]),
            extra: Default::default(),
        };
        std::fs::write(&child_path, child_canvas.to_json().unwrap()).unwrap();
        let child_path = std::fs::canonicalize(&child_path).unwrap();

        let parent_path = dir.path().join("parent.canvas");
        let parent_canvas = Canvas {
            nodes: Some(vec![Node::new(
                "sub",
                100,
                100,
                560,
                360,
                NodeKind::File {
                    file: "child.canvas".into(),
                    subpath: None,
                },
            )]),
            edges: Some(vec![]),
            extra: Default::default(),
        };
        std::fs::write(&parent_path, parent_canvas.to_json().unwrap()).unwrap();
        let parent_path = std::fs::canonicalize(&parent_path).unwrap();

        let mut s = State::open(parent_path.clone());
        while s.storage.busy() {
            let _ = s.storage.try_recv();
            std::thread::sleep(Duration::from_millis(5));
        }
        s.ready = true;
        s.path = Some(parent_path);
        s.dir = dir.path().to_path_buf();
        s.scene = Scene::new(parent_canvas);
        s.links.insert("child.canvas".into(), child_path.clone());
        s.camera = Camera::new(Point::ZERO, 1.);

        // 直接载入子画布预览快照
        let mut loader = Loader {
            trail: vec![],
            asset_root: None,
            watch: Vec::new(),
            remaining: MAX_PREVIEWS,
        };
        let board = loader.load(&child_path, 1).unwrap();
        let mut slot = Slot::new(None);
        slot.visible = Some(Snapshot {
            board,
            watch: Arc::new(loader.watch),
        });
        s.nesting.cards.insert(child_path.clone(), slot);

        // 命中子画布中偏左的 c1 卡片区域
        let hit_pt = Point::new(240., 295.);
        // 1) Alt+Shift 复制拖出：父画布新增，子画布文件不变
        assert!(s.begin_nested_extract(hit_pt, hit_pt, true));
        s.update_nested_extract(Point::new(820., 300.), true);
        assert!(s.extracting.as_ref().unwrap().outside);
        s.finish_nested_extract(true);
        assert_eq!(s.scene.canvas.nodes().len(), 2);
        let disk_after_copy =
            Canvas::from_json(&std::fs::read_to_string(&child_path).unwrap()).unwrap();
        assert_eq!(disk_after_copy.nodes().len(), 2);

        // 2) Alt 移出拖出：父画布再新增，且子画布文件移除 c1 及关联边
        assert!(s.begin_nested_extract(hit_pt, hit_pt, false));
        s.update_nested_extract(Point::new(860., 460.), false);
        s.finish_nested_extract(true);
        assert_eq!(s.scene.canvas.nodes().len(), 3);
        let disk_after_move =
            Canvas::from_json(&std::fs::read_to_string(&child_path).unwrap()).unwrap();
        assert_eq!(disk_after_move.nodes().len(), 1);
        assert_eq!(disk_after_move.nodes()[0].id, "c2");
        assert!(disk_after_move.edges().is_empty());
    }
}
