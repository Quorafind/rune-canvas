//! 桌面端居中分 Tab 偏好设置弹窗与可展开下拉菜单控件。
//! 与 `obsidian/settings.js`、`web/preferences.js` 保持完整对齐，所有枚举设置均采用可展开下拉菜单。

use super::{Layout, State, stepper};
use crate::{
    icons,
    paint::ink,
    preferences::{
        DropArrangeMode, DropGroupMode, GridStyle, NewCanvasFormat, NewNoteLocation, Preferences,
        SaveMode,
    },
    state::{Action, EditEnterMode, WheelMode},
    themes::{ThemeColors, ThemeId},
};
use rune::{
    Color, Cursor, El, Icon, ScrollSpec, TextStyle, Tx, col, el, icon, row, text, text_input,
    tok::motion,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum SettingsTab {
    #[default]
    General,
    Appearance,
    Interaction,
    Layout,
    Mindmap,
}

impl SettingsTab {
    pub const ALL: [Self; 5] = [
        Self::General,
        Self::Appearance,
        Self::Interaction,
        Self::Layout,
        Self::Mindmap,
    ];

    pub const fn key(self) -> &'static str {
        match self {
            Self::General => "settings-tab-general",
            Self::Appearance => "settings-tab-appearance",
            Self::Interaction => "settings-tab-interaction",
            Self::Layout => "settings-tab-layout",
            Self::Mindmap => "settings-tab-mindmap",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::General => "常规与保存",
            Self::Appearance => "外观与网格",
            Self::Interaction => "视图与交互",
            Self::Layout => "对齐与布局",
            Self::Mindmap => "脑图模式",
        }
    }

    pub fn glyph(self) -> &'static Icon {
        match self {
            Self::General => &icons::SAVE,
            Self::Appearance => &icons::PALETTE,
            Self::Interaction => &icons::SLIDERS,
            Self::Layout => &icons::ARRANGE,
            Self::Mindmap => &icons::MINDMAP,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DropdownId {
    NewFormat,
    SaveMode,
    NewNoteLocation,
    DefaultTheme,
    GridStyle,
    WheelMode,
    MarqueeMode,
    ResizeMode,
    EditEnterMode,
    ArrangeOrder,
    DropArrangeMode,
    DropGroupMode,
    MindmapDirection,
}

pub(super) fn button(s: &State, ui: Layout) -> El {
    ui.cell("settings", "偏好设置  Ctrl+,", Some(s.settings_open))
        .expanded(s.settings_open)
        .on_press(|s: &mut State| {
            let next = !s.settings_open;
            s.close_popovers();
            s.backlinks.close();
            s.settings_open = next;
        })
        .child(icon(&icons::SETTINGS, 19.).color(if s.settings_open {
            Color::WHITE
        } else {
            ink()
        }))
}

/// 现代分组卡片容器：上方柔和中性分组标题，下方圆角卡片容纳同组设置项并以 1px 细线自然分隔。
fn settings_group(title: &'static str, th: &ThemeColors, rows: Vec<El>) -> El {
    let mut card = col()
        .w_full()
        .radius(12.)
        .fill(th.paper().alpha(0.58))
        .border(1., th.line().alpha(0.85));
    for (idx, item) in rows.into_iter().enumerate() {
        if idx > 0 {
            card = card.child(
                el().w_full()
                    .px(16.)
                    .child(el().w_full().h(1.).fill(th.line().alpha(0.55))),
            );
        }
        card = card.child(item);
    }
    col()
        .w_full()
        .gap(8.)
        .child(
            text(title)
                .pl(4.)
                .font(TextStyle::new(12., 500.))
                .color(th.dim()),
        )
        .child(card)
}

fn setting_row(
    title: &'static str,
    desc: &'static str,
    disabled: bool,
    th: &ThemeColors,
    control: El,
) -> El {
    let mut r = row()
        .w_full()
        .py(12.)
        .px(16.)
        .gap(16.)
        .items_center()
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .gap(4.)
                .child(
                    text(title)
                        .font(TextStyle::new(13.5, 450.))
                        .color(if disabled { th.dim() } else { th.ink() }),
                )
                .child(
                    text(desc)
                        .font(TextStyle::new(12., 400.).lh(17.5))
                        .color(th.dim().alpha(0.88))
                        .wrap(),
                ),
        )
        .child(control);
    if disabled {
        r = r.opacity(0.48);
    }
    r
}

fn toggle_row(
    key: &'static str,
    title: &'static str,
    desc: &'static str,
    on: bool,
    disabled: bool,
    th: &ThemeColors,
    action: fn(&mut State),
) -> El {
    let knob = el()
        .key(format!("{key}-knob"))
        .absolute(if on { 18. } else { 2. }, 2.)
        .size(18., 18.)
        .radius(9.)
        .fill(Color::WHITE)
        .motion(motion::SNAPPY);
    let mut switch = el()
        .key(key)
        .role("switch")
        .checked(on)
        .focusable(!disabled)
        .label(title)
        .help(desc)
        .size(38., 22.)
        .radius(11.)
        .fill(if on { th.accent() } else { th.line() })
        .motion(motion::SNAPPY)
        .child(knob);
    if !disabled {
        switch = switch.cursor(Cursor::Pointer).on_press(action);
    }
    setting_row(title, desc, disabled, th, switch)
}

#[derive(Clone, Copy)]
enum NumberField {
    SaveDelay,
    GridSize,
    WheelSpeed,
    GuideTolerance,
    ArrangeGap,
    ArrangePadding,
    ArrangeColumns,
    MindmapHGap,
    MindmapVGap,
    MindmapNodeW,
    MindmapNodeH,
}

impl NumberField {
    fn adjust(self, s: &mut State, dir: i64, fine: bool, fast: bool) {
        match self {
            Self::SaveDelay => {
                let step = if !fine && fast { 10 } else { 1 };
                s.auto_save_delay = s.auto_save_delay.saturating_add(step * dir).clamp(2, 120);
            }
            Self::GridSize => {
                let step = if fine { 1 } else if fast { 16 } else { 4 };
                s.scene.snap.grid_size = s
                    .scene
                    .snap
                    .grid_size
                    .saturating_add(step * dir)
                    .clamp(4, 160);
            }
            Self::WheelSpeed => {
                let step = if fine { 5 } else if fast { 25 } else { 10 };
                s.wheel_speed = s.wheel_speed.saturating_add(step * dir).clamp(40, 250);
            }
            Self::GuideTolerance => {
                let step = if !fine && fast { 4 } else { 1 };
                s.scene.snap.guide_tolerance = s
                    .scene
                    .snap
                    .guide_tolerance
                    .saturating_add(step * dir)
                    .clamp(2, 24);
            }
            Self::ArrangeGap => {
                let step = if fine { 1 } else if fast { 32 } else { 4 };
                s.arrange_options.gap = s
                    .arrange_options
                    .gap
                    .saturating_add(step * dir)
                    .clamp(0, 512);
            }
            Self::ArrangePadding => {
                let step = if fine { 1 } else if fast { 32 } else { 4 };
                s.arrange_options.padding = s
                    .arrange_options
                    .padding
                    .saturating_add(step * dir)
                    .clamp(0, 512);
            }
            Self::ArrangeColumns => {
                let step = if !fine && fast { 5 } else { 1 };
                let cur = s.arrange_options.columns.min(100) as i64;
                s.arrange_options.columns = cur.saturating_add(step * dir).clamp(0, 100) as usize;
            }
            Self::MindmapHGap => {
                let step = if fine { 4 } else if fast { 40 } else { 10 };
                s.mindmap.horizontal_gap = s
                    .mindmap
                    .horizontal_gap
                    .saturating_add(step * dir)
                    .clamp(40, 480);
            }
            Self::MindmapVGap => {
                let step = if fine { 2 } else if fast { 24 } else { 6 };
                s.mindmap.vertical_gap = s
                    .mindmap
                    .vertical_gap
                    .saturating_add(step * dir)
                    .clamp(12, 240);
            }
            Self::MindmapNodeW => {
                let step = if fine { 4 } else if fast { 40 } else { 16 };
                s.mindmap.node_width = s
                    .mindmap
                    .node_width
                    .saturating_add(step * dir)
                    .clamp(120, 640);
            }
            Self::MindmapNodeH => {
                let step = if fine { 4 } else if fast { 32 } else { 8 };
                s.mindmap.node_height = s
                    .mindmap
                    .node_height
                    .saturating_add(step * dir)
                    .clamp(48, 420);
            }
        }
        s.persist_preferences();
    }

    fn row(self, s: &State, disabled: bool, th: &ThemeColors) -> El {
        let (key, title, desc, hint, value) = match self {
            Self::SaveDelay => (
                "settings-auto-save-delay",
                "自动保存等待时间",
                "停止编辑后等待 2 至 120 秒再自动写入",
                "2–120 秒，Shift 快调",
                format!("{}s", s.auto_save_delay),
            ),
            Self::GridSize => (
                "settings-grid-size",
                "网格间距",
                "画布背景网格与吸附对齐的步长（4 至 160 px）",
                "Alt 微调 1，Shift 快调 16",
                format!("{}px", s.scene.snap.grid_size),
            ),
            Self::WheelSpeed => (
                "settings-wheel-speed",
                "滚轮灵敏度",
                "调整鼠标滚轮平移与缩放的速度比例（40% 至 250%）",
                "Alt 微调 5%，Shift 快调 25%",
                format!("{}%", s.wheel_speed),
            ),
            Self::GuideTolerance => (
                "settings-guide-tolerance",
                "对齐容差",
                "触发边缘和中心吸附的距离阈值（2 至 24 px）",
                "2–24 像素，Shift 快调",
                format!("{}px", s.scene.snap.guide_tolerance),
            ),
            Self::ArrangeGap => (
                "settings-arrange-gap",
                "默认对象间距",
                "自动排列或批量拖入时保留的对象间距（0 至 512 px）",
                "Alt 微调 1，Shift 快调 32",
                format!("{}px", s.arrange_options.gap),
            ),
            Self::ArrangePadding => (
                "settings-arrange-padding",
                "默认组内边距",
                "自动调整组框或批量自动分组时保留的内边距（0 至 512 px）",
                "Alt 微调 1，Shift 快调 32",
                format!("{}px", s.arrange_options.padding),
            ),
            Self::ArrangeColumns => (
                "settings-arrange-columns",
                "默认布局列数",
                "用于网格与瀑布流排列，设为自动时按元素数量均衡分列",
                "0 为自动，最多 100 列",
                if s.arrange_options.columns == 0 {
                    "自动".to_owned()
                } else {
                    format!("{} 列", s.arrange_options.columns)
                },
            ),
            Self::MindmapHGap => (
                "settings-mm-hgap",
                "脑图水平间距",
                "父节点与子节点之间的默认水平距离（40 至 480 px）",
                "40–480 px，Shift 快调",
                format!("{}px", s.mindmap.horizontal_gap),
            ),
            Self::MindmapVGap => (
                "settings-mm-vgap",
                "脑图垂直间距",
                "同级兄弟节点之间的默认垂直距离（12 至 240 px）",
                "12–240 px，Shift 快调",
                format!("{}px", s.mindmap.vertical_gap),
            ),
            Self::MindmapNodeW => (
                "settings-mm-node-w",
                "脑图默认节点宽度",
                "脑图模式下新建子/兄弟节点的默认宽度（120 至 640 px）",
                "120–640 px，Shift 快调",
                format!("{}px", s.mindmap.node_width),
            ),
            Self::MindmapNodeH => (
                "settings-mm-node-h",
                "脑图默认节点高度",
                "脑图模式下新建子/兄弟节点的默认高度（48 至 420 px）",
                "48–420 px，Shift 快调",
                format!("{}px", s.mindmap.node_height),
            ),
        };
        let ctrl = el().w(124.).child(stepper(
            key,
            title,
            hint,
            value,
            32.,
            move |s, dir, tx| {
                if disabled {
                    return;
                }
                let mods = tx.mods();
                self.adjust(s, dir, mods.alt, mods.shift);
            },
        ));
        setting_row(title, desc, disabled, th, ctrl)
    }
}

/// 统一的可展开下拉菜单控件：点击触发器在下方平滑展开完整选项列表（带当前勾选 ✓），绝不盲点循环切换。
#[allow(clippy::too_many_arguments)]
fn dropdown_row<T: Copy + PartialEq + 'static>(
    s: &State,
    id: DropdownId,
    trigger_key: &'static str,
    title: &'static str,
    desc: &'static str,
    current_label: &'static str,
    current: T,
    options: &[(T, &'static str, &'static str)],
    disabled: bool,
    th: &ThemeColors,
    on_select: fn(&mut State, T),
) -> El {
    let open = !disabled && s.open_dropdown == Some(id);
    let mut trigger = row()
        .key(trigger_key)
        .role("button")
        .expanded(open)
        .focusable(!disabled)
        .label(format!("{title}：{current_label}"))
        .help("点击展开下拉菜单选择")
        .w(212.)
        .h(32.)
        .px(11.)
        .gap(8.)
        .items_center()
        .radius(8.)
        .fill(if open { th.hover() } else { th.card() })
        .border(
            if open { 1.3 } else { 1. },
            if open { th.accent() } else { th.line() },
        )
        .child(
            text(current_label)
                .font(TextStyle::new(12.5, 450.))
                .color(if open { th.accent() } else { th.ink() })
                .truncate()
                .grow(1.),
        )
        .child(
            icon(if open { &icons::UP } else { &icons::DOWN }, 13.)
                .color(if open { th.accent() } else { th.dim() }),
        );
    if !disabled {
        trigger = trigger.hover(th.hover()).cursor(Cursor::Pointer).on_press(
            move |s: &mut State| {
                s.open_dropdown = if s.open_dropdown == Some(id) {
                    None
                } else {
                    Some(id)
                };
            },
        );
    }

    let mut block = col()
        .key(format!("{trigger_key}-block"))
        .w_full()
        .child(setting_row(title, desc, disabled, th, trigger));

    if open {
        let mut menu = col()
            .key(format!("{trigger_key}-menu"))
            .role("listbox")
            .label(format!("{title}选项"))
            .w_full()
            .padding(6.)
            .gap(2.)
            .radius(10.)
            .fill(th.card())
            .border(1., th.accent().alpha(0.45))
            .shadow(4., 16., th.ink().alpha(0.1));
        for &(val, opt_code, opt_label) in options {
            let selected = val == current;
            menu = menu.child(
                row()
                    .key(format!("{trigger_key}-{opt_code}"))
                    .role("option")
                    .checked(selected)
                    .focusable(true)
                    .label(opt_label)
                    .w_full()
                    .h(32.)
                    .px(10.)
                    .gap(8.)
                    .items_center()
                    .radius(7.)
                    .fill(if selected {
                        th.accent().alpha(0.1)
                    } else {
                        Color::TRANSPARENT
                    })
                    .hover(if selected {
                        th.accent().alpha(0.14)
                    } else {
                        th.paper()
                    })
                    .cursor(Cursor::Pointer)
                    .on_press(move |s: &mut State| {
                        on_select(s, val);
                        s.open_dropdown = None;
                        s.persist_preferences();
                    })
                    .child(
                        text(opt_label)
                            .font(TextStyle::new(12.5, if selected { 500. } else { 400. }))
                            .color(if selected { th.accent() } else { th.ink() })
                            .truncate()
                            .grow(1.),
                    )
                    .child(if selected {
                        icon(&icons::CHECK, 14.).color(th.accent())
                    } else {
                        el().size(14., 14.)
                    }),
            );
        }
        block = block.child(el().w_full().px(16.).pb(12.).child(menu));
    }
    block
}

