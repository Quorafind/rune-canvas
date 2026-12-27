//! 桌面端多标签页（多画布 Tab）会话管理与顶部紧凑标签栏。
//! 采用 Active Slot + O(1) 零拷贝交换架构：当前激活画布直接驻留在 `State` 字段，
//! 后台标签页完整保留各自的文档、撤销栈、相机、子画布嵌套与 I/O 会话并在后台持续轮询保存事件。

use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::Arc,
};

use animation::{Camera, Point, Rect};
use canvas_schema::Canvas;
use editor::Preview;
use rune::{
    ChromeInsets, Color, Cursor, El, PointerButton, TextEdit, TextStyle, Tx, col, el, icon, row,
    text,
};
use scene::Scene;

use crate::{
    actions::{Prompt, Timeline},
    history::{HistoryEntry, HistorySource},
    icons,
    media::Media,
    state::{
        AutoSaveMark, DragLinkState, EdgeLabelEdit, Editing, Input, LayerFilter, MediaView,
        MinimapDrag, PendingWire, ShapeTextEdit, State,
    },
    storage::{Event, Storage},
};

/// 融合式窗口标题栏即标签栏高度（逻辑像素，对齐 Windows 11 / macOS 现代浏览器标题栏）。
pub const TAB_BAR_H: f32 = 38.0;

/// 单个画布标签页独有的完整会话快照。
pub struct TabSession {
    pub id: u64,
    pub title: String,
    pub path: Option<PathBuf>,
    pub dir: PathBuf,
    pub asset_root: Option<PathBuf>,
    pub nesting: crate::nested::Nesting,
    pub extracting: Option<crate::nested::ExtractDrag>,
    pub inject_target: Option<crate::nested::InjectTarget>,
    pub alt_hover: Option<crate::nested::AltHover>,
    pub drag_link: DragLinkState,
    pub drag_duplicate: bool,
    pub marquee_ink_base: BTreeSet<usize>,
    pub pending_wire: Option<PendingWire>,
    pub pending_region: Option<Rect>,
    pub embed_editor: Option<crate::embed_editor::Editor>,
    pub diagrams: crate::diagrams::Diagrams,
    pub pages: crate::pages::Pages,
    pub previewing: bool,
    pub search_open: bool,
    pub search_query: TextEdit,
    pub search_hits: Vec<canvas_kit::search::SearchHit>,
    pub search_index: usize,
    pub search_include_groups: bool,
    pub search_include_edges: bool,
    pub layers_open: bool,
    pub layers_query: TextEdit,
    pub layers_filter: LayerFilter,
    pub layers_limit: usize,
    pub history_entries: Vec<HistoryEntry>,
    pub minimap_drag: Option<MinimapDrag>,
    pub mindmap: crate::mindmap::Config,
    pub ink: ink::Ink,
    pub ink_cache: crate::drawing::InkCache,
    pub timeline: Timeline,
    pub prompt: Option<Prompt>,
    pub paste_at: Option<Point>,
    pub adopted_notes: HashMap<PathBuf, String>,
    pub backlinks: crate::cards::BacklinkPanel,
    pub exporting: bool,
    pub imports: VecDeque<(Point, Vec<PathBuf>)>,
    pub landing: Option<Point>,
    pub scene: Scene,
    pub camera: Camera,
    pub input: Input,
    pub editing: Editing,
    pub editing_edge: Option<EdgeLabelEdit>,
    pub editing_shape: Option<ShapeTextEdit>,
    pub previews: HashMap<String, Preview>,
    pub media: Media,
    pub media_view: Option<MediaView>,
    pub ready: bool,
    pub message: Option<String>,
    pub saving: bool,
    pub dirty: bool,
    pub auto_save_mark: AutoSaveMark,
    pub auto_save_paused: bool,
    pub auto_saving: bool,
    pub links: HashMap<String, PathBuf>,
    pub markdown: HashMap<PathBuf, String>,
    pub drawings: HashMap<PathBuf, Arc<crate::draw_file::Drawing>>,
    pub pending: HashMap<String, u64>,
    pub storage: Storage,
    pub opening: Option<(String, Storage)>,
    pub revision: u64,
    pub requested: u64,
    pub auto_fit: bool,
}

impl TabSession {
    pub fn empty(id: u64, asset_root: Option<PathBuf>, mindmap: crate::mindmap::Config) -> Self {
        Self::with_storage(
            id,
            "未命名".to_owned(),
            Storage::empty_with_root(asset_root.clone()),
            asset_root,
            mindmap,
        )
    }

