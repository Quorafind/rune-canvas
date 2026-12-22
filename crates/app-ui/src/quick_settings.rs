//! 临时调整主画布的视图和吸附偏好，设置不写入文档。
use super::{Layout, State, stepper};
use crate::{
    icons,
    paint::{accent, ink, muted, outline, paper},
};
use rune::{Color, Cursor, El, Icon, TextStyle, col, el, icon, row, text, tok::motion};

const WIDTH: f32 = 306.;

pub(super) fn button(s: &State, ui: Layout) -> El {
    ui.cell("settings", "快捷设置", Some(s.settings_open))
        .expanded(s.settings_open)
        .on_press(|s: &mut State| {
            s.palette_open = false;
            s.arrange_open = false;
            s.menu_open = false;
            s.history_open = false;
            s.help = false;
            s.settings_open = !s.settings_open;
        })
        .child(icon(&icons::SETTINGS, 19.).color(if s.settings_open {
            Color::WHITE
        } else {
            ink()
        }))
}

fn section(title: &'static str) -> El {
    row()
        .w_full()
        .h(14.)
        .gap(9.)
        .items_center()
        .child(
            text(title)
                .font(TextStyle::new(11., 580.).lh(14.))
                .color(accent()),
        )
        .child(el().grow(1.).h(1.).fill(outline()))
}

fn toggle(
    key: &'static str,
    title: &'static str,
    hint: &'static str,
    glyph: &'static Icon,
    on: bool,
    h: f32,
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
        .fill(if on { accent() } else { Color::srgb(0xb8c4c0) })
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
        .hover(paper())
        .cursor(Cursor::Pointer)
        .on_press(action)
        .child(icon(glyph, 16.).color(if on { accent() } else { muted() }))
        .child(
            text(title)
                .font(TextStyle::new(13., 500.))
                .color(ink())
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

    fn view(self, s: &State, h: f32) -> El {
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
                    .color(muted())
                    .ml(26.)
                    .grow(1.),
            )
            .child(el().w(106.).child(control))
    }
}

fn reset(s: &mut State) {
    s.grid_visible = true;
    s.zoom_to_pointer = true;
    s.auto_save = false;
    s.auto_save_delay = 5;
    s.mindmap = Default::default();
    s.cancel_auto_save();
    s.scene.snap = scene::SnapSettings::default();
}

fn header(height: f32) -> El {
    row()
        .w_full()
        .h(height)
        .items_center()
        .gap(8.)
        .child(icon(&icons::SETTINGS, 18.).color(accent()))
        .child(
            text("快捷设置")
                .font(TextStyle::new(14., 620.))
                .color(ink())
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
                .hover(paper())
                .cursor(Cursor::Pointer)
                .on_press(reset)
                .child(
                    text("恢复默认")
                        .font(TextStyle::new(12., 490.))
                        .color(accent()),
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
                .hover(paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| s.settings_open = false)
                .child(icon(&icons::CLOSE, 16.).color(muted())),
        )
}

pub(super) fn view(s: &State, (w, h): (f32, f32), ui: Layout) -> El {
    let top = if s.audio.active() {
        152.
    } else {
        30. + ui.height()
    };
    let room = h - top - ui.margin - ui.height() - 8.;
    let (pad, gap, line, heading) = if room < 460. {
        (8., 2., 20., 22.)
    } else {
        (12., 4., 28., 28.)
    };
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
        .fill(Color::WHITE)
        .border(1., outline())
        .shadow(8., 26., ink().alpha(0.16))
        .modal(true, |s: &mut State| s.settings_open = false)
        .child(header(heading))
        .child(section("视图"))
        .child(toggle(
            "settings-grid-visible",
            "显示网格",
            "隐藏网格时仍可独立启用网格吸附",
            &icons::GRID,
            s.grid_visible,
            line,
            |s| s.grid_visible = !s.grid_visible,
        ))
        .child(toggle(
            "settings-zoom-to-pointer",
            "围绕指针缩放",
            "关闭后围绕视口中心缩放",
            &icons::SELECT,
            s.zoom_to_pointer,
            line,
            |s| s.zoom_to_pointer = !s.zoom_to_pointer,
        ))
        .child(toggle(
            "settings-mindmap-mode",
            "脑图模式",
            "显示脑图方向控制栏与紧凑卡片尺寸（Alt+M；脑图快捷键始终直通）",
            &icons::MINDMAP,
            s.mindmap_config().enabled,
            line,
            |s| s.mindmap_toggle_mode(),
        ))
        .child(section("对齐与吸附"))
        .child(toggle(
            "settings-grid-snap",
            "吸附到网格",
            "移动或调整大小时对齐网格",
            &icons::ALIGN_LEFT,
            snap.grid_snap,
            line,
            |s| s.scene.snap.grid_snap = !s.scene.snap.grid_snap,
        ))
        .child(Distance::Grid.view(s, line))
        .child(toggle(
            "settings-smart-guides",
            "智能参考线",
            "显示对象边缘和中心的对齐位置",
            &icons::GUIDES,
            snap.smart_guides,
            line,
            |s| s.scene.snap.smart_guides = !s.scene.snap.smart_guides,
        ))
        .child(toggle(
            "settings-snap-objects",
            "吸附到对象",
            "将选区吸附到附近对象的边缘或中心",
            &icons::SNAP,
            snap.snap_objects,
            line,
            |s| s.scene.snap.snap_objects = !s.scene.snap.snap_objects,
        ))
        .child(Distance::Guides.view(s, line))
        .child(toggle(
            "settings-snap-ports",
            "连线端点磁吸",
            "拖动连线时自动吸附到附近挂载点",
            &icons::PORTS,
            snap.snap_ports,
            line,
            |s| s.scene.snap.snap_ports = !s.scene.snap.snap_ports,
        ))
        .child(section("保存"))
        .child(toggle(
            "settings-auto-save",
            "自动保存",
            "停止编辑后按间隔自动写入当前画布与笔记",
            &icons::SAVE,
            s.auto_save,
            line,
            |s| s.toggle_auto_save(),
        ))
        .child(Distance::AutoSaveDelay.view(s, line))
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
