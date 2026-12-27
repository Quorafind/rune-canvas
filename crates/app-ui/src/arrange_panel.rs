//! 选区排列面板。调节参数只改面板状态，点选具体方式时才提交一次画布操作。
use animation::{Point, Rect};
use arrange::{Mode, Options, Order};
use rune::{Color, Cursor, El, Icon, TextStyle, col, el, icon, row, text};

use super::{Layout, State, selection_placement};
use crate::{
    icons,
    paint::{accent, ink, muted, outline, paper},
};

const WIDTH: f32 = 348.;
const PAD: f32 = 12.;
const INNER: f32 = WIDTH - 2. * PAD;
const GAP: f32 = 4.;

const ALIGN: [Mode; 8] = [
    Mode::Left,
    Mode::CenterX,
    Mode::Right,
    Mode::Top,
    Mode::CenterY,
    Mode::Bottom,
    Mode::DistributeX,
    Mode::DistributeY,
];
const LAYOUT: [Mode; 4] = [Mode::Row, Mode::Column, Mode::Grid, Mode::Masonry];
const FLOW: [Mode; 4] = [Mode::Circle, Mode::FlowRight, Mode::FlowDown, Mode::Fit];
const SIZE: [Mode; 5] = [
    Mode::SameWidth,
    Mode::SameHeight,
    Mode::SameSize,
    Mode::JustifyX,
    Mode::JustifyY,
];

fn command(mode: Mode) -> (&'static str, &'static Icon, &'static str, &'static str) {
    match mode {
        Mode::Left => (
            "arrange-left",
            &icons::ALIGN_LEFT,
            "",
            "左对齐  Ctrl+Shift+←",
        ),
        Mode::CenterX => ("arrange-center-x", &icons::ALIGN_CENTER_X, "", "水平居中"),
        Mode::Right => (
            "arrange-right",
            &icons::ALIGN_RIGHT,
            "",
            "右对齐  Ctrl+Shift+→",
        ),
        Mode::Top => (
            "arrange-top",
            &icons::ALIGN_TOP,
            "",
            "顶边对齐  Ctrl+Shift+↑",
        ),
        Mode::CenterY => ("arrange-center-y", &icons::ALIGN_CENTER_Y, "", "垂直居中"),
        Mode::Bottom => (
            "arrange-bottom",
            &icons::ALIGN_BOTTOM,
            "",
            "底边对齐  Ctrl+Shift+↓",
        ),
        Mode::DistributeX => (
            "arrange-distribute-x",
            &icons::DISTRIBUTE_X,
            "",
            "水平等距分布  Alt+H",
        ),
        Mode::DistributeY => (
            "arrange-distribute-y",
            &icons::DISTRIBUTE_Y,
            "",
            "垂直等距分布  Alt+V",
        ),
        Mode::Row => ("arrange-row", &icons::LAYOUT_ROW, "横排", "按间距排成一行"),
        Mode::Column => (
            "arrange-column",
            &icons::LAYOUT_COLUMN,
            "竖排",
            "按间距排成一列",
        ),
        Mode::Grid => ("arrange-grid", &icons::GRID, "网格", "按列数排列为网格"),
        Mode::Masonry => (
            "arrange-masonry",
            &icons::ARRANGE,
            "瀑布流",
            "依次放入最短的一列",
        ),
        Mode::Circle => ("arrange-circle", &icons::RADIAL, "环形", "围绕选区中心排列"),
        Mode::FlowRight => (
            "arrange-flow-right",
            &icons::FLOW_RIGHT,
            "右向流",
            "按连线关系向右排列",
        ),
        Mode::FlowDown => (
            "arrange-flow-down",
            &icons::FLOW_DOWN,
            "下向流",
            "按连线关系向下排列",
        ),
        Mode::Fit => (
            "arrange-fit",
            &icons::FIT,
            "适应组",
            "让组框包住内容，保留内边距",
        ),
        Mode::SameWidth => (
            "arrange-same-width",
            &icons::SAME_WIDTH,
            "等宽",
            "统一节点宽度",
        ),
        Mode::SameHeight => (
            "arrange-same-height",
            &icons::SAME_HEIGHT,
            "等高",
            "统一节点高度",
        ),
        Mode::SameSize => (
            "arrange-same-size",
            &icons::SAME_SIZE,
            "等大",
            "统一节点尺寸",
        ),
        Mode::JustifyX => (
            "arrange-justify-x",
            &icons::JUSTIFY_X,
            "铺宽",
            "水平铺满选区宽度",
        ),
        Mode::JustifyY => (
            "arrange-justify-y",
            &icons::JUSTIFY_Y,
            "铺高",
            "垂直铺满选区高度",
        ),
    }
}