    pub fn open_file(
        id: u64,
        path: &Path,
        asset_root: Option<PathBuf>,
        mindmap: crate::mindmap::Config,
    ) -> Self {
        let title = crate::storage::display_title(path);
        Self::with_storage(
            id,
            title,
            Storage::open_with_root(path, asset_root.clone()),
            asset_root,
            mindmap,
        )
    }

    fn with_storage(
        id: u64,
        title: String,
        storage: Storage,
        asset_root: Option<PathBuf>,
        mindmap: crate::mindmap::Config,
    ) -> Self {
        Self {
            id,
            title,
            path: None,
            dir: PathBuf::new(),
            asset_root,
            nesting: Default::default(),
            extracting: None,
            inject_target: None,
            alt_hover: None,
            drag_link: Default::default(),
            drag_duplicate: false,
            marquee_ink_base: BTreeSet::new(),
            pending_wire: None,
            pending_region: None,
            embed_editor: None,
            diagrams: Default::default(),
            pages: Default::default(),
            previewing: false,
            search_open: false,
            search_query: TextEdit::default(),
            search_hits: Vec::new(),
            search_index: 0,
            search_include_groups: true,
            search_include_edges: true,
            layers_open: false,
            layers_query: TextEdit::default(),
            layers_filter: LayerFilter::All,
            layers_limit: 250,
            history_entries: Vec::new(),
            minimap_drag: None,
            mindmap,
            ink: Default::default(),
            ink_cache: Default::default(),
            timeline: Default::default(),
            prompt: None,
            paste_at: None,
            adopted_notes: HashMap::new(),
            backlinks: Default::default(),
            exporting: false,
            imports: VecDeque::new(),
            landing: None,
            scene: Scene::new(Canvas::default()),
            camera: Camera::default(),
            input: Input::default(),
            editing: Editing::default(),
            editing_edge: None,
            editing_shape: None,
            previews: HashMap::new(),
            media: Media::default(),
            media_view: None,
            ready: false,
            message: None,
            saving: false,
            dirty: false,
            auto_save_mark: AutoSaveMark::Idle,
            auto_save_paused: false,
            auto_saving: false,
            links: HashMap::new(),
            markdown: HashMap::new(),
            drawings: HashMap::new(),
            pending: HashMap::new(),
            storage,
            opening: None,
            revision: 0,
            requested: 0,
            auto_fit: true,
        }
    }

    pub fn setup_waker(&mut self, wake: rune::Waker) {
        self.nesting.setup(wake.clone());
        self.pages.set_waker(wake.clone());
        self.diagrams.set_waker(wake.clone());
        self.media.set_waker(wake);
    }
}

pub enum TabSlot {
    Active { id: u64 },
    Inactive(Box<TabSession>),
}

impl TabSlot {
    pub fn id(&self) -> u64 {
        match self {
            Self::Active { id } => *id,
            Self::Inactive(s) => s.id,
        }
    }
}

pub struct TabManager {
    pub slots: Vec<TabSlot>,
    pub active: usize,
    next_id: u64,
    pub confirm_close_tab: Option<u64>,
    pub close_tab_after_save: Option<u64>,
}

impl Default for TabManager {
    fn default() -> Self {
        Self {
            slots: vec![TabSlot::Active { id: 1 }],
            active: 0,
            next_id: 2,
            confirm_close_tab: None,
            close_tab_after_save: None,
        }
    }
}

impl TabManager {
    pub fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn active_id(&self) -> u64 {
        self.slots
            .get(self.active)
            .map_or(1, TabSlot::id)
    }

    pub fn len(&self) -> usize {
        self.slots.len()
    }

    pub fn index_of_id(&self, id: u64) -> Option<usize> {
        self.slots.iter().position(|s| s.id() == id)
    }
}

#[derive(Clone)]
pub struct TabMeta {
    pub index: usize,
    pub id: u64,
    pub title: String,
    pub path: Option<PathBuf>,
    pub dirty: bool,
    pub active: bool,
}

fn same_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

impl State {
    pub fn tab_metas(&self) -> Vec<TabMeta> {
        self.tabs
            .slots
            .iter()
            .enumerate()
            .map(|(index, slot)| match slot {
                TabSlot::Active { id } => TabMeta {
                    index,
                    id: *id,
                    title: self.title.clone(),
                    path: self.path.clone(),
                    dirty: self.dirty || self.nesting.dirty_ancestor(),
                    active: true,
                },
                TabSlot::Inactive(s) => TabMeta {
                    index,
                    id: s.id,
                    title: s.title.clone(),
                    path: s.path.clone(),
                    dirty: s.dirty || s.nesting.dirty_ancestor(),
                    active: false,
                },
            })
            .collect()
    }

