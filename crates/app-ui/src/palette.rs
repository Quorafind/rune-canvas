//! 颜色与画笔浮层。预设色保留原始编号，自定义色以十六进制存储。
use std::sync::LazyLock;

use canvas_schema::Color as CanvasColor;
use rune::{
    Align, Color, Cursor, Drag, El, LineCap, Path, Phase, Shape, TextEdit, TextStyle, Tx, canvas,
    col, el, icon, row, text, text_input, tok::motion,
};

use crate::{
    icons,
    paint::tint_with,
    state::{State, Tool},
    themes::ThemeColors,
};

const WIDTH: f32 = 244.;
const INNER: f32 = WIDTH - 28.;
const MAX_RECENT: usize = 6;

static COLORS: LazyLock<[[CanvasColor; 7]; 3]> = LazyLock::new(|| {
    [
        ["#213130", "1", "2", "3", "4", "5", "6"],
        [
            "#758180", "#962E4A", "#A95326", "#886319", "#22675E", "#245399", "#55388A",
        ],
        [
            "#FFFFFF", "#FAC2CC", "#FDC7A7", "#F9E59C", "#A7DFCA", "#AEDAF6", "#D8C2F4",
        ],
    ]
    .map(|line| line.map(|s| s.parse().expect("内置颜色应符合 JSON Canvas 格式")))
});

#[derive(Default)]
pub struct Panel {
    hex: TextEdit,
    invalid: bool,
    recent: Vec<CanvasColor>,
    preview: Option<(Setting, f64)>,
}

impl Panel {
    fn remember(&mut self, next: CanvasColor, palette: &[u32; 6], fallback: Color) {
        // 同一 RGB 的预设和自定义写法只显示一枚色片，可恢复上次选用的写法。
        let color = tint_with(Some(&next), palette, fallback);
        self.recent
            .retain(|c| tint_with(Some(c), palette, fallback) != color);
        self.recent.insert(0, next);
        self.recent.truncate(MAX_RECENT);
    }

    fn clear_input(&mut self) {
        self.hex = TextEdit::default();
        self.invalid = false;
    }
}

fn parse_hex(input: &str) -> Option<CanvasColor> {
    let input = input.trim();
    let hex = input.strip_prefix('#').unwrap_or(input);
    if !matches!(hex.len(), 3 | 6) || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    format!("#{}", hex.to_ascii_uppercase()).parse().ok()
}

fn choose(s: &mut State, next: Option<CanvasColor>, tx: &mut Tx) {
    if let Some(color) = &next {
        let th = s.theme();
        s.palette.remember(color.clone(), &th.palette, th.ink());
    }
    s.palette.clear_input();
    tx.blur();
    s.apply_color(next);
}

fn submit(s: &mut State, tx: &mut Tx) {
    if let Some(color) = parse_hex(&s.palette.hex.text) {
        choose(s, Some(color), tx);
    } else {
        s.palette.invalid = true;
        tx.focus("ink-hex", false);
    }
}

fn current_color(s: &State) -> Color {
    let th = s.theme();
    if s.input.tool == Tool::Select {
        if let Some(i) = s.scene.selected_edge() {
            return tint_with(
                s.scene.canvas.edges()[i].color.as_ref(),
                &th.palette,
                th.ink(),
            );
        }
        if let Some(i) = s.scene.selected_indices().next() {
            return tint_with(
                s.scene.canvas.nodes()[i].color.as_ref(),
                &th.palette,
                th.ink(),
            );
        }
        if let Some(i) = s.ink.selected_indices().next() {
            return tint_with(
                s.ink.strokes()[i].color.parse().ok().as_ref(),
                &th.palette,
                th.ink(),
            );
        }
    }
    tint_with(s.stroke_color.parse().ok().as_ref(), &th.palette, th.ink())
}

