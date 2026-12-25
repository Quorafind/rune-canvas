//! 临时调整主画布的视图和吸附偏好，设置不写入文档。
use super::{Layout, State, stepper};
use crate::{
    icons,
    paint::ink,
    themes::{ThemeColors, ThemeId},
};
use rune::{Color, Cursor, El, Icon, TextStyle, col, el, icon, row, text, tok::motion};

const WIDTH: f32 = 306.;

pub(super) fn button(s: &State, ui: Layout) -> El {
    ui.cell("settings", "快捷设置", Some(s.settings_open))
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

fn section(title: &'static str, tight: bool, th: &ThemeColors) -> El {
    row()
        .w_full()
        .h(if tight { 12.5 } else { 14. })
        .gap(9.)
        .items_center()
        .child(
            text(title)
                .font(TextStyle::new(11., 580.).lh(14.))
                .color(th.accent()),
        )
        .child(el().grow(1.).h(1.).fill(th.line()))
}

fn theme_card(id: ThemeId, active: bool, card_w: f32, card_h: f32, th: &ThemeColors) -> El {
    let tc = id.colors();
    let compact = card_h <= 26.;
    let mut dots = row().gap(2.);
    for &rgb in &tc.palette {
        dots = dots.child(
            el().size(if compact { 4. } else { 5. }, if compact { 4. } else { 5. })
                .radius(3.)
                .fill(Color::srgb(rgb)),
        );
    }
    let swatch_w = if compact { 44. } else { 52. };
    let swatch_h = (card_h - 8.).max(16.);
    let preview = col()
        .size(swatch_w, swatch_h)
        .padding(3.)
        .gap(if compact { 2. } else { 3. })
        .radius(5.)
        .fill(tc.paper())
        .border(0.8, tc.line())
        .child(
            row()
                .w_full()
                .h(if compact { 5. } else { 7. })
                .px(2.)
                .items_center()
                .radius(2.)
                .fill(tc.card())
                .border(0.6, tc.line())
                .child(
                    el().size(if compact { 3.5 } else { 4.5 }, if compact { 3.5 } else { 4.5 })
                        .radius(2.5)
                        .fill(tc.accent()),
                ),
        )
        .child(dots);
    row()
        .key(format!("settings-theme-{}", id.code()))
        .role("button")
        .checked(active)
        .focusable(true)
        .label(format!("切换为{}配色主题", id.name()))
        .help(format!("将当前画布切换为{}主题（随画布保存，可撤销）", id.name()))
        .size(card_w, card_h)
        .px(5.)
        .gap(6.)
        .items_center()
        .radius(8.)
        .fill(if active { th.hover() } else { th.card() })
        .hover(th.hover())
        .border(if active { 1.5 } else { 1. }, if active { th.accent() } else { th.line() })
        .cursor(Cursor::Pointer)
        .on_press(move |s: &mut State| s.set_board_theme(Some(id)))
        .child(preview)
        .child(
            text(id.name())
                .font(TextStyle::new(if compact { 11. } else { 11.5 }, if active { 620. } else { 500. }))
                .color(if active { th.accent() } else { th.ink() })
                .truncate(),
        )
}

fn theme_picker(s: &State, inner_w: f32, tight: bool, compact: bool, th: &ThemeColors) -> El {
    let active = s.active_theme_id();
    let has_board_theme = s.board_theme().is_some();
    if tight {
        // 超矮窗口（如 480px 高）采用单行 8 枚迷你主题色卡，确保零裁切且全部可点击。
        let gap = 4.;
        let follow_w = if has_board_theme { 44. } else { 0. };
        let cell_w = ((inner_w - follow_w - gap * 7. - if has_board_theme { 4. } else { 0. }) / 8.).max(22.);
        let mut strip = row().w_full().h(22.).gap(gap).items_center();
        for id in ThemeId::ALL {
            let tc = id.colors();
            let is_active = id == active;
            strip = strip.child(
                el().key(format!("settings-theme-{}", id.code()))
                    .role("button")
                    .checked(is_active)
                    .focusable(true)
                    .label(format!("切换为{}配色主题", id.name()))
                    .help(format!("{}主题（随画布保存，可撤销）", id.name()))
                    .size(cell_w, 22.)
                    .radius(6.)
                    .center()
                    .fill(tc.paper())
                    .border(if is_active { 1.8 } else { 1. }, if is_active { th.accent() } else { tc.line() })
                    .cursor(Cursor::Pointer)
                    .on_press(move |s: &mut State| s.set_board_theme(Some(id)))
                    .child(
                        el().size(9., 9.)
                            .radius(4.5)
                            .fill(tc.accent())
                            .border(1., tc.card()),
                    ),
            );
        }
        if has_board_theme {
            strip = strip.child(
                el().key("settings-theme-follow")
                    .role("button")
                    .focusable(true)
                    .label("恢复跟随默认主题")
                    .help("清除当前画布专属主题设置，恢复跟随默认主题")
                    .size(follow_w, 22.)
                    .radius(6.)
                    .hover(th.paper())
                    .border(1., th.line())
                    .cursor(Cursor::Pointer)
                    .center()
                    .on_press(|s: &mut State| s.set_board_theme(None))
                    .child(
                        text("默认")
                            .font(TextStyle::new(10.5, 560.))
                            .color(th.accent()),
                    ),
            );
        }
        return strip;
    }
    let card_w = (inner_w - 6.) * 0.5;
    let card_h = if compact { 25. } else { 32. };
    let mut meta = row().w_full().h(18.).items_center().gap(6.).child(
        el().h(17.)
            .px(6.)
            .radius(5.)
            .fill(th.paper())
            .border(0.8, th.line())
            .center()
            .child(
                text(if has_board_theme {
                    "当前画布专属"
                } else {
                    "跟随默认主题"
                })
                .font(TextStyle::new(10.5, 550.))
                .color(th.dim()),
            ),
    );
    if has_board_theme {
        meta = meta.child(el().grow(1.)).child(
            el().key("settings-theme-follow")
                .role("button")
                .focusable(true)
                .label("恢复跟随默认主题")
                .help("清除当前画布专属主题设置，恢复跟随默认主题")
                .h(18.)
                .px(6.)
                .radius(5.)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .center()
                .on_press(|s: &mut State| s.set_board_theme(None))
                .child(
                    text("跟随默认")
                        .font(TextStyle::new(11., 540.))
                        .color(th.accent()),
                ),
        );
    }
    let mut grid = col().w_full().gap(if compact { 3. } else { 5. }).child(meta);
    for pair in ThemeId::ALL.chunks(2) {
        let mut line = row().w_full().gap(6.);
        for &id in pair {
            line = line.child(theme_card(id, id == active, card_w, card_h, th));
        }
        grid = grid.child(line);
    }
    grid
}

#[allow(clippy::too_many_arguments)]
fn toggle(
    key: &'static str,
    title: &'static str,
    hint: &'static str,
    glyph: &'static Icon,
    on: bool,
    h: f32,
    th: &ThemeColors,
    action: fn(&mut State),
) -> El {
    let knob = el()
        .key(format!("{key}-knob"))
        .absolute(if on { 16. } else { 2. }, 2.)
        .size(14., 14.)
        .radius(7.)
        .fill(Color::WHITE)
        .motion(motion::SNAPPY);
    let rail = el()
        .size(32., 18.)
        .radius(9.)
        .fill(if on { th.accent() } else { th.line() })
        .motion(motion::SNAPPY)
        .child(knob);
    row()
        .key(key)
        .role("switch")
        .checked(on)
        .focusable(true)
        .label(title)
        .help(hint)
        .w_full()
        .h(h)
        .px(5.)
        .items_center()
        .gap(10.)
        .radius(7.)
        .hover(th.paper())
        .cursor(Cursor::Pointer)
        .on_press(action)
        .child(icon(glyph, 16.).color(if on { th.accent() } else { th.dim() }))
        .child(
            text(title)
                .font(TextStyle::new(13., 500.))
                .color(th.ink())
                .grow(1.),
        )
        .child(rail)
}

#[derive(Clone, Copy)]
enum Distance {
    Grid,
    Guides,
    AutoSaveDelay,
}

impl Distance {
    fn adjust(self, value: i64, direction: i64, fine: bool, fast: bool) -> i64 {
        let (step, min, max) = match self {
            Self::Grid => (
                if fine {
                    1
                } else if fast {
                    16
                } else {
                    4
                },
                4,
                160,
            ),
            Self::Guides => (if !fine && fast { 4 } else { 1 }, 2, 24),
            Self::AutoSaveDelay => (if !fine && fast { 10 } else { 1 }, 2, 120),
        };
        value.saturating_add(step * direction).clamp(min, max)
    }

    fn view(self, s: &State, h: f32, th: &ThemeColors) -> El {
        let values = &s.scene.snap;
        let (key, title, hint, value) = match self {
            Self::Grid => (
                "settings-grid-size",
                "网格间距",
                "4 至 160，Alt 微调，Shift 快调",
                values.grid_size.to_string(),
            ),
            Self::Guides => (
                "settings-guide-tolerance",
                "对齐容差",
                "2 至 24，Shift 快调",
                values.guide_tolerance.to_string(),
            ),
            Self::AutoSaveDelay => (
                "settings-auto-save-delay",
                "保存间隔",
                "停止编辑后 2 至 120 秒自动保存，Shift 快调",
                format!("{}s", s.auto_save_delay),
            ),
        };
        let control = stepper(key, title, hint, value, h.min(28.), move |s, dir, tx| {
            let mods = tx.mods();
            match self {
                Self::Grid => {
                    s.scene.snap.grid_size =
                        self.adjust(s.scene.snap.grid_size, dir, mods.alt, mods.shift);
                }
                Self::Guides => {
                    s.scene.snap.guide_tolerance =
                        self.adjust(s.scene.snap.guide_tolerance, dir, mods.alt, mods.shift);
                }
                Self::AutoSaveDelay => {
                    s.auto_save_delay =
                        self.adjust(s.auto_save_delay, dir, mods.alt, mods.shift);
                }
            }
        });
        row()
            .w_full()
            .h(h)
            .px(5.)
            .items_center()
            .child(
                text(title)
                    .font(TextStyle::new(12.5, 470.))
                    .color(th.dim())
                    .ml(26.)
                    .grow(1.),
            )
            .child(el().w(106.).child(control))
    }
}

fn reset(s: &mut State) {
    s.grid_visible = true;
    s.zoom_to_pointer = true;
    s.minimap_visible = true;
    s.auto_save = true;
    s.auto_save_delay = 2;
    s.edit_enter_mode = crate::state::EditEnterMode::Newline;
    s.wheel_mode = crate::state::WheelMode::Pan;
    s.mindmap = Default::default();
    s.cancel_auto_save();
    s.scene.snap = scene::SnapSettings::default();
    s.scene.marquee_mode = scene::MarqueeMode::default();
}

fn header(height: f32, th: &ThemeColors) -> El {
    row()
        .w_full()
        .h(height)
        .items_center()
        .gap(8.)
        .child(icon(&icons::SETTINGS, 18.).color(th.accent()))
        .child(
            text("快捷设置")
                .font(TextStyle::new(14., 620.))
                .color(th.ink())
                .grow(1.),
        )
        .child(
            el().key("settings-reset")
                .label("恢复默认")
                .help("恢复默认视图和吸附设置")
                .role("button")
                .focusable(true)
                .h(height)
                .px(7.)
                .center()
                .radius(7.)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(reset)
                .child(
                    text("恢复默认")
                        .font(TextStyle::new(12., 490.))
                        .color(th.accent()),
                ),
        )
        .child(
            el().key("settings-close")
                .label("关闭快捷设置")
                .help("关闭快捷设置  Esc")
                .role("button")
                .focusable(true)
                .size(height, height)
                .center()
                .radius(7.)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| s.settings_open = false)
                .child(icon(&icons::CLOSE, 16.).color(th.dim())),
        )
}