    pub fn tab_count(&self) -> usize {
        self.tabs.len()
    }

    pub fn active_tab_index(&self) -> usize {
        self.tabs.active
    }

    pub fn any_dirty_tab(&self) -> Option<usize> {
        for (i, slot) in self.tabs.slots.iter().enumerate() {
            let dirty = match slot {
                TabSlot::Active { .. } => self.dirty || self.nesting.dirty_ancestor(),
                TabSlot::Inactive(s) => s.dirty || s.nesting.dirty_ancestor(),
            };
            if dirty {
                return Some(i);
            }
        }
        None
    }

    fn is_blank_untitled(&self) -> bool {
        self.ready
            && self.path.is_none()
            && !self.dirty
            && !self.saving
            && !self.exporting
            && self.nesting.depth() == 0
            && self.scene.canvas.nodes().is_empty()
            && self.scene.canvas.edges().is_empty()
            && self.ink.strokes().is_empty()
    }

    /// 将当前激活状态与指定 `TabSession` 互换（O(1) 零拷贝）。
    fn swap_active_session(&mut self, incoming: &mut TabSession) {
        std::mem::swap(&mut self.title, &mut incoming.title);
        std::mem::swap(&mut self.path, &mut incoming.path);
        std::mem::swap(&mut self.dir, &mut incoming.dir);
        std::mem::swap(&mut self.asset_root, &mut incoming.asset_root);
        std::mem::swap(&mut self.nesting, &mut incoming.nesting);
        std::mem::swap(&mut self.extracting, &mut incoming.extracting);
        std::mem::swap(&mut self.inject_target, &mut incoming.inject_target);
        std::mem::swap(&mut self.alt_hover, &mut incoming.alt_hover);
        std::mem::swap(&mut self.drag_link, &mut incoming.drag_link);
        std::mem::swap(&mut self.drag_duplicate, &mut incoming.drag_duplicate);
        std::mem::swap(&mut self.marquee_ink_base, &mut incoming.marquee_ink_base);
        std::mem::swap(&mut self.pending_wire, &mut incoming.pending_wire);
        std::mem::swap(&mut self.pending_region, &mut incoming.pending_region);
        std::mem::swap(&mut self.embed_editor, &mut incoming.embed_editor);
        std::mem::swap(&mut self.diagrams, &mut incoming.diagrams);
        std::mem::swap(&mut self.pages, &mut incoming.pages);
        std::mem::swap(&mut self.previewing, &mut incoming.previewing);
        std::mem::swap(&mut self.search_open, &mut incoming.search_open);
        std::mem::swap(&mut self.search_query, &mut incoming.search_query);
        std::mem::swap(&mut self.search_hits, &mut incoming.search_hits);
        std::mem::swap(&mut self.search_index, &mut incoming.search_index);
        std::mem::swap(
            &mut self.search_include_groups,
            &mut incoming.search_include_groups,
        );
        std::mem::swap(
            &mut self.search_include_edges,
            &mut incoming.search_include_edges,
        );
        std::mem::swap(&mut self.layers_open, &mut incoming.layers_open);
        std::mem::swap(&mut self.layers_query, &mut incoming.layers_query);
        std::mem::swap(&mut self.layers_filter, &mut incoming.layers_filter);
        std::mem::swap(&mut self.layers_limit, &mut incoming.layers_limit);
        std::mem::swap(&mut self.history_entries, &mut incoming.history_entries);
        std::mem::swap(&mut self.minimap_drag, &mut incoming.minimap_drag);
        std::mem::swap(&mut self.mindmap, &mut incoming.mindmap);
        std::mem::swap(&mut self.ink, &mut incoming.ink);
        std::mem::swap(&mut self.ink_cache, &mut incoming.ink_cache);
        std::mem::swap(&mut self.timeline, &mut incoming.timeline);
        std::mem::swap(&mut self.prompt, &mut incoming.prompt);
        std::mem::swap(&mut self.paste_at, &mut incoming.paste_at);
        std::mem::swap(&mut self.adopted_notes, &mut incoming.adopted_notes);
        std::mem::swap(&mut self.backlinks, &mut incoming.backlinks);
        std::mem::swap(&mut self.exporting, &mut incoming.exporting);
        std::mem::swap(&mut self.imports, &mut incoming.imports);
        std::mem::swap(&mut self.landing, &mut incoming.landing);
        std::mem::swap(&mut self.scene, &mut incoming.scene);
        std::mem::swap(&mut self.camera, &mut incoming.camera);
        std::mem::swap(&mut self.input, &mut incoming.input);
        std::mem::swap(&mut self.editing, &mut incoming.editing);
        std::mem::swap(&mut self.editing_edge, &mut incoming.editing_edge);
        std::mem::swap(&mut self.editing_shape, &mut incoming.editing_shape);
        std::mem::swap(&mut self.previews, &mut incoming.previews);
        std::mem::swap(&mut self.media, &mut incoming.media);
        std::mem::swap(&mut self.media_view, &mut incoming.media_view);
        std::mem::swap(&mut self.ready, &mut incoming.ready);
        std::mem::swap(&mut self.message, &mut incoming.message);
        std::mem::swap(&mut self.saving, &mut incoming.saving);
        std::mem::swap(&mut self.dirty, &mut incoming.dirty);
        std::mem::swap(&mut self.auto_save_mark, &mut incoming.auto_save_mark);
        std::mem::swap(&mut self.auto_save_paused, &mut incoming.auto_save_paused);
        std::mem::swap(&mut self.auto_saving, &mut incoming.auto_saving);
        std::mem::swap(&mut self.links, &mut incoming.links);
        std::mem::swap(&mut self.markdown, &mut incoming.markdown);
        std::mem::swap(&mut self.drawings, &mut incoming.drawings);
        std::mem::swap(&mut self.pending, &mut incoming.pending);
        std::mem::swap(&mut self.storage, &mut incoming.storage);
        std::mem::swap(&mut self.opening, &mut incoming.opening);
        std::mem::swap(&mut self.revision, &mut incoming.revision);
        std::mem::swap(&mut self.requested, &mut incoming.requested);
        std::mem::swap(&mut self.auto_fit, &mut incoming.auto_fit);
    }

