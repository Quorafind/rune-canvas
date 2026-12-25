//! 桌面画布的右键菜单。保留触发点，弹层避让视口时不改新节点落点。

use crate::{
    icons,
    paint::{accent, ink, muted, outline},
    state::{Action, State},
};
use animation::{Point, Rect};
use canvas_schema::{End, NodeKind};
use rune::{Color, Cursor, El, Icon, Key, TextStyle, Tx, col, el, icon, row, text};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Command {
    Action(Action),
    Settings,
    Arrange,
    Contents,
    Ungroup,
    Fold(usize),
    OpenLink(usize),
}

impl From<Action> for Command {
    fn from(value: Action) -> Self {
        Self::Action(value)
    }
}

impl Command {
    fn run(self, s: &mut State, tx: &mut Tx) {
        // act 在关闭菜单前读取原始点击位置，包含异步插入和属性对话框的落点。
        if !matches!(self, Self::Action(_)) {
            s.context_menu = None;
            s.close_popovers();
        }
        match self {
            Self::Action(action) => s.act(action, tx),
            Self::Settings => s.settings_open = true,
            Self::Arrange => s.arrange_open = true,
            Self::Contents => s.select_contents(),
            Self::Ungroup => s.ungroup_selection(),
            Self::Fold(index) => s.toggle_group_fold(index),
            Self::OpenLink(index) => {
                if let Some(NodeKind::Link { url }) =
                    s.scene.canvas.nodes().get(index).map(|n| &n.kind)
                    && let Err(err) = tx.open_url_redacted(url)
                {
                    s.message = Some(err.to_string());
                }
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Item {
    key: &'static str,
    name: &'static str,
    glyph: &'static Icon,
    hint: &'static str,
    command: Command,
    section: bool,
}

fn item(
    key: &'static str,
    name: &'static str,
    glyph: &'static Icon,
    hint: &'static str,
    command: impl Into<Command>,
) -> Item {
    Item {
        key,
        name,
        glyph,
        hint,
        command: command.into(),
        section: false,
    }
}

impl Item {
    fn separated(mut self) -> Self {
        self.section = true;
        self
    }

    fn view(self, height: f32) -> El {
        let danger = self.command == Command::Action(Action::Delete);
        let fg = if danger { Color::srgb(0xb54236) } else { ink() };
        row()
            .key(self.key)
            .role("menuitem")
            .label(self.name)
            .help(self.name)
            .w_full()
            .h(height)
            .items_center()
            .gap(10.)
            .px(10.)
            .radius(7.)
            .focusable(true)
            .cursor(Cursor::Pointer)
            .hover(if danger {
                Color::srgb(0xfcebe8)
            } else {
                Color::srgb(0xe5efeb)
            })
            .press_scale(0.986)
            .on_press(move |s: &mut State, tx: &mut Tx| self.command.run(s, tx))
            .child(icon(self.glyph, 16.).color(if danger { fg } else { accent() }))
            .child(
                text(self.name)
                    .grow(1.)
                    .font(TextStyle::new(13., 480.))
                    .color(fg),
            )
            .child(
                text(self.hint)
                    .font(TextStyle::new(11.5, 420.))
                    .color(muted()),
            )
    }
}

fn items(s: &State) -> Vec<Item> {
    use Action::*;
    if s.pending_region.is_some() {
        return vec![
            item("context-region-save-png", "保存选中区域截图 (PNG)", &icons::CAMERA, "PNG", RegionSavePng),
            item("context-note", "新建文本卡片", &icons::TYPE, "T", Note).separated(),
            item("context-group", "新建分组", &icons::GROUP, "G", Group),
            item("context-link", "添加网页链接…", &icons::LINK, "Ctrl+K", Link),
            item("context-import", "引入文件或媒体…", &icons::IMPORT, "Ctrl+I", Import).separated(),
            item("context-formula", "插入公式…", &icons::TYPE, "LaTeX", Formula).separated(),
            item("context-mermaid", "插入 Mermaid 图表…", &icons::FLOW_RIGHT, "", Mermaid),
            item("context-pdf", "插入 PDF 页面…", &icons::FILE, "", Pdf),
        ];
    }
    if s.pending_wire.is_some() {
        return vec![
            item("context-note", "新建文本卡片", &icons::TYPE, "T", Note),
            item("context-group", "新建分组", &icons::GROUP, "G", Group),
            item("context-link", "添加网页链接…", &icons::LINK, "Ctrl+K", Link),
            item("context-import", "引入文件或媒体…", &icons::IMPORT, "Ctrl+I", Import).separated(),
            item("context-formula", "插入公式…", &icons::TYPE, "LaTeX", Formula).separated(),
            item("context-mermaid", "插入 Mermaid 图表…", &icons::FLOW_RIGHT, "", Mermaid),
            item("context-pdf", "插入 PDF 页面…", &icons::FILE, "", Pdf),
        ];
    }
    let mut nodes = s.scene.selected_indices();
    let first = nodes.next();
    let multi = nodes.next().is_some();
    let has_ink = s.ink.has_selection();
    let delete = item("context-delete", "删除", &icons::DELETE, "Del", Delete).separated();
    let palette = item("context-color", "颜色与笔触", &icons::PALETTE, "C", Palette);
    if let Some(edge) = s
        .scene
        .selected_edge()
        .and_then(|i| s.scene.canvas.edges().get(i))
    {
        let style = scene::EdgeStyle::of(edge);
        return vec![
            item("context-edit", "编辑连线标签…", &icons::EDIT, "Enter", Edit),
            palette,
            item(
                "context-edge-curve",
                if style.shape == scene::EdgeShape::Curve {
                    "✓ 曲线"
                } else {
                    "曲线"
                },
                &icons::EDGE_CURVE,
                "",
                EdgeShape(scene::EdgeShape::Curve),
            )
            .separated(),
            item(
                "context-edge-straight",
                if style.shape == scene::EdgeShape::Straight {
                    "✓ 直线"
                } else {
                    "直线"
                },
                &icons::EDGE_STRAIGHT,
                "",
                EdgeShape(scene::EdgeShape::Straight),
            ),
            item(
                "context-edge-elbow",
                if style.shape == scene::EdgeShape::Elbow {
                    "✓ 折线"
                } else {
                    "折线"
                },
                &icons::EDGE_ELBOW,
                "",
                EdgeShape(scene::EdgeShape::Elbow),
            ),
            item(
                "context-edge-wavy",
                if style.shape == scene::EdgeShape::Wavy {
                    "✓ 波浪线"
                } else {
                    "波浪线"
                },
                &icons::EDGE_WAVY,
                "",
                EdgeShape(scene::EdgeShape::Wavy),
            ),
            item(
                "context-edge-dash",
                match style.dash {
                    scene::EdgeDash::Solid => "切换线型（当前：实线）",
                    scene::EdgeDash::Dashed => "切换线型（当前：虚线）",
                    scene::EdgeDash::DashedRound => "切换线型（当前：圆头虚线）",
                    scene::EdgeDash::Dotted => "切换线型（当前：点线）",
                    scene::EdgeDash::DottedLine => "切换线型（当前：点划线）",
                },
                match style.dash {
                    scene::EdgeDash::Solid => &icons::EDGE_SOLID,
                    scene::EdgeDash::Dashed | scene::EdgeDash::DashedRound => &icons::EDGE_DASHED,
                    scene::EdgeDash::Dotted | scene::EdgeDash::DottedLine => &icons::EDGE_DOTTED,
                },
                "",
                EdgeDash(None),
            )
            .separated(),
            item(
                "context-edge-thickness",
                match style.thickness {
                    scene::EdgeThickness::Normal => "切换粗细（当前：标准）",
                    scene::EdgeThickness::Thick => "切换粗细（当前：加粗）",
                    scene::EdgeThickness::Thicker => "切换粗细（当前：特粗）",
                },
                match style.thickness {
                    scene::EdgeThickness::Thicker => &icons::EDGE_THICKER,
                    _ => &icons::EDGE_THICK,
                },
                "",
                EdgeThickness(None),
            ),
            item(
                "context-arrow-start",
                if edge.from_end() == End::Arrow {
                    "移除起点箭头"
                } else {
                    "添加起点箭头"
                },
                &icons::ARROW_START,
                "",
                ArrowStart,
            )
            .separated(),
            item(
                "context-arrow-end",
                if edge.to_end() == End::Arrow {
                    "移除终点箭头"
                } else {
                    "添加终点箭头"
                },
                &icons::ARROW_END,
                "",
                ArrowEnd,
            ),
            delete,
        ];
    }
    if first.is_none() && !has_ink {
        let mut entries = vec![
            item("context-note", "新建文本卡片", &icons::TYPE, "T", Note),
            item("context-group", "新建分组", &icons::GROUP, "G", Group),
            item(
                "context-link",
                "添加网页链接…",
                &icons::LINK,
                "Ctrl+K",
                Link,
            ),
            item(
                "context-import",
                "插入媒体或笔记…",
                &icons::IMPORT,
                "Ctrl+I",
                Import,
            )
            .separated(),
            item(
                "context-formula",
                "插入公式…",
                &icons::TYPE,
                "LaTeX",
                Formula,
            ),
            item(
                "context-mermaid",
                "插入 Mermaid 图表…",
                &icons::FLOW_RIGHT,
                "",
                Mermaid,
            ),
            item("context-pdf", "插入 PDF 页面…", &icons::FILE, "", Pdf),
        ];
        if s.clipboard.is_some() || !s.copied_ink.is_empty() {
            entries.push(
                item(
                    "context-paste",
                    "粘贴到此处",
                    &icons::PASTE,
                    "Ctrl+V",
                    Paste,
                )
                .separated(),
            );
        }
        entries.push(
            item(
                "context-layers",
                if s.layers_open {
                    "收起图层面板"
                } else {
                    "图层与分层面板"
                },
                &icons::LAYERS,
                "Alt+L",
                ToggleLayers,
            )
            .separated(),
        );
        if s.hidden_layer_count() > 0 {
            entries.push(item(
                "context-show-all-hidden",
                "显示全部隐藏图层",
                &icons::EYE,
                "",
                ShowAllHidden,
            ));
        }
        entries.extend([
            item(
                "context-search",
                "画布内搜索",
                &icons::SEARCH,
                "Ctrl+F",
                Search,
            ),
            item(
                "context-auto-link",
                "按双链自动连线",
                &icons::LINK,
                "",
                AutoLink,
            ),
            item(
                "context-fold-all",
                "全部折叠卡片",
                &icons::FOLD_CARD,
                "",
                CardFoldAll,
            ),
            item(
                "context-expand-all",
                "全部展开卡片",
                &icons::FIT_CONTENT,
                "",
                CardExpandAll,
            ),
            item(
                "context-select-all",
                "全选",
                &icons::ALL,
                "Ctrl+A",
                SelectAll,
            )
            .separated(),
            item("context-fit", "适合窗口", &icons::FIT, "F", Fit),
            item(
                "context-settings",
                "快捷设置",
                &icons::SETTINGS,
                "",
                Command::Settings,
            ),
        ]);
        return entries;
    }

    let mut entries = Vec::with_capacity(12);
    let mut group = false;
    if let Some(i) = first
        && !multi
        && !has_ink
    {
        let node = &s.scene.canvas.nodes()[i];
        let title = match &node.kind {
            NodeKind::Group { .. } => {
                group = true;
                Some("重命名分组…")
            }
            NodeKind::Link { .. } => {
                entries.push(item(
                    "context-open-link",
                    "打开网页",
                    &icons::LINK,
                    "",
                    Command::OpenLink(i),
                ));
                Some("编辑网址…")
            }
            NodeKind::File { .. } if s.source(i).is_none() && exchange::embed(node).is_none() => {
                None
            }
            _ => Some("编辑内容"),
        };
        if let Some(name) = title {
            entries.push(item(
                "context-edit",
                name,
                &icons::EDIT,
                if group { "" } else { "Enter" },
                Edit,
            ));
        }
        if group {
            let (name, glyph) = if s.scene.collapsed(i) {
                ("展开分组", &icons::RIGHT)
            } else {
                ("折叠分组", &icons::DOWN)
            };
            entries.push(item("context-fold", name, glyph, "Enter", Command::Fold(i)));
            entries.push(item(
                "context-contents",
                "选择组内对象",
                &icons::ALL,
                "",
                Command::Contents,
            ));
        }
        if !group {
            entries.push(item(
                "context-card-copy-png",
                "复制为图片 (PNG)",
                &icons::CAMERA,
                "",
                CardCopyPng,
            ));
            entries.push(item(
                "context-card-png",
                "保存卡片图片 (PNG)",
                &icons::CAMERA,
                "PNG",
                CardSavePng,
            ));
            match &node.kind {
                NodeKind::File { .. } => {
                    entries.push(item(
                        "context-card-ref-copy",
                        "复制卡片引用",
                        &icons::LINK,
                        "",
                        CardCopyReference,
                    ));
                    entries.push(item(
                        "context-card-ref-add",
                        "添加卡片引用",
                        &icons::COPY,
                        "",
                        CardAddReference,
                    ));
                    entries.push(item(
                        "context-backlinks",
                        "反向链接…",
                        &icons::LINK,
                        "Alt+B",
                        Backlinks,
                    ));
                }
                NodeKind::Link { .. } => {
                    entries.push(item(
                        "context-card-link-copy",
                        "复制链接",
                        &icons::LINK,
                        "",
                        CardCopyReference,
                    ));
                }
                NodeKind::Text { .. } if crate::cards::plain_text(node).is_some() => {
                    entries.push(item(
                        "context-card-share-copy",
                        "转为共享笔记并复制引用",
                        &icons::LINK,
                        "",
                        CardShareCopy,
                    ));
                    entries.push(item(
                        "context-card-share-mirror",
                        "转为共享笔记并添加引用卡片",
                        &icons::COPY,
                        "",
                        CardShareMirror,
                    ));
                }
                _ => {}
            }
            entries.push(
                item(
                    "context-card-fold",
                    if canvas_kit::fold::is_card_folded(node) {
                        "展开卡片"
                    } else {
                        "折叠卡片"
                    },
                    &icons::FOLD_CARD,
                    "",
                    CardFold,
                )
                .separated(),
            );
            entries.push(item(
                "context-fit-content",
                "贴合内容尺寸",
                &icons::FIT_CONTENT,
                "",
                FitContent,
            ));
            entries.push(
                item(
                    "context-mm-child",
                    "脑图：创建子节点",
                    &icons::MINDMAP,
                    "Tab",
                    MindmapChild,
                )
                .separated(),
            );
            if crate::mindmap::has_parent(&s.scene.canvas, i) {
                entries.push(item(
                    "context-mm-sibling",
                    "脑图：创建兄弟节点",
                    &icons::PLUS,
                    "Enter",
                    MindmapSibling,
                ));
            }
            if crate::mindmap::has_children(&s.scene.canvas, i) {
                entries.push(item(
                    "context-mm-collapse",
                    if s.scene.mindmap_collapsed(i) {
                        "脑图：展开子树"
                    } else {
                        "脑图：折叠子树"
                    },
                    &icons::DOWN,
                    "Ctrl+/",
                    MindmapCollapse,
                ));
                entries.push(item(
                    "context-mm-subtree",
                    "脑图：选中整棵子树",
                    &icons::ALL,
                    "",
                    MindmapSelectSubtree,
                ));
            }
            if s.source(i).is_some() {
                entries.push(item(
                    "context-mm-split",
                    "脑图：按标题拆分",
                    &icons::FLOW_RIGHT,
                    "",
                    MindmapSplitHeadings,
                ));
            }
        }
        if s.source(i).is_some()
            || matches!(node.kind, NodeKind::Link { .. })
            || s.attachment(i)
                .is_some_and(|p| media_engine::MediaKind::of(p).is_some() || recorder::is_audio(p))
        {
            entries.push(item(
                "context-pin",
                "在独立窗口置顶",
                &icons::PIN,
                "",
                PinSelection,
            ));
        }
    }
    entries.push(palette);
    if group || multi || first.is_some() && has_ink || s.ink.selected_indices().nth(1).is_some() {
        entries.push(
            item(
                "context-arrange",
                "排列与布局",
                &icons::ARRANGE,
                "Ctrl+Shift+L",
                Command::Arrange,
            )
            .separated(),
        );
    }
    if group {
        entries.push(item(
            "context-ungroup",
            "取消分组",
            &icons::UNGROUP,
            "Ctrl+Shift+G",
            Command::Ungroup,
        ));
    } else if s.ink.has_grouped_selection() {
        entries.push(item(
            "context-ungroup",
            "拆散笔迹组合",
            &icons::UNGROUP,
            "Ctrl+Shift+G",
            Command::Ungroup,
        ));
    }
    if first.is_none() && s.ink.can_group_selection() {
        entries.push(item(
            "context-group",
            "将所选笔迹组合为一幅图",
            &icons::GROUP,
            "Ctrl+G",
            GroupSelection,
        ));
    }
    if first.is_none() && has_ink {
        entries.push(item(
            "context-group-frame",
            "用画布分组框住笔迹",
            &icons::GROUP,
            "",
            GroupFrame,
        ));
    } else if multi || (first.is_some() && has_ink) {
        entries.push(item(
            "context-group",
            "将所选对象编组",
            &icons::GROUP,
            "Ctrl+G",
            GroupSelection,
        ));
    }
    if multi {
        entries.push(item(
            "context-card-ref-copy-all",
            "复制所选卡片引用",
            &icons::LINK,
            "",
            CardCopyReference,
        ));
    }
    entries.extend([
        item(
            "context-hide",
            "隐藏所选图层",
            &icons::EYE_OFF,
            "",
            HideSelection,
        )
        .separated(),
        item("context-copy", "复制", &icons::COPY, "Ctrl+C", Copy).separated(),
        item(
            "context-duplicate",
            "创建副本",
            &icons::DUPLICATE,
            "Ctrl+D",
            Duplicate,
        ),
        item("context-front", "移到最上层", &icons::FRONT, "", Front).separated(),
        item("context-back", "移到最下层", &icons::BACK, "", Back),
        delete,
    ]);
    entries
}

const PAD: f32 = 6.;
const DIVIDER: f32 = 7.;
const BORDER: f32 = 8.;

fn placement(at: Point, w: f32, h: f32, entries: &[Item]) -> (Rect, f32) {
    let width = 254_f32.min((w - 2. * BORDER).max(1.));
    let fixed = 2. * PAD + DIVIDER * entries.iter().filter(|item| item.section).count() as f32;
    let line = ((h - 2. * BORDER - fixed) / entries.len() as f32).clamp(1., 29.);
    let height = fixed + line * entries.len() as f32;
    // 靠近右侧或下侧时，菜单向触发点另一侧展开。
    let axis = |value: f64, size: f32, total: f32| {
        let max = (total - size - BORDER).max(BORDER);
        let p = value as f32;
        let base = if p + 3. <= max { p + 3. } else { p - 3. - size };
        f64::from(base.clamp(BORDER, max))
    };
    (
        Rect::new(
            axis(at.x, width, w),
            axis(at.y, height, h),
            width.into(),
            height.into(),
        ),
        line,
    )
}

pub fn view(s: &State, w: f32, h: f32) -> Option<El> {
    let at = s.context_menu?;
    if !s.ready || s.exporting || s.confirm_close || s.prompt.is_some() || s.embed_editor.is_some()
    {
        return None;
    }
    let entries = items(s);
    let (r, height) = placement(at, w, h, &entries);
    let mut menu = col()
        .key("context-menu")
        .role("menu")
        .label("画布快捷菜单")
        .absolute(r.x as f32, r.y as f32)
        .size(r.width as f32, r.height as f32)
        .padding(PAD)
        .radius(13.)
        .border(1., outline())
        .fill(Color::WHITE)
        .shadow(7., 24., ink().alpha(0.17))
        .modal(true, |s: &mut State| {
            s.context_menu = None;
            s.pending_wire = None;
        })
        .modal_wheel_outside(true)
        .modal_secondary_repost(true);
    for entry in &entries {
        if entry.section {
            menu = menu.child(el().h(1.).my(3.).w_full().fill(outline()));
        }
        menu = menu.child(entry.view(height));
    }
    Some(menu.key_layer(move |s: &mut State, event, tx| {
        let current = entries
            .iter()
            .position(|item| Some(item.key) == tx.focused());
        let len = entries.len();
        let next = match event.key {
            Key::Escape => {
                s.context_menu = None;
                s.pending_wire = None;
                return true;
            }
            Key::Up => current.map_or(len - 1, |i| (i + len - 1) % len),
            Key::Down => current.map_or(0, |i| (i + 1) % len),
            Key::Home => 0,
            Key::End => len - 1,
            Key::Enter => {
                entries[current.unwrap_or(0)].command.run(s, tx);
                return true;
            }
            _ => return false,
        };
        tx.focus(entries[next].key, true);
        true
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use animation::Camera;
    use canvas_schema::{Edge, Node};
    use ink::{Brush, Ink, Sample, Stroke};
    use rune::{Env, KeyEvent, Mods, Runtime};

    fn state() -> State {
        let mut s = State::open(crate::state::DEMO.into());
        s.ready = true;
        s.context_menu = Some(Point::new(711., 492.));
        s
    }

    fn menu_runtime(s: State) -> Runtime<State> {
        let mut rt = Runtime::new(
            s,
            |s, cx| {
                let (w, h) = cx.window_size();
                let root = el().w_full().h_full();
                match view(s, w, h) {
                    Some(menu) => root.child(menu),
                    None => root,
                }
            },
            (720., 500.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        rt
    }

    fn has(s: &State, key: &str) -> bool {
        items(s).iter().any(|entry| entry.key == key)
    }

    #[test]
    fn menu_flips_near_the_edge_without_moving_the_creation_point() {
        let mut s = state();
        s.camera = Camera::new(Point::new(111., 52.), 2.);
        let mut rt = menu_runtime(s);
        let [x, y, w, h] = rt.presented("context-menu").unwrap().0;
        assert!(x >= 8. && y >= 8. && x + w < 711. && y + h < 492.);
        for key in [
            "context-note",
            "context-import",
            "context-formula",
            "context-mermaid",
            "context-pdf",
            "context-select-all",
            "context-fit",
            "context-settings",
        ] {
            assert!(rt.find(key).is_some(), "缺少菜单项 {key}");
        }
        let (x, y) = rt.find("context-group").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1. / 60.);
        assert!(rt.state.context_menu.is_none());
        assert_eq!(rt.state.scene.canvas.nodes().len(), 1);
        assert_eq!(rt.state.scene.rect(0).center(), Point::new(300., 220.));
    }

    #[test]
    fn escape_and_outside_press_cancel_without_editing() {
        for key in [true, false] {
            let mut rt = menu_runtime(state());
            if key {
                rt.key(KeyEvent {
                    key: Key::Escape,
                    mods: Mods::NONE,
                });
            } else {
                rt.pointer_down(15., 15.);
                rt.pointer_up(15., 15.);
            }
            rt.frame(1. / 60.);
            assert!(rt.state.context_menu.is_none());
            assert!(!rt.state.dirty && rt.state.scene.canvas.nodes().is_empty());
        }
    }

    #[test]
    fn items_match_the_selected_target() {
        let mut s = state();
        s.scene.add(Node::new(
            "g",
            10,
            20,
            570,
            300,
            NodeKind::Group {
                label: None,
                background: None,
                background_style: None,
            },
        ));
        assert!(
            has(&s, "context-fold") && has(&s, "context-contents") && has(&s, "context-ungroup")
        );
        assert!(has(&s, "context-arrange"));
        s.scene.add(Node::new(
            "t",
            80,
            90,
            190,
            110,
            NodeKind::Text {
                text: "笔记".into(),
            },
        ));
        assert!(has(&s, "context-edit") && has(&s, "context-pin"));
        assert!(!has(&s, "context-fold") && !has(&s, "context-note"));
        s.scene.select_all();
        assert!(has(&s, "context-arrange") && has(&s, "context-group") && !has(&s, "context-edit"));
        s.scene.canvas.edges_mut().push(Edge::new("e", "g", "t"));
        s.scene.select_edge(0);
        assert!(
            has(&s, "context-edit")
                && has(&s, "context-arrow-end")
                && has(&s, "context-arrow-start")
        );
        assert!(!has(&s, "context-front"));
        s.scene.clear_selection();
        s.ink = Ink::new(vec![Stroke::new(
            "pen",
            Brush::Pen,
            "#22675e",
            3.,
            1.,
            vec![Sample::new(Point::ZERO, None, 0.)],
        )]);
        s.ink.select_all();
        for key in [
            "context-color",
            "context-front",
            "context-back",
            "context-copy",
            "context-duplicate",
            "context-delete",
        ] {
            assert!(has(&s, key), "笔迹应提供 {key}");
        }
        assert!(!has(&s, "context-edit"));
        Command::Action(Action::Copy).run(&mut s, &mut Tx::default());
        s.ink.clear_selection();
        assert!(has(&s, "context-paste"));
    }

    #[test]
    fn wire_drop_menu_creates_connected_node_with_single_undo() {
        let mut s = state();
        s.camera = Camera::new(Point::ZERO, 1.);
        s.scene.add(Node::new(
            "src",
            40,
            100,
            200,
            120,
            NodeKind::Text {
                text: "起点".into(),
            },
        ));
        s.pending_wire = Some(crate::state::PendingWire {
            from_id: "src".into(),
            from_side: canvas_schema::Side::Right,
            to_side: canvas_schema::Side::Left,
            world: Point::new(420., 160.),
        });
        s.context_menu = Some(Point::new(420., 160.));
        assert!(has(&s, "context-note") && has(&s, "context-import") && !has(&s, "context-fit"));

        Command::Action(Action::Note).run(&mut s, &mut Tx::default());
        assert!(s.pending_wire.is_none());
        assert_eq!(s.scene.canvas.nodes().len(), 2);
        assert_eq!(s.scene.canvas.edges().len(), 1);
        let edge = &s.scene.canvas.edges()[0];
        assert_eq!(edge.from_node, "src");
        assert_eq!(edge.from_side, Some(canvas_schema::Side::Right));
        assert_eq!(edge.to_side, Some(canvas_schema::Side::Left));

        s.act(Action::Undo, &mut Tx::default());
        assert_eq!(s.scene.canvas.nodes().len(), 1);
        assert!(s.scene.canvas.edges().is_empty());
    }
}