fn surface(key: &'static str, help: &'static str) -> El {
    row()
        .key(key)
        .role("button")
        .label(help)
        .help(help)
        .focusable(true)
        .center()
        .radius(8.)
        .cursor(Cursor::Pointer)
        .hover(Color::srgb(0xe3eeea))
        .press_scale(0.94)
}

fn cmd_row(s: &State, modes: &[Mode], height: f32) -> El {
    let width = (INNER + GAP) / modes.len() as f32 - GAP;
    let mut strip = row().gap(GAP).size(INNER, height);
    for &mode in modes {
        let (key, glyph, caption, hint) = command(mode);
        let current = mode == s.arrange_options.mode;
        let fg = if current { accent() } else { ink() };
        let mut button = surface(key, hint)
            .size(width, height)
            .gap(4.)
            .fill(if current {
                Color::srgb(0xdcefe9)
            } else {
                paper()
            })
            .on_press(move |s: &mut State| s.apply_arrangement(mode))
            .child(icon(glyph, if caption.is_empty() { 18. } else { 16. }).color(fg));
        if !caption.is_empty() {
            button = button.child(text(caption).font(TextStyle::new(12., 510.)).color(fg));
        }
        strip = strip.child(button);
    }
    strip
}

#[derive(Clone, Copy)]
enum Field {
    Gap,
    Padding,
    Columns,
}

impl Field {
    fn offset(self, options: &mut Options, direction: i64, fine: bool, fast: bool) {
        let step = if fine {
            1
        } else if fast {
            32
        } else {
            4
        };
        let inc = |v: i64| v.saturating_add(direction * step).clamp(0, 512);
        match self {
            Self::Gap => options.gap = inc(options.gap),
            Self::Padding => options.padding = inc(options.padding),
            Self::Columns => {
                let current = options.columns.min(100) as i64;
                options.columns =
                    (current + direction * if fast { 5 } else { 1 }).clamp(0, 100) as usize;
            }
        }
    }

    fn control(self, options: &Options) -> El {
        let (key, title, value) = match self {
            Self::Gap => ("arrange-gap", "对象间距", options.gap.to_string()),
            Self::Padding => ("arrange-padding", "组内边距", options.padding.to_string()),
            Self::Columns => (
                "arrange-columns",
                "列数",
                if options.columns == 0 {
                    "自动".into()
                } else {
                    options.columns.to_string()
                },
            ),
        };
        let hint = if matches!(self, Self::Columns) {
            "Shift 每次调 5 列，降到 0 为自动"
        } else {
            "Alt 微调 1，Shift 快调 32"
        };
        col()
            .size((INNER - 2. * GAP) / 3., 49.)
            .gap(4.)
            .items_center()
            .child(
                text(title)
                    .font(TextStyle::new(11.5, 500.).lh(15.))
                    .color(muted()),
            )
            .child(super::stepper(
                key,
                title,
                hint,
                value,
                30.,
                move |s, dir, tx| {
                    let mods = tx.mods();
                    self.offset(&mut s.arrange_options, dir, mods.alt, mods.shift);
                },
            ))
    }
}

fn order_bar(order: Order) -> El {
    let mut line = row().h(28.).w_full().items_center().gap(4.).child(
        text("排序依据")
            .grow(1.)
            .font(TextStyle::new(12., 480.))
            .color(muted()),
    );
    for (key, kind, label, title) in [
        (
            "arrange-order-visual",
            Order::Visual,
            "位置",
            "按画布上的位置排序",
        ),
        (
            "arrange-order-layer",
            Order::Layer,
            "图层",
            "按图层顺序排列",
        ),
        ("arrange-order-reverse", Order::Reverse, "反向", "反向排列"),
    ] {
        let active = order == kind;
        line = line.child(
            surface(key, title)
                .size(66., 28.)
                .role("radio")
                .checked(active)
                .fill(if active { accent() } else { paper() })
                .hover(if active {
                    Color::srgb(0x1a544e)
                } else {
                    Color::srgb(0xe3eeea)
                })
                .on_press(move |s: &mut State| s.arrange_options.order = kind)
                .child(
                    text(label)
                        .font(TextStyle::new(12., 510.))
                        .color(if active { Color::WHITE } else { ink() }),
                ),
        );
    }
    line
}