    /// 切换到指定下标的标签页。
    pub fn switch_tab(&mut self, target: usize) -> bool {
        if target >= self.tabs.slots.len() || target == self.tabs.active {
            return false;
        }
        if self.audio.active() {
            self.message = Some("请先结束录音再切换标签页".into());
            return false;
        }
        if self.dragging() {
            self.cancel_drag();
        }
        self.finish_edit();
        self.close_popovers();
        self.context_menu = None;
        self.pins.close_all();
        self.audio.stop_playback();
        self.auto_resize_deadline = None;

        let old_idx = self.tabs.active;
        let old_id = self.tabs.active_id();
        let target_id = self.tabs.slots[target].id();
        let slot = std::mem::replace(
            &mut self.tabs.slots[target],
            TabSlot::Active { id: target_id },
        );
        let TabSlot::Inactive(mut incoming) = slot else {
            return false;
        };
        self.swap_active_session(&mut incoming);
        incoming.id = old_id;
        self.tabs.slots[old_idx] = TabSlot::Inactive(incoming);
        self.tabs.active = target;

        // 将当前全局偏好同步到新激活标签页的交互引擎中。
        self.scene.snap = self.prefs.snap_settings();
        self.scene.marquee_mode = self.prefs.marquee_mode;
        self.scene.resize_mode = self.prefs.resize_mode;
        self.minimap_cache.borrow_mut().clear();
        self.media_view = None;
        self.sync_theme_grid();
        if self.ready {
            if self.auto_fit {
                self.fit();
            }
            self.parse_visible_notes();
        }
        true
    }

    pub fn cycle_tab(&mut self, delta: isize) {
        let len = self.tabs.slots.len();
        if len <= 1 {
            return;
        }
        let next = ((self.tabs.active as isize + delta).rem_euclid(len as isize)) as usize;
        self.switch_tab(next);
    }

    /// 新建一个空白画布标签页并立即激活。
    pub fn new_tab(&mut self) {
        let id = self.tabs.alloc_id();
        let mut session = TabSession::empty(id, self.prefs.asset_root.clone(), self.prefs.mindmap_config());
        if let Some(wake) = self.waker.clone() {
            session.setup_waker(wake);
        }
        let idx = self.tabs.slots.len();
        self.tabs.slots.push(TabSlot::Inactive(Box::new(session)));
        self.switch_tab(idx);
    }

