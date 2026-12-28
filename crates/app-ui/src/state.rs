use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use animation::{Camera, Point, Rect, Spring};
use canvas_schema::{Canvas, Node, NodeKind};
use editor::{Preview, PreviewPool};
use media_engine::{Demand, MediaKind};
use rune::{TextEdit, Tx, Waker};
use scene::Scene;

pub use crate::actions::Action;
use crate::{
    actions::{Prompt, Timeline},
    history::{HistoryEntry, HistorySource, HistoryStore},
    media::Media,
    storage::{Document, Event, Storage},
};

pub const SIZE: (f32, f32) = (1320., 840.);
pub const DEMO: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../examples/Studio.canvas");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Tool {
    #[default]
    Select,
    Hand,
    Pen,
    Pencil,
    Highlighter,
    Eraser,
    Rectangle,
    Ellipse,
    Diamond,
    Line,
    Arrow,
}

#[derive(Default)]
pub struct Input {
    pub tool: Tool,
    pub space: bool,
    pub space_panned: bool,
    pub pan: Option<(Point, f64)>,
    pub last_click: Option<Click>,
    pub click_candidate: bool,
    pub pointer: Option<Point>,
    pub hovered: Option<usize>,
    pub hover: HashMap<usize, Spring>,
    pub sketch: Option<(Point, Point)>,
    pub region_box: Option<(Point, Point)>,
}

pub struct Click {
    /// 空白面、节点与连线分开计数，避免跨目标的两次单击组成双击。
    pub node: Option<usize>,
    pub edge: Option<usize>,
    pub screen: Point,
    pub time: f64,
}

pub struct EdgeLabelEdit {
    pub index: usize,
    pub buffer: TextEdit,
}

pub struct ShapeTextEdit {
    pub index: usize,
    pub buffer: TextEdit,
    pub initial: String,
}