fn action_button(
    key: &'static str,
    label: &'static str,
    glyph: &'static Icon,
    primary: bool,
    disabled: bool,
    th: &ThemeColors,
    on_press: fn(&mut State, &mut Tx),
) -> El {
    let mut btn = row()
        .key(key)
        .role("button")
        .label(label)
        .help(label)
        .focusable(!disabled)
        .h(32.)
        .px(12.)
        .gap(6.)
        .items_center()
        .radius(8.)
        .fill(if primary { th.accent() } else { th.card() })
        .border(1., if primary { th.accent() } else { th.line() })
        .child(icon(glyph, 14.).color(if primary { Color::WHITE } else { th.accent() }))
        .child(
            text(label)
                .font(TextStyle::new(12.5, 450.))
                .color(if primary { Color::WHITE } else { th.ink() }),
        );
    if disabled {
        btn = btn.opacity(0.45);
    } else {
        btn = btn
            .hover(if primary {
                th.accent_hover()
            } else {
                th.hover()
            })
            .cursor(Cursor::Pointer)
            .on_press(on_press);
    }
    btn
}

fn current_file_card(s: &State, th: &ThemeColors) -> El {
    let has_path = s.path.is_some();
    let unsaved = s.dirty || !has_path;
    let path_display = s
        .path
        .as_deref()
        .map(crate::storage::display_path)
        .unwrap_or_else(|| "当前画布尚未保存到磁盘，按 Ctrl+S 保存后即可定位文件位置".to_owned());
    let badge_color = if unsaved {
        Color::srgb(0xbf713d)
    } else {
        th.accent()
    };
    col()
        .key("settings-current-file")
        .w_full()
        .padding(16.)
        .gap(10.)
        .radius(12.)
        .fill(th.paper().alpha(0.65))
        .border(1., th.line().alpha(0.85))
        .child(
            row()
                .w_full()
                .items_center()
                .gap(8.)
                .child(icon(&icons::FILE, 15.).color(th.accent()))
                .child(
                    text(s.title.clone())
                        .font(TextStyle::new(14., 500.))
                        .color(th.ink())
                        .truncate()
                        .grow(1.),
                )
                .child(
                    el().h(22.)
                        .px(8.)
                        .radius(11.)
                        .fill(badge_color.alpha(0.12))
                        .center()
                        .child(
                            text(if unsaved { "未保存" } else { "已保存" })
                                .font(TextStyle::new(11.5, 450.))
                                .color(badge_color),
                        ),
                ),
        )
        .child(
            text(path_display)
                .font(TextStyle::new(12., 400.).lh(17.))
                .color(th.dim())
                .truncate_middle(),
        )
        .child(
            row()
                .w_full()
                .gap(10.)
                .pt(2.)
                .child(action_button(
                    "settings-reveal-file",
                    "打开所在位置",
                    &icons::FOLDER_SEARCH,
                    true,
                    !has_path,
                    th,
                    |s, tx| s.reveal_current_file(tx),
                ))
                .child(action_button(
                    "settings-copy-path",
                    "复制路径",
                    &icons::COPY,
                    false,
                    !has_path,
                    th,
                    |s, tx| s.copy_current_path(tx),
                )),
        )
}