    /// 在标签页中打开指定路径：若该路径已在某个标签打开则直接聚焦；若当前为空白未命名标签则就地打开；否则新建标签页打开。
    pub fn open_in_tab(&mut self, path: &Path) {
        for (i, slot) in self.tabs.slots.iter().enumerate() {
            let existing = match slot {
                TabSlot::Active { .. } => self.path.as_deref(),
                TabSlot::Inactive(s) => s.path.as_deref(),
            };
            if existing.is_some_and(|p| same_path(p, path)) {
                self.switch_tab(i);
                return;
            }
        }
        if self.is_blank_untitled() && self.can_switch() {
            self.open_next(path);
            return;
        }
        let id = self.tabs.alloc_id();
        let mut session = TabSession::open_file(
            id,
            path,
            self.prefs.asset_root.clone(),
            self.prefs.mindmap_config(),
        );
        if let Some(wake) = self.waker.clone() {
            session.setup_waker(wake);
        }
        let idx = self.tabs.slots.len();
        self.tabs.slots.push(TabSlot::Inactive(Box::new(session)));
        self.switch_tab(idx);
    }

    /// 强行丢弃并关闭指定下标的标签页（已确认保存或放弃时调用）。
    pub fn force_close_tab(&mut self, idx: usize) {
        if idx >= self.tabs.slots.len() {
            return;
        }
        let closing_id = self.tabs.slots[idx].id();
        if self.tabs.confirm_close_tab == Some(closing_id) {
            self.tabs.confirm_close_tab = None;
        }
        if self.tabs.close_tab_after_save == Some(closing_id) {
            self.tabs.close_tab_after_save = None;
        }
        if self.tabs.slots.len() == 1 {
            // 关闭最后一个标签时重置为全新的空白未命名标签页，保持窗口可用。
            self.clear_document();
            self.path = None;
            self.dir = PathBuf::new();
            self.title = "未命名".to_owned();
            self.asset_root = self.prefs.asset_root.clone();
            self.storage = Storage::empty_with_root(self.asset_root.clone());
            self.ready = false;
            self.opening = None;
            self.nesting.reset();
            return;
        }
        if idx == self.tabs.active {
            let next = if idx + 1 < self.tabs.slots.len() {
                idx + 1
            } else {
                idx - 1
            };
            self.switch_tab(next);
            // 切走后原 idx 已经成为 Inactive 槽位，直接移除并修正 active 下标。
            self.tabs.slots.remove(idx);
            if self.tabs.active > idx {
                self.tabs.active -= 1;
            }
        } else {
            self.tabs.slots.remove(idx);
            if self.tabs.active > idx {
                self.tabs.active -= 1;
            }
        }
    }

    /// 请求关闭指定标签页：支持关闭时自动保存或弹出未保存确认框。
    pub fn request_close_tab(&mut self, idx: usize, tx: &mut Tx) {
        if idx >= self.tabs.slots.len() {
            return;
        }
        let id = self.tabs.slots[idx].id();
        let (dirty, has_path, busy, nested_dirty) = match &self.tabs.slots[idx] {
            TabSlot::Active { .. } => (
                self.dirty,
                self.path.is_some(),
                self.saving
                    || self.exporting
                    || self.audio.active()
                    || !self.imports.is_empty()
                    || self.landing.is_some(),
                self.nesting.dirty_ancestor(),
            ),
            TabSlot::Inactive(s) => (
                s.dirty,
                s.path.is_some(),
                s.saving || s.exporting || !s.imports.is_empty() || s.landing.is_some(),
                s.nesting.dirty_ancestor(),
            ),
        };
        if busy {
            self.message = Some("该标签页正在保存、导入或录音，请稍后再关闭".into());
            return;
        }
        if nested_dirty {
            self.switch_tab(idx);
            self.message = Some("上层父画布尚未保存，请先逐层返回并保存".into());
            return;
        }
        if !dirty {
            self.force_close_tab(idx);
            return;
        }
        // 开启了「关闭画布时自动保存」且该画布已有磁盘路径：直接保存并关闭。
        if self.save_on_close && has_path {
            if idx != self.tabs.active && !self.switch_tab(idx) {
                return;
            }
            self.tabs.close_tab_after_save = Some(id);
            self.save(false);
            return;
        }
        if idx != self.tabs.active && !self.switch_tab(idx) {
            return;
        }
        self.tabs.confirm_close_tab = Some(id);
        let _ = tx;
    }

    pub fn save_and_close_confirmed_tab(&mut self, tx: &mut Tx) {
        let Some(id) = self.tabs.confirm_close_tab.take() else {
            return;
        };
        if let Some(idx) = self.tabs.index_of_id(id)
            && idx != self.tabs.active
        {
            self.switch_tab(idx);
        }
        self.tabs.close_tab_after_save = Some(id);
        if self.path.is_none() {
            self.save_dialog(self.new_format.extension(), false, tx);
        } else {
            self.save(false);
        }
    }