fn footer(fit: bool, group: bool) -> El {
    let mut square = el()
        .size(16., 16.)
        .radius(4.)
        .center()
        .border(1., if fit { accent() } else { muted() });
    if fit {
        square = square
            .fill(accent())
            .child(icon(&icons::CHECK, 14.).color(Color::WHITE));
    }
    let checkbox = surface("arrange-auto-fit", "排列后自动调整组框大小")
        .role("checkbox")
        .checked(fit)
        .h(28.)
        .gap(7.)
        .px(5.)
        .on_press(|s: &mut State| s.arrange_options.fit = !s.arrange_options.fit)
        .child(square)
        .child(
            text("自适应组框")
                .font(TextStyle::new(12., 500.))
                .color(ink()),
        );
    let mut foot = row()
        .h(28.)
        .w_full()
        .items_center()
        .gap(4.)
        .child(checkbox)
        .child(el().grow(1.))
        .child(
            surface("arrange-optimize", "优化布局（自动避障并重排连线）")
                .h(28.)
                .gap(4.)
                .px(7.)
                .on_press(State::optimize_selected_layout)
                .child(icon(&icons::SPARKLES, 14.).color(accent()))
                .child(
                    text("优化布局")
                        .font(TextStyle::new(12., 550.))
                        .color(accent()),
                ),
        );
    if group {
        foot = foot.child(
            surface("arrange-select-contents", "选择组内对象")
                .h(28.)
                .gap(4.)
                .px(6.)
                .on_press(State::select_contents)
                .child(icon(&icons::ALL, 14.).color(accent()))
                .child(
                    text("组内对象")
                        .font(TextStyle::new(12., 550.))
                        .color(accent()),
                ),
        );
    }
    foot
}

pub(super) fn view(s: &State, size: (f32, f32), ui: Layout, bar: Rect, group: bool) -> (El, Rect) {
    let (gap, button_h) = if size.1 < 600. { (5., 28.) } else { (8., 34.) };
    let height = 2. * PAD + 28. + button_h * 4. + 1. + 49. + 28. + 28. + 8. * gap;
    let bounds = selection_placement::panel_bounds(
        s,
        size,
        ui,
        bar,
        Point::new(WIDTH.into(), height.into()),
    );
    let options = &s.arrange_options;
    let header = row()
        .h(28.)
        .w_full()
        .items_center()
        .gap(8.)
        .child(icon(&icons::ARRANGE, 17.).color(accent()))
        .child(
            text(if group {
                "排列组内对象"
            } else {
                "排列所选对象"
            })
            .font(TextStyle::new(14., 620.))
            .color(ink())
            .grow(1.),
        )
        .child(
            text("选择后立即应用")
                .font(TextStyle::new(11.5, 430.))
                .color(muted()),
        )
        .child(
            surface("arrange-close", "关闭排列面板")
                .size(26., 26.)
                .on_press(|s: &mut State| s.arrange_open = false)
                .child(icon(&icons::CLOSE, 16.).color(muted())),
        );
    let panel = col()
        .key("arrange-panel")
        .role("dialog")
        .label("排列与布局")
        .absolute(bounds.x as f32, bounds.y as f32)
        .size(WIDTH, height)
        .padding(PAD)
        .gap(gap)
        .radius(16.)
        .fill(Color::WHITE)
        .border(1., outline())
        .shadow(8., 28., ink().alpha(0.16))
        .modal(true, |s: &mut State| s.arrange_open = false)
        .child(header)
        .child(cmd_row(s, &ALIGN, button_h))
        .child(cmd_row(s, &LAYOUT, button_h))
        .child(cmd_row(s, &FLOW, button_h))
        .child(cmd_row(s, &SIZE, button_h))
        .child(el().w_full().h(1.).fill(outline()))
        .child(
            row()
                .w_full()
                .h(49.)
                .gap(GAP)
                .child(Field::Gap.control(options))
                .child(Field::Padding.control(options))
                .child(Field::Columns.control(options)),
        )
        .child(order_bar(options.order))
        .child(footer(options.fit, group));
    (panel, bounds)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_buttons_are_unique_and_adjustments_stay_in_range() {
        let keys: std::collections::HashSet<_> = ALIGN
            .into_iter()
            .chain(LAYOUT)
            .chain(FLOW)
            .chain(SIZE)
            .map(|mode| command(mode).0)
            .collect();
        assert_eq!(keys.len(), 21);
        let mut options = Options {
            gap: 511,
            padding: 1,
            columns: 99,
            ..Default::default()
        };
        Field::Gap.offset(&mut options, 1, false, true);
        Field::Padding.offset(&mut options, -1, false, false);
        Field::Columns.offset(&mut options, 1, false, true);
        assert_eq!(
            (options.gap, options.padding, options.columns),
            (512, 0, 100)
        );
        Field::Gap.offset(&mut options, -1, true, false);
        assert_eq!(options.gap, 511);
        options.columns = 1;
        Field::Columns.offset(&mut options, -1, false, true);
        assert_eq!(options.columns, 0);
    }
}