fn theme_card(id: ThemeId, active: bool, th: &ThemeColors) -> El {
    let tc = id.colors();
    let mut dots = row().gap(2.);
    for &rgb in &tc.palette {
        dots = dots.child(el().size(4.5, 4.5).radius(2.25).fill(Color::srgb(rgb)));
    }
    let preview = col()
        .size(38., 22.)
        .padding(2.5)
        .gap(2.5)
        .radius(5.)
        .fill(tc.paper())
        .border(0.8, tc.line())
        .child(
            row()
                .w_full()
                .h(6.)
                .px(2.)
                .items_center()
                .radius(2.)
                .fill(tc.card())
                .border(0.5, tc.line())
                .child(el().size(3.5, 3.5).radius(1.75).fill(tc.accent())),
        )
        .child(dots);
    row()
        .key(format!("settings-theme-{}", id.code()))
        .role("button")
        .checked(active)
        .focusable(true)
        .label(format!("切换当前画布配色为{}", id.name()))
        .help("保存为当前画布专属主题（随画布保存，可撤销）")
        .grow(1.)
        .min_w(0.)
        .h(38.)
        .px(8.)
        .gap(7.)
        .items_center()
        .radius(10.)
        .fill(if active { th.hover() } else { th.card() })
        .hover(th.hover())
        .border(
            if active { 1.5 } else { 1. },
            if active { th.accent() } else { th.line() },
        )
        .cursor(Cursor::Pointer)
        .on_press(move |s: &mut State| s.set_board_theme(Some(id)))
        .child(preview)
        .child(
            text(id.name())
                .font(TextStyle::new(12., if active { 500. } else { 400. }))
                .color(if active { th.accent() } else { th.ink() })
                .truncate(),
        )
}