pub(super) fn view(s: &State, (w, h): (f32, f32), ui: Layout) -> El {
    let th = s.theme();
    let top = if s.audio.active() {
        152.
    } else {
        30. + ui.height()
    };
    let room = h - top - ui.margin - ui.height() - 8.;
    let tight = room < 470.;
    let compact = room < 640.;
    let (pad, gap, line, heading): (f32, f32, f32, f32) = if tight {
        (4., 0.8, 15.5, 18.)
    } else if compact {
        (8., 2., 20., 22.)
    } else {
        (12., 4., 26., 26.)
    };
    let pill_h = (line - 2.).clamp(13.5, 20.);
    let snap = &s.scene.snap;
    col()
        .key("quick-settings")
        .role("dialog")
        .label("快捷设置")
        .absolute(w - ui.margin - WIDTH, top)
        .w(WIDTH)
        .padding(pad)
        .gap(gap)
        .radius(16.)
        .fill(th.card())
        .border(1., th.line())
        .shadow(8., 26., th.ink().alpha(0.16))
        .modal(true, |s: &mut State| s.settings_open = false)
        .child(header(heading, th))
        .child(section("配色主题", tight, th))
        .child(theme_picker(s, WIDTH - pad * 2., tight, compact, th))
        .child(section("视图", tight, th))
        .child(toggle(
            "settings-grid-visible",
            "显示网格",
            "隐藏网格时仍可独立启用网格吸附",
            &icons::GRID,
            s.grid_visible,
            line,
            th,
            |s| s.grid_visible = !s.grid_visible,
        ))
        .child(toggle(
            "settings-zoom-to-pointer",
            "围绕指针缩放",
            "关闭后围绕视口中心缩放",
            &icons::SELECT,
            s.zoom_to_pointer,
            line,
            th,
            |s| s.zoom_to_pointer = !s.zoom_to_pointer,
        ))
        .child(
            row()
                .key("settings-wheel-mode")
                .role("button")
                .focusable(true)
                .label("滚轮行为")
                .help("点击切换：滚动平移(Ctrl缩放/Shift左右) / 滚轮缩放(Shift左右/Alt上下) / 自动区分")
                .w_full()
                .h(line)
                .px(5.)
                .items_center()
                .gap(10.)
                .radius(7.)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| s.cycle_wheel_mode())
                .child(icon(&icons::HAND, 16.).color(th.accent()))
                .child(
                    text("滚轮行为")
                        .font(TextStyle::new(13., 500.))
                        .color(th.ink())
                        .grow(1.),
                )
                .child(
                    el().h(pill_h)
                        .px(8.)
                        .radius(6.)
                        .fill(th.paper())
                        .border(1., th.line())
                        .center()
                        .child(
                            text(s.wheel_mode.label())
                                .font(TextStyle::new(11.5, 560.))
                                .color(th.accent()),
                        ),
                ),
        )
        .child(toggle(
            "settings-mindmap-mode",
            "脑图模式",
            "开启后 Enter 建兄弟/子节点、Ctrl+Shift+方向建子节点并默认携带子树移动（Alt+M）",
            &icons::MINDMAP,
            s.mindmap_config().enabled,
            line,
            th,
            |s| s.mindmap_toggle_mode(),
        ))
        .child(
            row()
                .key("settings-marquee-mode")
                .role("button")
                .focusable(true)
                .label("框选方式")
                .help("点击循环切换：完全包围 / 触碰相交 / 按方向（框选途中按住 Alt 可临时反转）")
                .w_full()
                .h(line)
                .px(5.)
                .items_center()
                .gap(10.)
                .radius(7.)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| {
                    s.scene.marquee_mode = s.scene.marquee_mode.next();
                })
                .child(icon(&icons::SELECT, 16.).color(th.accent()))
                .child(
                    text("框选方式")
                        .font(TextStyle::new(13., 500.))
                        .color(th.ink())
                        .grow(1.),
                )
                .child(
                    el().h(pill_h)
                        .px(8.)
                        .radius(6.)
                        .fill(th.paper())
                        .border(1., th.line())
                        .center()
                        .child(
                            text(s.scene.marquee_mode.label())
                                .font(TextStyle::new(11.5, 560.))
                                .color(th.accent()),
                        ),
                ),
        )
        .child(
            row()
                .key("settings-edit-enter-mode")
                .role("button")
                .focusable(true)
                .label("编辑时 Enter 键")
                .help("点击循环切换：换行 / 脑图模式结束编辑 / 始终结束编辑（Shift+Enter 换行）")
                .w_full()
                .h(line)
                .px(5.)
                .items_center()
                .gap(10.)
                .radius(7.)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| s.cycle_edit_enter_mode())
                .child(icon(&icons::EDIT, 16.).color(th.accent()))
                .child(
                    text("编辑 Enter 键")
                        .font(TextStyle::new(13., 500.))
                        .color(th.ink())
                        .grow(1.),
                )
                .child(
                    el().h(pill_h)
                        .px(8.)
                        .radius(6.)
                        .fill(th.paper())
                        .border(1., th.line())
                        .center()
                        .child(
                            text(s.edit_enter_mode.label())
                                .font(TextStyle::new(11.5, 560.))
                                .color(th.accent()),
                        ),
                ),
        )
        .child(section("对齐与吸附", tight, th))
        .child(toggle(
            "settings-grid-snap",
            "吸附到网格",
            "移动或调整大小时对齐网格",
            &icons::ALIGN_LEFT,
            snap.grid_snap,
            line,
            th,
            |s| s.scene.snap.grid_snap = !s.scene.snap.grid_snap,
        ))
        .child(Distance::Grid.view(s, line, th))
        .child(toggle(
            "settings-smart-guides",
            "智能参考线",
            "显示对象边缘和中心的对齐位置",
            &icons::GUIDES,
            snap.smart_guides,
            line,
            th,
            |s| s.scene.snap.smart_guides = !s.scene.snap.smart_guides,
        ))
        .child(toggle(
            "settings-snap-objects",
            "吸附到对象",
            "将选区吸附到附近对象的边缘或中心",
            &icons::SNAP,
            snap.snap_objects,
            line,
            th,
            |s| s.scene.snap.snap_objects = !s.scene.snap.snap_objects,
        ))
        .child(Distance::Guides.view(s, line, th))
        .child(toggle(
            "settings-snap-ports",
            "连线端点磁吸",
            "拖动连线时自动吸附到附近挂载点",
            &icons::PORTS,
            snap.snap_ports,
            line,
            th,
            |s| s.scene.snap.snap_ports = !s.scene.snap.snap_ports,
        ))
        .child(section("保存", tight, th))
        .child(toggle(
            "settings-auto-save",
            "自动保存",
            "停止编辑后按间隔自动写入当前画布与笔记",
            &icons::SAVE,
            s.auto_save,
            line,
            th,
            |s| s.toggle_auto_save(),
        ))
        .child(Distance::AutoSaveDelay.view(s, line, th))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_and_guide_step_sizes_are_bounded() {
        assert_eq!(Distance::Grid.adjust(4, -1, false, false), 4);
        assert_eq!(Distance::Grid.adjust(159, 1, false, true), 160);
        assert_eq!(Distance::Grid.adjust(40, 1, true, false), 41);
        assert_eq!(Distance::Grid.adjust(40, -1, false, true), 24);
        assert_eq!(Distance::Guides.adjust(2, -1, false, false), 2);
        assert_eq!(Distance::Guides.adjust(22, 1, false, true), 24);
        assert_eq!(Distance::Guides.adjust(8, 1, false, true), 12);
        assert_eq!(Distance::AutoSaveDelay.adjust(2, -1, false, false), 2);
        assert_eq!(Distance::AutoSaveDelay.adjust(115, 1, false, true), 120);
        assert_eq!(Distance::AutoSaveDelay.adjust(5, 1, false, false), 6);
        assert_eq!(Distance::AutoSaveDelay.adjust(15, 1, false, true), 25);
        assert_eq!(Distance::AutoSaveDelay.adjust(15, -1, true, true), 14);
    }
}
