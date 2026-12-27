//! 桌面端偏好模型与本地持久化，字段语义与 `web/preferences.js` 及 `obsidian/settings.js` 保持一致。

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use arrange::Order;
use serde_json::{Value, json};
use tempfile::NamedTempFile;

use crate::{
    mindmap::Direction,
    state::{EditEnterMode, WheelMode},
    themes::ThemeId,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum NewCanvasFormat {
    #[default]
    Canvas,
    ExcalidrawMd,
    Excalidraw,
}

impl NewCanvasFormat {
    pub const ALL: [Self; 3] = [Self::Canvas, Self::ExcalidrawMd, Self::Excalidraw];

    pub const fn code(self) -> &'static str {
        match self {
            Self::Canvas => "canvas",
            Self::ExcalidrawMd => "excalidraw.md",
            Self::Excalidraw => "excalidraw",
        }
    }

    pub const fn extension(self) -> &'static str {
        self.code()
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Canvas => "JSON Canvas (.canvas)",
            Self::ExcalidrawMd => "Excalidraw Markdown (.excalidraw.md)",
            Self::Excalidraw => "Excalidraw JSON (.excalidraw)",
        }
    }

    pub fn from_code(raw: &str) -> Option<Self> {
        match raw {
            "canvas" => Some(Self::Canvas),
            "excalidraw.md" => Some(Self::ExcalidrawMd),
            "excalidraw" => Some(Self::Excalidraw),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum SaveMode {
    Manual,
    #[default]
    Idle,
    Blur,
}

impl SaveMode {
    pub const ALL: [Self; 3] = [Self::Idle, Self::Blur, Self::Manual];

    pub const fn code(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Idle => "idle",
            Self::Blur => "blur",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Manual => "手动保存",
            Self::Idle => "停止编辑后自动保存",
            Self::Blur => "离开窗口时自动保存",
        }
    }

    pub fn from_code(raw: &str) -> Option<Self> {
        match raw {
            "manual" => Some(Self::Manual),
            "idle" => Some(Self::Idle),
            "blur" => Some(Self::Blur),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum NewNoteLocation {
    #[default]
    CanvasFolder,
    CanvasSubfolder,
    CustomFolder,
}

impl NewNoteLocation {
    pub const ALL: [Self; 3] = [
        Self::CanvasFolder,
        Self::CanvasSubfolder,
        Self::CustomFolder,
    ];

    pub const fn code(self) -> &'static str {
        match self {
            Self::CanvasFolder => "canvas-folder",
            Self::CanvasSubfolder => "canvas-subfolder",
            Self::CustomFolder => "custom-folder",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::CanvasFolder => "当前画布所在文件夹",
            Self::CanvasSubfolder => "当前画布下的子文件夹",
            Self::CustomFolder => "指定固定文件夹",
        }
    }

    pub fn from_code(raw: &str) -> Option<Self> {
        match raw {
            "canvas-folder" | "obsidian-default" => Some(Self::CanvasFolder),
            "canvas-subfolder" => Some(Self::CanvasSubfolder),
            "custom-folder" => Some(Self::CustomFolder),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum GridStyle {
    #[default]
    Dots,
    Lines,
    Blueprint,
    Cross,
    Ruled,
}

impl GridStyle {
    pub const ALL: [Self; 5] = [
        Self::Dots,
        Self::Lines,
        Self::Blueprint,
        Self::Cross,
        Self::Ruled,
    ];

    pub const fn code(self) -> &'static str {
        match self {
            Self::Dots => "dots",
            Self::Lines => "lines",
            Self::Blueprint => "blueprint",
            Self::Cross => "cross",
            Self::Ruled => "ruled",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Dots => "柔和点阵",
            Self::Lines => "方格细线",
            Self::Blueprint => "双级工程方格",
            Self::Cross => "十字准星",
            Self::Ruled => "横线信纸",
        }
    }

    pub fn from_code(raw: &str) -> Option<Self> {
        match raw {
            "dots" => Some(Self::Dots),
            "lines" => Some(Self::Lines),
            "blueprint" => Some(Self::Blueprint),
            "cross" => Some(Self::Cross),
            "ruled" => Some(Self::Ruled),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum DropArrangeMode {
    None,
    #[default]
    Grid,
    Masonry,
    FlowRight,
    FlowDown,
    Row,
    Column,
}

impl DropArrangeMode {
    pub const ALL: [Self; 7] = [
        Self::None,
        Self::Grid,
        Self::Masonry,
        Self::FlowRight,
        Self::FlowDown,
        Self::Row,
        Self::Column,
    ];

    pub const fn code(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Grid => "grid",
            Self::Masonry => "masonry",
            Self::FlowRight => "flow-right",
            Self::FlowDown => "flow-down",
            Self::Row => "row",
            Self::Column => "column",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::None => "默认流式摆放",
            Self::Grid => "网格排列",
            Self::Masonry => "瀑布流",
            Self::FlowRight => "向右流程",
            Self::FlowDown => "向下流程",
            Self::Row => "横向单排",
            Self::Column => "纵向单列",
        }
    }

    pub fn from_code(raw: &str) -> Option<Self> {
        match raw {
            "none" => Some(Self::None),
            "grid" => Some(Self::Grid),
            "masonry" => Some(Self::Masonry),
            "flow-right" => Some(Self::FlowRight),
            "flow-down" => Some(Self::FlowDown),
            "row" => Some(Self::Row),
            "column" => Some(Self::Column),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum DropGroupMode {
    None,
    #[default]
    Folder,
    Always,
}

impl DropGroupMode {
    pub const ALL: [Self; 3] = [Self::None, Self::Folder, Self::Always];

    pub const fn code(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Folder => "folder",
            Self::Always => "always",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::None => "不自动分组",
            Self::Folder => "仅拖入文件夹时自动分组",
            Self::Always => "批量拖入时始终自动分组",
        }
    }

    pub fn from_code(raw: &str) -> Option<Self> {
        match raw {
            "none" => Some(Self::None),
            "folder" => Some(Self::Folder),
            "always" => Some(Self::Always),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Preferences {
    // 常规与保存
    pub new_format: NewCanvasFormat,
    pub save_mode: SaveMode,
    pub save_delay: i64,
    pub save_on_close: bool,
    pub new_note_location: NewNoteLocation,
    pub new_note_subfolder: String,
    pub new_note_folder: String,
    pub asset_root: Option<PathBuf>,

    // 外观与网格
    pub color_theme: ThemeId,
    pub grid_visible: bool,
    pub grid_style: GridStyle,
    pub grid_snap: bool,
    pub grid_size: i64,
    pub minimap_visible: bool,

    // 视图与交互
    pub zoom_to_pointer: bool,
    pub wheel_mode: WheelMode,
    pub wheel_speed: i64,
    pub marquee_mode: scene::MarqueeMode,
    pub resize_mode: scene::ResizeMode,
    pub edit_enter_mode: EditEnterMode,
    pub highlight_connected: bool,
    pub auto_resize_nodes: bool,
    pub compact_edge_labels: bool,

    // 对齐与布局
    pub smart_guides: bool,
    pub snap_objects: bool,
    pub guide_tolerance: i64,
    pub snap_ports: bool,
    pub arrange_order: Order,
    pub arrange_gap: i64,
    pub arrange_columns: usize,
    pub arrange_fit: bool,
    pub arrange_padding: i64,
    pub delete_group_contents: bool,
    pub drop_arrange_mode: DropArrangeMode,
    pub drop_group_mode: DropGroupMode,
    pub drop_auto_link: bool,

    // 脑图模式
    pub mindmap_mode: bool,
    pub mindmap_direction: Direction,
    pub mindmap_auto_layout: bool,
    pub mindmap_inherit_color: bool,
    pub mindmap_horizontal_gap: i64,
    pub mindmap_vertical_gap: i64,
    pub mindmap_node_width: i64,
    pub mindmap_node_height: i64,
}

impl Default for Preferences {
    fn default() -> Self {
        let mm = crate::mindmap::Config::default();
        let snap = scene::SnapSettings::default();
        let arr = arrange::Options::default();
        Self {
            new_format: NewCanvasFormat::Canvas,
            save_mode: SaveMode::Idle,
            save_delay: 2,
            save_on_close: true,
            new_note_location: NewNoteLocation::CanvasFolder,
            new_note_subfolder: "cards".to_owned(),
            new_note_folder: String::new(),
            asset_root: None,

            color_theme: ThemeId::Default,
            grid_visible: true,
            grid_style: GridStyle::Dots,
            grid_snap: snap.grid_snap,
            grid_size: snap.grid_size,
            minimap_visible: true,

            zoom_to_pointer: true,
            wheel_mode: WheelMode::Pan,
            wheel_speed: 100,
            marquee_mode: scene::MarqueeMode::Contain,
            resize_mode: scene::ResizeMode::All,
            edit_enter_mode: EditEnterMode::Newline,
            highlight_connected: true,
            auto_resize_nodes: false,
            compact_edge_labels: false,

            smart_guides: snap.smart_guides,
            snap_objects: snap.snap_objects,
            guide_tolerance: snap.guide_tolerance,
            snap_ports: snap.snap_ports,
            arrange_order: arr.order,
            arrange_gap: arr.gap,
            arrange_columns: arr.columns,
            arrange_fit: arr.fit,
            arrange_padding: arr.padding,
            delete_group_contents: true,
            drop_arrange_mode: DropArrangeMode::Grid,
            drop_group_mode: DropGroupMode::Folder,
            drop_auto_link: true,

            mindmap_mode: mm.enabled,
            mindmap_direction: mm.direction,
            mindmap_auto_layout: mm.auto_layout,
            mindmap_inherit_color: mm.inherit_color,
            mindmap_horizontal_gap: mm.horizontal_gap,
            mindmap_vertical_gap: mm.vertical_gap,
            mindmap_node_width: mm.node_width,
            mindmap_node_height: mm.node_height,
        }
    }
}

pub fn normalize_folder_pref(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .replace('\\', "/")
        .chars()
        .filter(|ch| (*ch as u32) >= 32)
        .collect();
    let trimmed = clean.trim().trim_matches('/');
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn order_code(order: Order) -> &'static str {
    match order {
        Order::Visual => "visual",
        Order::Layer => "layer",
        Order::Reverse => "reverse",
    }
}

fn order_from_code(raw: &str) -> Option<Order> {
    match raw {
        "visual" => Some(Order::Visual),
        "layer" => Some(Order::Layer),
        "reverse" => Some(Order::Reverse),
        _ => None,
    }
}

fn wheel_code(mode: WheelMode) -> &'static str {
    match mode {
        WheelMode::Pan => "pan",
        WheelMode::Zoom => "zoom",
        WheelMode::Auto => "auto",
    }
}

fn wheel_from_code(raw: &str) -> Option<WheelMode> {
    match raw {
        "pan" => Some(WheelMode::Pan),
        "zoom" => Some(WheelMode::Zoom),
        "auto" => Some(WheelMode::Auto),
        _ => None,
    }
}

fn marquee_code(mode: scene::MarqueeMode) -> &'static str {
    match mode {
        scene::MarqueeMode::Contain => "contain",
        scene::MarqueeMode::Intersect => "intersect",
        scene::MarqueeMode::Direction => "direction",
    }
}

fn marquee_from_code(raw: &str) -> Option<scene::MarqueeMode> {
    match raw {
        "contain" => Some(scene::MarqueeMode::Contain),
        "intersect" => Some(scene::MarqueeMode::Intersect),
        "direction" => Some(scene::MarqueeMode::Direction),
        _ => None,
    }
}

fn enter_code(mode: EditEnterMode) -> &'static str {
    match mode {
        EditEnterMode::Newline => "newline",
        EditEnterMode::MindmapFinish => "mindmap-finish",
        EditEnterMode::Finish => "finish",
    }
}

fn enter_from_code(raw: &str) -> Option<EditEnterMode> {
    match raw {
        "newline" => Some(EditEnterMode::Newline),
        "mindmap-finish" => Some(EditEnterMode::MindmapFinish),
        "finish" => Some(EditEnterMode::Finish),
        _ => None,
    }
}

impl Preferences {
    pub fn normalized(mut self) -> Self {
        self.save_delay = self.save_delay.clamp(2, 120);
        self.grid_size = self.grid_size.clamp(4, 160);
        self.wheel_speed = self.wheel_speed.clamp(40, 250);
        self.guide_tolerance = self.guide_tolerance.clamp(2, 24);
        self.arrange_gap = self.arrange_gap.clamp(0, 512);
        self.arrange_columns = self.arrange_columns.min(100);
        self.arrange_padding = self.arrange_padding.clamp(0, 512);
        self.mindmap_horizontal_gap = self.mindmap_horizontal_gap.clamp(40, 480);
        self.mindmap_vertical_gap = self.mindmap_vertical_gap.clamp(12, 240);
        self.mindmap_node_width = self.mindmap_node_width.clamp(120, 640);
        self.mindmap_node_height = self.mindmap_node_height.clamp(48, 420);
        self.new_note_subfolder = normalize_folder_pref(&self.new_note_subfolder, "cards");
        self.new_note_folder = normalize_folder_pref(&self.new_note_folder, "");
        self
    }

    pub fn snap_settings(&self) -> scene::SnapSettings {
        scene::SnapSettings {
            grid_snap: self.grid_snap,
            grid_size: self.grid_size.clamp(4, 160),
            smart_guides: self.smart_guides,
            snap_objects: self.snap_objects,
            guide_tolerance: self.guide_tolerance.clamp(2, 24),
            snap_ports: self.snap_ports,
        }
    }

    pub fn mindmap_config(&self) -> crate::mindmap::Config {
        crate::mindmap::Config {
            enabled: self.mindmap_mode,
            direction: self.mindmap_direction,
            auto_layout: self.mindmap_auto_layout,
            horizontal_gap: self.mindmap_horizontal_gap,
            vertical_gap: self.mindmap_vertical_gap,
            inherit_color: self.mindmap_inherit_color,
            node_width: self.mindmap_node_width,
            node_height: self.mindmap_node_height,
        }
        .clamp()
    }

    pub fn to_json(&self) -> Value {
        let mut map = serde_json::Map::new();
        map.insert("version".into(), json!(1));
        map.insert("newFormat".into(), json!(self.new_format.code()));
        map.insert("saveMode".into(), json!(self.save_mode.code()));
        map.insert("saveDelay".into(), json!(self.save_delay));
        map.insert("saveOnClose".into(), json!(self.save_on_close));
        map.insert("newNoteLocation".into(), json!(self.new_note_location.code()));
        map.insert("newNoteSubfolder".into(), json!(self.new_note_subfolder));
        map.insert("newNoteFolder".into(), json!(self.new_note_folder));
        map.insert(
            "assetRoot".into(),
            json!(self
                .asset_root
                .as_deref()
                .map(crate::storage::display_path)),
        );
        map.insert("colorTheme".into(), json!(self.color_theme.code()));
        map.insert("gridVisible".into(), json!(self.grid_visible));
        map.insert("gridStyle".into(), json!(self.grid_style.code()));
        map.insert("gridSnap".into(), json!(self.grid_snap));
        map.insert("gridSize".into(), json!(self.grid_size));
        map.insert("minimapVisible".into(), json!(self.minimap_visible));
        map.insert("zoomToPointer".into(), json!(self.zoom_to_pointer));
        map.insert("wheelMode".into(), json!(wheel_code(self.wheel_mode)));
        map.insert("wheelSpeed".into(), json!(self.wheel_speed));
        map.insert("marqueeMode".into(), json!(marquee_code(self.marquee_mode)));
        map.insert("resizeMode".into(), json!(self.resize_mode.code()));
        map.insert("editEnterMode".into(), json!(enter_code(self.edit_enter_mode)));
        map.insert("highlightConnected".into(), json!(self.highlight_connected));
        map.insert("autoResizeNodes".into(), json!(self.auto_resize_nodes));
        map.insert("compactEdgeLabels".into(), json!(self.compact_edge_labels));
        map.insert("smartGuides".into(), json!(self.smart_guides));
        map.insert("snapObjects".into(), json!(self.snap_objects));
        map.insert("guideTolerance".into(), json!(self.guide_tolerance));
        map.insert("snapPorts".into(), json!(self.snap_ports));
        map.insert("order".into(), json!(order_code(self.arrange_order)));
        map.insert("gap".into(), json!(self.arrange_gap));
        map.insert("columns".into(), json!(self.arrange_columns));
        map.insert("fit".into(), json!(self.arrange_fit));
        map.insert("padding".into(), json!(self.arrange_padding));
        map.insert("deleteGroupContents".into(), json!(self.delete_group_contents));
        map.insert("dropArrangeMode".into(), json!(self.drop_arrange_mode.code()));
        map.insert("dropGroupMode".into(), json!(self.drop_group_mode.code()));
        map.insert("dropAutoLink".into(), json!(self.drop_auto_link));
        map.insert("mindmapMode".into(), json!(self.mindmap_mode));
        map.insert(
            "mindmapDirection".into(),
            json!(self.mindmap_direction.code()),
        );
        map.insert("mindmapAutoLayout".into(), json!(self.mindmap_auto_layout));
        map.insert(
            "mindmapInheritColor".into(),
            json!(self.mindmap_inherit_color),
        );
        map.insert(
            "mindmapHorizontalGap".into(),
            json!(self.mindmap_horizontal_gap),
        );
        map.insert("mindmapVerticalGap".into(), json!(self.mindmap_vertical_gap));
        map.insert("mindmapNodeWidth".into(), json!(self.mindmap_node_width));
        map.insert("mindmapNodeHeight".into(), json!(self.mindmap_node_height));
        Value::Object(map)
    }

    pub fn from_json(value: &Value) -> Self {
        let mut p = Self::default();
        let Some(obj) = value.as_object() else {
            return p;
        };
        let get_bool = |k: &str| obj.get(k).and_then(Value::as_bool);
        let get_i64 = |k: &str| obj.get(k).and_then(Value::as_i64);
        let get_str = |k: &str| obj.get(k).and_then(Value::as_str);

        if let Some(v) = get_str("newFormat").and_then(NewCanvasFormat::from_code) {
            p.new_format = v;
        }
        if let Some(v) = get_str("saveMode").and_then(SaveMode::from_code) {
            p.save_mode = v;
        }
        if let Some(v) = get_i64("saveDelay") {
            p.save_delay = v;
        }
        if let Some(v) = get_bool("saveOnClose") {
            p.save_on_close = v;
        }
        if let Some(v) = get_str("newNoteLocation").and_then(NewNoteLocation::from_code) {
            p.new_note_location = v;
        }
        if let Some(v) = get_str("newNoteSubfolder") {
            p.new_note_subfolder = v.to_owned();
        }
        if let Some(v) = get_str("newNoteFolder") {
            p.new_note_folder = v.to_owned();
        }
        if let Some(v) = get_str("assetRoot").filter(|s| !s.trim().is_empty()) {
            p.asset_root = Some(PathBuf::from(v));
        }

        if let Some(v) = get_str("colorTheme").and_then(ThemeId::from_code) {
            p.color_theme = v;
        }
        if let Some(v) = get_bool("gridVisible") {
            p.grid_visible = v;
        }
        if let Some(v) = get_str("gridStyle").and_then(GridStyle::from_code) {
            p.grid_style = v;
        }
        if let Some(v) = get_bool("gridSnap") {
            p.grid_snap = v;
        }
        if let Some(v) = get_i64("gridSize") {
            p.grid_size = v;
        }
        if let Some(v) = get_bool("minimapVisible") {
            p.minimap_visible = v;
        }

        if let Some(v) = get_bool("zoomToPointer") {
            p.zoom_to_pointer = v;
        }
        if let Some(v) = get_str("wheelMode").and_then(wheel_from_code) {
            p.wheel_mode = v;
        }
        if let Some(v) = get_i64("wheelSpeed") {
            p.wheel_speed = v;
        }
        if let Some(v) = get_str("marqueeMode").and_then(marquee_from_code) {
            p.marquee_mode = v;
        }
        if let Some(v) = get_str("resizeMode").and_then(scene::ResizeMode::from_code) {
            p.resize_mode = v;
        }
        if let Some(v) = get_str("editEnterMode").and_then(enter_from_code) {
            p.edit_enter_mode = v;
        }
        if let Some(v) = get_bool("highlightConnected") {
            p.highlight_connected = v;
        }
        if let Some(v) = get_bool("autoResizeNodes") {
            p.auto_resize_nodes = v;
        }
        if let Some(v) = get_bool("compactEdgeLabels") {
            p.compact_edge_labels = v;
        }

        if let Some(v) = get_bool("smartGuides") {
            p.smart_guides = v;
        }
        if let Some(v) = get_bool("snapObjects") {
            p.snap_objects = v;
        }
        if let Some(v) = get_i64("guideTolerance") {
            p.guide_tolerance = v;
        }
        if let Some(v) = get_bool("snapPorts") {
            p.snap_ports = v;
        }
        if let Some(v) = get_str("order").and_then(order_from_code) {
            p.arrange_order = v;
        }
        if let Some(v) = get_i64("gap") {
            p.arrange_gap = v;
        }
        if let Some(v) = get_i64("columns") {
            p.arrange_columns = v.clamp(0, 100) as usize;
        }
        if let Some(v) = get_bool("fit") {
            p.arrange_fit = v;
        }
        if let Some(v) = get_i64("padding") {
            p.arrange_padding = v;
        }
        if let Some(v) = get_bool("deleteGroupContents") {
            p.delete_group_contents = v;
        }
        if let Some(v) = get_str("dropArrangeMode").and_then(DropArrangeMode::from_code) {
            p.drop_arrange_mode = v;
        }
        if let Some(v) = get_str("dropGroupMode").and_then(DropGroupMode::from_code) {
            p.drop_group_mode = v;
        }
        if let Some(v) = get_bool("dropAutoLink") {
            p.drop_auto_link = v;
        }

        if let Some(v) = get_bool("mindmapMode") {
            p.mindmap_mode = v;
        }
        if let Some(v) = get_str("mindmapDirection").and_then(Direction::from_code) {
            p.mindmap_direction = v;
        }
        if let Some(v) = get_bool("mindmapAutoLayout") {
            p.mindmap_auto_layout = v;
        }
        if let Some(v) = get_bool("mindmapInheritColor") {
            p.mindmap_inherit_color = v;
        }
        if let Some(v) = get_i64("mindmapHorizontalGap") {
            p.mindmap_horizontal_gap = v;
        }
        if let Some(v) = get_i64("mindmapVerticalGap") {
            p.mindmap_vertical_gap = v;
        }
        if let Some(v) = get_i64("mindmapNodeWidth") {
            p.mindmap_node_width = v;
        }
        if let Some(v) = get_i64("mindmapNodeHeight") {
            p.mindmap_node_height = v;
        }

        p.normalized()
    }
}

pub struct PreferenceStore {
    path: Option<PathBuf>,
}

#[allow(clippy::derivable_impls)]
impl Default for PreferenceStore {
    fn default() -> Self {
        #[cfg(test)]
        {
            // 测试默认不读写宿主磁盘配置，避免不同用例间串扰；持久化单测使用 `PreferenceStore::at(...)`。
            Self { path: None }
        }
        #[cfg(not(test))]
        {
            Self {
                path: Some(default_path()),
            }
        }
    }
}

impl PreferenceStore {
    #[cfg(test)]
    pub fn at(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    pub fn load(&self) -> Preferences {
        let Some(path) = self.path.as_deref() else {
            return Preferences::default();
        };
        let Ok(raw) = fs::read_to_string(path) else {
            return Preferences::default();
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            return Preferences::default();
        };
        Preferences::from_json(&parsed)
    }

    pub fn save(&self, prefs: &Preferences) -> std::io::Result<()> {
        let Some(path) = self.path.as_deref() else {
            return Ok(());
        };
        let Some(parent) = path.parent() else {
            return Ok(());
        };
        fs::create_dir_all(parent)?;
        let bytes = serde_json::to_vec_pretty(&prefs.to_json()).map_err(std::io::Error::other)?;
        let mut temp = NamedTempFile::new_in(parent)?;
        temp.write_all(&bytes)?;
        temp.as_file().sync_all()?;
        temp.persist(path).map_err(|e| e.error)?;
        Ok(())
    }
}

#[cfg(not(test))]
fn default_path() -> PathBuf {
    if let Some(dir) = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("XDG_CONFIG_HOME"))
        .or_else(|| std::env::var_os("XDG_DATA_HOME"))
        .filter(|value| !value.is_empty())
    {
        return PathBuf::from(dir).join("RuneCanvas").join("preferences.json");
    }
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(home)
            .join(".config")
            .join("RuneCanvas")
            .join("preferences.json");
    }
    std::env::temp_dir()
        .join("RuneCanvas")
        .join("preferences.json")
}

/// 根据用户偏好解析新建/共享笔记的落盘目录，严格保证不逃逸到非法位置。
pub fn resolve_note_dir(
    canvas_dir: &Path,
    canvas_title: &str,
    asset_root: Option<&Path>,
    prefs: &Preferences,
) -> Result<PathBuf, String> {
    if canvas_dir.as_os_str().is_empty() || !canvas_dir.is_dir() {
        return Err("请先保存画布，再创建或转换笔记".into());
    }
    match prefs.new_note_location {
        NewNoteLocation::CanvasFolder => Ok(canvas_dir.to_owned()),
        NewNoteLocation::CanvasSubfolder => {
            let safe_title: String = canvas_title
                .chars()
                .map(|ch| {
                    if ch.is_control() || "\\/:*?\"<>|".contains(ch) {
                        '_'
                    } else {
                        ch
                    }
                })
                .collect();
            let expanded = prefs
                .new_note_subfolder
                .replace("{canvas}", safe_title.trim());
            let rel = normalize_folder_pref(&expanded, "cards");
            let mut dir = canvas_dir.to_owned();
            for part in rel.split('/') {
                if part.is_empty() || part == "." {
                    continue;
                }
                if part == ".." || part.contains(':') {
                    return Err("子文件夹名称不能包含上级路径或盘符".into());
                }
                dir.push(part);
            }
            fs::create_dir_all(&dir).map_err(|e| format!("创建笔记子文件夹失败：{e}"))?;
            Ok(dir)
        }
        NewNoteLocation::CustomFolder => {
            let raw = prefs.new_note_folder.trim();
            if raw.is_empty() {
                return Ok(asset_root.unwrap_or(canvas_dir).to_owned());
            }
            let base = asset_root.unwrap_or(canvas_dir);
            let mut dir = base.to_owned();
            for part in raw.replace('\\', "/").split('/') {
                if part.is_empty() || part == "." {
                    continue;
                }
                if part == ".." || part.contains(':') {
                    return Err("指定笔记目录必须为附件目录/画布目录内的相对路径".into());
                }
                dir.push(part);
            }
            fs::create_dir_all(&dir).map_err(|e| format!("创建指定笔记目录失败：{e}"))?;
            Ok(dir)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preferences_roundtrip_and_clamp_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let store = PreferenceStore::at(dir.path().join("preferences.json"));
        let prefs = Preferences {
            new_format: NewCanvasFormat::ExcalidrawMd,
            save_mode: SaveMode::Blur,
            save_delay: 999,
            save_on_close: false,
            new_note_location: NewNoteLocation::CanvasSubfolder,
            new_note_subfolder: "/{canvas}/notes/".into(),
            color_theme: ThemeId::Blueprint,
            grid_visible: false,
            grid_style: GridStyle::Blueprint,
            grid_size: 2,
            wheel_mode: WheelMode::Zoom,
            wheel_speed: 350,
            marquee_mode: scene::MarqueeMode::Direction,
            resize_mode: scene::ResizeMode::Corner,
            edit_enter_mode: EditEnterMode::Finish,
            highlight_connected: false,
            auto_resize_nodes: true,
            compact_edge_labels: true,
            delete_group_contents: false,
            drop_arrange_mode: DropArrangeMode::FlowRight,
            drop_group_mode: DropGroupMode::Always,
            drop_auto_link: false,
            mindmap_mode: true,
            mindmap_direction: Direction::Bi,
            mindmap_auto_layout: false,
            mindmap_inherit_color: false,
            mindmap_horizontal_gap: 10,
            mindmap_vertical_gap: 500,
            mindmap_node_width: 900,
            mindmap_node_height: 10,
            ..Preferences::default()
        }
        .normalized();

        assert_eq!(prefs.save_delay, 120);
        assert_eq!(prefs.grid_size, 4);
        assert_eq!(prefs.wheel_speed, 250);
        assert_eq!(prefs.new_note_subfolder, "{canvas}/notes");
        assert_eq!(prefs.mindmap_horizontal_gap, 40);
        assert_eq!(prefs.mindmap_vertical_gap, 240);
        assert_eq!(prefs.mindmap_node_width, 640);
        assert_eq!(prefs.mindmap_node_height, 48);

        store.save(&prefs).unwrap();
        let loaded = store.load();
        assert_eq!(loaded, prefs);
    }

    #[test]
    fn resolve_note_dir_expands_canvas_placeholder() {
        let dir = tempfile::tempdir().unwrap();
        let prefs = Preferences {
            new_note_location: NewNoteLocation::CanvasSubfolder,
            new_note_subfolder: "{canvas}/notes".into(),
            ..Default::default()
        };
        let out = resolve_note_dir(dir.path(), "架构图", None, &prefs).unwrap();
        assert_eq!(out, dir.path().join("架构图").join("notes"));
        assert!(out.is_dir());
    }
}