fn board_theme_picker(s: &State, th: &ThemeColors) -> El {
    let active = s.active_theme_id();
    let has_board = s.board_theme().is_some();
    let mut meta = row()
        .w_full()
        .items_center()
        .gap(8.)
        .pl(4.)
        .child(
            text("当前画布专属主题")
                .font(TextStyle::new(12., 500.))
                .color(th.dim()),
        )
        .child(
            el().h(20.)
                .px(8.)
                .radius(10.)
                .fill(th.paper())
                .border(0.8, th.line())
                .center()
                .child(
                    text(if has_board { "专属覆盖" } else { "跟随全局默认" })
                        .font(TextStyle::new(11., 450.))
                        .color(th.dim()),
                ),
        )
        .child(el().grow(1.));
    if has_board {
        meta = meta.child(
            el().key("settings-theme-follow")
                .role("button")
                .focusable(true)
                .label("恢复跟随全局默认主题")
                .h(24.)
                .px(9.)
                .radius(7.)
                .fill(th.accent().alpha(0.1))
                .hover(th.accent().alpha(0.16))
                .cursor(Cursor::Pointer)
                .center()
                .on_press(|s: &mut State| s.set_board_theme(None))
                .child(
                    text("恢复跟随全局")
                        .font(TextStyle::new(11.5, 450.))
                        .color(th.accent()),
                ),
        );
    }
    let mut card = col()
        .w_full()
        .padding(12.)
        .gap(8.)
        .radius(12.)
        .fill(th.paper().alpha(0.58))
        .border(1., th.line().alpha(0.85));
    for (row_i, chunk) in ThemeId::ALL.chunks(4).enumerate() {
        let mut line = row()
            .key(format!("settings-theme-row-{row_i}"))
            .w_full()
            .gap(8.);
        for &id in chunk {
            line = line.child(theme_card(id, id == active, th));
        }
        card = card.child(line);
    }
    col()
        .key("settings-theme-grid")
        .w_full()
        .gap(8.)
        .child(meta)
        .child(card)
}

fn general_tab(s: &State, th: &ThemeColors) -> El {
    let format_opts: Vec<_> = NewCanvasFormat::ALL
        .iter()
        .map(|&f| (f, f.code(), f.label()))
        .collect();
    let save_opts: Vec<_> = SaveMode::ALL
        .iter()
        .map(|&m| (m, m.code(), m.label()))
        .collect();
    let note_loc_opts: Vec<_> = NewNoteLocation::ALL
        .iter()
        .map(|&l| (l, l.code(), l.label()))
        .collect();

    let asset_label = s
        .asset_root
        .as_deref()
        .map(crate::storage::display_path)
        .unwrap_or_else(|| "默认（跟随当前画布所在目录）".to_owned());

    let sub_disabled = s.prefs.new_note_location != NewNoteLocation::CanvasSubfolder;
    let folder_disabled = s.prefs.new_note_location != NewNoteLocation::CustomFolder;

    let subfolder_input = text_input(&s.note_subfolder_input, TextStyle::new(12.5, 400.).lh(22.))
        .single_line()
        .key("settings-note-subfolder")
        .label("当前画布下的子文件夹名")
        .placeholder("cards 或 {canvas}", th.dim())
        .color(th.ink())
        .caret(th.accent(), th.accent().alpha(0.18))
        .w(212.)
        .h(32.)
        .px(10.)
        .radius(8.)
        .fill(th.card())
        .border(1., th.line())
        .on_edit(|s: &mut State| &mut s.note_subfolder_input)
        .on_input_change(|s: &mut State, _| {
            s.prefs.new_note_subfolder =
                crate::preferences::normalize_folder_pref(&s.note_subfolder_input.text, "cards");
            s.persist_preferences();
        });

    let folder_input = text_input(&s.note_folder_input, TextStyle::new(12.5, 400.).lh(22.))
        .single_line()
        .key("settings-note-folder")
        .label("指定固定笔记文件夹")
        .placeholder("例如：Notes/Canvas", th.dim())
        .color(th.ink())
        .caret(th.accent(), th.accent().alpha(0.18))
        .w(212.)
        .h(32.)
        .px(10.)
        .radius(8.)
        .fill(th.card())
        .border(1., th.line())
        .on_edit(|s: &mut State| &mut s.note_folder_input)
        .on_input_change(|s: &mut State, _| {
            s.prefs.new_note_folder =
                crate::preferences::normalize_folder_pref(&s.note_folder_input.text, "");
            s.persist_preferences();
        });

    let mut asset_btns = row().gap(8.).items_center().child(action_button(
        "settings-asset-root",
        "选择目录…",
        &icons::OPEN,
        false,
        false,
        th,
        |s, tx| s.asset_root_dialog(tx),
    ));
    if s.asset_root.is_some() {
        asset_btns = asset_btns.child(action_button(
            "settings-asset-root-clear",
            "恢复默认",
            &icons::CLOSE,
            false,
            false,
            th,
            |s, _| s.set_asset_root(None),
        ));
    }

    let asset_row = row()
        .w_full()
        .py(12.)
        .px(16.)
        .gap(16.)
        .items_center()
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .gap(4.)
                .child(
                    text("附件查找根目录（如 Obsidian 库目录）")
                        .font(TextStyle::new(13.5, 450.))
                        .color(th.ink()),
                )
                .child(
                    text(asset_label)
                        .font(TextStyle::new(12., 400.).lh(17.5))
                        .color(th.dim().alpha(0.88))
                        .truncate_middle(),
                ),
        )
        .child(asset_btns);

    col()
        .w_full()
        .gap(20.)
        .child(current_file_card(s, th))
        .child(settings_group(
            "新建与保存",
            th,
            vec![
                dropdown_row(
                    s,
                    DropdownId::NewFormat,
                    "settings-new-format",
                    "默认画布格式",
                    "用于未命名画布首次保存，已打开的文件保留原格式",
                    s.new_format.label(),
                    s.new_format,
                    &format_opts,
                    false,
                    th,
                    |s, v| s.new_format = v,
                ),
                dropdown_row(
                    s,
                    DropdownId::SaveMode,
                    "settings-save-mode",
                    "保存方式",
                    "控制何时自动写入已保存的画布与编辑过的笔记",
                    s.save_mode.label(),
                    s.save_mode,
                    &save_opts,
                    false,
                    th,
                    |s, v| s.set_save_mode(v),
                ),
                NumberField::SaveDelay.row(s, s.save_mode != SaveMode::Idle, th),
                toggle_row(
                    "settings-save-on-close",
                    "关闭画布或标签时自动保存",
                    "关闭已有磁盘文件的标签页或退出应用前自动保存修改，不再弹窗打断",
                    s.save_on_close,
                    false,
                    th,
                    |s| {
                        s.save_on_close = !s.save_on_close;
                        s.persist_preferences();
                    },
                ),
            ],
        ))
        .child(settings_group(
            "库目录与笔记存放",
            th,
            vec![
                asset_row,
                dropdown_row(
                    s,
                    DropdownId::NewNoteLocation,
                    "settings-new-note-location",
                    "新建 / 共享笔记存放位置",
                    "在画布中新建 Markdown 笔记或将文本卡片转为共享笔记时的默认目录",
                    s.prefs.new_note_location.label(),
                    s.prefs.new_note_location,
                    &note_loc_opts,
                    false,
                    th,
                    |s, v| s.prefs.new_note_location = v,
                ),
                setting_row(
                    "当前画布下的子文件夹名",
                    "支持使用 {canvas} 代表当前画布同名子文件夹（仅子文件夹模式生效）",
                    sub_disabled,
                    th,
                    subfolder_input,
                ),
                setting_row(
                    "指定固定文件夹（相对路径）",
                    "相对于附件根目录（或当前画布目录）；留空则放在根目录",
                    folder_disabled,
                    th,
                    folder_input,
                ),
            ],
        ))
}