    /// 轮询后台（非激活）标签页的 I/O 事件，确保切换标签后正在保存或加载的画布安全落盘。
    pub fn poll_background_tabs(&mut self) -> bool {
        let mut changed = false;
        let mut close_ids = Vec::new();
        for slot in &mut self.tabs.slots {
            let TabSlot::Inactive(session) = slot else {
                continue;
            };
            while let Some(ev) = session.storage.try_recv() {
                changed = true;
                match ev {
                    Event::Opened(Ok(doc)) => {
                        session.path = doc.path;
                        session.dir = doc.dir;
                        session.asset_root = doc.asset_root;
                        if let Some(p) = &session.path {
                            session.title = crate::storage::display_title(p);
                        }
                        session.ink = doc.ink;
                        session.scene = Scene::new(doc.canvas);
                        session.links = doc.attachments;
                        session.markdown = doc.markdown;
                        session.drawings = doc.drawings;
                        session.message = doc.warnings.first().cloned();
                        session.ready = true;
                        session.dirty = false;
                        session.auto_fit = true;
                        if let Some(p) = &session.path {
                            session.history_entries = self.history_store.load(p);
                        }
                    }
                    Event::Opened(Err(err)) => {
                        session.message = Some(err);
                    }
                    Event::Saved(result) => {
                        let was_auto = session.auto_saving;
                        session.saving = false;
                        session.auto_saving = false;
                        match result {
                            Ok(()) => {
                                session.dirty = session.requested != session.revision;
                                session.auto_save_paused = false;
                                if let Some(path) = session.path.clone() {
                                    let (entries, _) = self.history_store.record(
                                        &path,
                                        &session.scene.canvas,
                                        session.ink.strokes(),
                                        if was_auto {
                                            HistorySource::Auto
                                        } else {
                                            HistorySource::Manual
                                        },
                                    );
                                    session.history_entries = entries;
                                }
                                if !session.dirty
                                    && self.tabs.close_tab_after_save == Some(session.id)
                                {
                                    close_ids.push(session.id);
                                }
                            }
                            Err(err) => {
                                if was_auto {
                                    session.auto_save_paused = true;
                                }
                                session.message = Some(err);
                                if self.tabs.close_tab_after_save == Some(session.id) {
                                    self.tabs.close_tab_after_save = None;
                                }
                            }
                        }
                    }
                    Event::SavedAs(result) => {
                        session.saving = false;
                        session.exporting = false;
                        match result {
                            Ok(doc) => {
                                session.path = doc.path;
                                session.dir = doc.dir;
                                if let Some(p) = &session.path {
                                    session.title = crate::storage::display_title(p);
                                }
                                session.dirty = false;
                                if self.tabs.close_tab_after_save == Some(session.id) {
                                    close_ids.push(session.id);
                                }
                            }
                            Err(err) => {
                                session.message = Some(err);
                                if self.tabs.close_tab_after_save == Some(session.id) {
                                    self.tabs.close_tab_after_save = None;
                                }
                            }
                        }
                    }
                    Event::Attached(_) => {}
                }
            }
        }
        for id in close_ids {
            if let Some(idx) = self.tabs.index_of_id(id) {
                self.force_close_tab(idx);
                changed = true;
            }
        }
        changed
    }
}