#[derive(Default)]
pub struct Editing {
    before: Option<String>,
    pub index: Option<usize>,
    pub buffer: TextEdit,
    pub line: Option<usize>,
    pub emphasis: HashMap<usize, Spring>,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct MediaView {
    offset: Point,
    zoom: f64,
    size: Point,
    scale: f32,
}

#[derive(Clone, Copy, Default)]
pub(crate) enum AutoSaveMark {
    #[default]
    Idle,
    Pending,
    Since(f64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum LayerFilter {
    #[default]
    All,
    Groups,
    Hidden,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum EditEnterMode {
    #[default]
    Newline,
    MindmapFinish,
    Finish,
}

impl EditEnterMode {
    #[cfg(test)]
    pub fn next(self) -> Self {
        match self {
            Self::Newline => Self::MindmapFinish,
            Self::MindmapFinish => Self::Finish,
            Self::Finish => Self::Newline,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Newline => "Enter 换行，Ctrl/Cmd+Enter 或 Esc 结束",
            Self::MindmapFinish => "仅脑图模式 Enter 结束，Shift+Enter 换行",
            Self::Finish => "始终 Enter 结束，Shift+Enter 换行",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Newline => "换行",
            Self::MindmapFinish => "脑图结束",
            Self::Finish => "始终结束",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum WheelMode {
    #[default]
    Pan,
    Zoom,
    Auto,
}

impl WheelMode {
    pub fn label(self) -> &'static str {
        match self {
            Self::Pan => "上下滚动平移（Ctrl 缩放 · Shift 左右）",
            Self::Zoom => "滚轮直接缩放（Shift 左右 · Alt 上下）",
            Self::Auto => "自动区分（滚轮缩放 · 触控板平移）",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Pan => "滚动平移",
            Self::Zoom => "滚轮缩放",
            Self::Auto => "自动区分",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct DragAutoLink {
    pub target_idx: usize,
    pub moving_idx: usize,
    pub from_side: animation::Side,
    pub to_side: animation::Side,
    pub title: String,
    pub replace_edges: Vec<usize>,
    pub switch_side: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DragMindmapFlip {
    pub parent_idx: usize,
    pub moving_idx: usize,
    pub edge_idx: usize,
    pub from_side: animation::Side,
    pub to_side: animation::Side,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct DragLinkState {
    pub detach_edges: Vec<usize>,
    pub detach_mindmap: bool,
    pub auto_link: Option<DragAutoLink>,
    pub mindmap_flip: Option<DragMindmapFlip>,
}

#[derive(Clone, Copy, Debug)]
pub struct MinimapDrag {
    pub offset: Point,
    pub scale: f64,
    pub ox: f64,
    pub oy: f64,
}

#[derive(Clone)]
pub struct PendingWire {
    pub from_id: String,
    pub from_side: canvas_schema::Side,
    pub to_side: canvas_schema::Side,
    pub world: Point,
}

pub struct State {
    pub title: String,
    pub nesting: crate::nested::Nesting,
    pub extracting: Option<crate::nested::ExtractDrag>,
    pub inject_target: Option<crate::nested::InjectTarget>,
    pub alt_hover: Option<crate::nested::AltHover>,
    pub alt_down: bool,
    pub shift_down: bool,
    pub drag_link: DragLinkState,
    pub drag_duplicate: bool,
    pub marquee_ink_base: BTreeSet<usize>,
    pub edit_enter_mode: EditEnterMode,
    pub wheel_mode: WheelMode,
    pub pending_wire: Option<PendingWire>,
    pub pending_region: Option<Rect>,
    pub embed_editor: Option<crate::embed_editor::Editor>,
    pub diagrams: crate::diagrams::Diagrams,
    pub pages: crate::pages::Pages,
    pub previewing: bool,
    pub path: Option<PathBuf>,
    pub dir: PathBuf,
    pub asset_root: Option<PathBuf>,
    pub pinned: bool,
    pub main_window: Option<rune::WindowHandle>,
    pub pins: crate::pin::Pins,
    pub palette: crate::palette::Panel,
    pub palette_open: bool,
    pub last_shape: Tool,
    pub last_connector: Tool,
    pub last_brush: Tool,
    pub shape_pop_open: bool,
    pub connector_pop_open: bool,
    pub brush_pop_open: bool,
    pub color_brush: bool,
    pub highlight_connected: bool,
    pub search_open: bool,
    pub search_query: TextEdit,
    pub search_hits: Vec<canvas_kit::search::SearchHit>,
    pub search_index: usize,
    pub search_include_groups: bool,
    pub search_include_edges: bool,
    pub settings_open: bool,
    pub settings_tab: crate::controls::SettingsTab,
    pub open_dropdown: Option<crate::controls::DropdownId>,
    pub active_choice_group: Option<crate::controls::ChoiceGroup>,
    pub open_context_submenu: Option<&'static str>,
    pub open_doc_menu_path: Vec<&'static str>,
    pub note_subfolder_input: TextEdit,
    pub note_folder_input: TextEdit,
    pub prefs: crate::preferences::Preferences,
    pub(crate) pref_store: crate::preferences::PreferenceStore,
    pub tabs: crate::tabs::TabManager,
    pub(crate) waker: Option<Waker>,
    pub layers_open: bool,
    pub layers_query: TextEdit,
    pub layers_filter: LayerFilter,
    pub layers_limit: usize,
    pub history_open: bool,
    pub history_entries: Vec<HistoryEntry>,
    pub(crate) history_store: HistoryStore,
    pub grid_visible: bool,
    pub grid_style: crate::preferences::GridStyle,
    pub zoom_to_pointer: bool,
    pub wheel_speed: i64,
    pub minimap_visible: bool,
    pub minimap_drag: Option<MinimapDrag>,
    pub(crate) minimap_cache: std::cell::RefCell<crate::controls::MinimapCache>,
    pub default_theme: crate::themes::ThemeId,
    grid_theme_dot: u32,
    grid_cached_style: crate::preferences::GridStyle,
    pub auto_save: bool,
    pub save_mode: crate::preferences::SaveMode,
    pub save_on_close: bool,
    pub new_format: crate::preferences::NewCanvasFormat,
    pub auto_save_delay: i64,
    pub auto_resize_nodes: bool,
    pub compact_edge_labels: bool,
    pub delete_group_contents: bool,
    pub drop_arrange_mode: crate::preferences::DropArrangeMode,
    pub drop_group_mode: crate::preferences::DropGroupMode,
    pub drop_auto_link: bool,
    pub(crate) auto_resize_deadline: Option<(usize, f64)>,
    pub(crate) auto_save_mark: AutoSaveMark,
    pub(crate) auto_save_paused: bool,
    pub(crate) auto_saving: bool,
    has_time: bool,
    pub arrange_open: bool,
    pub arrange_options: arrange::Options,
    pub arranging: Option<crate::arrangement::Pending>,
    pub mindmap: crate::mindmap::Config,
    pub menu_open: bool,
    pub context_menu: Option<Point>,
    pub stroke_width: f64,
    pub stroke_opacity: f64,
    pub stroke_color: String,
    pub ink: ink::Ink,
    pub ink_cache: crate::drawing::InkCache,
    pub audio: recorder::Audio,
    pub timeline: Timeline,
    pub prompt: Option<Prompt>,
    pub clipboard: Option<scene::Clipboard>,
    pub copied_ink: Vec<ink::Stroke>,
    /// 复制时每个文件卡对应的绝对路径，跨画布粘贴时据此改写引用。
    pub(crate) copied_files: HashMap<String, PathBuf>,
    /// 最近一次写入系统剪贴板的卡片引用，用于区分画布内副本与外部粘贴。
    pub copied_reference: Option<String>,
    /// 系统剪贴板引用卡片的落点；异步读取期间保留。
    pub paste_at: Option<Point>,
    /// 通过引用卡片或共享笔记新加入的笔记：保存前把磁盘原文登记给 I/O 线程。
    pub(crate) adopted_notes: HashMap<PathBuf, String>,
    pub backlinks: crate::cards::BacklinkPanel,
    /// 复制卡片图片到系统剪贴板时复用同一个解码缓存。
    pub(crate) images: Option<Arc<rune::ImageCache>>,
    pub exporting: bool,
    pub imports: VecDeque<(Point, Vec<PathBuf>)>,
    pub landing: Option<Point>,
    pub scene: Scene,
    pub camera: Camera,
    pub viewport: Point,
    pub input: Input,
    pub editing: Editing,
    pub editing_edge: Option<EdgeLabelEdit>,
    pub editing_shape: Option<ShapeTextEdit>,
    pub previews: HashMap<String, Preview>,
    pub media: Media,
    pub(crate) media_view: Option<MediaView>,
    pub grid: rune::Pixels,
    pub grid_major: rune::Pixels,
    pub ready: bool,
    pub ui_hidden: bool,
    pub message: Option<String>,
    pub help: bool,
    pub confirm_close: bool,
    pub saving: bool,
    pub dirty: bool,
    pub links: HashMap<String, PathBuf>,
    pub(crate) markdown: HashMap<PathBuf, String>,
    pub(crate) drawings: HashMap<PathBuf, Arc<crate::draw_file::Drawing>>,
    parser: PreviewPool,
    pub(crate) pending: HashMap<String, u64>,
    pub(crate) storage: Storage,
    pub(crate) opening: Option<(String, Storage)>,
    pub(crate) last_time: f64,
    pub(crate) save_then_quit: bool,
    pub(crate) revision: u64,
    pub(crate) requested: u64,
    pub(crate) auto_fit: bool,
}

impl State {
    pub fn init() -> Self {
        let mut path = None;
        let mut asset_root = None;
        let args = rune::extra_args();
        let mut i = 0;
        while i < args.len() {
            let arg = args[i].as_str();
            if let Some(dir) = arg
                .strip_prefix("--root=")
                .or_else(|| arg.strip_prefix("--assets="))
            {
                if !dir.is_empty() {
                    asset_root = Some(PathBuf::from(dir));
                }
            } else if matches!(arg, "--root" | "--assets") {
                if let Some(next) = args.get(i + 1) {
                    asset_root = Some(PathBuf::from(next));
                    i += 1;
                }
            } else if path.is_none() {
                path = Some(PathBuf::from(arg));
            }
            i += 1;
        }
        let path = path.unwrap_or_else(|| {
            // 发布目录与程序同级带有 examples，开发态直接使用项目示例。
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(Path::to_owned))
                .filter(|dir| !dir.ends_with("debug") && !dir.ends_with("release"))
                .map_or_else(
                    || PathBuf::from(DEMO),
                    |dir| dir.join("examples/Studio.canvas"),
                )
        });
        Self::open_with_root(path, asset_root)
    }

    #[cfg(test)]
    pub fn open(path: PathBuf) -> Self {
        Self::open_with_root(path, None)
    }

    pub fn open_with_root(path: PathBuf, asset_root: Option<PathBuf>) -> Self {
        let pref_store = crate::preferences::PreferenceStore::default();
        let prefs = pref_store.load();
        let title = crate::storage::display_title(&path);
        let effective_root = asset_root.or_else(|| prefs.asset_root.clone());
        let validated_root = effective_root
            .as_deref()
            .and_then(|p| crate::storage::validate_asset_root(p).ok());
        let mut scene = Scene::new(Canvas::default());
        scene.snap = prefs.snap_settings();
        scene.marquee_mode = prefs.marquee_mode;
        scene.resize_mode = prefs.resize_mode;
        let arrange_options = arrange::Options {
            gap: prefs.arrange_gap,
            padding: prefs.arrange_padding,
            columns: prefs.arrange_columns,
            fit: prefs.arrange_fit,
            order: prefs.arrange_order,
            ..Default::default()
        };
        let mindmap = prefs.mindmap_config();
        let theme_dot = prefs.color_theme.colors().dot;
        let grid = crate::paint::grid_tile(prefs.grid_style, theme_dot);
        let grid_major = crate::paint::blueprint_major_tile(theme_dot);
        let note_subfolder_input = TextEdit::new(&prefs.new_note_subfolder);
        let note_folder_input = TextEdit::new(&prefs.new_note_folder);
        Self {
            title,
            nesting: Default::default(),
            extracting: None,
            inject_target: None,
            alt_hover: None,
            alt_down: false,
            shift_down: false,
            drag_link: DragLinkState::default(),
            drag_duplicate: false,
            marquee_ink_base: BTreeSet::new(),
            edit_enter_mode: prefs.edit_enter_mode,
            wheel_mode: prefs.wheel_mode,
            pending_wire: None,
            pending_region: None,
            embed_editor: None,
            diagrams: Default::default(),
            pages: Default::default(),
            previewing: false,
            path: None,
            dir: PathBuf::new(),
            asset_root: validated_root.clone(),
            pinned: false,
            main_window: None,
            pins: Default::default(),
            palette: Default::default(),
            palette_open: false,
            last_shape: Tool::Rectangle,
            last_connector: Tool::Arrow,
            last_brush: Tool::Pen,
            shape_pop_open: false,
            connector_pop_open: false,
            brush_pop_open: false,
            color_brush: false,
            highlight_connected: prefs.highlight_connected,
            search_open: false,
            search_query: TextEdit::default(),
            search_hits: Vec::new(),
            search_index: 0,
            search_include_groups: true,
            search_include_edges: true,
            settings_open: false,
            settings_tab: Default::default(),
            open_dropdown: None,
            active_choice_group: None,
            open_context_submenu: None,
            open_doc_menu_path: Vec::new(),
            note_subfolder_input,
            note_folder_input,
            layers_open: false,
            layers_query: TextEdit::default(),
            layers_filter: LayerFilter::All,
            layers_limit: 250,
            history_open: false,
            history_entries: Vec::new(),
            history_store: HistoryStore::default(),
            grid_visible: prefs.grid_visible,
            grid_style: prefs.grid_style,
            zoom_to_pointer: prefs.zoom_to_pointer,
            wheel_speed: prefs.wheel_speed,
            minimap_visible: prefs.minimap_visible,
            minimap_drag: None,
            minimap_cache: Default::default(),
            default_theme: prefs.color_theme,
            grid_theme_dot: theme_dot,
            grid_cached_style: prefs.grid_style,
            auto_save: prefs.save_mode != crate::preferences::SaveMode::Manual,
            save_mode: prefs.save_mode,
            save_on_close: prefs.save_on_close,
            new_format: prefs.new_format,
            auto_save_delay: prefs.save_delay,
            auto_resize_nodes: prefs.auto_resize_nodes,
            compact_edge_labels: prefs.compact_edge_labels,
            delete_group_contents: prefs.delete_group_contents,
            drop_arrange_mode: prefs.drop_arrange_mode,
            drop_group_mode: prefs.drop_group_mode,
            drop_auto_link: prefs.drop_auto_link,
            auto_resize_deadline: None,
            auto_save_mark: AutoSaveMark::Idle,
            auto_save_paused: false,
            auto_saving: false,
            has_time: false,
            arrange_open: false,
            arrange_options,
            arranging: None,
            mindmap,
            menu_open: false,
            context_menu: None,
            stroke_width: 4.,
            stroke_opacity: 1.,
            stroke_color: "#22675e".into(),
            ink: Default::default(),
            ink_cache: Default::default(),
            audio: Default::default(),
            timeline: Default::default(),
            prompt: None,
            clipboard: None,
            copied_ink: Vec::new(),
            copied_files: HashMap::new(),
            copied_reference: None,
            paste_at: None,
            adopted_notes: HashMap::new(),
            backlinks: Default::default(),
            images: None,
            exporting: false,
            imports: VecDeque::new(),
            landing: None,
            scene,
            viewport: Point::new(SIZE.0 as f64, SIZE.1 as f64),
            camera: Camera::default(),
            input: Input::default(),
            editing: Editing::default(),
            editing_edge: None,
            editing_shape: None,
            parser: PreviewPool::new(2),
            pending: HashMap::new(),
            previews: HashMap::new(),
            links: HashMap::new(),
            markdown: HashMap::new(),
            drawings: HashMap::new(),
            storage: Storage::open_with_root(path, validated_root),
            opening: None,
            media: Media::default(),
            media_view: None,
            grid,
            grid_major,
            last_time: 0.0,
            ready: false,
            ui_hidden: false,
            message: None,
            help: false,
            dirty: false,
            saving: false,
            confirm_close: false,
            save_then_quit: false,
            revision: 0,
            requested: 0,
            auto_fit: true,
            prefs,
            pref_store,
            tabs: crate::tabs::TabManager::default(),
            waker: None,
        }
    }

    pub fn setup(&mut self, wake: Waker) {
        self.waker = Some(wake.clone());
        self.images = Some(Arc::new(rune::ImageCache::new(wake.clone())));
        self.nesting.setup(wake.clone());
        self.pages.set_waker(wake.clone());
        self.diagrams.set_waker(wake.clone());
        self.audio.set_waker(wake.clone());
        self.media.set_waker(wake.clone());
        self.parser.set_waker(move || wake());
    }

    pub fn open_next(&mut self, path: &Path) {
        self.context_menu = None;
        if !self.can_switch() {
            self.message = Some("请先结束拖动并保存当前画布，再拖入新文件".into());
            return;
        }
        self.finish_edit();
        let title = crate::storage::display_title(path);
        self.opening = Some((title, Storage::open_with_root(path, self.asset_root.clone())));
    }

    pub fn set_asset_root(&mut self, root: Option<PathBuf>) {
        let checked = match root {
            Some(dir) => match crate::storage::validate_asset_root(&dir) {
                Ok(valid) => Some(valid),
                Err(err) => {
                    self.message = Some(err);
                    return;
                }
            },
            None => None,
        };
        if self.asset_root == checked {
            return;
        }
        self.asset_root = checked.clone();
        self.prefs.asset_root = checked;
        let _ = self.pref_store.save(&self.prefs);
        if let Some(path) = self.path.clone() {
            if self.can_switch() {
                self.finish_edit();
                let title = crate::storage::display_title(&path);
                self.opening = Some((title, Storage::open_with_root(path, self.asset_root.clone())));
            } else {
                self.message = Some("已设定附件查找目录，保存并重新打开画布后生效".into());
            }
        } else {
            self.message = Some(match &self.asset_root {
                Some(dir) => format!("附件查找目录：{}", crate::storage::display_path(dir)),
                None => "已恢复默认（画布所在目录）".into(),
            });
        }
    }

    // 旧文档在新文件读取、校验完成前仍可用。若用户随后开始输入，保留正在编辑的版本。
    fn switch_if_ready(&mut self) -> bool {
        let Some((_, storage)) = self.opening.as_mut() else {
            return false;
        };
        let Some(Event::Opened(result)) = storage.try_recv() else {
            return false;
        };
        let Some((title, storage)) = self.opening.take() else {
            return false;
        };
        match result {
            Err(error) => self.message = Some(error),
            Ok(_) if !self.can_switch() => {
                self.message = Some("当前画布有新操作，已取消切换".into());
            }
            Ok(doc) => {
                self.title = title;
                self.storage = storage;
                self.help = false;
                self.nesting.reset();
                self.loaded(*doc);
            }
        }
        true
    }

    /// 统一收起所有互斥弹层与工具栏气泡，避免分散重复重置多个布尔开关。
    pub fn close_popovers(&mut self) {
        self.help = false;
        self.menu_open = false;
        self.settings_open = false;
        self.open_dropdown = None;
        self.active_choice_group = None;
        self.open_context_submenu = None;
        self.open_doc_menu_path.clear();
        self.history_open = false;
        self.arrange_open = false;
        self.palette_open = false;
        self.shape_pop_open = false;
        self.connector_pop_open = false;
        self.brush_pop_open = false;
    }

    /// 设置左上角文档级联菜单在指定层级的展开子菜单（`None` 表示收起该层级以下所有子菜单）。
    pub fn set_doc_menu_at(&mut self, depth: usize, key: Option<&'static str>) {
        self.open_doc_menu_path.truncate(depth);
        if let Some(k) = key {
            self.open_doc_menu_path.push(k);
        }
    }

    /// 关闭左上角文档菜单并清空全部级联子菜单路径。
    pub fn close_doc_menu(&mut self) {
        self.menu_open = false;
        self.open_doc_menu_path.clear();
    }

    /// 将所有运行态字段回写到 `self.prefs` 并原子落盘。
    pub fn persist_preferences(&mut self) {
        let snap = self.scene.snap;
        self.prefs.new_format = self.new_format;
        self.prefs.save_mode = self.save_mode;
        self.prefs.save_delay = self.auto_save_delay.clamp(2, 120);
        self.prefs.save_on_close = self.save_on_close;
        self.prefs.asset_root = self.asset_root.clone();
        self.prefs.color_theme = self.default_theme;
        self.prefs.grid_visible = self.grid_visible;
        self.prefs.grid_style = self.grid_style;
        self.prefs.grid_snap = snap.grid_snap;
        self.prefs.grid_size = snap.grid_size.clamp(4, 160);
        self.prefs.minimap_visible = self.minimap_visible;
        self.prefs.zoom_to_pointer = self.zoom_to_pointer;
        self.prefs.wheel_mode = self.wheel_mode;
        self.prefs.wheel_speed = self.wheel_speed.clamp(40, 250);
        self.prefs.marquee_mode = self.scene.marquee_mode;
        self.prefs.resize_mode = self.scene.resize_mode;
        self.prefs.edit_enter_mode = self.edit_enter_mode;
        self.prefs.highlight_connected = self.highlight_connected;
        self.prefs.auto_resize_nodes = self.auto_resize_nodes;
        self.prefs.compact_edge_labels = self.compact_edge_labels;
        self.prefs.smart_guides = snap.smart_guides;
        self.prefs.snap_objects = snap.snap_objects;
        self.prefs.guide_tolerance = snap.guide_tolerance.clamp(2, 24);
        self.prefs.snap_ports = snap.snap_ports;
        self.prefs.arrange_order = self.arrange_options.order;
        self.prefs.arrange_gap = self.arrange_options.gap.clamp(0, 512);
        self.prefs.arrange_columns = self.arrange_options.columns.min(100);
        self.prefs.arrange_fit = self.arrange_options.fit;
        self.prefs.arrange_padding = self.arrange_options.padding.clamp(0, 512);
        self.prefs.delete_group_contents = self.delete_group_contents;
        self.prefs.drop_arrange_mode = self.drop_arrange_mode;
        self.prefs.drop_group_mode = self.drop_group_mode;
        self.prefs.drop_auto_link = self.drop_auto_link;
        self.prefs.mindmap_mode = self.mindmap.enabled;
        self.prefs.mindmap_direction = self.mindmap.direction;
        self.prefs.mindmap_auto_layout = self.mindmap.auto_layout;
        self.prefs.mindmap_inherit_color = self.mindmap.inherit_color;
        self.prefs.mindmap_horizontal_gap = self.mindmap.horizontal_gap.clamp(40, 480);
        self.prefs.mindmap_vertical_gap = self.mindmap.vertical_gap.clamp(12, 240);
        self.prefs.mindmap_node_width = self.mindmap.node_width.clamp(120, 640);
        self.prefs.mindmap_node_height = self.mindmap.node_height.clamp(48, 420);
        self.prefs = self.prefs.clone().normalized();
        let _ = self.pref_store.save(&self.prefs);
    }

    /// 整体应用一份偏好（用于恢复默认或加载持久化配置），可选同步落盘。
    pub fn apply_preferences(&mut self, prefs: crate::preferences::Preferences, persist: bool) {
        let prefs = prefs.normalized();
        self.new_format = prefs.new_format;
        self.save_mode = prefs.save_mode;
        self.auto_save = prefs.save_mode != crate::preferences::SaveMode::Manual;
        self.auto_save_delay = prefs.save_delay;
        self.save_on_close = prefs.save_on_close;
        self.default_theme = prefs.color_theme;
        self.grid_visible = prefs.grid_visible;
        self.grid_style = prefs.grid_style;
        self.minimap_visible = prefs.minimap_visible;
        self.zoom_to_pointer = prefs.zoom_to_pointer;
        self.wheel_mode = prefs.wheel_mode;
        self.wheel_speed = prefs.wheel_speed;
        self.scene.snap = prefs.snap_settings();
        self.scene.marquee_mode = prefs.marquee_mode;
        self.scene.resize_mode = prefs.resize_mode;
        self.edit_enter_mode = prefs.edit_enter_mode;
        self.highlight_connected = prefs.highlight_connected;
        self.auto_resize_nodes = prefs.auto_resize_nodes;
        self.compact_edge_labels = prefs.compact_edge_labels;
        self.arrange_options.order = prefs.arrange_order;
        self.arrange_options.gap = prefs.arrange_gap;
        self.arrange_options.columns = prefs.arrange_columns;
        self.arrange_options.fit = prefs.arrange_fit;
        self.arrange_options.padding = prefs.arrange_padding;
        self.delete_group_contents = prefs.delete_group_contents;
        self.drop_arrange_mode = prefs.drop_arrange_mode;
        self.drop_group_mode = prefs.drop_group_mode;
        self.drop_auto_link = prefs.drop_auto_link;
        self.mindmap = prefs.mindmap_config();
        self.note_subfolder_input = TextEdit::new(&prefs.new_note_subfolder);
        self.note_folder_input = TextEdit::new(&prefs.new_note_folder);
        self.prefs = prefs;
        self.cancel_auto_save();
        self.sync_theme_grid();
        if persist {
            let _ = self.pref_store.save(&self.prefs);
        }
    }

    pub fn set_save_mode(&mut self, mode: crate::preferences::SaveMode) {
        self.save_mode = mode;
        self.auto_save = mode != crate::preferences::SaveMode::Manual;
        self.cancel_auto_save();
        self.persist_preferences();
    }

    pub fn on_window_focus(&mut self, focused: bool) {
        if !focused
            && self.save_mode == crate::preferences::SaveMode::Blur
            && self.dirty
            && self.path.is_some()
            && self.ready
            && !self.saving
            && !self.exporting
            && !self.dragging()
            && !self.audio.active()
            && self.imports.is_empty()
            && self.landing.is_none()
        {
            self.save_internal(false, true);
        }
    }

    #[cfg(test)]
    pub fn set_pref_store_path(&mut self, path: PathBuf) {
        self.pref_store = crate::preferences::PreferenceStore::at(path);
    }

    pub(crate) fn clear_document(&mut self) {
        self.nesting.finish_animation();
        self.nesting.clear_previews();
        self.extracting = None;
        self.inject_target = None;
        self.alt_hover = None;
        self.pending_wire = None;
        self.context_menu = None;
        self.pages.update(Vec::new());
        self.diagrams.update(Vec::new());
        self.embed_editor = None;
        self.pins.close_all();
        self.audio.stop_playback();
        self.timeline = Timeline::default();
        // 卡片剪贴板跨画布保留；文本卡片与笔迹不依赖路径，文件卡仍按原引用粘贴。
        self.paste_at = None;
        self.backlinks.close();
        self.prompt = None;
        self.dirty = false;
        self.auto_save_mark = AutoSaveMark::Idle;
        self.auto_save_paused = false;
        self.auto_saving = false;
        self.pending.clear();
        self.previews.clear();
        self.input = Input::default();
        self.drag_link = DragLinkState::default();
        self.drag_duplicate = false;
        self.marquee_ink_base.clear();
        self.editing = Editing::default();
        self.editing_edge = None;
        self.ink_cache = Default::default();
        self.media_view = None;
        self.arranging = None;
        self.close_popovers();
        self.history_entries.clear();
        self.color_brush = false;
        self.search_open = false;
        self.search_query = TextEdit::default();
        self.search_hits.clear();
        self.search_index = 0;
        self.layers_query = TextEdit::default();
        self.layers_filter = LayerFilter::All;
        self.layers_limit = 250;
        self.minimap_cache.borrow_mut().clear();
    }

    pub(crate) fn loaded(&mut self, doc: Document) {
        self.clear_document();
        // 新文档的笔记由它自己的 I/O 会话管理；上一层未保存的笔记已随 Parent 快照暂存。
        self.adopted_notes.clear();
        self.path = doc.path;
        self.dir = doc.dir;
        self.asset_root = doc.asset_root;
        if let Some(path) = &self.path {
            self.title = crate::storage::display_title(path);
        }
        self.ink = doc.ink;
        let snap = self.scene.snap;
        let marquee_mode = self.scene.marquee_mode;
        let resize_mode = self.scene.resize_mode;
        self.scene = Scene::new(doc.canvas);
        self.scene.snap = snap;
        self.scene.marquee_mode = marquee_mode;
        self.scene.resize_mode = resize_mode;
        self.mindmap = crate::mindmap::Config::from_canvas(&self.scene.canvas, self.prefs.mindmap_config());
        self.sync_theme_grid();
        self.links = doc.attachments;
        self.markdown = doc.markdown;
        self.drawings = doc.drawings;
        self.message = doc.warnings.first().cloned();
        self.ready = true;
        self.reload_history();
        self.fit();
        self.parse_visible_notes();
    }

    pub fn resize(&mut self, size: Point) {
        if size.x > 0. && size.y > 0. && size != self.viewport {
            self.nesting.finish_animation();
            self.context_menu = None;
            self.viewport = size;
            if self.auto_fit {
                self.fit();
            }
        }
    }

    pub fn manual(&mut self) {
        self.auto_fit = false;
    }

    pub(crate) fn finish_navigation_motion(&mut self) {
        if self.nesting.animating() {
            self.nesting.finish_animation();
            self.media_view = None;
        }
    }

    pub fn fit(&mut self) {
        self.context_menu = None;
        self.auto_fit = true;
        let mut low = Point::new(f64::INFINITY, f64::INFINITY);
        let mut high = -low;
        for i in 0..self.scene.canvas.nodes().len() {
            if self.scene.hidden(i) {
                continue;
            }
            let r = self.scene.visual_bounds(i);
            low.x = low.x.min(r.x);
            low.y = low.y.min(r.y);
            high.x = high.x.max(r.x + r.width);
            high.y = high.y.max(r.y + r.height);
        }
        for (i, stroke) in self.ink.strokes().iter().enumerate() {
            if self.stroke_hidden(i) {
                continue;
            }
            let r = stroke.bounds();
            low.x = low.x.min(r.x);
            low.y = low.y.min(r.y);
            high.x = high.x.max(r.x + r.width);
            high.y = high.y.max(r.y + r.height);
        }
        if !low.is_finite() {
            self.camera = Camera::new(self.viewport * 0.5, 1.);
            self.nesting.fit_zoom = 1.;
            return;
        }
        let scale = ((self.viewport.x - 104.) / (high.x - low.x).max(1.))
            .min((self.viewport.y - 220.) / (high.y - low.y).max(1.))
            .clamp(Camera::MIN_ZOOM, 1.);
        self.camera = Camera::new((self.viewport - (high + low) * scale) * 0.5, scale);
        self.nesting.fit_zoom = scale;
    }

    pub fn screen_rect(&self, index: usize) -> Rect {
        let r = self.scene.rect(index);
        let p = self.camera.world_to_screen(Point::new(r.x, r.y));
        let z = self.camera.zoom();
        Rect::new(p.x, p.y, r.width * z, r.height * z)
    }

    pub(crate) fn world_viewport(&self) -> Rect {
        let origin = self.camera.screen_to_world(Point::ZERO);
        let span = self.viewport / self.camera.zoom();
        Rect::new(origin.x, origin.y, span.x, span.y)
    }

    pub fn visible(&self, index: usize) -> bool {
        !self.scene.hidden(index)
            && self
                .scene
                .visual_bounds(index)
                .intersects(self.world_viewport())
    }

    pub fn source(&self, index: usize) -> Option<&str> {
        match &self.scene.canvas.nodes().get(index)?.kind {
            NodeKind::Text { text } => Some(text),
            NodeKind::File { file, .. } => {
                let path = self.links.get(file)?;
                // 笔迹源只用于原样保存，不能作为 Markdown 解析或写入。
                if crate::storage::is_draw_file(path) {
                    return None;
                }
                self.markdown.get(path).map(String::as_str)
            }
            _ => None,
        }
    }

    fn attachment_name(node: &Node) -> Option<&str> {
        match &node.kind {
            NodeKind::File { file, .. }
            | NodeKind::Group {
                background: Some(file),
                ..
            } => Some(file),
            _ => None,
        }
    }

    pub fn attachment(&self, index: usize) -> Option<&Path> {
        let file = Self::attachment_name(self.scene.canvas.nodes().get(index)?)?;
        self.links.get(file).map(PathBuf::as_path)
    }

    fn visible_media(&self, scale: f32) -> impl Iterator<Item = (&Path, u32, u32)> {
        let viewport = self.world_viewport();
        let zoom = self.camera.zoom();
        let pixels = move |n: f64| (n * zoom * f64::from(scale)).ceil().max(1.) as u32;
        let nodes = self
            .scene
            .canvas
            .nodes()
            .iter()
            .enumerate()
            .filter_map(move |(i, node)| {
                let file = Self::attachment_name(node)?;
                if self.scene.hidden(i) {
                    return None;
                }
                // 旋转后的投影用于视口相交，纹理清晰度按旋转前的实际边长选择。
                let visual = self.scene.visual_bounds(i);
                if !visual.intersects(viewport) {
                    return None;
                }
                let path = self.links.get(file)?.as_path();
                MediaKind::of(path)?;
                let rect = if node.extra.contains_key("excalidraw") {
                    self.scene.rect(i)
                } else {
                    visual
                };
                Some((path, pixels(rect.width), pixels(rect.height)))
            });
        let retained = self
            .pins
            .demands()
            .chain(self.nesting.demands.iter())
            .chain(self.nesting.kept_media())
            .map(|d| (d.path.as_path(), d.width, d.height));
        nodes.chain(retained)
    }

    pub(crate) fn demands(&self, scale: f32) -> Vec<Demand> {
        self.visible_media(scale)
            .map(|(path, w, h)| Demand::new(path, w, h))
            .collect()
    }

    pub(crate) fn update_media(&mut self, scale: f32, forced: bool) -> bool {
        // 只有成员、尺寸档位或后端状态变化时才复制路径。切换画布的离场快照独立持有路径。
        if !forced && self.media.matches(self.visible_media(scale)) {
            self.media.receive()
        } else {
            self.media.update(self.demands(scale))
        }
    }

    pub(crate) fn parse(&mut self, index: usize) {
        if self
            .scene
            .canvas
            .nodes()
            .get(index)
            .is_some_and(crate::embeds::special)
        {
            return;
        }
        let Some(source) = self.source(index) else {
            return;
        };
        let id = self.scene.canvas.nodes()[index].id.clone();
        let active = self
            .editing
            .index
            .filter(|&i| i == index)
            .and(self.editing.line);
        let revision = self
            .parser
            .submit(id.clone(), Arc::<str>::from(source), active);
        self.pending.insert(id, revision);
    }

    /// 大画布按当前视口与缩放倍率按需投递 Markdown 实时预览解析，避免启动时一次性提交数万任务阻塞首屏。
    pub(crate) fn parse_visible_notes(&mut self) {
        let len = self.scene.canvas.nodes().len();
        if len == 0 {
            return;
        }
        if len <= 256 {
            for index in 0..len {
                let id = &self.scene.canvas.nodes()[index].id;
                if !self.previews.contains_key(id) && !self.pending.contains_key(id) {
                    self.parse(index);
                }
            }
            return;
        }
        if let Some(editing_idx) = self.editing.index
            && editing_idx < len
        {
            let id = &self.scene.canvas.nodes()[editing_idx].id;
            if !self.previews.contains_key(id) && !self.pending.contains_key(id) {
                self.parse(editing_idx);
            }
        }
        let z = self.camera.zoom();
        if z < 0.22 {
            return;
        }
        let mut vis = Vec::new();
        self.scene
            .query_visible_indices(self.world_viewport(), &mut vis);
        let mut submitted = 0usize;
        for index in vis {
            let r = self.scene.rect(index);
            if r.width * z < 48.0 || r.height * z < 28.0 {
                continue;
            }
            let id = &self.scene.canvas.nodes()[index].id;
            if self.previews.contains_key(id) || self.pending.contains_key(id) {
                continue;
            }
            self.parse(index);
            submitted += 1;
            if submitted >= 64 {
                break;
            }
        }
    }

    pub fn begin_edit(&mut self, index: usize, line: usize, tx: &mut Tx) {
        self.finish_edit();
        if self.nested_file(index).is_some() {
            self.enter_nested(index);
            return;
        }
        if let Some(spec) = self
            .scene
            .canvas
            .nodes()
            .get(index)
            .and_then(exchange::embed)
        {
            crate::embed_editor::open(self, Some(index), spec, tx);
            return;
        }
        if let Some(node) = self.scene.canvas.nodes().get(index)
            && crate::shapes::is_textbox_shape(node)
        {
            self.begin_edit_shape(index, tx);
            return;
        }
        let Some(source) = self.source(index) else {
            return;
        };
        let mut buffer = TextEdit::new(source);
        let caret = editor::line_range(source, line).map_or(source.len(), |r| r.end);
        buffer.set_caret(caret);
        self.editing.before =
            matches!(self.scene.canvas.nodes()[index].kind, NodeKind::Text { .. })
                .then(|| buffer.text.clone());
        self.camera.stop();
        self.scene.select(index);
        self.editing.index = Some(index);
        self.editing.line = Some(editor::line_at(&buffer.text, caret));
        self.editing.buffer = buffer;
        self.editing
            .emphasis
            .entry(index)
            .or_insert_with(|| Spring::new(0.))
            .set_target(1.);
        self.parse(index);
        tx.focus_when_shown("editor", false);
    }

    pub fn finish_edit(&mut self) {
        if let Some(edit) = self.editing_edge.take() {
            let value = edit.buffer.text.trim().to_owned();
            if edit.index < self.scene.canvas.edges().len() {
                self.scene.select_edge(edit.index);
                if self
                    .scene
                    .set_edge_label((!value.is_empty()).then_some(value))
                {
                    self.commit(true, false);
                }
            }
        }
        if let Some(edit) = self.editing_shape.take()
            && edit.index < self.scene.canvas.nodes().len()
            && edit.buffer.text != edit.initial
        {
            let next_text = edit.buffer.text.clone();
            let node_id = self.scene.canvas.nodes()[edit.index].id.clone();
            let mut next = self.scene.canvas.clone();
            if let Some(node) = next.nodes_mut().get_mut(edit.index) {
                if let NodeKind::Text { text } = &mut node.kind {
                    *text = next_text.clone();
                }
                if next_text.is_empty() {
                    node.extra.remove("excalidrawBoundText");
                } else if let Some(serde_json::Value::Object(map)) =
                    node.extra.get_mut("excalidrawBoundText")
                {
                    map.insert("text".into(), serde_json::Value::String(next_text.clone()));
                    map.insert(
                        "originalText".into(),
                        serde_json::Value::String(next_text),
                    );
                }
            }
            if self
                .scene
                .replace_canvas_with_selection(next, std::slice::from_ref(&node_id))
            {
                self.commit(true, false);
            }
        }
        if let Some(index) = self.editing.index.take() {
            if let Some(before) = self.editing.before.take()
                && self.scene.remember_text(index, before)
            {
                self.record(true, false);
            }
            if self
                .auto_resize_deadline
                .take()
                .is_some_and(|(idx, _)| idx == index)
                && self.auto_resize_nodes
            {
                self.apply_auto_resize_if_needed(index);
            }
            self.editing.line = None;
            if let Some(track) = self.editing.emphasis.get_mut(&index) {
                track.set_target(0.);
            }
            self.parse(index);
        }
    }

    pub fn sync_edit(&mut self) {
        let Some(index) = self.editing.index else {
            return;
        };
        let edit = &self.editing.buffer;
        let line = editor::line_at(&edit.text, edit.focus);
        let changed = self.source(index) != Some(edit.text.as_str());
        if !changed && self.editing.line == Some(line) {
            return;
        }
        self.editing.line = Some(line);
        if changed {
            self.write_source(index, self.editing.buffer.text.clone());
            if self.auto_resize_nodes {
                let due = if self.has_time { self.last_time + 0.22 } else { 0.0 };
                self.auto_resize_deadline = Some((index, due));
            }
        } else {
            self.parse(index);
        }
    }

    fn apply_auto_resize_if_needed(&mut self, index: usize) -> bool {
        let Some(node) = self.scene.canvas.nodes().get(index) else {
            return false;
        };
        if !matches!(node.kind, NodeKind::Text { .. })
            || node.extra.contains_key("excalidraw")
            || canvas_kit::fold::is_card_folded(node)
        {
            return false;
        }
        let id = node.id.clone();
        let notes = self.note_text_map();
        let opts = canvas_kit::resize::ResizeOptions {
            adjust_width: false,
            push_neighbors: true,
            ..Default::default()
        };
        let Some((next, changed)) = canvas_kit::resize::fit_nodes_to_content(
            &self.scene.canvas,
            std::slice::from_ref(&id),
            &notes,
            opts,
        ) else {
            return false;
        };
        if changed == 0 {
            return false;
        }
        let mut geom = Vec::new();
        for (i, (old_n, new_n)) in self
            .scene
            .canvas
            .nodes()
            .iter()
            .zip(next.nodes().iter())
            .enumerate()
        {
            if (old_n.x, old_n.y, old_n.width, old_n.height)
                != (new_n.x, new_n.y, new_n.width, new_n.height)
            {
                geom.push((i, [new_n.x, new_n.y, new_n.width, new_n.height]));
            }
        }
        if !geom.is_empty() && self.scene.apply_geometry(&geom) {
            self.commit(true, false);
            return true;
        }
        false
    }

    pub fn write_source(&mut self, index: usize, value: String) {
        let file_path = self.attachment(index).map(Path::to_owned);
        if let Some(path) = file_path {
            if crate::storage::is_draw_file(&path) {
                return;
            }
            if let Some(source) = self.markdown.get_mut(&path) {
                *source = value;
                // 同一附件的不同节点共用文稿，各自保留光标和展示状态。
                for i in 0..self.scene.canvas.nodes().len() {
                    if self.attachment(i) == Some(path.as_path()) {
                        self.parse(i);
                    }
                }
            } else {
                return;
            }
        } else if let NodeKind::Text { text } = &mut self.scene.canvas.nodes_mut()[index].kind {
            let old = std::mem::replace(text, value);
            if self.editing.index != Some(index) && self.scene.remember_text(index, old) {
                self.record(true, false);
            }
            self.parse(index);
        } else {
            return;
        }
        self.changed();
    }

    pub fn add(&mut self, group: bool, tx: &mut Tx) {
        self.add_at(group, self.center(), tx);
    }

    /// 菜单可为避让窗口边缘而移动，插入位置始终来自最初的屏幕点击点。
    pub fn menu_world(&self) -> Option<Point> {
        self.context_menu.map(|p| self.camera.screen_to_world(p))
    }

    pub(crate) fn add_node_maybe_wired(&mut self, mut node: Node, behind: bool) -> usize {
        if let Some(region) = self.pending_region.take() {
            let (min_w, min_h) = if matches!(node.kind, NodeKind::Group { .. }) {
                (120, 80)
            } else {
                (80, 48)
            };
            node.x = region.x.round() as i64;
            node.y = region.y.round() as i64;
            node.width = (region.width.round() as i64).max(min_w);
            node.height = (region.height.round() as i64).max(min_h);
        }
        if let Some(pw) = self.pending_wire.take()
            && self.scene.index_of(&pw.from_id).is_some()
        {
            let w = node.width as f64;
            let h = node.height as f64;
            let (cx, cy) = match pw.to_side {
                canvas_schema::Side::Left => (pw.world.x + w * 0.5, pw.world.y),
                canvas_schema::Side::Right => (pw.world.x - w * 0.5, pw.world.y),
                canvas_schema::Side::Top => (pw.world.x, pw.world.y + h * 0.5),
                canvas_schema::Side::Bottom => (pw.world.x, pw.world.y - h * 0.5),
            };
            node.x = (cx - w * 0.5).round() as i64;
            node.y = (cy - h * 0.5).round() as i64;
            let new_id = node.id.clone();
            let mut next = self.scene.canvas.clone();
            if behind {
                next.nodes_mut().insert(0, node);
            } else {
                next.nodes_mut().push(node);
            }
            let mut eseq = next.edges().len() + 1;
            let edge_id = loop {
                let candidate = format!("edge-{eseq}");
                eseq += 1;
                if !next.edges().iter().any(|e| e.id == candidate) {
                    break candidate;
                }
            };
            let mut edge = canvas_schema::Edge::new(edge_id, pw.from_id, new_id.clone());
            edge.from_side = Some(pw.from_side);
            edge.to_side = Some(pw.to_side);
            next.edges_mut().push(edge);
            self.scene
                .replace_canvas_with_selection(next, std::slice::from_ref(&new_id));
            return self.scene.index_of(&new_id).unwrap_or(0);
        }
        if behind {
            self.input = Input::default();
            self.editing.emphasis.clear();
            self.scene.add_group(node)
        } else {
            self.scene.add(node)
        }
    }

    pub(crate) fn add_at(&mut self, group: bool, at: Point, tx: &mut Tx) {
        if !self.ready || self.scene.dragging() {
            return;
        }
        self.input.last_click = None;
        self.finish_edit();
        self.camera.stop();
        let id = self.next_id();
        let (width, height, kind) = if group {
            (
                420,
                300,
                NodeKind::Group {
                    label: Some("新分组".into()),
                    background: None,
                    background_style: None,
                },
            )
        } else {
            (
                288,
                188,
                NodeKind::Text {
                    text: String::new(),
                },
            )
        };
        let node = Node::new(
            id,
            (at.x - width as f64 / 2.).round() as i64,
            (at.y - height as f64 / 2.).round() as i64,
            width,
            height,
            kind,
        );
        let index = self.add_node_maybe_wired(node, group);
        self.commit(true, false);
        if !group {
            self.begin_edit(index, 0, tx);
        }
    }

    /// 判断某条自由笔迹是否因自身 `hidden` 或所属群组已折叠/已隐藏而在画布上隐藏。
    pub fn stroke_hidden(&self, index: usize) -> bool {
        let Some(stroke) = self.ink.strokes().get(index) else {
            return true;
        };
        if stroke.hidden {
            return true;
        }
        let b = stroke.bounds();
        for (i, n) in self.scene.canvas.nodes().iter().enumerate() {
            if !matches!(n.kind, NodeKind::Group { .. }) {
                continue;
            }
            if !(self.scene.collapsed(i) || self.scene.explicitly_hidden(i)) {
                continue;
            }
            let gr = Rect::new(n.x as f64, n.y as f64, n.width as f64, n.height as f64);
            if gr.contains_rect(b) {
                return true;
            }
        }
        false
    }

    /// 统计画布上显式隐藏的节点与笔迹总数（用于左侧图层按钮与顶部状态）。
    pub fn hidden_layer_count(&self) -> usize {
        let hidden_nodes = self.scene.own_hidden_count();
        let hidden_strokes = self.ink.strokes().iter().filter(|s| s.hidden).count();
        hidden_nodes + hidden_strokes
    }

    /// 持久化切换群组折叠（写入/移除 `runeGroupFolded` 并进撤销栈，顺带隐藏组内全部卡片与笔迹）。
    pub fn toggle_group_fold(&mut self, index: usize) {
        let Some(node) = self.scene.canvas.nodes().get(index) else {
            return;
        };
        if !matches!(node.kind, NodeKind::Group { .. }) || self.scene.explicitly_hidden(index) {
            return;
        }
        let id = node.id.clone();
        self.finish_edit();
        let next_folded = !self.scene.group_persisted_folded(index);
        let mut next = self.scene.canvas.clone();
        if let Some(target) = next.nodes_mut().get_mut(index) {
            if next_folded {
                target
                    .extra
                    .insert(scene::GROUP_FOLDED_KEY.to_owned(), serde_json::Value::Bool(true));
            } else {
                target.extra.remove(scene::GROUP_FOLDED_KEY);
            }
        }
        let keep_ids = if next_folded { vec![id] } else { Vec::new() };
        if self.scene.replace_canvas_with_selection(next, &keep_ids) {
            self.scene.sync_persisted_group_folds(true);
            // 清理因群组折叠而隐藏的笔迹选区
            let hidden_selected: Vec<usize> = self
                .ink
                .selected_indices()
                .filter(|&i| self.stroke_hidden(i))
                .collect();
            if !hidden_selected.is_empty() {
                self.ink.clear_selection();
            }
            self.commit(true, false);
        }
    }

    /// 持久化切换节点隐藏状态（写入/移除 `runeHidden` 并支持 Ctrl+Z 撤销）。
    pub fn toggle_node_hidden(&mut self, indices: &[usize], force: Option<bool>) -> bool {
        if indices.is_empty() {
            return false;
        }
        self.finish_edit();
        let hide = force.unwrap_or_else(|| {
            indices
                .iter()
                .any(|&i| i < self.scene.canvas.nodes().len() && !self.scene.node_own_hidden(i))
        });
        let mut next = self.scene.canvas.clone();
        let mut changed = false;
        for &i in indices {
            if let Some(node) = next.nodes_mut().get_mut(i) {
                let was = node
                    .extra
                    .get(scene::NODE_HIDDEN_KEY)
                    .and_then(|v| v.as_bool())
                    == Some(true);
                if was != hide {
                    changed = true;
                    if hide {
                        node.extra.insert(
                            scene::NODE_HIDDEN_KEY.to_owned(),
                            serde_json::Value::Bool(true),
                        );
                    } else {
                        node.extra.remove(scene::NODE_HIDDEN_KEY);
                    }
                }
            }
        }
        if !changed {
            return false;
        }
        let selected_ids: Vec<String> = self
            .scene
            .selected_indices()
            .filter(|i| !(hide && indices.contains(i)))
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        if self
            .scene
            .replace_canvas_with_selection(next, &selected_ids)
        {
            if hide && self.ink.selected_indices().any(|i| self.stroke_hidden(i)) {
                self.ink.clear_selection();
            }
            self.commit(true, false);
            return true;
        }
        false
    }

    /// 持久化切换画笔隐藏状态（写入 `stroke.hidden` 并支持撤销）。
    pub fn toggle_ink_hidden(&mut self, indices: &[usize], force: Option<bool>) -> bool {
        if indices.is_empty() {
            return false;
        }
        let hide = force.unwrap_or_else(|| {
            indices
                .iter()
                .any(|&i| self.ink.strokes().get(i).is_some_and(|s| !s.hidden))
        });
        if self.ink.set_hidden(indices, hide) {
            self.commit(false, true);
            return true;
        }
        false
    }

    /// 一次性隐藏当前选中的节点与自由笔迹（合并为单步可撤销操作）。
    pub fn hide_selection(&mut self) {
        let node_ids: Vec<usize> = self.scene.selected_indices().collect();
        let ink_ids: Vec<usize> = self.ink.selected_indices().collect();
        if node_ids.is_empty() && ink_ids.is_empty() {
            return;
        }
        self.finish_edit();
        let mut scene_moved = false;
        if !node_ids.is_empty() {
            let mut next = self.scene.canvas.clone();
            let mut changed = false;
            for &i in &node_ids {
                if let Some(node) = next.nodes_mut().get_mut(i)
                    && node
                        .extra
                        .get(scene::NODE_HIDDEN_KEY)
                        .and_then(|v| v.as_bool())
                        != Some(true)
                {
                    node.extra.insert(
                        scene::NODE_HIDDEN_KEY.to_owned(),
                        serde_json::Value::Bool(true),
                    );
                    changed = true;
                }
            }
            if changed {
                scene_moved = self.scene.replace_canvas_with_selection(next, &[]);
            }
        }
        let ink_moved = if !ink_ids.is_empty() {
            self.ink.set_hidden(&ink_ids, true)
        } else {
            false
        };
        if scene_moved && self.ink.selected_indices().any(|i| self.stroke_hidden(i)) {
            self.ink.clear_selection();
        }
        if scene_moved || ink_moved {
            self.commit(scene_moved, ink_moved);
        }
    }

    /// 一键恢复显示所有隐藏的节点与笔迹（合并为可撤销操作）。
    pub fn show_all_hidden(&mut self) {
        self.finish_edit();
        let mut next = self.scene.canvas.clone();
        let mut node_changed = false;
        for node in next.nodes_mut() {
            if node.extra.remove(scene::NODE_HIDDEN_KEY).is_some() {
                node_changed = true;
            }
        }
        let scene_moved = if node_changed {
            let selected_ids: Vec<String> = self
                .scene
                .selected_indices()
                .map(|i| self.scene.canvas.nodes()[i].id.clone())
                .collect();
            self.scene.replace_canvas_with_selection(next, &selected_ids)
        } else {
            false
        };
        let ink_moved = self.ink.show_all_hidden();
        if scene_moved || ink_moved {
            self.commit(scene_moved, ink_moved);
        }
    }

    /// 图层面板单步上移/下移节点层级（delta > 0 上移到更上层，delta < 0 下移）。
    pub fn step_node_order(&mut self, index: usize, delta: isize) {
        let len = self.scene.canvas.nodes().len();
        let target = index as isize + delta;
        if index >= len || target < 0 || target as usize >= len {
            return;
        }
        self.finish_edit();
        let selected_ids: Vec<String> = self
            .scene
            .selected_indices()
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        let mut next = self.scene.canvas.clone();
        next.nodes_mut().swap(index, target as usize);
        if self
            .scene
            .replace_canvas_with_selection(next, &selected_ids)
        {
            self.commit(true, false);
        }
    }

    /// 在镜头中平滑居中定位到指定节点（若在折叠群组内自动展开外层折叠群组）。
    pub fn focus_layer_node(&mut self, index: usize) {
        let Some(node) = self.scene.canvas.nodes().get(index) else {
            return;
        };
        let target_id = node.id.clone();
        let target_rect = Rect::new(
            node.x as f64,
            node.y as f64,
            node.width as f64,
            node.height as f64,
        );
        // 若该节点被折叠群组收起，展开包含它的所有折叠群组
        let folded_ancestors: Vec<usize> = self
            .scene
            .canvas
            .nodes()
            .iter()
            .enumerate()
            .filter_map(|(gi, g)| {
                if gi == index || !matches!(g.kind, NodeKind::Group { .. }) || !self.scene.group_persisted_folded(gi) {
                    return None;
                }
                let gr = Rect::new(g.x as f64, g.y as f64, g.width as f64, g.height as f64);
                gr.contains_rect(target_rect).then_some(gi)
            })
            .collect();
        if !folded_ancestors.is_empty() {
            let mut next = self.scene.canvas.clone();
            for gi in folded_ancestors {
                if let Some(g) = next.nodes_mut().get_mut(gi) {
                    g.extra.remove(scene::GROUP_FOLDED_KEY);
                }
            }
            if self
                .scene
                .replace_canvas_with_selection(next, std::slice::from_ref(&target_id))
            {
                self.commit(true, false);
            }
        }
        if let Some(idx) = self.scene.index_of(&target_id) {
            if !self.scene.hidden(idx) {
                self.scene.select(idx);
                self.ink.clear_selection();
            }
            let r = self.scene.rect(idx);
            let z = self.camera.zoom().clamp(0.45, 1.5);
            self.manual();
            self.camera = Camera::new(self.viewport * 0.5 - r.center() * z, z);
        }
    }

    /// 在镜头中平滑居中定位到指定笔迹集合。
    pub fn focus_layer_ink(&mut self, indices: &[usize]) {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for &i in indices {
            if let Some(st) = self.ink.strokes().get(i) {
                let r = st.bounds();
                min_x = min_x.min(r.x);
                min_y = min_y.min(r.y);
                max_x = max_x.max(r.x + r.width);
                max_y = max_y.max(r.y + r.height);
            }
        }
        if !min_x.is_finite() {
            return;
        }
        let center = Point::new((min_x + max_x) * 0.5, (min_y + max_y) * 0.5);
        let z = self.camera.zoom().clamp(0.45, 1.5);
        self.manual();
        self.camera = Camera::new(self.viewport * 0.5 - center * z, z);
        if indices.iter().all(|&i| !self.stroke_hidden(i)) {
            self.scene.clear_selection();
            self.ink.clear_selection();
            for &i in indices {
                self.ink.select(i, true);
            }
        }
    }

    pub fn changed(&mut self) {
        self.media_view = None;
        self.revision += 1;
        self.dirty = true;
        self.auto_save_mark = if self.has_time {
            AutoSaveMark::Since(self.last_time)
        } else {
            AutoSaveMark::Pending
        };
        self.auto_save_paused = false;
    }

    /// 读取当前画布文档顶层扩展字段 `runeTheme` 保存的专属主题。
    pub fn board_theme(&self) -> Option<crate::themes::ThemeId> {
        self.scene
            .canvas
            .extra
            .get(crate::themes::BOARD_THEME_KEY)
            .and_then(serde_json::Value::as_str)
            .and_then(crate::themes::ThemeId::from_code)
    }

    /// 当前画布生效的主题 ID：优先采用画布专属主题，否则继承默认主题。
    pub fn active_theme_id(&self) -> crate::themes::ThemeId {
        self.board_theme().unwrap_or(self.default_theme)
    }

    /// 返回当前生效的配色主题表（用于画布渲染、调色板预设 1–6 与浮层控件）。
    pub fn theme(&self) -> &'static crate::themes::ThemeColors {
        self.active_theme_id().colors()
    }

    /// 当生效主题或背景网格纹理变化（加载文档、切主题、换网格或撤销重做）时刷新背景网格纹理。
    pub fn sync_theme_grid(&mut self) {
        let dot = self.theme().dot;
        if self.grid_theme_dot != dot || self.grid_cached_style != self.grid_style {
            self.grid = crate::paint::grid_tile(self.grid_style, dot);
            self.grid_major = crate::paint::blueprint_major_tile(dot);
            self.grid_theme_dot = dot;
            self.grid_cached_style = self.grid_style;
        }
    }

    /// 设置当前画布专属主题（写入/删除 JSON Canvas 顶层 `runeTheme` 并支持 Ctrl+Z 撤销）。
    pub fn set_board_theme(&mut self, next: Option<crate::themes::ThemeId>) {
        if self.board_theme() == next {
            self.sync_theme_grid();
            return;
        }
        let selected_ids: Vec<String> = self
            .scene
            .selected_indices()
            .map(|i| self.scene.canvas.nodes()[i].id.clone())
            .collect();
        let mut canvas = self.scene.canvas.clone();
        match next {
            Some(id) => {
                canvas.extra.insert(
                    crate::themes::BOARD_THEME_KEY.to_owned(),
                    serde_json::Value::String(id.code().to_owned()),
                );
            }
            None => {
                canvas.extra.remove(crate::themes::BOARD_THEME_KEY);
            }
        }
        if self
            .scene
            .replace_canvas_with_selection(canvas, &selected_ids)
        {
            self.commit(true, false);
        }
        self.sync_theme_grid();
    }

    #[cfg(test)]
    pub fn toggle_auto_save(&mut self) {
        let next = if self.auto_save {
            crate::preferences::SaveMode::Manual
        } else {
            crate::preferences::SaveMode::Idle
        };
        self.set_save_mode(next);
    }

    pub fn cancel_auto_save(&mut self) {
        self.auto_save_mark = AutoSaveMark::Idle;
        self.auto_save_paused = false;
    }

    #[cfg(test)]
    pub fn set_history_dir(&mut self, dir: PathBuf) {
        self.history_store = HistoryStore::new(dir, crate::history::MAX_HISTORY);
        self.reload_history();
    }

    pub fn reload_history(&mut self) {
        self.history_entries = match &self.path {
            Some(path) => self.history_store.load(path),
            None => Vec::new(),
        };
    }

    pub fn toggle_history(&mut self) {
        let next = !self.history_open;
        self.close_popovers();
        self.backlinks.close();
        self.history_open = next;
        if self.history_open && self.path.is_some() {
            self.reload_history();
        }
    }

    pub fn record_history(&mut self, source: HistorySource) -> bool {
        if !self.ready {
            return false;
        }
        self.sync_edit();
        if let Some(path) = self.path.clone() {
            let (entries, added) = self.history_store.record(
                &path,
                &self.scene.canvas,
                self.ink.strokes(),
                source,
            );
            self.history_entries = entries;
            added
        } else {
            self.history_store.push_memory(
                &mut self.history_entries,
                &self.scene.canvas,
                self.ink.strokes(),
                source,
            )
        }
    }

    pub fn restore_history(&mut self, id: &str) -> bool {
        if !self.ready || self.saving || self.exporting || self.dragging() || self.audio.active() {
            return false;
        }
        let Some(entry) = self
            .history_entries
            .iter()
            .find(|item| item.id == id)
            .cloned()
        else {
            return false;
        };
        self.finish_edit();
        self.record_history(HistorySource::Backup);
        let moved_scene = self.scene.replace_canvas(entry.canvas);
        let moved_ink = self.ink.replace_strokes(entry.strokes);
        if !(moved_scene || moved_ink) {
            self.message = Some("当前画布已与所选版本一致".into());
            return false;
        }
        self.ink_cache = Default::default();
        self.pending.clear();
        self.previews.clear();
        self.parse_visible_notes();
        self.commit(moved_scene, moved_ink);
        self.sync_theme_grid();
        self.message = Some("已回档至所选版本（可 Ctrl+Z 撤销）".into());
        true
    }

    pub fn delete_history(&mut self, id: &str) {
        if let Some(path) = self.path.clone() {
            self.history_entries = self.history_store.remove(&path, id);
        } else {
            self.history_entries.retain(|item| item.id != id);
        }
    }

    pub fn clear_history(&mut self) {
        if let Some(path) = self.path.clone() {
            self.history_store.clear(&path);
        }
        self.history_entries.clear();
        self.message = Some("已清空当前画布的历史记录".into());
    }

    pub fn save(&mut self, quit: bool) {
        self.save_internal(quit, false);
    }

    fn save_internal(&mut self, quit: bool, automatic: bool) {
        if !self.ready || self.saving || self.scene.dragging() {
            return;
        }
        if automatic && self.path.is_none() {
            return;
        }
        self.sync_edit();
        self.message = None;
        match self.storage.save_with_notes(
            self.scene.canvas.clone(),
            self.markdown.clone(),
            self.adopted_notes.clone(),
            self.links.clone(),
            self.ink.strokes().to_vec(),
        ) {
            Ok(()) => {
                self.requested = self.revision;
                self.saving = true;
                self.auto_saving = automatic;
                self.auto_save_mark = AutoSaveMark::Idle;
                self.auto_save_paused = false;
                self.save_then_quit = quit;
                self.confirm_close = false;
            }
            Err(error) => {
                if automatic {
                    self.auto_save_paused = true;
                }
                self.message = Some(error);
            }
        }
    }

    fn poll_io(&mut self, tx: &mut Tx) -> bool {
        let mut changed = self.switch_if_ready();
        while let Some(ev) = self.storage.try_recv() {
            changed = true;
            match ev {
                Event::Opened(Ok(doc)) => {
                    // 新建空白标签在后台目录就绪前若用户已开始操作，保留画布内容只吸收工作目录。
                    if !self.ready
                        && doc.path.is_none()
                        && self.path.is_none()
                        && (self.revision > 0 || !self.scene.canvas.nodes().is_empty())
                    {
                        self.dir = doc.dir;
                        self.asset_root = doc.asset_root;
                        self.ready = true;
                    } else {
                        self.loaded(*doc);
                    }
                }
                Event::Opened(Err(error)) => self.message = Some(error),
                Event::Attached(result) => {
                    let at = self.landing.take().unwrap_or_else(|| self.center());
                    match result {
                        Ok(batch) => self.insert_batch(at, batch),
                        Err(error) => self.message = Some(error),
                    }
                }
                Event::SavedAs(result) => {
                    self.saving = false;
                    self.exporting = false;
                    let active_id = self.tabs.active_id();
                    match result {
                        Ok(doc) => {
                            self.loaded(*doc);
                            self.record_history(HistorySource::Manual);
                            if self.tabs.close_tab_after_save == Some(active_id) {
                                self.tabs.close_tab_after_save = None;
                                let idx = self.tabs.active;
                                self.force_close_tab(idx);
                            } else if self.save_then_quit {
                                tx.quit();
                            }
                        }
                        Err(error) => {
                            if self.tabs.close_tab_after_save == Some(active_id) {
                                self.tabs.close_tab_after_save = None;
                            }
                            self.message = Some(error);
                        }
                    }
                    self.save_then_quit = false;
                }
                Event::Saved(result) => {
                    let was_auto = self.auto_saving;
                    let active_id = self.tabs.active_id();
                    self.saving = false;
                    self.auto_saving = false;
                    match result {
                        Ok(()) => {
                            // 保存期间仍可编辑。只有文件快照与当前版本一致才能清除未保存状态。
                            self.dirty = self.requested != self.revision;
                            self.auto_save_paused = false;
                            self.record_history(if was_auto {
                                HistorySource::Auto
                            } else {
                                HistorySource::Manual
                            });
                            if self.dirty && matches!(self.auto_save_mark, AutoSaveMark::Idle) {
                                self.auto_save_mark = if self.has_time {
                                    AutoSaveMark::Since(self.last_time)
                                } else {
                                    AutoSaveMark::Pending
                                };
                            }
                            if !self.dirty && self.tabs.close_tab_after_save == Some(active_id) {
                                self.tabs.close_tab_after_save = None;
                                let idx = self.tabs.active;
                                self.force_close_tab(idx);
                            } else if self.save_then_quit && !self.dirty {
                                if let Some(next_dirty) = self.any_dirty_tab() {
                                    self.switch_tab(next_dirty);
                                    if self.save_on_close && self.path.is_some() {
                                        self.save(true);
                                    } else {
                                        self.confirm_close = true;
                                    }
                                } else {
                                    tx.quit();
                                }
                            }
                        }
                        Err(error) => {
                            if was_auto {
                                self.auto_save_paused = true;
                            }
                            if self.tabs.close_tab_after_save == Some(active_id) {
                                self.tabs.close_tab_after_save = None;
                            }
                            self.message = Some(error);
                        }
                    }
                    self.save_then_quit = false;
                }
            }
        }
        while let Some(preview) = self.parser.try_recv() {
            if self.pending.get(&preview.id) == Some(&preview.revision) {
                self.pending.remove(&preview.id);
                self.previews.insert(preview.id.clone(), preview);
                changed = true;
            }
        }
        changed
    }

    pub fn poll(&mut self, now: f64, tx: &mut Tx) -> bool {
        let mut update = self.poll_io(tx);
        update |= self.poll_background_tabs();
        update |= self.poll_entry(now, tx);
        update |= self.poll_backlinks();
        update |= self.nesting.expire_portal(now);
        if let Some((idx, deadline)) = self.auto_resize_deadline {
            if !self.auto_resize_nodes || self.editing.index != Some(idx) {
                self.auto_resize_deadline = None;
            } else if now >= deadline {
                self.auto_resize_deadline = None;
                if self.apply_auto_resize_if_needed(idx) {
                    update = true;
                }
            } else {
                tx.wake_after(Duration::from_secs_f64((deadline - now).clamp(0.05, 0.25)));
            }
        }
        if self.auto_save
            && self.save_mode == crate::preferences::SaveMode::Idle
            && self.dirty
            && self.path.is_some()
            && !self.auto_save_paused
            && self.ready
            && !self.saving
            && !self.exporting
            && !self.dragging()
            && !self.audio.active()
            && self.imports.is_empty()
            && self.landing.is_none()
            && self.editing_edge.is_none()
            && self.editing_shape.is_none()
        {
            let delay = self.auto_save_delay.clamp(2, 120) as f64;
            match self.auto_save_mark {
                AutoSaveMark::Idle => {}
                AutoSaveMark::Pending => {
                    self.auto_save_mark = AutoSaveMark::Since(now);
                    tx.wake_after(Duration::from_secs_f64(delay.min(1.0)));
                }
                AutoSaveMark::Since(edited_at) => {
                    let elapsed = (now - edited_at).max(0.);
                    if elapsed >= delay {
                        self.auto_save_mark = AutoSaveMark::Idle;
                        self.save_internal(false, true);
                        update = true;
                    } else {
                        tx.wake_after(Duration::from_secs_f64((delay - elapsed).clamp(0.05, 1.0)));
                    }
                }
            }
        }
        if self.arranging.is_some() {
            update |= self.poll_arrangement();
            if self.arranging.is_some() {
                tx.wake_after(Duration::from_millis(12));
            }
        }
        if let Some(result) = self.audio.poll() {
            match result {
                Ok(clip) => self.imports.push_back((self.center(), vec![clip.path])),
                Err(err) => self.message = Some(err),
            }
            update = true;
        }
        if !self.storage.busy()
            && self.ready
            && let Some((at, files)) = self.imports.pop_front()
        {
            match self.storage.attach(files) {
                Ok(()) => self.landing = Some(at),
                Err(err) => self.message = Some(err),
            }
            update = true;
        }
        if self.audio.busy() {
            tx.wake_after(Duration::from_millis(33));
            update = true;
        }
        let changing = self.scene.is_animating() || self.scene.dragging();
        // Rune 在输入后可能用相同的帧时间再次 poll，不重复积分。
        let dt = (now - self.last_time).clamp(0., 0.1);
        self.last_time = now;
        self.has_time = true;
        let moving = self.camera.is_animating()
            || self.scene.is_animating()
            || self
                .input
                .hover
                .values()
                .chain(self.editing.emphasis.values())
                .any(Spring::is_animating);
        if dt > 0. && moving {
            self.camera.tick(dt);
            self.scene.tick(dt);
            if let Some(p) = self.input.pointer {
                self.hover(p);
            }
            for tracks in [&mut self.input.hover, &mut self.editing.emphasis] {
                tracks.retain(|_, track| track.tick(dt) || track.value() > 0.);
            }
            update = true;
        }
        if moving {
            tx.wake_after(Duration::ZERO);
        }
        let view = MediaView {
            offset: self.camera.offset(),
            zoom: self.camera.zoom(),
            size: self.viewport,
            scale: tx.scale(),
        };
        let mut replan = self.pins.take_dirty() || changing || self.media_view != Some(view);
        if self.poll_children(replan, view.scale, tx) {
            replan = true;
            update = true;
        }
        if replan
            || self.previewing
            || self.embed_editor.is_some()
            || self.pages.busy()
            || self.diagrams.busy()
        {
            update |= self.update_embeds(view.scale);
        }
        let forced = self.media.needs_plan();
        if replan || forced {
            self.parse_visible_notes();
            self.media_view = (!changing).then_some(view);
            self.media.set_zoom(view.zoom);
            update |= self.update_media(view.scale, forced);
        } else {
            update |= self.media.receive();
        }
        if self.nesting.animating() {
            let warming = !self.pending.is_empty()
                || self.pages.busy()
                || self.diagrams.busy()
                || self.media.busy();
            self.nesting.advance(now, warming);
            if !self.nesting.animating() {
                self.media_view = None;
            }
            tx.wake_after(Duration::ZERO);
            update = true;
        }
        if self.opening.is_some()
            || self.pages.busy()
            || self.diagrams.busy()
            || self.storage.busy()
            || self.media.busy()
            || self.parser.is_busy()
        {
            tx.wake_after(Duration::from_millis(24));
        }
        update
    }
}