fn appearance_tab(s: &State, th: &ThemeColors) -> El {
    let theme_opts: Vec<_> = ThemeId::ALL
        .iter()
        .map(|&t| (t, t.code(), t.name()))
        .collect();
    let grid_opts: Vec<_> = GridStyle::ALL
        .iter()
        .map(|&g| (g, g.code(), g.label()))
        .collect();

    col()
        .w_full()
        .gap(20.)
        .child(board_theme_picker(s, th))
        .child(settings_group(
            "全局默认外观",
            th,
            vec![
                dropdown_row(
                    s,
                    DropdownId::DefaultTheme,
                    "settings-default-theme",
                    "默认配色主题",
                    "适用于未指定专属主题的所有画布，且不改写 1–6 号预设色值",
                    s.default_theme.name(),
                    s.default_theme,
                    &theme_opts,
                    false,
                    th,
                    |s, v| {
                        s.default_theme = v;
                        s.sync_theme_grid();
                    },
                ),
                toggle_row(
                    "settings-minimap-visible",
                    "默认显示右下角小地图",
                    "控制画布导航缩略图是否默认常驻显示",
                    s.minimap_visible,
                    false,
                    th,
                    |s| {
                        s.minimap_visible = !s.minimap_visible;
                        s.persist_preferences();
                    },
                ),
            ],
        ))
        .child(settings_group(
            "背景网格",
            th,
            vec![
                toggle_row(
                    "settings-grid-visible",
                    "显示背景网格",
                    "隐藏网格后仍可独立启用网格吸附",
                    s.grid_visible,
                    false,
                    th,
                    |s| {
                        s.grid_visible = !s.grid_visible;
                        s.persist_preferences();
                    },
                ),
                dropdown_row(
                    s,
                    DropdownId::GridStyle,
                    "settings-grid-style",
                    "背景纹理样式",
                    "选择画布背景参考纹理（与网格间距和吸附坐标严格对齐）",
                    s.grid_style.label(),
                    s.grid_style,
                    &grid_opts,
                    !s.grid_visible,
                    th,
                    |s, v| {
                        s.grid_style = v;
                        s.sync_theme_grid();
                    },
                ),
                toggle_row(
                    "settings-grid-snap",
                    "吸附到网格",
                    "移动或调整卡片大小时自动对齐网格步长",
                    s.scene.snap.grid_snap,
                    false,
                    th,
                    |s| {
                        s.scene.snap.grid_snap = !s.scene.snap.grid_snap;
                        s.persist_preferences();
                    },
                ),
                NumberField::GridSize.row(s, false, th),
            ],
        ))
}

fn interaction_tab(s: &State, th: &ThemeColors) -> El {
    let wheel_opts = [
        (WheelMode::Pan, "pan", WheelMode::Pan.label()),
        (WheelMode::Zoom, "zoom", WheelMode::Zoom.label()),
        (WheelMode::Auto, "auto", WheelMode::Auto.label()),
    ];
    let marquee_opts = [
        (
            scene::MarqueeMode::Contain,
            "contain",
            "全包围选中（默认）",
        ),
        (
            scene::MarqueeMode::Intersect,
            "intersect",
            "局部触碰即选中",
        ),
        (
            scene::MarqueeMode::Direction,
            "direction",
            "智能方向（左→右全包围，右→左局部）",
        ),
    ];
    let resize_opts = [
        (
            scene::ResizeMode::All,
            "all",
            scene::ResizeMode::All.label(),
        ),
        (
            scene::ResizeMode::Corner,
            "corner",
            scene::ResizeMode::Corner.label(),
        ),
    ];
    let enter_opts = [
        (
            EditEnterMode::Newline,
            "newline",
            EditEnterMode::Newline.label(),
        ),
        (
            EditEnterMode::MindmapFinish,
            "mindmap-finish",
            EditEnterMode::MindmapFinish.label(),
        ),
        (
            EditEnterMode::Finish,
            "finish",
            EditEnterMode::Finish.label(),
        ),
    ];

    col()
        .w_full()
        .gap(20.)
        .child(settings_group(
            "缩放与滚轮",
            th,
            vec![
                toggle_row(
                    "settings-zoom-to-pointer",
                    "围绕指针缩放",
                    "关闭后改以画布视口中心为缩放中心",
                    s.zoom_to_pointer,
                    false,
                    th,
                    |s| {
                        s.zoom_to_pointer = !s.zoom_to_pointer;
                        s.persist_preferences();
                    },
                ),
                dropdown_row(
                    s,
                    DropdownId::WheelMode,
                    "settings-wheel-mode",
                    "鼠标滚轮行为",
                    "按住 Ctrl/Cmd + 滚轮始终可缩放，Shift + 滚轮始终可左右滚动",
                    s.wheel_mode.short_label(),
                    s.wheel_mode,
                    &wheel_opts,
                    false,
                    th,
                    |s, v| s.wheel_mode = v,
                ),
                NumberField::WheelSpeed.row(s, false, th),
            ],
        ))
        .child(settings_group(
            "选择、缩放与编辑",
            th,
            vec![
                dropdown_row(
                    s,
                    DropdownId::MarqueeMode,
                    "settings-marquee-mode",
                    "框选节点方式",
                    "框选途中按住 Alt 可临时反转「全包围 ↔ 触碰相交」",
                    s.scene.marquee_mode.label(),
                    s.scene.marquee_mode,
                    &marquee_opts,
                    false,
                    th,
                    |s, v| s.scene.marquee_mode = v,
                ),
                dropdown_row(
                    s,
                    DropdownId::ResizeMode,
                    "settings-resize-mode",
                    "卡片缩放手柄方式",
                    "支持四边与四角 8 向自由拖拽，或仅保留右下角手柄",
                    s.scene.resize_mode.label(),
                    s.scene.resize_mode,
                    &resize_opts,
                    false,
                    th,
                    |s, v| s.scene.resize_mode = v,
                ),
                dropdown_row(
                    s,
                    DropdownId::EditEnterMode,
                    "settings-edit-enter-mode",
                    "编辑卡片时的 Enter 键行为",
                    "可设为 Enter 直接结束编辑、Shift+Enter 换行（脑图高频推荐）",
                    s.edit_enter_mode.short_label(),
                    s.edit_enter_mode,
                    &enter_opts,
                    false,
                    th,
                    |s, v| s.edit_enter_mode = v,
                ),
            ],
        ))
        .child(settings_group(
            "卡片与连线增强",
            th,
            vec![
                toggle_row(
                    "settings-highlight-connected",
                    "选中节点高亮关联连线",
                    "选中卡片时突出显示直连连线与相邻卡片，柔化非关联连线",
                    s.highlight_connected,
                    false,
                    th,
                    |s| {
                        s.highlight_connected = !s.highlight_connected;
                        s.persist_preferences();
                    },
                ),
                toggle_row(
                    "settings-auto-resize-nodes",
                    "编辑卡片时自动适应高度",
                    "在文本卡片内输入或增删行时自动调整高度并温和推开相邻重叠卡片",
                    s.auto_resize_nodes,
                    false,
                    th,
                    |s| {
                        s.auto_resize_nodes = !s.auto_resize_nodes;
                        s.persist_preferences();
                    },
                ),
                toggle_row(
                    "settings-compact-edge-labels",
                    "未选中时省略长连线标签",
                    "超过 14 字的连线标签默认折叠显示，点击选中或关联高亮时完整展开",
                    s.compact_edge_labels,
                    false,
                    th,
                    |s| {
                        s.compact_edge_labels = !s.compact_edge_labels;
                        s.persist_preferences();
                    },
                ),
            ],
        ))
}