fn header(s: &State, color: Color, th: &ThemeColors) -> El {
    let path = Path::new()
        .move_to([6., 15.])
        .cubic_to([29., -4.], [43., 28.], [75., 8.]);
    let preview = Shape::new().stroke_path(
        &path,
        (Setting::Width.read(s).sqrt() as f32 * 1.65).clamp(1., 11.),
        LineCap::Round,
        color.alpha(Setting::Opacity.read(s) as f32),
    );
    row()
        .w_full()
        .items_center()
        .gap(6.)
        .child(
            text("画笔与颜色")
                .font(TextStyle::new(15., 620.))
                .color(th.ink())
                .grow(1.),
        )
        .child(
            row()
                .key("palette-color-brush")
                .role("button")
                .label("连续刷色模式")
                .checked(s.color_brush)
                .focusable(true)
                .h(24.)
                .px(7.)
                .gap(4.)
                .radius(7.)
                .center()
                .cursor(Cursor::Pointer)
                .fill(if s.color_brush {
                    th.accent()
                } else {
                    th.paper()
                })
                .border(
                    1.,
                    if s.color_brush {
                        th.accent()
                    } else {
                        th.line()
                    },
                )
                .on_press(|s: &mut State, tx: &mut Tx| s.act(crate::state::Action::ColorBrush, tx))
                .child(icon(&icons::BRUSH, 13.).color(if s.color_brush {
                    Color::WHITE
                } else {
                    th.ink()
                }))
                .child(
                    text("刷色")
                        .font(TextStyle::new(11.5, 540.))
                        .color(if s.color_brush {
                            Color::WHITE
                        } else {
                            th.ink()
                        }),
                ),
        )
        .child(canvas(preview).size(56., 24.).radius(6.).fill(th.paper()))
        .child(
            el().key("palette-close")
                .label("关闭颜色面板")
                .help("关闭颜色面板")
                .role("button")
                .focusable(true)
                .size(24., 24.)
                .center()
                .radius(7.)
                .hover(th.paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State, tx: &mut Tx| {
                    s.palette_open = false;
                    s.palette.clear_input();
                    tx.blur();
                })
                .child(icon(&icons::CLOSE, 16.).color(th.dim())),
        )
}