/// 渲染融合式标题栏即标签栏：
/// - 整条背景与右侧空白区域为原生 `.window_drag()`（支持拖动移动窗口、双击最大化、Aero Snap 与系统窗口菜单）。
/// - 自动根据 `ChromeInsets` 避让 macOS 红绿灯（`leading`）与 Windows 右上角最小化/最大化/关闭三按钮（`trailing`）。
/// - `+` 新建标签按钮紧随最后一个标签页右侧，同时永远保留弹性拖动空白抓手。
pub fn tab_bar(s: &State, w: f32, insets: ChromeInsets) -> El {
    let th = s.theme();
    let metas = s.tab_metas();
    let count = metas.len();
    let leading = insets.leading.max(0.);
    let trailing = insets.trailing.max(0.);
    let left_pad = if leading > 0. { 4. } else { 8. };
    let drag_reserve = 48.;
    let new_btn_w = 30.;
    let tabs_budget = (w - leading - trailing - left_pad - new_btn_w - drag_reserve - 12.).max(72.);
    let tab_w = ((tabs_budget - (count.saturating_sub(1) as f32) * 4.) / count.max(1) as f32)
        .clamp(64., 212.);

    let mut strip = row().h(TAB_BAR_H).items_center().gap(4.);
    for meta in metas {
        let idx = meta.index;
        let tip = meta
            .path
            .as_deref()
            .map(crate::storage::display_path)
            .unwrap_or_else(|| format!("{}（尚未保存）", meta.title));
        let mut item = row()
            .key(format!("tab-{}", meta.id))
            .role("tab")
            .checked(meta.active)
            .focusable(true)
            .label(meta.title.clone())
            .help(tip)
            .w(tab_w)
            .h(30.)
            .px(9.)
            .gap(6.)
            .items_center()
            .radius(9.)
            .fill(if meta.active {
                th.card()
            } else {
                Color::TRANSPARENT
            })
            .hover(if meta.active {
                th.card()
            } else {
                th.hover().alpha(0.75)
            })
            .border(
                if meta.active { 1. } else { 0. },
                if meta.active {
                    th.line()
                } else {
                    Color::TRANSPARENT
                },
            )
            .cursor(Cursor::Pointer)
            .pointer_buttons([PointerButton::Middle])
            .on_press(move |s: &mut State, tx: &mut Tx| {
                if tx.button() == PointerButton::Middle {
                    s.request_close_tab(idx, tx);
                } else if idx == s.tabs.active {
                    s.close_popovers();
                } else {
                    s.switch_tab(idx);
                }
            })
            .child(icon(&icons::CANVAS_MODE, 13.5).color(if meta.active {
                th.accent()
            } else {
                th.dim()
            }))
            .child(
                text(meta.title)
                    .font(TextStyle::new(
                        12.5,
                        if meta.active { 500. } else { 400. },
                    ))
                    .color(if meta.active { th.ink() } else { th.dim() })
                    .truncate()
                    .grow(1.),
            );
        if meta.dirty {
            item = item.child(
                el().size(6., 6.)
                    .radius(3.)
                    .fill(Color::srgb(0xbf713d)),
            );
        }
        item = item.child(
            el().key(format!("tab-close-{}", meta.id))
                .role("button")
                .label("关闭标签页")
                .help("关闭标签页  Ctrl+W")
                .size(18., 18.)
                .radius(5.)
                .center()
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State, tx: &mut Tx| s.request_close_tab(idx, tx))
                .child(icon(&icons::CLOSE, 11.).color(th.dim())),
        );
        strip = strip.child(item);
    }

    let new_btn = el()
        .key("tab-new")
        .role("button")
        .label("新建标签页")
        .help("新建画布标签页  Ctrl+T")
        .focusable(true)
        .size(26., 26.)
        .radius(7.)
        .center()
        .hover(th.hover())
        .cursor(Cursor::Pointer)
        .on_press(|s: &mut State| s.new_tab())
        .child(icon(&icons::PLUS, 14.).color(th.ink()));

    let mut bar = row()
        .key("tab-bar")
        .role("tablist")
        .label("画布标签页与标题栏")
        .window_drag()
        .absolute(0., 0.)
        .size(w, TAB_BAR_H)
        .items_center()
        .fill(th.paper().mix(th.line(), 0.28));

    if leading > 0. {
        bar = bar.child(el().key("tab-leading-space").w(leading).h_full().window_drag());
    }
    bar = bar
        .child(el().w(left_pad).h_full().window_drag())
        .child(
            el().key("tab-strip-clip")
                .max_w(tabs_budget)
                .h(TAB_BAR_H)
                .clip_soft(0.)
                .child(strip),
        )
        .child(row().pl(4.).items_center().child(new_btn))
        .child(
            el().key("tab-drag-space")
                .grow(1.)
                .min_w(drag_reserve)
                .h_full()
                .window_drag(),
        );
    if trailing > 0. {
        bar = bar.child(el().key("tab-trailing-space").w(trailing).h_full());
    }
    bar.child(
        el().absolute(0., TAB_BAR_H - 1.)
            .size(w, 1.)
            .fill(th.line()),
    )
}