fn layout_tab(s: &State, th: &ThemeColors) -> El {
    let order_opts = [
        (arrange::Order::Visual, "visual", "按位置排序"),
        (arrange::Order::Layer, "layer", "按图层顺序"),
        (arrange::Order::Reverse, "reverse", "反向排序"),
    ];
    let order_label = match s.arrange_options.order {
        arrange::Order::Visual => "按位置排序",
        arrange::Order::Layer => "按图层顺序",
        arrange::Order::Reverse => "反向排序",
    };
    let drop_arrange_opts: Vec<_> = DropArrangeMode::ALL
        .iter()
        .map(|&m| (m, m.code(), m.label()))
        .collect();
    let drop_group_opts: Vec<_> = DropGroupMode::ALL
        .iter()
        .map(|&m| (m, m.code(), m.label()))
        .collect();

    col()
        .w_full()
        .gap(20.)
        .child(settings_group(
            "辅助线与磁吸",
            th,
            vec![
                toggle_row(
                    "settings-smart-guides",
                    "显示智能辅助线",
                    "拖动或缩放卡片时显示边缘和中心对齐参考线",
                    s.scene.snap.smart_guides,
                    false,
                    th,
                    |s| {
                        s.scene.snap.smart_guides = !s.scene.snap.smart_guides;
                        s.persist_preferences();
                    },
                ),
                toggle_row(
                    "settings-snap-objects",
                    "吸附到其他对象",
                    "靠近相邻卡片边缘或中心线时自动吸附对齐",
                    s.scene.snap.snap_objects,
                    false,
                    th,
                    |s| {
                        s.scene.snap.snap_objects = !s.scene.snap.snap_objects;
                        s.persist_preferences();
                    },
                ),
                NumberField::GuideTolerance.row(s, false, th),
                toggle_row(
                    "settings-snap-ports",
                    "连线端点磁吸",
                    "拖动连线端点时自动吸附到卡片边缘挂载点",
                    s.scene.snap.snap_ports,
                    false,
                    th,
                    |s| {
                        s.scene.snap.snap_ports = !s.scene.snap.snap_ports;
                        s.persist_preferences();
                    },
                ),
            ],
        ))
        .child(settings_group(
            "排列与分组",
            th,
            vec![
                dropdown_row(
                    s,
                    DropdownId::ArrangeOrder,
                    "settings-arrange-order",
                    "默认排列顺序",
                    "执行自动排列与布局优化时使用的默认排序方式",
                    order_label,
                    s.arrange_options.order,
                    &order_opts,
                    false,
                    th,
                    |s, v| s.arrange_options.order = v,
                ),
                NumberField::ArrangeGap.row(s, false, th),
                NumberField::ArrangeColumns.row(s, false, th),
                toggle_row(
                    "settings-arrange-fit",
                    "排列后自动调整组框",
                    "排列分组内对象后，自动缩放外层分组框以贴合内容",
                    s.arrange_options.fit,
                    false,
                    th,
                    |s| {
                        s.arrange_options.fit = !s.arrange_options.fit;
                        s.persist_preferences();
                    },
                ),
                NumberField::ArrangePadding.row(s, false, th),
                toggle_row(
                    "settings-delete-group-contents",
                    "删除分组时一并删除组内内容",
                    "删除选中分组时连同组内卡片、子分组与笔迹一并移除（仅拆框请用 Ctrl+Shift+G）",
                    s.delete_group_contents,
                    false,
                    th,
                    |s| {
                        s.delete_group_contents = !s.delete_group_contents;
                        s.persist_preferences();
                    },
                ),
            ],
        ))
        .child(settings_group(
            "批量拖入与双链智能排版",
            th,
            vec![
                dropdown_row(
                    s,
                    DropdownId::DropArrangeMode,
                    "settings-drop-arrange",
                    "批量拖入默认排列",
                    "一次性拖入多个文件或文件夹时的默认排版方式",
                    s.drop_arrange_mode.label(),
                    s.drop_arrange_mode,
                    &drop_arrange_opts,
                    false,
                    th,
                    |s, v| s.drop_arrange_mode = v,
                ),
                dropdown_row(
                    s,
                    DropdownId::DropGroupMode,
                    "settings-drop-group",
                    "批量拖入自动分组",
                    "拖入文件夹时自动以文件夹名创建分组框包裹",
                    s.drop_group_mode.label(),
                    s.drop_group_mode,
                    &drop_group_opts,
                    false,
                    th,
                    |s, v| s.drop_group_mode = v,
                ),
                toggle_row(
                    "settings-drop-autolink",
                    "批量拖入自动按双链连接",
                    "检测到笔记间双链时自动建边并采用防穿卡/防压线有向布局",
                    s.drop_auto_link,
                    false,
                    th,
                    |s| {
                        s.drop_auto_link = !s.drop_auto_link;
                        s.persist_preferences();
                    },
                ),
            ],
        ))
}