fn tools(s: &State, compact: bool, th: &ThemeColors) -> El {
    let mut buttons = row()
        .w_full()
        .padding(3.)
        .gap(2.)
        .radius(10.)
        .fill(th.paper());
    for (key, tool, title, glyph) in [
        ("palette-pen", Tool::Pen, "钢笔", &icons::PEN),
        ("palette-pencil", Tool::Pencil, "铅笔", &icons::PENCIL),
        (
            "palette-highlighter",
            Tool::Highlighter,
            "荧光笔",
            &icons::MARKER,
        ),
        ("palette-eraser", Tool::Eraser, "橡皮", &icons::ERASER),
    ] {
        let selected = s.input.tool == tool;
        let fg = if selected { Color::WHITE } else { th.ink() };
        let mut button = col()
            .key(key)
            .role("button")
            .label(title)
            .help(title)
            .checked(selected)
            .focusable(true)
            .size(51., if compact { 25. } else { 47. })
            .gap(3.)
            .center()
            .radius(8.)
            .cursor(Cursor::Pointer)
            .fill(if selected {
                th.accent()
            } else {
                Color::TRANSPARENT
            })
            .hover(if selected {
                th.accent_hover()
            } else {
                th.hover()
            })
            .motion(motion::SNAPPY)
            .on_press(move |s: &mut State| s.change_tool(tool));
        if !compact {
            button = button.child(icon(glyph, 18.).color(fg));
        }
        buttons =
            buttons.child(button.child(text(title).font(TextStyle::new(12., 500.)).color(fg)));
    }
    buttons
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Setting {
    Width,
    Opacity,
}

impl Setting {
    fn bounds(self) -> (f64, f64, f64) {
        match self {
            Self::Width => (0.5, 48., 0.5),
            Self::Opacity => (0.05, 1., 0.01),
        }
    }

    fn read(self, s: &State) -> f64 {
        if let Some((setting, value)) = s.palette.preview
            && setting == self
        {
            return value;
        }
        if s.input.tool == Tool::Select
            && let Some(i) = s.ink.selected_indices().next()
        {
            let stroke = &s.ink.strokes()[i];
            return match self {
                Self::Width => stroke.width,
                Self::Opacity => stroke.opacity,
            };
        }
        match self {
            Self::Width => s.stroke_width,
            Self::Opacity => s.stroke_opacity,
        }
    }

    fn commit(self, s: &mut State, value: f64) {
        let (min, max, _) = self.bounds();
        let value = value.clamp(min, max);
        match self {
            Self::Width => s.apply_width(value),
            Self::Opacity => s.apply_opacity(value),
        }
    }

    // 给常用的细线留出更多轨道。拖动与键盘共享相同的离散刻度。
    fn fraction(self, value: f64) -> f32 {
        let (min, max, _) = self.bounds();
        let t = ((value - min) / (max - min)).clamp(0., 1.);
        match self {
            Self::Width => t.sqrt() as f32,
            Self::Opacity => t as f32,
        }
    }

    fn value(self, fraction: f32) -> f64 {
        let (min, max, step) = self.bounds();
        let t = f64::from(fraction.clamp(0., 1.));
        let t = match self {
            Self::Width => t * t,
            Self::Opacity => t,
        };
        (((min + t * (max - min)) / step).round() * step).clamp(min, max)
    }

    fn control(self, s: &State, th: &ThemeColors) -> El {
        const TRACK: f32 = 110.;
        const THUMB: f32 = 14.;
        const TRAVEL: f32 = TRACK - THUMB;
        let current = self.read(s);
        let x = self.fraction(current) * TRAVEL;
        let (min, max, step) = self.bounds();
        let (key, title, readout) = match self {
            Self::Width => ("ink-width", "笔宽", format!("{current:.1}")),
            Self::Opacity => ("ink-opacity", "不透明度", format!("{:.0}%", current * 100.)),
        };
        let track = el()
            .key(key)
            .size(TRACK, 22.)
            .role("slider")
            .label(title)
            .focusable(true)
            .range_value(current, min, max)
            .range_step(step)
            .a11y_value(readout.clone())
            .cursor(Cursor::Pointer)
            .on_step(move |s: &mut State, n, _| {
                let next = self.read(s) + f64::from(n) * step;
                self.commit(s, next);
            })
            .on_set_value(move |s: &mut State, value, _| self.commit(s, value))
            .on_step_limit(move |s: &mut State, end, _| self.commit(s, if end { max } else { min }))
            .on_drag(move |s: &mut State, d: &mut Drag, tx| {
                if d.phase == Phase::Down {
                    d.data = self.read(s) as f32;
                }
                let initial = f64::from(d.data);
                let offset = d.start_x - (self.fraction(initial) * TRAVEL + THUMB / 2.);
                let grab = if offset.abs() <= THUMB / 2. {
                    offset
                } else {
                    0.
                };
                let value = self.value((d.x - THUMB / 2. - grab) / TRAVEL);
                if d.phase == Phase::Up {
                    // 一个拖动手势只生成一次文档操作，取消时恢复按下前的值。
                    s.palette.preview = None;
                    if !d.cancelled() && (value - initial).abs() > 1e-6 {
                        self.commit(s, value);
                    }
                } else {
                    s.palette.preview = Some((self, value));
                    tx.instant();
                }
            })
            .child(
                el().size(TRACK, 4.)
                    .radius(2.)
                    .absolute(0., 9.)
                    .fill(th.line()),
            )
            .child(
                el().size(x + THUMB / 2., 4.)
                    .radius(2.)
                    .absolute(0., 9.)
                    .fill(th.accent()),
            )
            .child(
                el().size(THUMB, THUMB)
                    .absolute(x, 4.)
                    .radius(7.)
                    .fill(th.card())
                    .border(2., th.accent())
                    .shadow(1., 3., th.ink().alpha(0.16)),
            );
        row()
            .items_center()
            .w_full()
            .gap(5.)
            .child(
                text(title)
                    .w(52.)
                    .font(TextStyle::new(12., 500.))
                    .color(th.ink()),
            )
            .child(track)
            .child(
                text(readout)
                    .w(44.)
                    .align(Align::End)
                    .font(TextStyle::new(12., 500.).mono())
                    .color(th.dim()),
            )
    }
}

fn swatch(color: &CanvasColor, current: Color, side: f32, recent: bool, th: &ThemeColors) -> El {
    let swatch = tint_with(Some(color), &th.palette, th.ink());
    let selected = swatch == current;
    let key = if recent { "ink-recent" } else { "ink-color" };
    let name = match color.preset() {
        Some(n) => format!("预设 {n}  {}", &swatch.hex()[..7]),
        None => color.as_str().to_owned(),
    };
    let next = color.clone();
    let mut chip = el()
        .size(side - 4., side - 4.)
        .radius((side - 4.) / 2.)
        .center()
        .fill(swatch)
        .border(0.7, th.ink().alpha(0.13));
    if selected && !recent {
        let fg = if swatch.luminance() > 0.42 {
            th.ink()
        } else {
            Color::WHITE
        };
        chip = chip.child(icon(&icons::CHECK, 14.).color(fg));
    }
    el().key(format!("{key}-{}", color.as_str()))
        .label(name.clone())
        .help(name)
        .role("button")
        .checked(selected)
        .focusable(true)
        .size(side, side)
        .radius(side / 2.)
        .center()
        .hover(th.line())
        .cursor(Cursor::Pointer)
        .border(
            1.2,
            if selected && !recent {
                th.accent()
            } else {
                Color::TRANSPARENT
            },
        )
        .on_press(move |s: &mut State, tx: &mut Tx| choose(s, Some(next.clone()), tx))
        .child(chip)
}

fn custom(s: &State, current: Color, th: &ThemeColors) -> El {
    let custom = parse_hex(&s.palette.hex.text);
    let sample = custom
        .as_ref()
        .map_or(current, |c| tint_with(Some(c), &th.palette, th.ink()));
    let field = text_input(&s.palette.hex, TextStyle::new(13., 500.).mono().lh(22.))
        .single_line()
        .key("ink-hex")
        .label("自定义 HEX 颜色")
        .placeholder(current.hex()[..7].to_ascii_uppercase(), th.dim())
        .max_len(10)
        .color(th.ink())
        .caret(th.accent(), th.accent().alpha(0.18))
        .grow(1.)
        .h(22.)
        .on_edit(|s: &mut State| &mut s.palette.hex)
        .on_input_change(|s: &mut State, _| s.palette.invalid = false)
        .on_submit(submit)
        .on_key(|s: &mut State, e, tx| {
            if e.key == rune::Key::Escape {
                s.palette.clear_input();
                tx.blur();
                return true;
            }
            false
        });
    let border = if s.palette.invalid {
        Color::srgb(0xc55043)
    } else if s.palette.hex.focused {
        th.accent()
    } else {
        th.line()
    };
    row()
        .w_full()
        .gap(7.)
        .items_center()
        .child(
            row()
                .grow(1.)
                .h(30.)
                .px(8.)
                .radius(8.)
                .gap(7.)
                .items_center()
                .border(1., border)
                .child(
                    el().size(14., 14.)
                        .radius(4.)
                        .fill(sample)
                        .border(0.8, th.ink().alpha(0.18)),
                )
                .child(field),
        )
        .child(
            el().key("ink-apply")
                .label("应用 HEX 颜色")
                .help("输入 3 位或 6 位十六进制颜色，例如 #22675E")
                .role("button")
                .focusable(true)
                .cursor(Cursor::Pointer)
                .size(51., 30.)
                .center()
                .radius(8.)
                .fill(th.accent())
                .hover(th.accent_hover())
                .on_press(submit)
                .child(
                    text("应用")
                        .font(TextStyle::new(12.5, 550.))
                        .color(Color::WHITE),
                ),
        )
}

pub fn view(s: &State, w: f32, h: f32) -> El {
    let th = s.theme();
    let compact = h < 580.;
    let side = if compact { 24. } else { 28. };
    let color = current_color(s);
    let has_recent = !s.palette.recent.is_empty();
    let est_h = if compact {
        if has_recent { 328. } else { 300. }
    } else if has_recent {
        412.
    } else {
        380.
    };
    let (anchor_x, bar_top) = crate::controls::palette_anchor(w, h);
    let x = (anchor_x - WIDTH * 0.5).clamp(12., (w - WIDTH - 12.).max(12.));
    let y = (bar_top - 10. - est_h).clamp(12., (bar_top - 10. - 160.).max(12.));
    let section = row()
        .w_full()
        .items_center()
        .child(
            text(if s.palette.invalid {
                "请输入 #RGB 或 #RRGGBB"
            } else {
                "颜色"
            })
            .font(TextStyle::new(12., 550.))
            .color(if s.palette.invalid {
                Color::srgb(0xb33d32)
            } else {
                th.ink()
            })
            .grow(1.),
        )
        .child(
            el().key("ink-reset")
                .label("恢复默认颜色")
                .role("button")
                .focusable(true)
                .cursor(Cursor::Pointer)
                .size(42., 22.)
                .center()
                .radius(6.)
                .hover(th.paper())
                .on_press(|s: &mut State, tx: &mut Tx| choose(s, None, tx))
                .child(text("重置").font(TextStyle::new(12., 500.)).color(th.accent())),
        );
    let mut colors = col().w_full().gap(if compact { 1. } else { 4. });
    for line in COLORS.iter() {
        let mut strip = row().gap((INNER - 7. * side) / 6.);
        for c in line {
            strip = strip.child(swatch(c, color, side, false, th));
        }
        colors = colors.child(strip);
    }
    let mut panel = col()
        .key("ink-panel")
        .absolute(x, y)
        .w(WIDTH)
        .padding(14.)
        .gap(if compact { 4. } else { 9. })
        .radius(16.)
        .fill(th.card())
        .shadow(6., 24., th.ink().alpha(0.15))
        .border(1., th.line())
        .hit()
        .on_press(|_: &mut State| {})
        .child(header(s, color, th))
        .child(tools(s, compact, th))
        .child(Setting::Width.control(s, th))
        .child(Setting::Opacity.control(s, th))
        .child(el().w_full().h(1.).fill(th.line()))
        .child(section)
        .child(colors)
        .child(custom(s, color, th));
    if !s.palette.recent.is_empty() {
        let mut recent = row().gap(6.).items_center().w_full().child(
            text("最近")
                .w(35.)
                .font(TextStyle::new(12., 450.))
                .color(th.dim()),
        );
        for c in &s.palette.recent {
            recent = recent.child(swatch(c, color, 23., true, th));
        }
        panel = panel.child(recent);
    }
    panel
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint::tint;

    #[test]
    fn custom_hex_accepts_short_and_long_rgb_but_not_presets() {
        assert_eq!(parse_hex(" #aBc ").unwrap().as_str(), "#ABC");
        assert_eq!(parse_hex("004C6a").unwrap().as_str(), "#004C6A");
        for bad in ["1", "##123", "red", "ABCDEF00", "#中文", ""] {
            assert!(parse_hex(bad).is_none());
        }
    }

    #[test]
    fn recent_preserves_latest_authored_form_and_evicts_oldest() {
        let mut panel = Panel::default();
        let pal = crate::themes::DEFAULT_PALETTE;
        let fallback = crate::paint::ink();
        for c in &COLORS[0] {
            panel.remember(c.clone(), &pal, fallback);
        }
        assert_eq!(panel.recent.len(), MAX_RECENT);
        assert_eq!(panel.recent[0].as_str(), "6");
        panel.remember("#D45151".parse().unwrap(), &pal, fallback);
        assert_eq!(panel.recent[0].as_str(), "#D45151");
        assert!(!panel.recent.iter().any(|c| c.as_str() == "1"));
        assert_eq!(panel.recent.last().unwrap().as_str(), "2");
        assert_eq!(
            tint(Some(&COLORS[0][1]), fallback),
            tint_with(Some(&COLORS[0][1]), &pal, fallback)
        );
    }

    #[test]
    fn slider_mapping_clamps_and_preserves_each_step() {
        for setting in [Setting::Width, Setting::Opacity] {
            let (min, max, step) = setting.bounds();
            assert_eq!(setting.value(-1.), min);
            assert_eq!(setting.value(2.), max);
            for i in 0..=((max - min) / step).round() as usize {
                let value = min + step * i as f64;
                assert!((setting.value(setting.fraction(value)) - value).abs() < 1e-6);
            }
        }
    }
}