/// 关闭单个未保存标签页时的确认弹窗。
pub fn confirm_close_tab_view(s: &State, w: f32, h: f32) -> Option<El> {
    let tab_id = s.tabs.confirm_close_tab?;
    let th = s.theme();
    let title = s
        .tab_metas()
        .into_iter()
        .find(|m| m.id == tab_id)
        .map(|m| m.title)
        .unwrap_or_else(|| s.title.clone());
    let option =
        |id: &'static str, caption: &'static str, primary: bool, f: fn(&mut State, &mut Tx)| {
            el().key(id)
                .role("button")
                .label(caption)
                .focusable(true)
                .h(34.)
                .px(13.)
                .center()
                .radius(8.)
                .fill(if primary { th.accent() } else { th.paper() })
                .hover(if primary {
                    th.accent_hover()
                } else {
                    th.hover()
                })
                .press_scale(0.97)
                .cursor(Cursor::Pointer)
                .on_press(f)
                .child(
                    text(caption)
                        .font(TextStyle::new(13., 450.))
                        .color(if primary { Color::WHITE } else { th.ink() }),
                )
        };
    Some(
        el().key("tab-close-backdrop")
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .fill(th.ink().alpha(0.24))
            .center()
            .child(
                col()
                    .key("tab-close-confirm")
                    .role("alertdialog")
                    .w(390.)
                    .padding(22.)
                    .gap(13.)
                    .radius(16.)
                    .fill(th.card())
                    .border(1., th.line())
                    .shadow(8., 28., th.ink().alpha(0.18))
                    .modal(true, |s: &mut State| s.tabs.confirm_close_tab = None)
                    .child(
                        text(format!("保存「{title}」后再关闭标签页？"))
                            .font(TextStyle::new(17., 600.))
                            .color(th.ink()),
                    )
                    .child(
                        text("直接关闭将丢失该画布尚未保存的更改。")
                            .font(TextStyle::new(13.5, 420.))
                            .color(th.dim()),
                    )
                    .child(
                        row()
                            .gap(10.)
                            .child(option("tab-cancel-close", "取消", false, |s, _| {
                                s.tabs.confirm_close_tab = None;
                            }))
                            .child(option("tab-discard-close", "放弃更改", false, |s, _| {
                                if let Some(id) = s.tabs.confirm_close_tab.take()
                                    && let Some(idx) = s.tabs.index_of_id(id)
                                {
                                    s.force_close_tab(idx);
                                }
                            }))
                            .child(option("tab-save-close", "保存并关闭", true, |s, tx| {
                                s.save_and_close_confirmed_tab(tx);
                            })),
                    ),
            )
            .size(w, h),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::DEMO;
    use rune::{Env, Runtime};

    #[test]
    fn titlebar_tab_bar_respects_windows_and_macos_chrome_insets_and_keeps_drag_space() {
        fn view_win(s: &State, cx: &mut rune::Cx<State>) -> El {
            let (w, _) = cx.window_size();
            let mut insets = ChromeInsets::default();
            insets.trailing = 138.0;
            insets.height = TAB_BAR_H;
            el().w_full().h_full().child(tab_bar(s, w, insets))
        }
        fn view_mac(s: &State, cx: &mut rune::Cx<State>) -> El {
            let (w, _) = cx.window_size();
            let mut insets = ChromeInsets::default();
            insets.leading = 78.0;
            insets.height = TAB_BAR_H;
            el().w_full().h_full().child(tab_bar(s, w, insets))
        }

        let mut s = State::open(DEMO.into());
        s.ready = true;
        for _ in 0..10 {
            s.new_tab();
        }
        // 模拟 Windows 融合标题栏（右侧 138pt 最小化/最大化/关闭三按钮）
        let mut rt_win = Runtime::new(s, view_win, (960., 600.), Env::new(false, 1.));
        rt_win.frame(0.);
        let new_rect = rt_win.presented("tab-new").unwrap().0;
        let drag_rect = rt_win.presented("tab-drag-space").unwrap().0;
        assert!(
            new_rect[0] + new_rect[2] <= 960. - 138. - 44.,
            "新建标签按钮不得挤占拖动空白与系统按钮: new={new_rect:?}"
        );
        assert!(
            drag_rect[2] >= 44. && drag_rect[0] + drag_rect[2] <= 960. - 138. + 0.5,
            "Windows 融合标题栏应保留足够拖动区且不侵占系统三按钮: drag={drag_rect:?}"
        );

        // 模拟 macOS 融合标题栏（左侧 78pt 红绿灯）
        let mut s_mac = State::open(DEMO.into());
        s_mac.ready = true;
        let mut rt_mac = Runtime::new(s_mac, view_mac, (960., 600.), Env::new(false, 1.));
        rt_mac.frame(0.);
        let first_tab = rt_mac.presented("tab-1").unwrap().0;
        assert!(
            first_tab[0] >= 78.,
            "macOS 融合标题栏首个标签必须避让左上角红绿灯: tab={first_tab:?}"
        );
    }
}