fn mindmap_tab(s: &State, th: &ThemeColors) -> El {
    let dir_opts = [
        (crate::mindmap::Direction::Lr, "LR", "向右逻辑图 (LR)"),
        (crate::mindmap::Direction::Rl, "RL", "向左逻辑图 (RL)"),
        (crate::mindmap::Direction::Bi, "BI", "双向平衡脑图 (BI)"),
        (crate::mindmap::Direction::Tb, "TB", "向下组织图 (TB)"),
        (crate::mindmap::Direction::Bt, "BT", "向上树 (BT)"),
    ];
    let cfg = s.mindmap_config();
    let dir_label = match cfg.direction {
        crate::mindmap::Direction::Lr => "向右逻辑图 (LR)",
        crate::mindmap::Direction::Rl => "向左逻辑图 (RL)",
        crate::mindmap::Direction::Bi => "双向平衡脑图 (BI)",
        crate::mindmap::Direction::Tb => "向下组织图 (TB)",
        crate::mindmap::Direction::Bt => "向上树 (BT)",
    };

    col()
        .w_full()
        .gap(20.)
        .child(settings_group(
            "脑图交互与布局",
            th,
            vec![
                toggle_row(
                    "settings-mindmap-mode",
                    "启用脑图模式",
                    "开启后 Enter 建兄弟/子节点、Ctrl+Shift+方向建子卡、拖动父节点默认携带子树（Alt+M）",
                    cfg.enabled,
                    false,
                    th,
                    |s| {
                        s.mindmap_toggle_mode();
                        s.persist_preferences();
                    },
                ),
                dropdown_row(
                    s,
                    DropdownId::MindmapDirection,
                    "settings-mm-direction",
                    "默认脑图生长方向",
                    "设置按 Tab 新建子节点与一键整理时的默认树布局方向",
                    dir_label,
                    cfg.direction,
                    &dir_opts,
                    false,
                    th,
                    |s, v| {
                        s.mindmap.direction = v;
                        if s.mindmap_config().enabled {
                            s.mindmap_set_direction(v);
                        }
                    },
                ),
                toggle_row(
                    "settings-mm-auto-layout",
                    "增删与折叠时自动整理树布局",
                    "新建子节点、兄弟节点、删除或折叠子树时自动重排整棵脑图",
                    s.mindmap.auto_layout,
                    false,
                    th,
                    |s| {
                        s.mindmap.auto_layout = !s.mindmap.auto_layout;
                        s.persist_preferences();
                    },
                ),
                toggle_row(
                    "settings-mm-inherit-color",
                    "分支自动继承配色",
                    "子节点自动继承父节点色，根节点新建一级分支自动轮换预设配色",
                    s.mindmap.inherit_color,
                    false,
                    th,
                    |s| {
                        s.mindmap.inherit_color = !s.mindmap.inherit_color;
                        s.persist_preferences();
                    },
                ),
            ],
        ))
        .child(settings_group(
            "节点间距与默认尺寸",
            th,
            vec![
                NumberField::MindmapHGap.row(s, false, th),
                NumberField::MindmapVGap.row(s, false, th),
                NumberField::MindmapNodeW.row(s, false, th),
                NumberField::MindmapNodeH.row(s, false, th),
            ],
        ))
}

fn reset_all(s: &mut State) {
    let defaults = Preferences {
        asset_root: s.asset_root.clone(),
        ..Default::default()
    };
    s.apply_preferences(defaults, true);
    s.open_dropdown = None;
}

pub(super) fn view(s: &State, (w, h): (f32, f32), _ui: Layout) -> El {
    let th = s.theme();
    let modal_w = (w - 40.).clamp(620., 840.).min((w - 12.).max(520.));
    let modal_h = (h - 48.).clamp(440., 640.).min((h - 12.).max(380.));
    let nav_w = if modal_w < 680. { 148. } else { 174. };
    let header_h = 52.;
    let body_h = (modal_h - header_h - 1.).max(220.);

    let header = row()
        .w_full()
        .h(header_h)
        .px(20.)
        .items_center()
        .gap(10.)
        .child(icon(&icons::SETTINGS, 18.).color(th.accent()))
        .child(
            text("偏好设置")
                .font(TextStyle::new(15.5, 500.))
                .color(th.ink())
                .grow(1.),
        )
        .child(
            el().key("settings-reset")
                .label("恢复默认")
                .help("将全部设置恢复为出厂默认值")
                .role("button")
                .focusable(true)
                .h(30.)
                .px(11.)
                .center()
                .radius(8.)
                .fill(Color::TRANSPARENT)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(reset_all)
                .child(
                    text("恢复默认")
                        .font(TextStyle::new(12.5, 450.))
                        .color(th.dim()),
                ),
        )
        .child(
            el().key("settings-close")
                .label("关闭偏好设置")
                .help("关闭偏好设置  Esc")
                .role("button")
                .focusable(true)
                .size(30., 30.)
                .center()
                .radius(8.)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| {
                    s.settings_open = false;
                    s.open_dropdown = None;
                })
                .child(icon(&icons::CLOSE, 16.).color(th.dim())),
        );

    let mut nav = col()
        .w(nav_w)
        .h(body_h)
        .padding(12.)
        .gap(4.)
        .fill(th.paper().alpha(0.55));
    for tab in SettingsTab::ALL {
        let active = s.settings_tab == tab;
        nav = nav.child(
            row()
                .key(tab.key())
                .role("tab")
                .checked(active)
                .focusable(true)
                .label(tab.label())
                .w_full()
                .h(36.)
                .px(12.)
                .gap(9.)
                .items_center()
                .radius(9.)
                .fill(if active {
                    th.accent().alpha(0.11)
                } else {
                    Color::TRANSPARENT
                })
                .hover(if active {
                    th.accent().alpha(0.15)
                } else {
                    th.hover().alpha(0.75)
                })
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State| {
                    s.settings_tab = tab;
                    s.open_dropdown = None;
                })
                .child(icon(tab.glyph(), 15.5).color(if active { th.accent() } else { th.dim() }))
                .child(
                    text(tab.label())
                        .font(TextStyle::new(13., if active { 500. } else { 400. }))
                        .color(if active { th.accent() } else { th.ink() })
                        .truncate(),
                ),
        );
    }
    nav = nav.child(el().grow(1.)).child(
        row()
            .key("settings-open-help")
            .role("button")
            .focusable(true)
            .label("查看操作指南")
            .w_full()
            .h(34.)
            .px(12.)
            .gap(8.)
            .items_center()
            .radius(9.)
            .hover(th.hover().alpha(0.75))
            .cursor(Cursor::Pointer)
            .on_press(|s: &mut State| {
                s.settings_open = false;
                s.open_dropdown = None;
                s.help = true;
            })
            .child(icon(&icons::HELP, 14.5).color(th.dim()))
            .child(
                text("操作指南")
                    .font(TextStyle::new(12.5, 400.))
                    .color(th.dim()),
            ),
    );

    let content = match s.settings_tab {
        SettingsTab::General => general_tab(s, th),
        SettingsTab::Appearance => appearance_tab(s, th),
        SettingsTab::Interaction => interaction_tab(s, th),
        SettingsTab::Layout => layout_tab(s, th),
        SettingsTab::Mindmap => mindmap_tab(s, th),
    };

    let dialog = col()
        .key("quick-settings")
        .role("dialog")
        .label("偏好设置")
        .size(modal_w, modal_h)
        .radius(16.)
        .fill(th.card())
        .border(1., th.line())
        .shadow(16., 44., th.ink().alpha(0.2))
        .clip_rounded(16.)
        .modal(true, |s: &mut State| {
            if s.open_dropdown.is_some() {
                s.open_dropdown = None;
            } else {
                s.settings_open = false;
            }
        })
        .child(header)
        .child(el().w_full().h(1.).fill(th.line().alpha(0.8)))
        .child(
            row()
                .w_full()
                .h(body_h)
                .child(nav)
                .child(el().w(1.).h(body_h).fill(th.line().alpha(0.8)))
                .child(
                    col()
                        .key("settings-scroll")
                        .grow(1.)
                        .min_w(0.)
                        .h(body_h)
                        .fill(th.card())
                        .scroll(ScrollSpec::default())
                        .child(
                            col()
                                .key(format!("settings-panel-{}", s.settings_tab.key()))
                                .w_full()
                                .padding(20.)
                                .child(content),
                        ),
                ),
        );

    el().key("settings-backdrop")
        .absolute(0., 0.)
        .size(w, h)
        .fill(th.ink().alpha(0.24))
        .center()
        .child(dialog)
}

