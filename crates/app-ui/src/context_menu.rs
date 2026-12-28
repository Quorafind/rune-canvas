//! 桌面画布的多级右键菜单（支持二级浮动子菜单，完整对齐 Obsidian/Web 端菜单层次）。
//! 保留原始触发点，弹层避让视口时不改变新节点落点。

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
        if !matches!(self, Self::Action(_)) {
            s.context_menu = None;
            s.open_context_submenu = None;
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

#[derive(Clone)]
struct Item {
    key: &'static str,
    name: &'static str,
    glyph: &'static Icon,
    hint: &'static str,
    command: Command,
    section: bool,
}

#[derive(Clone)]
enum Entry {
    Leaf(Item),
    Submenu {
        key: &'static str,
        name: &'static str,
        glyph: &'static Icon,
        children: Vec<Item>,
        section: bool,
    },
}

fn leaf(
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

fn item(
    key: &'static str,
    name: &'static str,
    glyph: &'static Icon,
    hint: &'static str,
    command: impl Into<Command>,
) -> Entry {
    Entry::Leaf(leaf(key, name, glyph, hint, command))
}

fn submenu(
    key: &'static str,
    name: &'static str,
    glyph: &'static Icon,
    children: Vec<Item>,
) -> Entry {
    Entry::Submenu {
        key,
        name,
        glyph,
        children,
        section: false,
    }
}

impl Item {
    fn separated(mut self) -> Self {
        self.section = true;
        self
    }

    fn view(&self, height: f32) -> El {
        let danger = self.command == Command::Action(Action::Delete);
        let fg = if danger { Color::srgb(0xb54236) } else { ink() };
        let cmd = self.command;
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
            .on_press(move |s: &mut State, tx: &mut Tx| cmd.run(s, tx))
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

impl Entry {
    fn separated(mut self) -> Self {
        match &mut self {
            Self::Leaf(i) => i.section = true,
            Self::Submenu { section, .. } => *section = true,
        }
        self
    }

    fn key(&self) -> &'static str {
        match self {
            Self::Leaf(i) => i.key,
            Self::Submenu { key, .. } => key,
        }
    }

    fn is_separated(&self) -> bool {
        match self {
            Self::Leaf(i) => i.section,
            Self::Submenu { section, .. } => *section,
        }
    }
}

fn entries(s: &State) -> Vec<Entry> {
    use Action::*;
    if s.pending_region.is_some() {
        return vec![
            item(
                "context-region-save-png",
                "保存选中区域截图 (PNG)",
                &icons::CAMERA,
                "PNG",
                RegionSavePng,
            ),
            item("context-note", "新建文本卡片", &icons::TYPE, "T", Note).separated(),
            item(
                "context-new-md",
                "新建 Markdown 笔记…",
                &icons::NEW,
                ".md",
                NewMarkdownNote,
            ),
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
                "引入文件或媒体…",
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
            )
            .separated(),
            item(
                "context-mermaid",
                "插入 Mermaid 图表…",
                &icons::FLOW_RIGHT,
                "",
                Mermaid,
            ),
            item("context-pdf", "插入 PDF 页面…", &icons::FILE, "", Pdf),
        ];
    }
    if s.pending_wire.is_some() {
        return vec![
            item("context-note", "新建文本卡片", &icons::TYPE, "T", Note),
            item(
                "context-new-md",
                "新建 Markdown 笔记…",
                &icons::NEW,
                ".md",
                NewMarkdownNote,
            ),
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
                "引入文件或媒体…",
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
            )
            .separated(),
            item(
                "context-mermaid",
                "插入 Mermaid 图表…",
                &icons::FLOW_RIGHT,
                "",
                Mermaid,
            ),
            item("context-pdf", "插入 PDF 页面…", &icons::FILE, "", Pdf),
        ];
    }
    let mut nodes = s.scene.selected_indices();
    let first = nodes.next();
    let multi = nodes.next().is_some();
    let has_ink = s.ink.has_selection();
    let palette = item("context-color", "颜色与笔触", &icons::PALETTE, "C", Palette);

    // 1) 选中连线：按形状 / 线型 / 粗细 / 箭头二级菜单清晰归类
    if let Some(edge) = s
        .scene
        .selected_edge()
        .and_then(|i| s.scene.canvas.edges().get(i))
    {
        let style = scene::EdgeStyle::of(edge);
        let mark = |on: bool, yes: &'static str, no: &'static str| if on { yes } else { no };
        return vec![
            item("context-edit", "编辑连线标签…", &icons::EDIT, "Enter", Edit),
            submenu(
                "context-sub-edge-shape",
                "连线形状",
                &icons::EDGE_CURVE,
                vec![
                    leaf(
                        "context-edge-curve",
                        mark(style.shape == scene::EdgeShape::Curve, "✓ 曲线", "曲线"),
                        &icons::EDGE_CURVE,
                        "",
                        EdgeShape(scene::EdgeShape::Curve),
                    ),
                    leaf(
                        "context-edge-straight",
                        mark(style.shape == scene::EdgeShape::Straight, "✓ 直线", "直线"),
                        &icons::EDGE_STRAIGHT,
                        "",
                        EdgeShape(scene::EdgeShape::Straight),
                    ),
                    leaf(
                        "context-edge-elbow",
                        mark(style.shape == scene::EdgeShape::Elbow, "✓ 折线", "折线"),
                        &icons::EDGE_ELBOW,
                        "",
                        EdgeShape(scene::EdgeShape::Elbow),
                    ),
                    leaf(
                        "context-edge-wavy",
                        mark(style.shape == scene::EdgeShape::Wavy, "✓ 波浪线", "波浪线"),
                        &icons::EDGE_WAVY,
                        "",
                        EdgeShape(scene::EdgeShape::Wavy),
                    ),
                ],
            )
            .separated(),
            submenu(
                "context-sub-edge-dash",
                "连线线型",
                &icons::EDGE_DASHED,
                vec![
                    leaf(
                        "context-edge-dash-solid",
                        mark(style.dash == scene::EdgeDash::Solid, "✓ 实线", "实线"),
                        &icons::EDGE_SOLID,
                        "",
                        EdgeDash(Some(scene::EdgeDash::Solid)),
                    ),
                    leaf(
                        "context-edge-dash-dashed",
                        mark(style.dash == scene::EdgeDash::Dashed, "✓ 虚线", "虚线"),
                        &icons::EDGE_DASHED,
                        "",
                        EdgeDash(Some(scene::EdgeDash::Dashed)),
                    ),
                    leaf(
                        "context-edge-dash-round",
                        mark(
                            style.dash == scene::EdgeDash::DashedRound,
                            "✓ 圆头虚线",
                            "圆头虚线",
                        ),
                        &icons::EDGE_DASHED,
                        "",
                        EdgeDash(Some(scene::EdgeDash::DashedRound)),
                    ),
                    leaf(
                        "context-edge-dash-dotted",
                        mark(style.dash == scene::EdgeDash::Dotted, "✓ 点线", "点线"),
                        &icons::EDGE_DOTTED,
                        "",
                        EdgeDash(Some(scene::EdgeDash::Dotted)),
                    ),
                    leaf(
                        "context-edge-dash-dotline",
                        mark(
                            style.dash == scene::EdgeDash::DottedLine,
                            "✓ 点划线",
                            "点划线",
                        ),
                        &icons::EDGE_DOTTED,
                        "",
                        EdgeDash(Some(scene::EdgeDash::DottedLine)),
                    ),
                ],
            ),
            submenu(
                "context-sub-edge-thick",
                "连线粗细",
                &icons::EDGE_THICK,
                vec![
                    leaf(
                        "context-edge-thick-normal",
                        mark(
                            style.thickness == scene::EdgeThickness::Normal,
                            "✓ 标准",
                            "标准",
                        ),
                        &icons::EDGE_SOLID,
                        "",
                        EdgeThickness(Some(scene::EdgeThickness::Normal)),
                    ),
                    leaf(
                        "context-edge-thick-thick",
                        mark(
                            style.thickness == scene::EdgeThickness::Thick,
                            "✓ 加粗",
                            "加粗",
                        ),
                        &icons::EDGE_THICK,
                        "",
                        EdgeThickness(Some(scene::EdgeThickness::Thick)),
                    ),
                    leaf(
                        "context-edge-thick-thicker",
                        mark(
                            style.thickness == scene::EdgeThickness::Thicker,
                            "✓ 特粗",
                            "特粗",
                        ),
                        &icons::EDGE_THICKER,
                        "",
                        EdgeThickness(Some(scene::EdgeThickness::Thicker)),
                    ),
                ],
            ),
            submenu(
                "context-sub-edge-arrows",
                "箭头",
                &icons::ARROW_END,
                vec![
                    leaf(
                        "context-arrow-start",
                        if edge.from_end() == End::Arrow {
                            "移除起点箭头"
                        } else {
                            "添加起点箭头"
                        },
                        &icons::ARROW_START,
                        "",
                        ArrowStart,
                    ),
                    leaf(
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
                ],
            ),
            palette.separated(),
            item("context-delete", "删除连线", &icons::DELETE, "Del", Delete).separated(),
        ];
    }

    // 2) 画布空白处右键：完全对齐插件端分级子菜单
    if first.is_none() && !has_ink {
        let mut tools = vec![
            leaf(
                "context-toggle-ui",
                if s.ui_hidden {
                    "显示画布界面"
                } else {
                    "隐藏画布界面"
                },
                if s.ui_hidden {
                    &icons::EYE
                } else {
                    &icons::EYE_OFF
                },
                "Ctrl+\\",
                ToggleUi,
            ),
            leaf(
                "context-layers",
                if s.layers_open {
                    "收起图层面板"
                } else {
                    "打开图层与分层面板"
                },
                &icons::LAYERS,
                "Alt+L",
                ToggleLayers,
            ),
        ];
        if s.hidden_layer_count() > 0 {
            tools.push(leaf(
                "context-show-all-hidden",
                "显示全部隐藏图层",
                &icons::EYE,
                "",
                ShowAllHidden,
            ));
        }
        tools.extend([
            leaf("context-search", "画布内搜索", &icons::SEARCH, "Ctrl+F", Search).separated(),
            leaf("context-auto-link", "按双链自动连线", &icons::LINK, "", AutoLink),
            leaf("context-fold-all", "折叠全部卡片", &icons::FOLD_CARD, "", CardFoldAll)
                .separated(),
            leaf(
                "context-expand-all",
                "展开全部卡片",
                &icons::FIT_CONTENT,
                "",
                CardExpandAll,
            ),
        ]);

        let mut list = vec![
            item("context-note", "新建文本卡片", &icons::TYPE, "T", Note),
            item(
                "context-new-md",
                "新建 Markdown 笔记…",
                &icons::NEW,
                ".md",
                NewMarkdownNote,
            ),
            item("context-group", "新建分组", &icons::GROUP, "G", Group),
            submenu(
                "context-sub-insert",
                "插入",
                &icons::PLUS,
                vec![
                    leaf("context-link", "添加网页链接…", &icons::LINK, "Ctrl+K", Link),
                    leaf(
                        "context-import",
                        "插入媒体或笔记…",
                        &icons::IMPORT,
                        "Ctrl+I",
                        Import,
                    ),
                    leaf(
                        "context-formula",
                        "插入 LaTeX 公式…",
                        &icons::TYPE,
                        "LaTeX",
                        Formula,
                    )
                    .separated(),
                    leaf(
                        "context-mermaid",
                        "插入 Mermaid 图表…",
                        &icons::FLOW_RIGHT,
                        "",
                        Mermaid,
                    ),
                    leaf("context-pdf", "插入 PDF 页面…", &icons::FILE, "", Pdf),
                ],
            ),
            submenu(
                "context-sub-mindmap",
                "脑图模式",
                &icons::MINDMAP,
                vec![
                    leaf(
                        "context-mm-toggle",
                        if s.mindmap_config().enabled {
                            "关闭脑图模式"
                        } else {
                            "开启脑图模式"
                        },
                        &icons::MINDMAP,
                        "Alt+M",
                        MindmapToggle,
                    ),
                    leaf(
                        "context-mm-layout",
                        "一键整理脑图布局",
                        &icons::FLOW_RIGHT,
                        "",
                        MindmapLayout,
                    ),
                    leaf(
                        "context-mm-export",
                        "导出脑图为 Markdown 大纲",
                        &icons::EXPORT,
                        "",
                        MindmapExportMd,
                    ),
                ],
            )
            .separated(),
            submenu("context-sub-tools", "画布工具", &icons::LAYERS, tools),
        ];

        if s.clipboard.is_some() || !s.copied_ink.is_empty() {
            list.push(
                item("context-paste", "粘贴到此处", &icons::PASTE, "Ctrl+V", Paste).separated(),
            );
        }
        list.extend([
            item("context-select-all", "全选", &icons::ALL, "Ctrl+A", SelectAll).separated(),
            item("context-fit", "适合窗口", &icons::FIT, "F", Fit),
            item(
                "context-settings",
                "偏好设置…",
                &icons::SETTINGS,
                "Ctrl+,",
                Command::Settings,
            ),
        ]);
        return list;
    }

    // 3) 选中卡片 / 分组 / 多选 / 笔迹：二级浮动菜单清晰分组
    let mut list = Vec::with_capacity(14);
    let mut group = false;
    let has_any_group = s
        .scene
        .selected_indices()
        .any(|i| matches!(s.scene.canvas.nodes()[i].kind, NodeKind::Group { .. }));
    let delete_label = if has_any_group {
        if s.delete_group_contents {
            "删除分组及组内内容"
        } else {
            "仅删除分组框（保留内容）"
        }
    } else {
        "删除"
    };
    let delete = item("context-delete", delete_label, &icons::DELETE, "Del", Delete).separated();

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
                list.push(item(
                    "context-open-link",
                    "打开网页",
                    &icons::EXTERNAL,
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
            list.push(item(
                "context-edit",
                name,
                &icons::EDIT,
                if group { "" } else { "Enter" },
                Edit,
            ));
        }
        if matches!(node.kind, NodeKind::File { .. }) && s.attachment(i).is_some() {
            list.push(item(
                "context-reveal-file",
                "在文件管理器中显示",
                &icons::FOLDER_SEARCH,
                "",
                RevealSelectedFile,
            ));
            list.push(item(
                "context-open-file",
                "用系统默认应用打开",
                &icons::EXTERNAL,
                "",
                OpenSelectedFile,
            ));
        }
        if !group {
            // 脑图操作二级菜单
            let mut mm_ops = vec![leaf(
                "context-mm-child",
                "创建子节点",
                &icons::MINDMAP,
                "Tab",
                MindmapChild,
            )];
            if crate::mindmap::has_parent(&s.scene.canvas, i) {
                mm_ops.push(leaf(
                    "context-mm-sibling",
                    "创建兄弟节点",
                    &icons::PLUS,
                    "Enter",
                    MindmapSibling,
                ));
            }
            if crate::mindmap::has_children(&s.scene.canvas, i) {
                mm_ops.push(leaf(
                    "context-mm-collapse",
                    if s.scene.mindmap_collapsed(i) {
                        "展开子树"
                    } else {
                        "折叠子树"
                    },
                    &icons::DOWN,
                    "Ctrl+/",
                    MindmapCollapse,
                ));
                mm_ops.push(leaf(
                    "context-mm-subtree",
                    "选中整棵子树",
                    &icons::ALL,
                    "",
                    MindmapSelectSubtree,
                ));
            }
            mm_ops.push(
                leaf(
                    "context-mm-layout",
                    "重新整理脑图布局",
                    &icons::ARRANGE,
                    "",
                    MindmapLayout,
                )
                .separated(),
            );
            if s.source(i).is_some() {
                mm_ops.push(leaf(
                    "context-mm-split",
                    "按 Markdown 标题拆分",
                    &icons::FLOW_RIGHT,
                    "",
                    MindmapSplitHeadings,
                ));
            }
            mm_ops.push(leaf(
                "context-mm-export-sub",
                "导出子树为 Markdown 大纲",
                &icons::EXPORT,
                "",
                MindmapExportSubtreeMd,
            ));
            list.push(submenu("context-sub-mindmap", "脑图操作", &icons::MINDMAP, mm_ops).separated());

            // 卡片增强二级菜单
            let mut card_ops = vec![
                leaf(
                    "context-card-fold",
                    if canvas_kit::fold::is_card_folded(node) {
                        "展开此卡片"
                    } else {
                        "折叠此卡片"
                    },
                    &icons::FOLD_CARD,
                    "",
                    CardFold,
                ),
                leaf(
                    "context-fit-content",
                    "贴合内容尺寸",
                    &icons::FIT_CONTENT,
                    "",
                    FitContent,
                ),
                leaf("context-auto-link", "按双链自动连线", &icons::LINK, "", AutoLink),
            ];
            if matches!(node.kind, NodeKind::File { .. }) {
                card_ops.push(leaf(
                    "context-backlinks",
                    "反向链接…",
                    &icons::LINK,
                    "Alt+B",
                    Backlinks,
                ));
            }
            if s.source(i).is_some()
                || matches!(node.kind, NodeKind::Link { .. })
                || s.attachment(i)
                    .is_some_and(|p| media_engine::MediaKind::of(p).is_some() || recorder::is_audio(p))
            {
                card_ops.push(
                    leaf("context-pin", "在独立窗口置顶", &icons::PIN, "", PinSelection)
                        .separated(),
                );
            }
            list.push(submenu("context-sub-card", "卡片增强", &icons::LAYERS, card_ops));

            // 共享与导出二级菜单
            let mut share_ops = vec![
                leaf(
                    "context-card-copy-png",
                    "复制为图片 (PNG)",
                    &icons::CAMERA,
                    "",
                    CardCopyPng,
                ),
                leaf(
                    "context-card-png",
                    "保存卡片图片 (PNG)",
                    &icons::CAMERA,
                    "PNG",
                    CardSavePng,
                ),
            ];
            match &node.kind {
                NodeKind::File { .. } => {
                    share_ops.push(
                        leaf(
                            "context-card-ref-copy",
                            "复制卡片引用",
                            &icons::LINK,
                            "",
                            CardCopyReference,
                        )
                        .separated(),
                    );
                    share_ops.push(leaf(
                        "context-card-ref-add",
                        "添加卡片引用",
                        &icons::COPY,
                        "",
                        CardAddReference,
                    ));
                }
                NodeKind::Link { .. } => {
                    share_ops.push(
                        leaf(
                            "context-card-link-copy",
                            "复制链接",
                            &icons::LINK,
                            "",
                            CardCopyReference,
                        )
                        .separated(),
                    );
                }
                NodeKind::Text { .. } if crate::cards::plain_text(node).is_some() => {
                    share_ops.push(
                        leaf(
                            "context-card-share-copy",
                            "转为共享笔记并复制引用",
                            &icons::LINK,
                            "",
                            CardShareCopy,
                        )
                        .separated(),
                    );
                    share_ops.push(leaf(
                        "context-card-share-mirror",
                        "转为共享笔记并添加引用卡片",
                        &icons::COPY,
                        "",
                        CardShareMirror,
                    ));
                }
                _ => {}
            }
            list.push(submenu(
                "context-sub-share",
                "共享与导出",
                &icons::EXPORT,
                share_ops,
            ));
        }
    } else if multi && !has_any_group {
        list.push(submenu(
            "context-sub-batch",
            "批量卡片增强",
            &icons::LAYERS,
            vec![
                leaf("context-card-fold", "折叠 / 展开所选卡片", &icons::FOLD_CARD, "", CardFold),
                leaf("context-fit-content", "贴合内容尺寸", &icons::FIT_CONTENT, "", FitContent),
                leaf("context-auto-link", "按双链自动连线", &icons::LINK, "", AutoLink),
                leaf(
                    "context-card-ref-copy-all",
                    "复制所选卡片引用",
                    &icons::LINK,
                    "",
                    CardCopyReference,
                )
                .separated(),
            ],
        ));
    }

    // 编组与排列二级菜单
    let mut layout_ops = Vec::new();
    if group && let Some(i) = first {
        let (name, glyph) = if s.scene.collapsed(i) {
            ("展开分组", &icons::RIGHT)
        } else {
            ("折叠分组", &icons::DOWN)
        };
        layout_ops.push(leaf("context-fold", name, glyph, "Enter", Command::Fold(i)));
        layout_ops.push(leaf(
            "context-contents",
            "选择组内对象",
            &icons::ALL,
            "",
            Command::Contents,
        ));
    }
    if group || multi || (first.is_some() && has_ink) || s.ink.selected_indices().nth(1).is_some() {
        layout_ops.push(leaf(
            "context-arrange",
            "排列与布局",
            &icons::ARRANGE,
            "Ctrl+Shift+L",
            Command::Arrange,
        ));
        layout_ops.push(leaf(
            "context-optimize-layout",
            "优化布局（避障与重排连线）",
            &icons::SPARKLES,
            "",
            OptimizeLayout,
        ));
    }
    if group {
        layout_ops.push(leaf(
            "context-ungroup",
            "取消分组（保留内容）",
            &icons::UNGROUP,
            "Ctrl+Shift+G",
            Command::Ungroup,
        ));
    } else if s.ink.has_grouped_selection() {
        layout_ops.push(leaf(
            "context-ungroup",
            "拆散笔迹组合",
            &icons::UNGROUP,
            "Ctrl+Shift+G",
            Command::Ungroup,
        ));
    }
    if first.is_none() && s.ink.can_group_selection() {
        layout_ops.push(leaf(
            "context-group",
            "将所选笔迹组合为一幅图",
            &icons::GROUP,
            "Ctrl+G",
            GroupSelection,
        ));
    }
    if first.is_none() && has_ink {
        layout_ops.push(leaf(
            "context-group-frame",
            "用画布分组框住笔迹",
            &icons::GROUP,
            "",
            GroupFrame,
        ));
    } else if multi || (first.is_some() && has_ink) {
        layout_ops.push(leaf(
            "context-group",
            "将所选对象编组",
            &icons::GROUP,
            "Ctrl+G",
            GroupSelection,
        ));
    }
    if layout_ops.len() > 1 {
        list.push(
            submenu("context-sub-layout", "编组与排列", &icons::ARRANGE, layout_ops).separated(),
        );
    } else if let Some(only) = layout_ops.pop() {
        list.push(Entry::Leaf(only).separated());
    }

    list.push(palette.separated());
    list.push(item("context-copy", "复制", &icons::COPY, "Ctrl+C", Copy).separated());
    list.push(item(
        "context-duplicate",
        "创建副本",
        &icons::DUPLICATE,
        "Ctrl+D",
        Duplicate,
    ));
    list.push(submenu(
        "context-sub-layer",
        "层级与隐藏",
        &icons::LAYERS,
        vec![
            leaf("context-front", "移到最上层", &icons::FRONT, "", Front),
            leaf("context-back", "移到最下层", &icons::BACK, "", Back),
            leaf("context-hide", "隐藏所选图层", &icons::EYE_OFF, "", HideSelection).separated(),
        ],
    ));
    list.push(delete);
    list
}

const PAD: f32 = 6.;
const DIVIDER: f32 = 7.;
const BORDER: f32 = 8.;
const MENU_W: f32 = 248.;
const SUB_W: f32 = 236.;

fn placement(at: Point, w: f32, h: f32, list: &[Entry]) -> (Rect, f32) {
    let width = MENU_W.min((w - 2. * BORDER).max(1.));
    let fixed = 2. * PAD + DIVIDER * list.iter().filter(|e| e.is_separated()).count() as f32;
    let line = ((h - 2. * BORDER - fixed) / list.len().max(1) as f32).clamp(20., 30.);
    let height = fixed + line * list.len() as f32;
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
    if !s.ready
        || s.exporting
        || s.confirm_close
        || s.tabs.confirm_close_tab.is_some()
        || s.prompt.is_some()
        || s.embed_editor.is_some()
    {
        return None;
    }
    let list = entries(s);
    let (r, line_h) = placement(at, w, h, &list);

    let mut active_sub: Option<(&'static str, f32, &[Item])> = None;
    let mut y_cursor = r.y as f32 + PAD;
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
        .shadow(7., 24., ink().alpha(0.17));

    for entry in &list {
        if entry.is_separated() {
            menu = menu.child(el().h(1.).my(3.).w_full().fill(outline()));
            y_cursor += DIVIDER;
        }
        let row_y = y_cursor;
        y_cursor += line_h;
        match entry {
            Entry::Leaf(leaf_item) => {
                menu = menu.child(leaf_item.view(line_h).on_hover_change(
                    |s: &mut State, entered, _| {
                        if entered && s.open_context_submenu.is_some() {
                            s.open_context_submenu = None;
                        }
                    },
                ));
            }
            Entry::Submenu {
                key,
                name,
                glyph,
                children,
                ..
            } => {
                let sub_key = *key;
                let expanded = s.open_context_submenu == Some(sub_key);
                if expanded {
                    active_sub = Some((sub_key, row_y, children.as_slice()));
                }
                menu = menu.child(
                    row()
                        .key(sub_key)
                        .role("menuitem")
                        .expanded(expanded)
                        .label(*name)
                        .help(*name)
                        .w_full()
                        .h(line_h)
                        .items_center()
                        .gap(10.)
                        .px(10.)
                        .radius(7.)
                        .focusable(true)
                        .cursor(Cursor::Pointer)
                        .fill(if expanded {
                            Color::srgb(0xe5efeb)
                        } else {
                            Color::TRANSPARENT
                        })
                        .hover(Color::srgb(0xe5efeb))
                        .on_hover_change(move |s: &mut State, entered, _| {
                            if entered {
                                s.open_context_submenu = Some(sub_key);
                            }
                        })
                        .on_press(move |s: &mut State| {
                            s.open_context_submenu = Some(sub_key);
                        })
                        .child(icon(glyph, 16.).color(accent()))
                        .child(
                            text(*name)
                                .grow(1.)
                                .font(TextStyle::new(13., 480.))
                                .color(ink()),
                        )
                        .child(icon(&icons::RIGHT, 13.).color(muted())),
                );
            }
        }
    }

    // 二级浮动子菜单作为主菜单的子节点挂载（不裁切），坐标相对主菜单偏移，
    // 这样主菜单与二级子菜单共同属于同一个 modal 命中域，点两者之外任意处立即关闭。
    if let Some((sub_key, trigger_y, children)) = active_sub {
        let sub_w = SUB_W.min((w - 2. * BORDER).max(120.));
        let sub_fixed =
            2. * PAD + DIVIDER * children.iter().filter(|c| c.section).count() as f32;
        let sub_line = ((h - 2. * BORDER - sub_fixed) / children.len().max(1) as f32).clamp(20., 30.);
        let sub_h = sub_fixed + sub_line * children.len() as f32;
        let right_x = r.x as f32 + r.width as f32 - 3.;
        let left_x = r.x as f32 - sub_w + 3.;
        let sub_x = if right_x + sub_w <= w - BORDER {
            right_x
        } else if left_x >= BORDER {
            left_x
        } else {
            (w - sub_w - BORDER).max(BORDER)
        };
        let sub_y = (trigger_y - PAD).clamp(BORDER, (h - sub_h - BORDER).max(BORDER));
        let mut sub_el = col()
            .key(format!("{sub_key}-panel"))
            .role("menu")
            .label("二级子菜单")
            .absolute(sub_x - r.x as f32, sub_y - r.y as f32)
            .size(sub_w, sub_h)
            .padding(PAD)
            .radius(13.)
            .border(1., outline())
            .fill(Color::WHITE)
            .shadow(8., 26., ink().alpha(0.19));
        for child in children {
            if child.section {
                sub_el = sub_el.child(el().h(1.).my(3.).w_full().fill(outline()));
            }
            sub_el = sub_el.child(child.view(sub_line));
        }
        menu = menu.child(sub_el);
    }

    let entries_for_keys = list;
    Some(
        menu.modal(true, |s: &mut State| {
            s.context_menu = None;
            s.open_context_submenu = None;
            s.pending_wire = None;
        })
        .modal_wheel_outside(true)
        .modal_secondary_repost(true)
        .key_layer(move |s: &mut State, event, tx| {
        if let Some(sub_key) = s.open_context_submenu
            && let Some(Entry::Submenu { children, .. }) =
                entries_for_keys.iter().find(|e| e.key() == sub_key)
        {
            let cur = children
                .iter()
                .position(|c| Some(c.key) == tx.focused());
            match event.key {
                Key::Escape | Key::Left => {
                    s.open_context_submenu = None;
                    tx.focus(sub_key, true);
                    return true;
                }
                Key::Up => {
                    let next = cur.map_or(children.len() - 1, |i| {
                        (i + children.len() - 1) % children.len()
                    });
                    tx.focus(children[next].key, true);
                    return true;
                }
                Key::Down => {
                    let next = cur.map_or(0, |i| (i + 1) % children.len());
                    tx.focus(children[next].key, true);
                    return true;
                }
                Key::Enter => {
                    children[cur.unwrap_or(0)].command.run(s, tx);
                    return true;
                }
                _ => {}
            }
        }
        let current = entries_for_keys
            .iter()
            .position(|e| Some(e.key()) == tx.focused());
        let len = entries_for_keys.len();
        let next = match event.key {
            Key::Escape => {
                s.context_menu = None;
                s.open_context_submenu = None;
                s.pending_wire = None;
                return true;
            }
            Key::Right => {
                if let Some(Entry::Submenu { key, children, .. }) =
                    current.and_then(|i| entries_for_keys.get(i))
                {
                    s.open_context_submenu = Some(*key);
                    if let Some(first_child) = children.first() {
                        tx.focus(first_child.key, true);
                    }
                    return true;
                }
                return false;
            }
            Key::Up => {
                s.open_context_submenu = None;
                current.map_or(len - 1, |i| (i + len - 1) % len)
            }
            Key::Down => {
                s.open_context_submenu = None;
                current.map_or(0, |i| (i + 1) % len)
            }
            Key::Home => 0,
            Key::End => len - 1,
            Key::Enter => {
                match &entries_for_keys[current.unwrap_or(0)] {
                    Entry::Leaf(item) => item.command.run(s, tx),
                    Entry::Submenu { key, children, .. } => {
                        s.open_context_submenu = Some(*key);
                        if let Some(first_child) = children.first() {
                            tx.focus(first_child.key, true);
                        }
                    }
                }
                return true;
            }
            _ => return false,
        };
        tx.focus(entries_for_keys[next].key(), true);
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
        entries(s).iter().any(|e| match e {
            Entry::Leaf(i) => i.key == key,
            Entry::Submenu { key: k, children, .. } => {
                *k == key || children.iter().any(|c| c.key == key)
            }
        })
    }

    #[test]
    fn menu_flips_near_the_edge_without_moving_the_creation_point() {
        let mut s = state();
        s.camera = Camera::new(Point::new(40., 20.), 2.);
        let world = s.menu_world().unwrap();
        let mut rt = menu_runtime(s);
        let [x, y, w, h] = rt.presented("context-menu").unwrap().0;
        assert!(x >= BORDER && y >= BORDER && x + w <= 720. - BORDER && y + h <= 500. - BORDER);
        assert!(x < 711. && y < 492.);
        let (ix, iy) = rt.find("context-note").unwrap();
        rt.pointer_down(ix, iy);
        rt.pointer_up(ix, iy);
        rt.frame(1. / 60.);
        assert!(rt.state.context_menu.is_none());
        let note = &rt.state.scene.canvas.nodes()[0];
        let center = Point::new(
            note.x as f64 + note.width as f64 / 2.,
            note.y as f64 + note.height as f64 / 2.,
        );
        assert!(center.distance(world) <= 1.);
    }

    #[test]
    fn context_submenu_expands_and_flips_inside_viewport() {
        let mut s = state();
        s.context_menu = Some(Point::new(120., 120.));
        let mut rt = menu_runtime(s);
        let (sx, sy) = rt.find("context-sub-insert").unwrap();
        rt.pointer_down(sx, sy);
        rt.pointer_up(sx, sy);
        rt.frame(1. / 60.);
        assert_eq!(rt.state.open_context_submenu, Some("context-sub-insert"));
        let [x, y, w, h] = rt.presented("context-sub-insert-panel").unwrap().0;
        assert!(x >= BORDER && y >= BORDER && x + w <= 720. - BORDER && y + h <= 500. - BORDER);
        assert!(rt.find("context-formula").is_some());

        // 右下边缘弹出时二级子菜单自动向左翻转
        let mut s2 = state();
        s2.context_menu = Some(Point::new(700., 460.));
        s2.open_context_submenu = Some("context-sub-insert");
        let rt2 = menu_runtime(s2);
        let main = rt2.presented("context-menu").unwrap().0;
        let sub = rt2.presented("context-sub-insert-panel").unwrap().0;
        assert!(
            sub[0] < main[0],
            "靠右时二级子菜单应向左展开: main={main:?} sub={sub:?}"
        );
        assert!(sub[0] >= BORDER && sub[0] + sub[2] <= 720. - BORDER);
    }

    #[test]
    fn menu_adapts_to_blank_node_group_edge_and_ink_selections() {
        let mut s = state();
        assert!(has(&s, "context-note") && has(&s, "context-new-md") && has(&s, "context-settings"));
        assert!(!has(&s, "context-delete"));
        s.scene.add(Node::new(
            "g",
            0,
            0,
            200,
            160,
            NodeKind::Group {
                label: Some("组".into()),
                background: None,
                background_style: None,
            },
        ));
        assert!(has(&s, "context-fold") && has(&s, "context-ungroup") && has(&s, "context-optimize-layout"));
        let mut file_node = Node::new(
            "f",
            10,
            10,
            200,
            120,
            NodeKind::File {
                file: "a.md".into(),
                subpath: None,
            },
        );
        file_node.id = "f".into();
        let fi = s.scene.add(file_node);
        s.links.insert("a.md".into(), std::path::PathBuf::from("mock/a.md"));
        s.scene.select(fi);
        assert!(has(&s, "context-reveal-file") && has(&s, "context-open-file"));

        s.scene.canvas.edges_mut().push(Edge::new("e", "g", "f"));
        s.scene.select_edge(0);
        assert!(has(&s, "context-sub-edge-shape") && has(&s, "context-sub-edge-dash") && has(&s, "context-sub-edge-thick"));
        assert!(has(&s, "context-edge-dash-solid") && has(&s, "context-edge-thick-thicker"));

        s.scene.clear_selection();
        s.ink = Ink::new(vec![Stroke::new(
            "s1",
            Brush::Pen,
            "#22675e",
            2.,
            1.,
            vec![Sample::new(Point::new(10., 10.), None, 0.)],
        )]);
        s.ink.select_all();
        assert!(has(&s, "context-group-frame") && has(&s, "context-delete"));
    }

    #[test]
    fn keyboard_navigates_and_dismisses_menu_and_submenus() {
        let mut rt = menu_runtime(state());
        rt.key(KeyEvent {
            key: Key::Down,
            mods: Mods::default(),
        });
        rt.frame(1. / 60.);
        assert!(rt.state.context_menu.is_some());
        rt.key(KeyEvent {
            key: Key::Escape,
            mods: Mods::default(),
        });
        rt.frame(1. / 60.);
        assert!(rt.state.context_menu.is_none());
    }
}