#[allow(dead_code)]
fn _keep_action_import(_: Action) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::DEMO;
    use rune::{Env, Runtime};

    #[test]
    fn number_fields_stay_within_bounds() {
        let mut s = State::open(DEMO.into());
        NumberField::GridSize.adjust(&mut s, -100, false, true);
        assert_eq!(s.scene.snap.grid_size, 4);
        NumberField::GridSize.adjust(&mut s, 100, false, true);
        assert_eq!(s.scene.snap.grid_size, 160);
        NumberField::WheelSpeed.adjust(&mut s, -100, false, true);
        assert_eq!(s.wheel_speed, 40);
        NumberField::WheelSpeed.adjust(&mut s, 100, false, true);
        assert_eq!(s.wheel_speed, 250);
        NumberField::SaveDelay.adjust(&mut s, -10, false, false);
        assert_eq!(s.auto_save_delay, 2);
        NumberField::SaveDelay.adjust(&mut s, 200, false, true);
        assert_eq!(s.auto_save_delay, 120);
        NumberField::GuideTolerance.adjust(&mut s, -10, false, false);
        assert_eq!(s.scene.snap.guide_tolerance, 2);
        NumberField::GuideTolerance.adjust(&mut s, 20, false, true);
        assert_eq!(s.scene.snap.guide_tolerance, 24);
    }

    #[test]
    fn tabbed_settings_modal_and_dropdowns_work_end_to_end() {
        let mut s = State::open(DEMO.into());
        s.ready = true;
        s.settings_open = true;
        let mut rt = Runtime::new(
            s,
            |s, cx| view(s, cx.window_size(), Layout::new(cx.window_size().0)),
            (960., 680.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let tap = |rt: &mut Runtime<State>, key: &str| {
            for _ in 0..8 {
                let Some((x, y)) = rt.find(key) else {
                    panic!("未找到 {key}");
                };
                if let Some(([sx, sy, sw, sh], _)) = rt.presented("settings-scroll")
                    && x >= sx
                    && x <= sx + sw
                {
                    if y > sy + sh - 12. {
                        rt.wheel_event(
                            rune::WheelEvent::new(0., -180.)
                                .at(sx + sw * 0.5, sy + sh * 0.5)
                                .precise(true),
                        );
                        rt.frame(1. / 60.);
                        continue;
                    }
                    if y < sy + 12. {
                        rt.wheel_event(
                            rune::WheelEvent::new(0., 180.)
                                .at(sx + sw * 0.5, sy + sh * 0.5)
                                .precise(true),
                        );
                        rt.frame(1. / 60.);
                        continue;
                    }
                }
                rt.pointer_down(x, y);
                rt.pointer_up(x, y);
                rt.frame(1. / 60.);
                return;
            }
            let (x, y) = rt.find(key).unwrap_or_else(|| panic!("未找到 {key}"));
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(1. / 60.);
        };

        // 切到「视图与交互」Tab 并展开滚轮行为下拉菜单选择「滚轮缩放」
        tap(&mut rt, "settings-tab-interaction");
        assert_eq!(rt.state.settings_tab, SettingsTab::Interaction);
        tap(&mut rt, "settings-wheel-mode");
        assert_eq!(rt.state.open_dropdown, Some(DropdownId::WheelMode));
        tap(&mut rt, "settings-wheel-mode-zoom");
        assert_eq!(rt.state.wheel_mode, WheelMode::Zoom);
        assert_eq!(rt.state.open_dropdown, None);

        // 展开缩放手柄下拉菜单切到「仅右下角手柄」
        tap(&mut rt, "settings-resize-mode");
        tap(&mut rt, "settings-resize-mode-corner");
        assert_eq!(rt.state.scene.resize_mode, scene::ResizeMode::Corner);

        // 切到「外观与网格」Tab 切换背景纹理为 Blueprint
        tap(&mut rt, "settings-tab-appearance");
        tap(&mut rt, "settings-grid-style");
        tap(&mut rt, "settings-grid-style-blueprint");
        assert_eq!(rt.state.grid_style, GridStyle::Blueprint);

        // 恢复默认后一切回归默认值
        tap(&mut rt, "settings-reset");
        assert_eq!(rt.state.wheel_mode, WheelMode::Pan);
        assert_eq!(rt.state.scene.resize_mode, scene::ResizeMode::All);
        assert_eq!(rt.state.grid_style, GridStyle::Dots);
    }
}
