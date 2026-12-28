use crate::{
    icons,
    paint::{accent, ink, muted, outline, tint_with},
    state::{Action, State, Tool},
};
use canvas_schema::{End, NodeKind};
use rune::{
    Color, Cursor, El, Icon, Key, TextStyle, Tx, col, el, icon, row, text, text_input, tok::motion,
};

#[path = "arrange_panel.rs"]
mod arrange_panel;
#[path = "backlinks_panel.rs"]
mod backlinks_panel;
#[path = "history_panel.rs"]
mod history_panel;
#[path = "layers_panel.rs"]
mod layers_panel;
#[path = "minimap.rs"]
mod minimap;
pub(crate) use minimap::MinimapCache;
#[path = "quick_settings.rs"]
mod quick_settings;
pub use quick_settings::{DropdownId, SettingsTab};
#[path = "selection_placement.rs"]
mod selection_placement;

/// 选区悬浮操作栏中支持“二次浮动子栏”展开的功能分组。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChoiceGroup {
    CardOps,
    CopyOps,
    LayerOps,
    EdgeShape,
    EdgeDash,
    EdgeThickness,
}

fn top_bar_y() -> f32 {
    crate::tabs::TAB_BAR_H + 10.
}

// 工具栏按逻辑点布局。缩小时先压缩按钮和间距，再给缩放条留出独立的点击区。
#[derive(Clone, Copy)]
struct Layout {
    side: f32,
    gap: f32,
    margin: f32,
}

impl Layout {
    fn new(w: f32) -> Self {
        let (side, gap, margin) = if w < 760. {
            (26., 2., 10.)
        } else if w < 1080. {
            (30., 2., 14.)
        } else {
            (36., 4., 22.)
        };
        Self { side, gap, margin }
    }

    fn height(self) -> f32 {
        self.side + 10.
    }

    fn width(self, buttons: usize, dividers: usize) -> f32 {
        10. + self.side * buttons as f32
            + 5. * dividers as f32
            + (buttons + dividers - 1) as f32 * self.gap
    }

    fn rail(self, key: &'static str, label: &'static str) -> El {
        row()
            .key(key)
            .role("toolbar")
            .label(label)
            .hit()
            .items_center()
            .gap(self.gap)
            .padding(5.)
            .h(self.height())
            .radius(15.)
            .fill(Color::WHITE)
            .border(1., outline())
            .shadow(4., 14., ink().alpha(0.11))
    }

    fn cell(self, key: &'static str, name: &'static str, on: Option<bool>) -> El {
        let active = on == Some(true);
        let e = el()
            .key(key)
            .role("button")
            .label(name)
            .help(name)
            .focusable(true)
            .size(self.side, self.side)
            .radius(self.side * 0.28)
            .center()
            .motion(motion::SNAPPY)
            .press_scale(0.91)
            .fill(if active { accent() } else { Color::TRANSPARENT })
            .hover(if active {
                Color::srgb(0x1a544e)
            } else {
                Color::srgb(0xe9f0ed)
            })
            .cursor(Cursor::Pointer);
        if let Some(checked) = on {
            e.checked(checked)
        } else {
            e
        }
    }

    fn button(
        self,
        key: &'static str,
        name: &'static str,
        glyph: &'static Icon,
        on: Option<bool>,
        action: Action,
    ) -> El {
        self.cell(key, name, on)
            .on_press(move |s: &mut State, tx: &mut Tx| s.act(action, tx))
            .child(icon(glyph, self.side.min(19.)).color(if on == Some(true) {
                Color::WHITE
            } else {
                ink()
            }))
    }

    fn palette(self, s: &State, key: &'static str, color: Color) -> El {
        self.cell(key, "颜色与笔触  C", Some(s.palette_open))
            .on_press(|s: &mut State, tx: &mut Tx| s.act(Action::Palette, tx))
            .child(
                el().size(20., 20.)
                    .radius(10.)
                    .fill(Color::WHITE)
                    .border(1., outline())
                    .center()
                    .child(
                        el().size(15., 15.)
                            .radius(7.5)
                            .fill(color)
                            .border(0.6, ink().alpha(0.15)),
                    ),
            )
    }

    fn one_to_one_width(self) -> f32 {
        if self.side <= 26. { 38. } else { 48. }
    }

    fn zoom_width(self) -> f32 {
        self.width(5, 2) - self.side + self.one_to_one_width()
    }

    fn title_limit(self, w: f32) -> f32 {
        (0.5 * (w - self.width(7, 0)) - self.margin - if w < 900. { 116. } else { 182. })
            .clamp(68., 255.)
    }

    fn save_width(self, w: f32) -> f32 {
        if w < 770. { self.height() } else { 85. }
    }

    fn actions_width(self, w: f32) -> f32 {
        self.width(5, 0) + 10. + self.save_width(w)
    }
}

fn dock_x(w: f32, ui: Layout) -> f32 {
    let width = ui.width(9, 3);
    let left_limit = ui.margin + ui.width(5, 1) + 5.;
    let right_limit = w - ui.margin - ui.zoom_width() - 5. - width;
    ((w - width) * 0.5).clamp(left_limit, right_limit.max(left_limit))
}

/// 返回底部居中 9 槽创作 Dock 中颜色按钮中心 X 与工具栏顶边 Y，供颜色浮层精准锚定在其正上方。
pub(crate) fn palette_anchor(w: f32, h: f32) -> (f32, f32) {
    let ui = Layout::new(w);
    let bar_x = dock_x(w, ui);
    let bar_top = h - ui.margin - ui.height();
    // 顺序：select, hand, |, note, group, |, shape, connector, |, pen, eraser, palette
    let center_x = bar_x + 5. + 8. * ui.side + 3. * 5. + 11. * ui.gap + ui.side * 0.5;
    (center_x, bar_top)
}

fn stepper(
    key: &'static str,
    title: &'static str,
    hint: &'static str,
    value: String,
    height: f32,
    adjust: impl Fn(&mut State, i64, &mut Tx) + Copy + 'static,
) -> El {
    let step = |plus: bool| {
        let (name, glyph, dir) = if plus {
            ("增加", &icons::PLUS, 1)
        } else {
            ("减少", &icons::MINUS, -1)
        };
        let label = format!("{name}{title}");
        el().key(format!("{key}-{}", if plus { "plus" } else { "minus" }))
            .role("button")
            .help(format!("{label}  ·  {hint}"))
            .label(label)
            .focusable(true)
            .size(28., height - 2.)
            .center()
            .radius(7.)
            .cursor(Cursor::Pointer)
            .hover(Color::srgb(0xe3eeea))
            .press_scale(0.9)
            .on_press(move |s: &mut State, tx: &mut Tx| adjust(s, dir, tx))
            .child(icon(glyph, 15.).color(ink()))
    };
    row()
        .key(key)
        .w_full()
        .h(height)
        .items_center()
        .radius(8.)
        .fill(Color::WHITE)
        .border(1., outline())
        .child(step(false))
        .child(
            el().grow(1.)
                .center()
                .child(text(value).font(TextStyle::new(12.5, 450.)).color(ink())),
        )
        .child(step(true))
}

fn divider() -> El {
    el().size(1., 18.).fill(outline()).ml(2.).mr(2.)
}

fn stroke_color(s: &State) -> Color {
    let hex = s.stroke_color.trim_start_matches('#');
    u32::from_str_radix(hex, 16).map_or_else(|_| ink(), Color::srgb)
}

fn history_island(s: &State, h: f32, ui: Layout) -> El {
    ui.rail("history-island", "历史与辅助")
        .absolute(ui.margin, h - ui.margin - ui.height())
        .child(ui.button("undo", "撤销  Ctrl+Z", &icons::UNDO, None, Action::Undo))
        .child(ui.button(
            "redo",
            "重做  Ctrl+Shift+Z",
            &icons::REDO,
            None,
            Action::Redo,
        ))
        .child(divider())
        .child(ui.button(
            "search",
            "搜索画布  Ctrl+F",
            &icons::SEARCH,
            Some(s.search_open),
            Action::Search,
        ))
        .child(ui.button(
            "backlinks",
            "反向链接  Alt+B",
            &icons::LINK,
            Some(s.backlinks.open),
            Action::Backlinks,
        ))
        .child(
            ui.cell("help", "操作指南  ?", None)
                .on_press(|s: &mut State| {
                    s.palette_open = false;
                    s.shape_pop_open = false;
                    s.connector_pop_open = false;
                    s.brush_pop_open = false;
                    s.help = true;
                })
                .child(icon(&icons::HELP, 19.).color(ink())),
        )
}

fn toolbar(s: &State, w: f32, h: f32, ui: Layout) -> El {
    let tool = if s.input.space {
        Tool::Hand
    } else {
        s.input.tool
    };
    let is_shape = matches!(tool, Tool::Rectangle | Tool::Ellipse | Tool::Diamond);
    let is_conn = matches!(tool, Tool::Arrow | Tool::Line);
    let is_brush = matches!(tool, Tool::Pen | Tool::Pencil | Tool::Highlighter);
    let active_shape = if is_shape { tool } else { s.last_shape };
    let active_conn = if is_conn { tool } else { s.last_connector };
    let active_brush = if is_brush { tool } else { s.last_brush };

    let (shape_key, shape_glyph, shape_tip) = match active_shape {
        Tool::Ellipse => ("ellipse", &icons::ELLIPSE, "形状工具（椭圆 · O，再次点击切换）"),
        Tool::Diamond => ("diamond", &icons::DIAMOND, "形状工具（菱形 · D，再次点击切换）"),
        _ => ("rectangle", &icons::RECTANGLE, "形状工具（矩形 · R，再次点击切换）"),
    };
    let (conn_key, conn_glyph, conn_tip) = match active_conn {
        Tool::Line => ("line", &icons::LINE, "线条工具（直线 · L，再次点击切换）"),
        _ => ("arrow", &icons::ARROW, "线条工具（箭头 · A，再次点击切换）"),
    };
    let (pen_glyph, pen_tip) = match active_brush {
        Tool::Pencil => (&icons::PENCIL, "画笔（铅笔 · B，再次点击切换）"),
        Tool::Highlighter => (&icons::MARKER, "画笔（荧光笔 · M，再次点击切换）"),
        _ => (&icons::PEN, "画笔（钢笔 · P，再次点击切换）"),
    };

    let choice = |key, label, glyph, kind| {
        ui.button(key, label, glyph, Some(tool == kind), Action::Tool(kind))
    };
    let shape_btn = ui
        .cell(shape_key, shape_tip, Some(is_shape || s.shape_pop_open))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            if matches!(s.input.tool, Tool::Rectangle | Tool::Ellipse | Tool::Diamond) {
                s.connector_pop_open = false;
                s.brush_pop_open = false;
                s.palette_open = false;
                s.shape_pop_open = !s.shape_pop_open;
            } else {
                s.act(Action::Tool(s.last_shape), tx);
            }
        })
        .child(icon(shape_glyph, ui.side.min(19.)).color(if is_shape || s.shape_pop_open {
            Color::WHITE
        } else {
            ink()
        }));

    let conn_btn = ui
        .cell(conn_key, conn_tip, Some(is_conn || s.connector_pop_open))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            if matches!(s.input.tool, Tool::Arrow | Tool::Line) {
                s.shape_pop_open = false;
                s.brush_pop_open = false;
                s.palette_open = false;
                s.connector_pop_open = !s.connector_pop_open;
            } else {
                s.act(Action::Tool(s.last_connector), tx);
            }
        })
        .child(icon(conn_glyph, ui.side.min(19.)).color(if is_conn || s.connector_pop_open {
            Color::WHITE
        } else {
            ink()
        }));

    let pen_active = is_brush || s.brush_pop_open;
    let pen_btn = ui
        .cell("pen", pen_tip, Some(pen_active))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            if matches!(s.input.tool, Tool::Pen | Tool::Pencil | Tool::Highlighter) {
                s.shape_pop_open = false;
                s.connector_pop_open = false;
                s.brush_pop_open = !s.brush_pop_open;
            } else {
                s.act(Action::Tool(s.last_brush), tx);
            }
        })
        .child(icon(pen_glyph, ui.side.min(19.)).color(if pen_active {
            Color::WHITE
        } else {
            ink()
        }))
        .child(
            el().absolute(7., ui.side - 5.)
                .size((ui.side - 14.).max(8.), 2.5)
                .radius(1.2)
                .fill(stroke_color(s)),
        );

    let x = dock_x(w, ui);
    ui.rail("tools", "画布创作工具")
        .absolute(x, h - ui.margin - ui.height())
        .child(choice(
            "select",
            "选择与框选  V",
            &icons::SELECT,
            Tool::Select,
        ))
        .child(choice("hand", "平移  H", &icons::HAND, Tool::Hand))
        .child(divider())
        .child(ui.button("note", "添加文本  T", &icons::TYPE, None, Action::Note))
        .child(ui.button("group", "新建分组  G", &icons::GROUP, None, Action::Group))
        .child(divider())
        .child(shape_btn)
        .child(conn_btn)
        .child(divider())
        .child(pen_btn)
        .child(choice("eraser", "橡皮  E", &icons::ERASER, Tool::Eraser))
        .child(ui.palette(s, "palette", stroke_color(s)))
}

fn dock_flyout(s: &State, w: f32, h: f32, ui: Layout) -> Option<El> {
    let bar_x = dock_x(w, ui);
    let bar_top = h - ui.margin - ui.height();
    let pop_y = (bar_top - 8. - ui.height()).max(12.);
    if s.shape_pop_open {
        let anchor = bar_x + 5. + 4. * ui.side + 2. * 5. + 6. * ui.gap + ui.side * 0.5;
        let pw = ui.width(3, 0);
        let x = (anchor - pw * 0.5).clamp(10., (w - pw - 10.).max(10.));
        return Some(
            ui.rail("shape-pop", "选择形状")
                .absolute(x, pop_y)
                .child(ui.button("pop-rectangle", "矩形  R", &icons::RECTANGLE, Some(s.input.tool == Tool::Rectangle), Action::Tool(Tool::Rectangle)))
                .child(ui.button("pop-ellipse", "椭圆  O", &icons::ELLIPSE, Some(s.input.tool == Tool::Ellipse), Action::Tool(Tool::Ellipse)))
                .child(ui.button("pop-diamond", "菱形  D", &icons::DIAMOND, Some(s.input.tool == Tool::Diamond), Action::Tool(Tool::Diamond))),
        );
    }
    if s.connector_pop_open {
        let anchor = bar_x + 5. + 5. * ui.side + 2. * 5. + 7. * ui.gap + ui.side * 0.5;
        let pw = ui.width(2, 0);
        let x = (anchor - pw * 0.5).clamp(10., (w - pw - 10.).max(10.));
        return Some(
            ui.rail("connector-pop", "选择线条")
                .absolute(x, pop_y)
                .child(ui.button("pop-arrow", "箭头  A", &icons::ARROW, Some(s.input.tool == Tool::Arrow), Action::Tool(Tool::Arrow)))
                .child(ui.button("pop-line", "直线  L", &icons::LINE, Some(s.input.tool == Tool::Line), Action::Tool(Tool::Line))),
        );
    }
    if s.brush_pop_open {
        let anchor = bar_x + 5. + 6. * ui.side + 3. * 5. + 9. * ui.gap + ui.side * 0.5;
        let pw = ui.width(3, 0);
        let x = (anchor - pw * 0.5).clamp(10., (w - pw - 10.).max(10.));
        return Some(
            ui.rail("brush-pop", "选择画笔")
                .absolute(x, pop_y)
                .child(ui.button("pop-pen", "钢笔  P", &icons::PEN, Some(s.input.tool == Tool::Pen), Action::Tool(Tool::Pen)))
                .child(ui.button("pop-pencil", "铅笔  B", &icons::PENCIL, Some(s.input.tool == Tool::Pencil), Action::Tool(Tool::Pencil)))
                .child(ui.button("pop-highlighter", "荧光笔  M", &icons::MARKER, Some(s.input.tool == Tool::Highlighter), Action::Tool(Tool::Highlighter))),
        );
    }
    None
}

fn mode_switch(s: &State, w: f32, ui: Layout) -> El {
    let mm = s.mindmap_config().enabled;
    let show_text = w >= 920.;
    let seg = |key: &'static str, title: &'static str, glyph: &'static Icon, active: bool, target: bool| {
        let fg = if active { Color::WHITE } else { ink() };
        let mut btn = row()
            .key(key)
            .role("tab")
            .label(title)
            .checked(active)
            .focusable(true)
            .h(ui.side - 2.)
            .px(if show_text { 10. } else { 8. })
            .gap(5.)
            .center()
            .radius(9.)
            .cursor(Cursor::Pointer)
            .fill(if active { accent() } else { Color::TRANSPARENT })
            .hover(if active { Color::srgb(0x1a544e) } else { Color::srgb(0xe9f0ed) })
            .on_press(move |s: &mut State| s.mindmap_set_mode(target))
            .child(icon(glyph, 16.).color(fg));
        if show_text {
            btn = btn.child(text(title).font(TextStyle::new(12.5, 560.)).color(fg));
        }
        btn
    };
    let est_w = if show_text { 152. } else { 78. };
    ui.rail("mode-switch", "画布模式切换")
        .gap(2.)
        .px(4.)
        .absolute(((w - est_w) * 0.5).max(ui.margin), top_bar_y())
        .child(seg("mode-canvas", "画布", &icons::CANVAS_MODE, !mm, false))
        .child(seg("mode-mindmap", "脑图", &icons::MINDMAP, mm, true))
}

fn search_bar(s: &State, w: f32, ui: Layout) -> Option<El> {
    if !s.search_open {
        return None;
    }
    let panel_w = 340_f32.min((w - 2. * ui.margin).max(200.));
    let count_text = if s.search_query.text.trim().is_empty() {
        String::new()
    } else if s.search_hits.is_empty() {
        "0 匹配".into()
    } else {
        format!("{} / {}", s.search_index + 1, s.search_hits.len())
    };
    let chip = |key: &'static str, title: &'static str, active: bool, toggle: fn(&mut State)| {
        el().key(key)
            .role("button")
            .label(title)
            .checked(active)
            .focusable(true)
            .h(24.)
            .px(9.)
            .radius(7.)
            .center()
            .cursor(Cursor::Pointer)
            .fill(if active { accent() } else { Color::TRANSPARENT })
            .border(1., if active { accent() } else { outline() })
            .on_press(move |s: &mut State| {
                toggle(s);
                s.run_search(true);
            })
            .child(
                text(title)
                    .font(TextStyle::new(11.5, 520.))
                    .color(if active { Color::WHITE } else { ink() }),
            )
    };
    let field = text_input(&s.search_query, TextStyle::new(13., 450.).lh(26.))
        .single_line()
        .key("canvas-search-input")
        .label("搜索画布内容")
        .placeholder("搜索卡片、笔记、分组或连线…", muted())
        .color(ink())
        .caret(accent(), accent().alpha(0.18))
        .grow(1.)
        .h(28.)
        .on_edit(|s: &mut State| &mut s.search_query)
        .on_input_change(|s: &mut State, _| s.run_search(true))
        .on_submit(|s: &mut State, _| s.step_search(1))
        .on_key(|s: &mut State, e, tx| {
            if e.key == Key::Escape {
                s.close_search(tx);
                return true;
            }
            if e.key == Key::Enter && e.mods.shift {
                s.step_search(-1);
                return true;
            }
            false
        });
    Some(
        col()
            .key("search-panel")
            .role("search")
            .label("画布内搜索")
            .absolute(
                (w - ui.margin - panel_w).max(ui.margin),
                top_bar_y() + ui.height() + 8.,
            )
            .w(panel_w)
            .padding(8.)
            .gap(6.)
            .radius(14.)
            .fill(Color::WHITE)
            .border(1., outline())
            .shadow(6., 22., ink().alpha(0.15))
            .hit()
            .on_press(|_: &mut State| {})
            .child(
                row()
                    .w_full()
                    .items_center()
                    .gap(4.)
                    .child(icon(&icons::SEARCH, 15.).color(muted()))
                    .child(field)
                    .child(
                        text(count_text)
                            .font(TextStyle::new(11.5, 500.))
                            .color(muted()),
                    )
                    .child(
                        el().key("search-prev")
                            .role("button")
                            .label("上一个匹配")
                            .size(26., 26.)
                            .radius(7.)
                            .center()
                            .cursor(Cursor::Pointer)
                            .hover(Color::srgb(0xe9f0ed))
                            .on_press(|s: &mut State| s.step_search(-1))
                            .child(icon(&icons::LEFT, 15.).color(ink())),
                    )
                    .child(
                        el().key("search-next")
                            .role("button")
                            .label("下一个匹配")
                            .size(26., 26.)
                            .radius(7.)
                            .center()
                            .cursor(Cursor::Pointer)
                            .hover(Color::srgb(0xe9f0ed))
                            .on_press(|s: &mut State| s.step_search(1))
                            .child(icon(&icons::RIGHT, 15.).color(ink())),
                    )
                    .child(
                        el().key("search-close")
                            .role("button")
                            .label("关闭搜索")
                            .size(26., 26.)
                            .radius(7.)
                            .center()
                            .cursor(Cursor::Pointer)
                            .hover(Color::srgb(0xe9f0ed))
                            .on_press(|s: &mut State, tx: &mut Tx| s.close_search(tx))
                            .child(icon(&icons::CLOSE, 15.).color(muted())),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .items_center()
                    .gap(6.)
                    .child(chip("search-filter-group", "分组", s.search_include_groups, |s| {
                        s.search_include_groups = !s.search_include_groups;
                    }))
                    .child(chip("search-filter-edge", "连线", s.search_include_edges, |s| {
                        s.search_include_edges = !s.search_include_edges;
                    }))
                    .child(
                        text("Enter 下一个 · Shift+Enter 上一个")
                            .font(TextStyle::new(11., 430.))
                            .color(muted()),
                    ),
            ),
    )
}

fn zoom(s: &State, w: f32, h: f32, ui: Layout) -> El {
    ui.rail("zoom", "缩放")
        .absolute(w - ui.zoom_width() - ui.margin, h - ui.height() - ui.margin)
        .child(ui.button(
            "minimap",
            if s.minimap_visible {
                "收起小地图"
            } else {
                "展开小地图"
            },
            &icons::MINIMAP,
            Some(s.minimap_visible),
            Action::Minimap,
        ))
        .child(divider())
        .child(
            ui.cell("zoom-out", "缩小  -", None)
                .on_press(|s: &mut State| s.zoom(s.viewport * 0.5, 0.8))
                .child(icon(&icons::MINUS, 18.).color(ink())),
        )
        .child(
            ui.cell("one-to-one", "回到 100%  0", None)
                .w(ui.one_to_one_width())
                .on_press(|s: &mut State| {
                    s.camera.stop();
                    s.zoom(s.viewport * 0.5, 1. / s.camera.zoom());
                })
                .child(
                    text(format!("{:.0}%", s.camera.zoom() * 100.))
                        .font(TextStyle::new(if ui.side <= 26. { 11.5 } else { 13. }, 550.))
                        .color(ink()),
                ),
        )
        .child(
            ui.cell("zoom-in", "放大  +", None)
                .on_press(|s: &mut State| s.zoom(s.viewport * 0.5, 1.25))
                .child(icon(&icons::PLUS, 18.).color(ink())),
        )
        .child(divider())
        .child(ui.button("fit", "适合窗口  F", &icons::FIT, None, Action::Fit))
}

fn identity(s: &State, w: f32, ui: Layout) -> El {
    let compact = w < 900.;
    let title_max = ui.title_limit(w);
    let path_tip = s
        .path
        .as_ref()
        .map(|p| format!("打开文件菜单 · {}", crate::storage::display_path(p)))
        .unwrap_or_else(|| "打开文件菜单 · 尚未保存到磁盘".into());
    let mut bar = ui
        .rail("document", "文档菜单")
        .role("button")
        .expanded(s.menu_open)
        .help(path_tip)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .absolute(ui.margin, top_bar_y())
        .gap(9.)
        .px(8.)
        .hover(Color::srgb(0xf0f4f1))
        .press_scale(0.985)
        .on_press(|s: &mut State| {
            s.palette_open = false;
            s.open_doc_menu_path.clear();
            s.menu_open = !s.menu_open;
        })
        .child(
            el().size(ui.side, ui.side)
                .radius(10.)
                .fill(accent())
                .center()
                .child(icon(&icons::BRAND, ui.side.min(23.)).color(Color::WHITE)),
        )
        .child(
            text(s.title.clone())
                .max_w(title_max)
                .truncate()
                .font(TextStyle::new(15., 620.))
                .color(ink()),
        )
        .child(icon(&icons::DOWN, 15.).color(muted()));
    let state = if !s.ready {
        "未载入"
    } else if s.saving {
        "保存中"
    } else if s.dirty || s.path.is_none() {
        "未保存"
    } else {
        "已保存"
    };
    let color = if s.dirty || !s.ready || s.path.is_none() {
        Color::srgb(0xbf713d)
    } else {
        accent()
    };
    let light = el().size(6., 6.).radius(3.).fill(color);
    if !compact {
        bar = bar.child(divider()).child(
            row()
                .gap(6.)
                .items_center()
                .mr(5.)
                .child(light)
                .child(text(state).font(TextStyle::new(12., 450.)).color(muted())),
        );
    } else if s.dirty || s.saving || s.path.is_none() {
        bar = bar.child(light.label(state));
    }
    bar
}

fn actions(s: &State, w: f32, ui: Layout) -> El {
    let recording = s.audio.active();
    let save_width = ui.save_width(w);
    let width = ui.actions_width(w);
    let mut save = row()
        .key("save")
        .role("button")
        .label("保存画布和笔记")
        .help("保存  Ctrl+S")
        .focusable(true)
        .cursor(Cursor::Pointer)
        .size(save_width, ui.height() - 3.)
        .radius(12.)
        .center()
        .gap(7.)
        .fill(accent())
        .hover(Color::srgb(0x185950))
        .shadow(3., 10., ink().alpha(0.1))
        .press_scale(0.97)
        .on_press(|s: &mut State, tx: &mut Tx| s.act(Action::Save, tx))
        .child(icon(&icons::SAVE, 16.).color(Color::WHITE));
    if w >= 770. {
        save = save.child(
            text(if s.saving { "保存中" } else { "保存" })
                .font(TextStyle::new(14., 540.))
                .color(Color::WHITE),
        );
    }
    let mut rec = ui
        .cell(
            "record",
            if recording {
                "停止录音"
            } else {
                "开始录音"
            },
            Some(recording),
        )
        .on_press(|s: &mut State, tx: &mut Tx| s.act(Action::Record, tx));
    if recording {
        rec = rec
            .fill(Color::srgb(0xc44438))
            .hover(Color::srgb(0xad392e))
            .child(el().size(13., 13.).radius(3.).fill(Color::WHITE));
    } else {
        rec = rec.child(icon(&icons::MIC, 19.).color(ink()));
    }
    row()
        .absolute(w - ui.margin - width, top_bar_y())
        .items_center()
        .gap(10.)
        .child(
            ui.rail("actions", "媒体与窗口")
                .child(ui.button(
                    "import",
                    "插入媒体或笔记  Ctrl+I",
                    &icons::IMPORT,
                    None,
                    Action::Import,
                ))
                .child(rec)
                .child(ui.button(
                    "pin",
                    if s.pinned {
                        "取消窗口置顶"
                    } else {
                        "窗口置顶"
                    },
                    &icons::PIN,
                    Some(s.pinned),
                    Action::Pin,
                ))
                .child(history_panel::button(s, ui))
                .child(quick_settings::button(s, ui)),
        )
        .child(save)
}

fn choice_group_trigger(
    ui: Layout,
    key: &'static str,
    title: &'static str,
    glyph: &'static Icon,
    group: ChoiceGroup,
    open: bool,
    highlighted: bool,
) -> El {
    let active = open || highlighted;
    ui.cell(key, title, Some(open))
        .expanded(open)
        .on_hover_change(move |s: &mut State, entered, _| {
            if entered {
                s.active_choice_group = Some(group);
            }
        })
        .on_press(move |s: &mut State| {
            s.active_choice_group = Some(group);
        })
        .child(icon(glyph, ui.side.min(18.)).color(if open {
            Color::WHITE
        } else if active {
            accent()
        } else {
            ink()
        }))
        .child(
            el().absolute(ui.side - 7., ui.side - 7.)
                .size(4., 4.)
                .radius(2.)
                .fill(if open {
                    Color::WHITE.alpha(0.85)
                } else {
                    accent().alpha(0.75)
                }),
        )
}

fn sub_pill(
    key: &'static str,
    caption: &'static str,
    glyph: &'static Icon,
    active: bool,
    action: Action,
) -> El {
    row()
        .key(key)
        .role("button")
        .label(caption)
        .help(caption)
        .checked(active)
        .focusable(true)
        .h(30.)
        .px(9.)
        .gap(5.)
        .items_center()
        .radius(8.)
        .fill(if active { accent() } else { Color::TRANSPARENT })
        .hover(if active {
            Color::srgb(0x1a544e)
        } else {
            Color::srgb(0xe9f0ed)
        })
        .cursor(Cursor::Pointer)
        .on_press(move |s: &mut State, tx: &mut Tx| {
            s.active_choice_group = None;
            s.act(action, tx);
        })
        .child(icon(glyph, 14.).color(if active { Color::WHITE } else { accent() }))
        .child(
            text(caption)
                .font(TextStyle::new(12., if active { 600. } else { 510. }))
                .color(if active { Color::WHITE } else { ink() }),
        )
}

fn selection(s: &State, w: f32, h: f32, ui: Layout) -> Option<El> {
    if s.editing.index.is_some()
        || s.editing_edge.is_some()
        || s.editing_shape.is_some()
        || s.menu_open
        || s.settings_open
        || s.history_open
        || s.help
        || s.confirm_close
        || s.tabs.confirm_close_tab.is_some()
        || s.prompt.is_some()
        || s.embed_editor.is_some()
    {
        return None;
    }
    let mut indices = s.scene.selected_indices();
    let first = indices.next();
    let multi = indices.next().is_some();
    let edge = s
        .scene
        .selected_edge()
        .and_then(|i| s.scene.canvas.edges().get(i));
    let node = first.and_then(|i| s.scene.canvas.nodes().get(i));
    let strokes = s.ink.has_selection();
    let group =
        !multi && !strokes && node.is_some_and(|n| matches!(n.kind, NodeKind::Group { .. }));
    let has_any_group = s
        .scene
        .selected_indices()
        .any(|i| matches!(s.scene.canvas.nodes()[i].kind, NodeKind::Group { .. }));
    let can_arrange = edge.is_none()
        && (group
            || multi
            || (strokes && first.is_some())
            || s.ink.selected_indices().nth(1).is_some());
    if edge.is_none() && node.is_none() && !strokes {
        return None;
    }
    let active_color = edge
        .and_then(|e| e.color.as_ref())
        .or_else(|| node.and_then(|n| n.color.as_ref()));
    let pal = &s.theme().palette;
    let color = if let Some(i) = s.ink.selected_indices().next() {
        let color = s.ink.strokes()[i].color.parse().ok();
        tint_with(color.as_ref(), pal, stroke_color(s))
    } else {
        tint_with(active_color, pal, stroke_color(s))
    };

    let mut strip =
        ui.rail("selection-tools", "选中项操作")
            .child(ui.palette(s, "selection-color", color));
    let mut buttons = 2usize; // 颜色 + 删除
    let mut dividers = 0usize;
    let mut sub_flyout: Option<(El, f32)> = None;

    if let Some(e) = edge {
        let style = scene::EdgeStyle::of(e);
        let shape_icon = match style.shape {
            scene::EdgeShape::Curve => &icons::EDGE_CURVE,
            scene::EdgeShape::Straight => &icons::EDGE_STRAIGHT,
            scene::EdgeShape::Elbow => &icons::EDGE_ELBOW,
            scene::EdgeShape::Wavy => &icons::EDGE_WAVY,
        };
        let dash_icon = match style.dash {
            scene::EdgeDash::Solid => &icons::EDGE_SOLID,
            scene::EdgeDash::Dashed | scene::EdgeDash::DashedRound => &icons::EDGE_DASHED,
            scene::EdgeDash::Dotted | scene::EdgeDash::DottedLine => &icons::EDGE_DOTTED,
        };
        let thick_icon = match style.thickness {
            scene::EdgeThickness::Thicker => &icons::EDGE_THICKER,
            _ => &icons::EDGE_THICK,
        };
        let shape_open = s.active_choice_group == Some(ChoiceGroup::EdgeShape);
        let dash_open = s.active_choice_group == Some(ChoiceGroup::EdgeDash);
        let thick_open = s.active_choice_group == Some(ChoiceGroup::EdgeThickness);

        strip = strip
            .child(ui.button(
                "selection-edit",
                "编辑连线文字",
                &icons::EDIT,
                None,
                Action::Edit,
            ))
            .child(divider())
            .child(choice_group_trigger(
                ui,
                "edge-shape-group",
                "连线形状（悬停或点击展开选择）",
                shape_icon,
                ChoiceGroup::EdgeShape,
                shape_open,
                style.shape != scene::EdgeShape::Curve,
            ))
            .child(choice_group_trigger(
                ui,
                "edge-dash-group",
                "连线线型（悬停或点击展开选择）",
                dash_icon,
                ChoiceGroup::EdgeDash,
                dash_open,
                style.dash != scene::EdgeDash::Solid,
            ))
            .child(choice_group_trigger(
                ui,
                "edge-thickness-group",
                "连线粗细（悬停或点击展开选择）",
                thick_icon,
                ChoiceGroup::EdgeThickness,
                thick_open,
                style.thickness != scene::EdgeThickness::Normal,
            ))
            .child(divider())
            .child(ui.button(
                "arrow-start",
                "起点箭头",
                &icons::ARROW_START,
                Some(e.from_end() == End::Arrow),
                Action::ArrowStart,
            ))
            .child(ui.button(
                "arrow-end",
                "终点箭头",
                &icons::ARROW_END,
                Some(e.to_end() == End::Arrow),
                Action::ArrowEnd,
            ))
            .child(divider());
        buttons += 6;
        dividers += 3;

        if shape_open {
            let sub = ui
                .rail("selection-sub-bar", "选择连线形状")
                .gap(3.)
                .child(sub_pill(
                    "edge-shape-curve",
                    "曲线",
                    &icons::EDGE_CURVE,
                    style.shape == scene::EdgeShape::Curve,
                    Action::EdgeShape(scene::EdgeShape::Curve),
                ))
                .child(sub_pill(
                    "edge-shape-straight",
                    "直线",
                    &icons::EDGE_STRAIGHT,
                    style.shape == scene::EdgeShape::Straight,
                    Action::EdgeShape(scene::EdgeShape::Straight),
                ))
                .child(sub_pill(
                    "edge-shape-elbow",
                    "折线",
                    &icons::EDGE_ELBOW,
                    style.shape == scene::EdgeShape::Elbow,
                    Action::EdgeShape(scene::EdgeShape::Elbow),
                ))
                .child(sub_pill(
                    "edge-shape-wavy",
                    "波浪线",
                    &icons::EDGE_WAVY,
                    style.shape == scene::EdgeShape::Wavy,
                    Action::EdgeShape(scene::EdgeShape::Wavy),
                ));
            sub_flyout = Some((sub, 278.));
        } else if dash_open {
            let sub = ui
                .rail("selection-sub-bar", "选择连线线型")
                .gap(3.)
                .child(sub_pill(
                    "edge-dash-solid",
                    "实线",
                    &icons::EDGE_SOLID,
                    style.dash == scene::EdgeDash::Solid,
                    Action::EdgeDash(Some(scene::EdgeDash::Solid)),
                ))
                .child(sub_pill(
                    "edge-dash-dashed",
                    "虚线",
                    &icons::EDGE_DASHED,
                    style.dash == scene::EdgeDash::Dashed,
                    Action::EdgeDash(Some(scene::EdgeDash::Dashed)),
                ))
                .child(sub_pill(
                    "edge-dash-round",
                    "圆虚线",
                    &icons::EDGE_DASHED,
                    style.dash == scene::EdgeDash::DashedRound,
                    Action::EdgeDash(Some(scene::EdgeDash::DashedRound)),
                ))
                .child(sub_pill(
                    "edge-dash-dotted",
                    "点线",
                    &icons::EDGE_DOTTED,
                    style.dash == scene::EdgeDash::Dotted,
                    Action::EdgeDash(Some(scene::EdgeDash::Dotted)),
                ))
                .child(sub_pill(
                    "edge-dash-dotline",
                    "点划线",
                    &icons::EDGE_DOTTED,
                    style.dash == scene::EdgeDash::DottedLine,
                    Action::EdgeDash(Some(scene::EdgeDash::DottedLine)),
                ));
            sub_flyout = Some((sub, 368.));
        } else if thick_open {
            let sub = ui
                .rail("selection-sub-bar", "选择连线粗细")
                .gap(3.)
                .child(sub_pill(
                    "edge-thick-normal",
                    "标准",
                    &icons::EDGE_SOLID,
                    style.thickness == scene::EdgeThickness::Normal,
                    Action::EdgeThickness(Some(scene::EdgeThickness::Normal)),
                ))
                .child(sub_pill(
                    "edge-thick-thick",
                    "加粗",
                    &icons::EDGE_THICK,
                    style.thickness == scene::EdgeThickness::Thick,
                    Action::EdgeThickness(Some(scene::EdgeThickness::Thick)),
                ))
                .child(sub_pill(
                    "edge-thick-thicker",
                    "特粗",
                    &icons::EDGE_THICKER,
                    style.thickness == scene::EdgeThickness::Thicker,
                    Action::EdgeThickness(Some(scene::EdgeThickness::Thicker)),
                ));
            sub_flyout = Some((sub, 206.));
        }
    } else {
        // 分区 1：编辑（单选可编辑项）
        if let (Some(i), Some(n)) = (first, node)
            && !multi
            && !strokes
            && (!matches!(n.kind, NodeKind::File { .. })
                || s.source(i).is_some()
                || exchange::embed(n).is_some())
        {
            strip = strip.child(ui.button(
                "selection-edit",
                "编辑内容",
                &icons::EDIT,
                None,
                Action::Edit,
            ));
            buttons += 1;
        }

        // 分区 2：布局、编组与「卡片尺寸与折叠」二次浮动组
        let foldable = !strokes
            && s.scene.selected_indices().any(|idx| {
                let n = &s.scene.canvas.nodes()[idx];
                !matches!(n.kind, NodeKind::Group { .. }) && !n.extra.contains_key("excalidraw")
            });
        let can_ungroup_ink = !group && s.ink.has_grouped_selection();
        let pure_ink_group = first.is_none() && s.ink.can_group_selection();
        let can_group = multi || (first.is_some() && strokes) || pure_ink_group;
        let has_sec2 = can_arrange || group || can_ungroup_ink || can_group || foldable;
        if has_sec2 {
            strip = strip.child(divider());
            dividers += 1;
        }
        if can_arrange {
            strip = strip.child(
                ui.cell(
                    "selection-arrange",
                    "排列与布局  Ctrl+Shift+L",
                    Some(s.arrange_open),
                )
                .expanded(s.arrange_open)
                .on_press(|s: &mut State| {
                    let next = !s.arrange_open;
                    s.close_popovers();
                    s.arrange_open = next;
                })
                .child(icon(&icons::ARRANGE, 19.).color(if s.arrange_open {
                    Color::WHITE
                } else {
                    ink()
                })),
            );
            buttons += 1;
        }
        if group {
            let folded = first.is_some_and(|i| s.scene.collapsed(i));
            strip = strip.child(ui.button(
                "selection-fold-group",
                if folded {
                    "展开群组并显示内部卡片"
                } else {
                    "折叠群组并隐藏内部卡片"
                },
                &icons::FOLD_CARD,
                Some(folded),
                Action::FoldGroup,
            ));
            buttons += 1;
        }
        if can_group {
            strip = strip.child(ui.button(
                "selection-group",
                if pure_ink_group {
                    "将所选笔迹组合为一幅图  Ctrl+G"
                } else {
                    "将所选对象编组  Ctrl+G"
                },
                &icons::GROUP,
                None,
                Action::GroupSelection,
            ));
            buttons += 1;
        }
        if group || can_ungroup_ink {
            strip = strip.child(
                ui.cell(
                    "selection-ungroup",
                    if can_ungroup_ink {
                        "拆散笔迹组合  Ctrl+Shift+G"
                    } else {
                        "取消分组（保留内容）  Ctrl+Shift+G"
                    },
                    None,
                )
                .on_press(State::ungroup_selection)
                .child(icon(&icons::UNGROUP, 19.).color(ink())),
            );
            buttons += 1;
        }
        if foldable {
            let open = s.active_choice_group == Some(ChoiceGroup::CardOps);
            strip = strip.child(choice_group_trigger(
                ui,
                "selection-group-card",
                "卡片尺寸与折叠（悬停或点击展开二次菜单）",
                &icons::FIT_CONTENT,
                ChoiceGroup::CardOps,
                open,
                false,
            ));
            buttons += 1;
            if open {
                let sub = ui
                    .rail("selection-sub-bar", "卡片尺寸与折叠")
                    .child(ui.button(
                        "selection-card-fold",
                        "折叠 / 展开卡片",
                        &icons::FOLD_CARD,
                        None,
                        Action::CardFold,
                    ))
                    .child(ui.button(
                        "selection-fit-content",
                        "贴合内容尺寸",
                        &icons::FIT_CONTENT,
                        None,
                        Action::FitContent,
                    ));
                sub_flyout = Some((sub, ui.width(2, 0)));
            }
        }

        // 分区 3：「复制与文件/置顶」二次浮动组 + 「层级与隐藏」二次浮动组
        let can_pin = if let (Some(i), Some(n)) = (first, node)
            && !multi
            && !strokes
        {
            s.source(i).is_some()
                || matches!(n.kind, NodeKind::Link { .. })
                || s.attachment(i).is_some_and(|path| {
                    media_engine::MediaKind::of(path).is_some() || recorder::is_audio(path)
                })
        } else {
            false
        };
        let can_reveal_file = if let (Some(i), Some(n)) = (first, node)
            && !multi
            && !strokes
        {
            matches!(n.kind, NodeKind::File { .. }) && s.attachment(i).is_some()
        } else {
            false
        };
        let copy_has_extra = can_pin || can_reveal_file;
        let copy_open = copy_has_extra && s.active_choice_group == Some(ChoiceGroup::CopyOps);
        let layer_open = s.active_choice_group == Some(ChoiceGroup::LayerOps);

        strip = strip.child(divider());
        dividers += 1;
        if copy_has_extra {
            strip = strip.child(choice_group_trigger(
                ui,
                "selection-group-copy",
                "复制、独立窗口置顶与文件定位（悬停或点击展开）",
                &icons::DUPLICATE,
                ChoiceGroup::CopyOps,
                copy_open,
                false,
            ));
            buttons += 1;
            if copy_open {
                let mut sub = ui
                    .rail("selection-sub-bar", "复制与流转")
                    .child(ui.button(
                        "selection-duplicate",
                        "创建副本  Ctrl+D",
                        &icons::DUPLICATE,
                        None,
                        Action::Duplicate,
                    ));
                let mut sub_count = 1usize;
                if can_pin {
                    sub = sub.child(ui.button(
                        "selection-pin",
                        "作为独立窗口置顶",
                        &icons::PIN,
                        None,
                        Action::PinSelection,
                    ));
                    sub_count += 1;
                }
                if can_reveal_file {
                    sub = sub.child(ui.button(
                        "selection-reveal-file",
                        "在文件管理器中显示",
                        &icons::FOLDER_SEARCH,
                        None,
                        Action::RevealSelectedFile,
                    ));
                    sub_count += 1;
                }
                sub_flyout = Some((sub, ui.width(sub_count, 0)));
            }
        } else {
            strip = strip.child(ui.button(
                "selection-duplicate",
                "创建副本  Ctrl+D",
                &icons::DUPLICATE,
                None,
                Action::Duplicate,
            ));
            buttons += 1;
        }

        strip = strip
            .child(choice_group_trigger(
                ui,
                "selection-group-layer",
                "层级与隐藏图层（悬停或点击展开二次菜单）",
                &icons::LAYERS,
                ChoiceGroup::LayerOps,
                layer_open,
                false,
            ))
            .child(divider());
        buttons += 1;
        dividers += 1;

        if layer_open {
            let sub = ui
                .rail("selection-sub-bar", "层级与隐藏")
                .child(ui.button(
                    "selection-front",
                    "移到最上层",
                    &icons::FRONT,
                    None,
                    Action::Front,
                ))
                .child(ui.button(
                    "selection-back",
                    "移到最下层",
                    &icons::BACK,
                    None,
                    Action::Back,
                ))
                .child(divider())
                .child(ui.button(
                    "selection-hide",
                    "隐藏所选图层",
                    &icons::EYE_OFF,
                    None,
                    Action::HideSelection,
                ));
            sub_flyout = Some((sub, ui.width(3, 1)));
        }
    }

    let total_slots = buttons + dividers.div_ceil(2);
    let (x, y) = selection_placement::position(s, w, h, ui, total_slots)?;
    let bar_w = ui.width(buttons, dividers);
    let del_tip = if edge.is_none() && has_any_group {
        if s.delete_group_contents {
            "删除分组及组内内容  Delete"
        } else {
            "仅删除分组框（保留内容）  Delete"
        }
    } else {
        "删除所选内容  Delete"
    };
    let strip = strip.absolute(x, y).child(
        ui.cell("selection-delete", del_tip, None)
            .hover(Color::srgb(0xfcebe8))
            .on_press(|s: &mut State, tx: &mut Tx| s.act(Action::Delete, tx))
            .child(icon(&icons::DELETE, 18.).color(Color::srgb(0xb14b3f))),
    );
    if can_arrange && s.arrange_open {
        let bar = animation::Rect::new(x.into(), y.into(), bar_w.into(), ui.height().into());
        let (panel, bounds) = arrange_panel::view(s, (w, h), ui, bar, group);
        if bounds.intersects(bar) {
            return Some(panel);
        }
        return Some(
            el().absolute(0., 0.)
                .w_full()
                .h_full()
                .child(strip)
                .child(panel),
        );
    }
    if let Some((sub, sub_w)) = sub_flyout {
        let sub_x = (x + bar_w * 0.5 - sub_w * 0.5).clamp(10., (w - sub_w - 10.).max(10.));
        let flip_below = y < top_bar_y() + ui.height() + 18.;
        let sub_y = if flip_below {
            (y + ui.height() + 6.).min((h - ui.margin - ui.height() - ui.height() - 6.).max(10.))
        } else {
            (y - ui.height() - 6.).max(crate::tabs::TAB_BAR_H + 6.)
        };
        return Some(
            el().absolute(0., 0.)
                .w_full()
                .h_full()
                .child(strip)
                .child(sub.absolute(sub_x, sub_y)),
        );
    }
    Some(strip)
}

const DOC_MENU_PAD: f32 = 6.;
const DOC_MENU_ROW_H: f32 = 30.;
const DOC_MENU_DIVIDER_H: f32 = 7.;
const DOC_MENU_BORDER: f32 = 8.;
const DOC_PATH_CARD_H: f32 = 46.;

enum DocMenuNode {
    Leaf {
        key: &'static str,
        label: &'static str,
        glyph: &'static Icon,
        hint: String,
        action: Action,
        separated: bool,
    },
    Submenu {
        key: &'static str,
        label: &'static str,
        glyph: &'static Icon,
        children: Vec<DocMenuNode>,
        separated: bool,
    },
}

impl DocMenuNode {
    fn leaf(
        key: &'static str,
        label: &'static str,
        glyph: &'static Icon,
        hint: impl Into<String>,
        action: Action,
    ) -> Self {
        Self::Leaf {
            key,
            label,
            glyph,
            hint: hint.into(),
            action,
            separated: false,
        }
    }

    fn submenu(
        key: &'static str,
        label: &'static str,
        glyph: &'static Icon,
        children: Vec<DocMenuNode>,
    ) -> Self {
        Self::Submenu {
            key,
            label,
            glyph,
            children,
            separated: false,
        }
    }

    fn separated(mut self) -> Self {
        match &mut self {
            Self::Leaf { separated, .. } | Self::Submenu { separated, .. } => *separated = true,
        }
        self
    }

    fn key(&self) -> &'static str {
        match self {
            Self::Leaf { key, .. } | Self::Submenu { key, .. } => key,
        }
    }

    fn is_separated(&self) -> bool {
        match self {
            Self::Leaf { separated, .. } | Self::Submenu { separated, .. } => *separated,
        }
    }
}

fn doc_menu_panel_height(items: &[DocMenuNode], header_h: f32) -> f32 {
    let dividers = items.iter().filter(|n| n.is_separated()).count() as f32;
    2. * DOC_MENU_PAD + header_h + dividers * DOC_MENU_DIVIDER_H + items.len() as f32 * DOC_MENU_ROW_H
}

fn build_doc_menu_tree(s: &State) -> Vec<DocMenuNode> {
    let has_path = s.path.is_some();

    // 1) 文件 ▸（含三级「附件目录 ▸」）
    let mut file_items = vec![
        DocMenuNode::leaf("menu-new", "新建画布", &icons::NEW, "Ctrl+N", Action::New),
        DocMenuNode::leaf(
            "menu-new-tab",
            "新建标签页",
            &icons::PLUS,
            "Ctrl+T",
            Action::NewTab,
        ),
        DocMenuNode::leaf("menu-open", "打开画布…", &icons::OPEN, "Ctrl+O", Action::Open),
    ];
    if s.ready {
        file_items.push(
            DocMenuNode::leaf("menu-save", "保存画布", &icons::SAVE, "Ctrl+S", Action::Save)
                .separated(),
        );
    }
    if has_path {
        file_items.push(DocMenuNode::leaf(
            "menu-reveal-file",
            "在文件管理器中显示",
            &icons::FOLDER_SEARCH,
            "Ctrl+Shift+R",
            Action::RevealCurrentFile,
        ));
        file_items.push(DocMenuNode::leaf(
            "menu-copy-path",
            "复制当前文件路径",
            &icons::COPY,
            "",
            Action::CopyCurrentPath,
        ));
    }
    let asset_hint = s
        .asset_root
        .as_ref()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "默认".into());
    let mut asset_children = vec![DocMenuNode::leaf(
        "menu-asset-root",
        "设定附件目录…",
        &icons::OPEN,
        asset_hint,
        Action::SetAssetRoot,
    )];
    if s.asset_root.is_some() {
        asset_children.push(DocMenuNode::leaf(
            "menu-clear-asset-root",
            "恢复默认附件目录",
            &icons::CLOSE,
            "画布目录",
            Action::ClearAssetRoot,
        ));
    }
    file_items.push(
        DocMenuNode::submenu("menu-sub-assets", "附件目录", &icons::OPEN, asset_children)
            .separated(),
    );

    let mut root = vec![DocMenuNode::submenu(
        "menu-sub-file",
        "文件",
        &icons::FILE,
        file_items,
    )];

    if s.ready {
        // 2) 插入 ▸（含三级「嵌入对象 ▸」）
        let embed_children = vec![
            DocMenuNode::leaf(
                "menu-formula",
                "插入公式…",
                &icons::TYPE,
                "LaTeX",
                Action::Formula,
            ),
            DocMenuNode::leaf(
                "menu-mermaid",
                "插入 Mermaid…",
                &icons::FLOW_RIGHT,
                "图表",
                Action::Mermaid,
            ),
            DocMenuNode::leaf("menu-pdf", "插入 PDF 页面…", &icons::FILE, "PDF", Action::Pdf),
        ];
        root.push(DocMenuNode::submenu(
            "menu-sub-insert",
            "插入",
            &icons::PLUS,
            vec![
                DocMenuNode::leaf("menu-note", "新建文本卡片", &icons::TYPE, "T", Action::Note),
                DocMenuNode::leaf(
                    "menu-new-md",
                    "新建 Markdown 笔记…",
                    &icons::NEW,
                    ".md",
                    Action::NewMarkdownNote,
                ),
                DocMenuNode::leaf("menu-group", "新建分组", &icons::GROUP, "G", Action::Group),
                DocMenuNode::leaf(
                    "menu-import",
                    "插入媒体或笔记…",
                    &icons::IMPORT,
                    "Ctrl+I",
                    Action::Import,
                )
                .separated(),
                DocMenuNode::leaf(
                    "menu-link",
                    "添加网页链接…",
                    &icons::LINK,
                    "Ctrl+K",
                    Action::Link,
                ),
                DocMenuNode::submenu("menu-sub-embed", "嵌入对象", &icons::LAYERS, embed_children)
                    .separated(),
            ],
        ));

        // 3) 导出与另存为 ▸
        root.push(DocMenuNode::submenu(
            "menu-sub-export",
            "导出与另存为",
            &icons::EXPORT,
            vec![
                DocMenuNode::leaf(
                    "menu-save-canvas",
                    "另存为 JSON Canvas…",
                    &icons::FILE,
                    ".canvas",
                    Action::SaveAsCanvas,
                ),
                DocMenuNode::leaf(
                    "menu-save-excalidraw",
                    "另存为 Excalidraw…",
                    &icons::PENCIL,
                    ".excalidraw",
                    Action::SaveAsExcalidraw,
                ),
                DocMenuNode::leaf(
                    "menu-save-excalidraw-md",
                    "另存为 Obsidian 绘图…",
                    &icons::PENCIL,
                    ".excalidraw.md",
                    Action::SaveAsExcalidrawMd,
                ),
                DocMenuNode::leaf(
                    "menu-mm-export",
                    "导出脑图为 Markdown 大纲",
                    &icons::EXPORT,
                    "",
                    Action::MindmapExportMd,
                )
                .separated(),
            ],
        ));

        // 4) 视图与面板 ▸（含三级「脑图模式 ▸」）
        let mm_children = vec![
            DocMenuNode::leaf(
                "menu-mindmap",
                if s.mindmap_config().enabled {
                    "关闭脑图模式"
                } else {
                    "开启脑图模式"
                },
                &icons::MINDMAP,
                "Alt+M",
                Action::MindmapToggle,
            ),
            DocMenuNode::leaf(
                "menu-mm-layout",
                "一键整理脑图布局",
                &icons::ARRANGE,
                "",
                Action::MindmapLayout,
            ),
            DocMenuNode::leaf(
                "menu-mm-export-view",
                "导出脑图为 Markdown 大纲",
                &icons::EXPORT,
                "",
                Action::MindmapExportMd,
            ),
        ];
        root.push(DocMenuNode::submenu(
            "menu-sub-view",
            "视图与面板",
            &icons::EYE,
            vec![
                DocMenuNode::leaf("menu-fit", "适合窗口", &icons::FIT, "F", Action::Fit),
                DocMenuNode::leaf("menu-reset-zoom", "回到 100%", &icons::FIT, "0", Action::ResetZoom),
                DocMenuNode::leaf(
                    "menu-toggle-ui",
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
                    Action::ToggleUi,
                ),
                DocMenuNode::leaf(
                    "menu-minimap",
                    if s.minimap_visible {
                        "收起小地图"
                    } else {
                        "显示小地图"
                    },
                    &icons::MINIMAP,
                    "",
                    Action::Minimap,
                )
                .separated(),
                DocMenuNode::leaf(
                    "menu-layers",
                    if s.layers_open {
                        "收起图层面板"
                    } else {
                        "打开图层面板"
                    },
                    &icons::LAYERS,
                    "Alt+L",
                    Action::ToggleLayers,
                ),
                DocMenuNode::leaf(
                    "menu-backlinks",
                    "反向链接与关联卡片",
                    &icons::LINK,
                    "Alt+B",
                    Action::Backlinks,
                ),
                DocMenuNode::leaf(
                    "menu-history",
                    "版本历史记录",
                    &icons::HISTORY,
                    "",
                    Action::OpenHistory,
                ),
                DocMenuNode::submenu("menu-sub-mindmap", "脑图模式", &icons::MINDMAP, mm_children)
                    .separated(),
            ],
        ));

        // 5) 画布工具 ▸（含三级「卡片批处理 ▸」）
        let batch_children = vec![
            DocMenuNode::leaf(
                "menu-fold-all",
                "折叠全部卡片",
                &icons::FOLD_CARD,
                "",
                Action::CardFoldAll,
            ),
            DocMenuNode::leaf(
                "menu-expand-all",
                "展开全部卡片",
                &icons::FIT_CONTENT,
                "",
                Action::CardExpandAll,
            ),
            DocMenuNode::leaf("menu-select-all", "全选", &icons::ALL, "Ctrl+A", Action::SelectAll)
                .separated(),
        ];
        root.push(DocMenuNode::submenu(
            "menu-sub-tools",
            "画布工具",
            &icons::LAYERS,
            vec![
                DocMenuNode::leaf(
                    "menu-search",
                    "画布内搜索",
                    &icons::SEARCH,
                    "Ctrl+F",
                    Action::Search,
                ),
                DocMenuNode::leaf(
                    "menu-auto-link",
                    "按双链自动连线",
                    &icons::LINK,
                    "双链",
                    Action::AutoLink,
                ),
                DocMenuNode::leaf(
                    "menu-optimize-layout",
                    "优化布局（避障与重排连线）",
                    &icons::SPARKLES,
                    "",
                    Action::OptimizeLayout,
                ),
                DocMenuNode::submenu("menu-sub-batch", "卡片批处理", &icons::LAYERS, batch_children)
                    .separated(),
            ],
        ));
    }

    root.push(
        DocMenuNode::leaf(
            "menu-settings",
            "偏好设置…",
            &icons::SETTINGS,
            "Ctrl+,",
            Action::OpenSettings,
        )
        .separated(),
    );
    root.push(DocMenuNode::leaf(
        "menu-help",
        "操作指南",
        &icons::HELP,
        "?",
        Action::Help,
    ));
    root
}

fn doc_leaf_row(
    depth: usize,
    key: &'static str,
    label: &'static str,
    glyph: &'static Icon,
    hint: String,
    action: Action,
) -> El {
    let icon_color = if depth == 0 { ink() } else { accent() };
    row()
        .key(key)
        .role("menuitem")
        .label(label)
        .help(label)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .w_full()
        .h(DOC_MENU_ROW_H)
        .items_center()
        .gap(10.)
        .px(10.)
        .radius(8.)
        .hover(Color::srgb(0xe9f0ed))
        .press_scale(0.985)
        .on_hover_change(move |s: &mut State, entered, _| {
            if entered && s.open_doc_menu_path.len() > depth {
                s.set_doc_menu_at(depth, None);
            }
        })
        .on_press(move |s: &mut State, tx: &mut Tx| {
            s.close_doc_menu();
            s.act(action, tx);
        })
        .child(icon(glyph, 16.).color(icon_color))
        .child(
            text(label)
                .grow(1.)
                .font(TextStyle::new(13., 480.))
                .color(ink())
                .truncate(),
        )
        .child(text(hint).font(TextStyle::new(11.5, 430.)).color(muted()))
}

fn doc_sub_row(
    depth: usize,
    key: &'static str,
    label: &'static str,
    glyph: &'static Icon,
    expanded: bool,
) -> El {
    row()
        .key(key)
        .role("menuitem")
        .expanded(expanded)
        .label(label)
        .help(label)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .w_full()
        .h(DOC_MENU_ROW_H)
        .items_center()
        .gap(10.)
        .px(10.)
        .radius(8.)
        .fill(if expanded {
            Color::srgb(0xe9f0ed)
        } else {
            Color::TRANSPARENT
        })
        .hover(Color::srgb(0xe9f0ed))
        .on_hover_change(move |s: &mut State, entered, _| {
            if entered {
                s.set_doc_menu_at(depth, Some(key));
            }
        })
        .on_press(move |s: &mut State| {
            s.set_doc_menu_at(depth, Some(key));
        })
        .child(icon(glyph, 16.).color(accent()))
        .child(
            text(label)
                .grow(1.)
                .font(TextStyle::new(13., 495.))
                .color(ink())
                .truncate(),
        )
        .child(icon(&icons::RIGHT, 13.).color(muted()))
}

struct DocCascadeSpec<'a> {
    depth: usize,
    panel_key: String,
    panel_label: &'static str,
    abs_x: f32,
    abs_y: f32,
    rel_x: f32,
    rel_y: f32,
    width: f32,
    viewport: (f32, f32),
    header: Option<(El, f32)>,
    items: &'a [DocMenuNode],
}

fn render_doc_cascade(s: &State, spec: DocCascadeSpec<'_>) -> El {
    let (w, h) = spec.viewport;
    let rule = || el().h(1.).w_full().fill(outline()).my(3.);
    let mut panel = col()
        .key(spec.panel_key)
        .role("menu")
        .label(spec.panel_label)
        .absolute(spec.rel_x, spec.rel_y)
        .w(spec.width)
        .padding(DOC_MENU_PAD)
        .radius(14.)
        .fill(Color::WHITE)
        .border(1., outline())
        .shadow(
            if spec.depth == 0 { 7. } else { 8. },
            if spec.depth == 0 { 23. } else { 26. },
            ink().alpha(if spec.depth == 0 { 0.16 } else { 0.19 }),
        );

    let mut y_cursor = spec.abs_y + DOC_MENU_PAD;
    if let Some((header_el, header_h)) = spec.header {
        panel = panel.child(header_el).child(rule());
        y_cursor += header_h + DOC_MENU_DIVIDER_H;
    }

    let open_key = s.open_doc_menu_path.get(spec.depth).copied();
    let mut active_sub: Option<(&'static str, &'static str, f32, &[DocMenuNode])> = None;

    for node in spec.items {
        if node.is_separated() {
            panel = panel.child(rule());
            y_cursor += DOC_MENU_DIVIDER_H;
        }
        let row_y = y_cursor;
        y_cursor += DOC_MENU_ROW_H;
        match node {
            DocMenuNode::Leaf {
                key,
                label,
                glyph,
                hint,
                action,
                ..
            } => {
                panel = panel.child(doc_leaf_row(
                    spec.depth,
                    key,
                    label,
                    glyph,
                    hint.clone(),
                    *action,
                ));
            }
            DocMenuNode::Submenu {
                key,
                label,
                glyph,
                children,
                ..
            } => {
                let expanded = open_key == Some(*key);
                if expanded {
                    active_sub = Some((*key, *label, row_y, children.as_slice()));
                }
                panel = panel.child(doc_sub_row(spec.depth, key, label, glyph, expanded));
            }
        }
    }

    if let Some((sub_key, sub_label, trigger_y, children)) = active_sub {
        let sub_w = 248_f32.min((w - 2. * DOC_MENU_BORDER).max(180.));
        let sub_h = doc_menu_panel_height(children, 0.);
        let right_x = spec.abs_x + spec.width - 3.;
        let left_x = spec.abs_x - sub_w + 3.;
        let sub_x = if right_x + sub_w <= w - DOC_MENU_BORDER {
            right_x
        } else if left_x >= DOC_MENU_BORDER {
            left_x
        } else {
            (w - sub_w - DOC_MENU_BORDER).max(DOC_MENU_BORDER)
        };
        let min_y = crate::tabs::TAB_BAR_H + DOC_MENU_BORDER;
        let sub_y = (trigger_y - DOC_MENU_PAD).clamp(min_y, (h - sub_h - DOC_MENU_BORDER).max(min_y));
        let sub_el = render_doc_cascade(
            s,
            DocCascadeSpec {
                depth: spec.depth + 1,
                panel_key: format!("{sub_key}-panel"),
                panel_label: sub_label,
                abs_x: sub_x,
                abs_y: sub_y,
                rel_x: sub_x - spec.abs_x,
                rel_y: sub_y - spec.abs_y,
                width: sub_w,
                viewport: spec.viewport,
                header: None,
                items: children,
            },
        );
        panel = panel.child(sub_el);
    }

    panel
}

fn active_doc_level<'a>(
    roots: &'a [DocMenuNode],
    path: &[&'static str],
) -> (&'a [DocMenuNode], usize, Option<&'static str>) {
    let mut cur = roots;
    let mut depth = 0usize;
    let mut parent_key = None;
    for &key in path {
        if let Some(DocMenuNode::Submenu { children, .. }) = cur.iter().find(|n| n.key() == key) {
            cur = children.as_slice();
            depth += 1;
            parent_key = Some(key);
        } else {
            break;
        }
    }
    (cur, depth, parent_key)
}

fn menu(s: &State, (w, h): (f32, f32), ui: Layout) -> El {
    let th = s.theme();
    let menu_x = ui.margin;
    let menu_y = top_bar_y() + ui.height() + 6.;
    let menu_w = 264_f32.min((w - 2. * ui.margin).max(200.));
    let has_path = s.path.is_some();
    let path_label = s
        .path
        .as_deref()
        .map(crate::storage::display_path)
        .unwrap_or_else(|| "尚未保存到磁盘".to_owned());

    // 顶部当前画布路径定位栏
    let mut path_bar = row()
        .key("menu-file-card")
        .w_full()
        .h(DOC_PATH_CARD_H)
        .px(9.)
        .gap(6.)
        .items_center()
        .radius(9.)
        .fill(th.paper())
        .border(1., th.line())
        .on_hover_change(|s: &mut State, entered, _| {
            if entered && !s.open_doc_menu_path.is_empty() {
                s.open_doc_menu_path.clear();
            }
        })
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .gap(1.)
                .child(
                    text("当前画布位置")
                        .font(TextStyle::new(10.5, 580.))
                        .color(th.accent()),
                )
                .child(
                    text(path_label)
                        .font(TextStyle::new(11., 440.).mono())
                        .color(th.dim())
                        .truncate_middle(),
                ),
        );
    if has_path {
        path_bar = path_bar
            .child(
                el().key("menu-reveal-quick")
                    .role("button")
                    .label("在文件管理器中显示")
                    .help("打开当前画布所在文件夹并选中文件  Ctrl+Shift+R")
                    .focusable(true)
                    .size(26., 26.)
                    .radius(7.)
                    .center()
                    .fill(th.card())
                    .hover(th.hover())
                    .border(1., th.line())
                    .cursor(Cursor::Pointer)
                    .on_press(|s: &mut State, tx: &mut Tx| {
                        s.close_doc_menu();
                        s.reveal_current_file(tx);
                    })
                    .child(icon(&icons::FOLDER_SEARCH, 14.).color(th.accent())),
            )
            .child(
                el().key("menu-copy-path-quick")
                    .role("button")
                    .label("复制文件路径")
                    .help("复制当前画布完整路径")
                    .focusable(true)
                    .size(26., 26.)
                    .radius(7.)
                    .center()
                    .fill(th.card())
                    .hover(th.hover())
                    .border(1., th.line())
                    .cursor(Cursor::Pointer)
                    .on_press(|s: &mut State, tx: &mut Tx| {
                        s.close_doc_menu();
                        s.act(Action::CopyCurrentPath, tx);
                    })
                    .child(icon(&icons::COPY, 13.).color(th.ink())),
            );
    }

    let tree = build_doc_menu_tree(s);
    let main = render_doc_cascade(
        s,
        DocCascadeSpec {
            depth: 0,
            panel_key: "file-menu".to_owned(),
            panel_label: "文档操作",
            abs_x: menu_x,
            abs_y: menu_y,
            rel_x: menu_x,
            rel_y: menu_y,
            width: menu_w,
            viewport: (w, h),
            header: Some((path_bar, DOC_PATH_CARD_H)),
            items: &tree,
        },
    );

    main.modal(true, |s: &mut State| s.close_doc_menu())
        .key_layer(move |s: &mut State, event, tx| {
            let (level, depth, parent_key) = active_doc_level(&tree, &s.open_doc_menu_path);
            if level.is_empty() {
                return false;
            }
            let cur = level.iter().position(|n| Some(n.key()) == tx.focused());
            match event.key {
                Key::Escape => {
                    if let Some(pkey) = parent_key {
                        s.open_doc_menu_path.truncate(depth - 1);
                        tx.focus(pkey, true);
                    } else {
                        s.close_doc_menu();
                    }
                    true
                }
                Key::Left => {
                    if let Some(pkey) = parent_key {
                        s.open_doc_menu_path.truncate(depth - 1);
                        tx.focus(pkey, true);
                        true
                    } else {
                        false
                    }
                }
                Key::Right => {
                    if let Some(DocMenuNode::Submenu { key, children, .. }) =
                        cur.and_then(|i| level.get(i))
                    {
                        s.set_doc_menu_at(depth, Some(*key));
                        if let Some(first) = children.first() {
                            tx.focus(first.key(), true);
                        }
                        true
                    } else {
                        false
                    }
                }
                Key::Up => {
                    let next = cur.map_or(level.len() - 1, |i| (i + level.len() - 1) % level.len());
                    tx.focus(level[next].key(), true);
                    true
                }
                Key::Down => {
                    let next = cur.map_or(0, |i| (i + 1) % level.len());
                    tx.focus(level[next].key(), true);
                    true
                }
                Key::Home => {
                    tx.focus(level[0].key(), true);
                    true
                }
                Key::End => {
                    tx.focus(level[level.len() - 1].key(), true);
                    true
                }
                Key::Enter => {
                    match &level[cur.unwrap_or(0)] {
                        DocMenuNode::Leaf { action, .. } => {
                            let act = *action;
                            s.close_doc_menu();
                            s.act(act, tx);
                        }
                        DocMenuNode::Submenu { key, children, .. } => {
                            s.set_doc_menu_at(depth, Some(*key));
                            if let Some(first) = children.first() {
                                tx.focus(first.key(), true);
                            }
                        }
                    }
                    true
                }
                _ => false,
            }
        })
}

fn help(w: f32, h: f32, ui: Layout) -> El {
    let mut pane = col()
        .key("instructions")
        .role("dialog")
        .label("画布操作")
        .absolute((w - 486.) * 0.5, (h - 490.) * 0.5)
        .w(486.)
        .padding(19.)
        .gap(8.)
        .radius(17.)
        .border(1., outline())
        .shadow(8., 28., ink().alpha(0.17))
        .fill(Color::WHITE)
        .modal(true, |s: &mut State| s.help = false)
        .child(
            row()
                .w_full()
                .items_center()
                .child(
                    text("画布操作")
                        .font(TextStyle::new(18., 600.))
                        .color(ink())
                        .grow(1.),
                )
                .child(
                    ui.cell("close-help", "关闭", None)
                        .on_press(|s: &mut State| s.help = false)
                        .child(icon(&icons::CLOSE, 18.).color(ink())),
                ),
        );
    for (label, shortcut) in [
        ("打开画布或添加媒体", "拖入文件 / Ctrl+O / Ctrl+I"),
        ("移动画布", "空格拖动 / 中键 / 右键"),
        ("滚动与缩放", "滚轮纵移 · Shift+滚轮横移 · Ctrl+滚轮或捏合缩放 / 0 / F"),
        ("隐藏 / 显示界面", "Ctrl+\\（无干扰专注模式，角落按钮可恢复）"),
        ("框选 / 临时反转 / 多选", "拖动空白 / 途中 Alt / Shift 或 Ctrl 点选"),
        ("正交移动 / 原地拖动复制", "Shift+拖动 / Alt+拖动（+Shift 正交）"),
        ("拖动自动连线 / 断开连线", "Ctrl+拖动连附近 / Ctrl+Shift+拖动断连"),
        ("跨子画布移入移出 / 禁吸附", "Ctrl+Alt+拖动（+Shift 复制 / 脑图单移）"),
        ("剪切 / 复制 / 粘贴 / 副本", "Ctrl+X / Ctrl+C / Ctrl+V / Ctrl+D"),
        ("编组 / 取消分组 / 排列", "Ctrl+G / Ctrl+Shift+G / Ctrl+Shift+L"),
        ("四向对齐 / 水平或垂直等距", "Ctrl+Shift+方向键 / Alt+H 或 V"),
        ("钢笔 / 铅笔 / 荧光笔 / 橡皮", "P / B / M / E（Shift 整笔擦）"),
        ("形状与颜色", "R / O / D / A / L / C（Shift 等比）"),
        ("文本 / 分组 / 连线与重连", "T / G / 拖边缘圆点 / Shift 拖重连"),
        ("调整大小 / 编辑 / 完成编辑", "拖右下角(Shift 等比) / Enter 或 F2 / Ctrl+Enter"),
        ("脑图模式切换 / 折叠子树", "Alt+M / Ctrl+/"),
        ("脑图：子节点 / 兄弟节点", "Tab / 脑图下 Enter（Shift+Enter 向上插）"),
        ("脑图：浮动 / 方向子卡 / 导航", "Ctrl+方向 / 脑图 Ctrl+Shift+方向 / Alt+方向"),
        ("撤销 / 重做 / 返回或取消", "Ctrl+Z / Ctrl+Shift+Z / Esc 或 Alt+←"),
        ("多标签页：新建 / 关闭 / 切换", "Ctrl+T / Ctrl+W / Ctrl+Tab / Ctrl+1–9"),
        ("偏好设置 / 打开文件所在位置", "Ctrl+, / Ctrl+Shift+R"),
        ("保存 / 另存为其他格式", "Ctrl+S / 左上角文档菜单"),
    ] {
        pane = pane.child(
            row()
                .items_center()
                .w_full()
                .h(18.)
                .child(
                    text(label)
                        .font(TextStyle::new(13., 470.))
                        .color(ink())
                        .grow(1.),
                )
                .child(
                    text(shortcut)
                        .font(TextStyle::new(12.5, 450.))
                        .color(muted()),
                ),
        );
    }
    pane
}

fn confirm(w: f32, h: f32) -> El {
    let option =
        |id: &'static str, title: &'static str, primary: bool, f: fn(&mut State, &mut Tx)| {
            el().key(id)
                .role("button")
                .label(title)
                .focusable(true)
                .h(34.)
                .px(13.)
                .center()
                .radius(8.)
                .fill(if primary {
                    accent()
                } else {
                    Color::srgb(0xf0f3f1)
                })
                .hover(ink().alpha(0.06))
                .press_scale(0.97)
                .cursor(Cursor::Pointer)
                .on_press(f)
                .child(
                    text(title)
                        .font(TextStyle::new(13., 550.))
                        .color(if primary { Color::WHITE } else { ink() }),
                )
        };
    col()
        .absolute((w - 370.) * 0.5, (h - 156.) * 0.5)
        .key("close-confirm")
        .role("alertdialog")
        .w(370.)
        .padding(22.)
        .gap(13.)
        .radius(16.)
        .fill(Color::WHITE)
        .shadow(8., 28., ink().alpha(0.16))
        .modal(false, |s: &mut State| s.confirm_close = false)
        .child(
            text("保存更改后退出？")
                .font(TextStyle::new(18., 600.))
                .color(ink()),
        )
        .child(
            text("退出时会丢失未保存的画布和笔记更改。")
                .font(TextStyle::new(14., 400.))
                .color(muted()),
        )
        .child(
            row()
                .gap(10.)
                .child(option("cancel-close", "取消", false, |s, _| {
                    s.confirm_close = false
                }))
                .child(option("discard", "放弃更改", false, |_, tx| tx.quit()))
                .child(option("save-quit", "保存并退出", true, |s, tx| {
                    s.act(Action::SaveQuit, tx)
                })),
        )
}

fn status(s: &State, h: f32, ui: Layout) -> El {
    let count = s.scene.selected_indices().count();
    let label = if let Some(edge) = s
        .scene
        .selected_edge()
        .and_then(|i| s.scene.canvas.edges().get(i))
    {
        edge.label
            .as_ref()
            .map_or_else(|| "已选中连线".into(), |l| format!("连线  ·  {l}"))
    } else if count > 0 && s.ink.has_selection() {
        format!(
            "已选中 {count} 个节点和 {} 笔",
            s.ink.selected_indices().count()
        )
    } else if count > 0 {
        format!("已选中 {count} 个节点")
    } else if s.ink.has_selection() {
        format!("已选中 {} 笔", s.ink.selected_indices().count())
    } else {
        // 旧文档可能含自连。保留原记录，但不把不可操作的回环计入状态栏。
        let canvas = &s.scene.canvas;
        let nodes = canvas.nodes().len();
        let edges = canvas
            .edges()
            .iter()
            .filter(|e| e.from_node != e.to_node)
            .count();
        let strokes = s.ink.strokes().len();
        if strokes == 0 {
            format!("{nodes} 个节点    ·    {edges} 条连线")
        } else {
            format!("{nodes} 个节点    ·    {edges} 条连线    ·    {strokes} 笔")
        }
    };
    text(label)
        .absolute(ui.margin + 3., h - ui.margin - ui.height() - 22.)
        .max_w(210.)
        .truncate()
        .font(TextStyle::new(12., 450.))
        .color(muted())
}

fn mindmap_bar(s: &State, w: f32, ui: Layout) -> Option<El> {
    let cfg = s.mindmap_config();
    if !cfg.enabled {
        return None;
    }
    let y = top_bar_y() + ui.height() + 6.;
    let mut bar = ui
        .rail("mindmap-bar", "脑图模式控制栏")
        .gap(3.)
        .px(6.);
    for dir in crate::mindmap::Direction::ALL {
        let active = cfg.direction == dir;
        bar = bar.child(
            el().key(format!("mm-dir-{}", dir.code()))
                .role("button")
                .label(dir.label())
                .focusable(true)
                .h(28.)
                .px(8.)
                .radius(8.)
                .center()
                .cursor(Cursor::Pointer)
                .fill(if active { accent() } else { Color::TRANSPARENT })
                .hover(if active {
                    Color::srgb(0x1a544e)
                } else {
                    Color::srgb(0xe9f0ed)
                })
                .on_press(move |s: &mut State| s.mindmap_set_direction(dir))
                .child(
                    text(dir.label())
                        .font(TextStyle::new(12., 540.))
                        .color(if active { Color::WHITE } else { ink() }),
                ),
        );
    }
    bar = bar
        .child(divider())
        .child(
            el().key("mm-layout")
                .role("button")
                .label("重新整理脑图布局")
                .focusable(true)
                .h(28.)
                .px(8.)
                .radius(8.)
                .center()
                .cursor(Cursor::Pointer)
                .hover(Color::srgb(0xe9f0ed))
                .on_press(|s: &mut State, tx: &mut Tx| s.act(Action::MindmapLayout, tx))
                .child(text("整理").font(TextStyle::new(12., 520.)).color(ink())),
        )
        .child(
            el().key("mm-split")
                .role("button")
                .label("按 Markdown 标题拆分为脑图")
                .focusable(true)
                .h(28.)
                .px(8.)
                .radius(8.)
                .center()
                .cursor(Cursor::Pointer)
                .hover(Color::srgb(0xe9f0ed))
                .on_press(|s: &mut State| s.mindmap_split_headings())
                .child(text("拆标题").font(TextStyle::new(12., 520.)).color(ink())),
        )
        .child(
            el().key("mm-export")
                .role("button")
                .label("导出脑图为 Markdown 大纲")
                .focusable(true)
                .h(28.)
                .px(8.)
                .radius(8.)
                .center()
                .cursor(Cursor::Pointer)
                .hover(Color::srgb(0xe9f0ed))
                .on_press(|s: &mut State, tx: &mut Tx| s.act(Action::MindmapExportMd, tx))
                .child(text("导大纲").font(TextStyle::new(12., 520.)).color(ink())),
        );
    let est_w = 372_f32.min(w - 2. * ui.margin);
    Some(bar.absolute(((w - est_w) * 0.5).max(ui.margin), y))
}

fn ui_restore_button(w: f32, h: f32, ui: Layout) -> El {
    let btn_w = 96.0_f32;
    let btn_h = 32.0_f32;
    row()
        .key("ui-restore")
        .role("button")
        .label("显示界面  Ctrl+\\")
        .help("显示画布界面  ·  Ctrl+\\")
        .focusable(true)
        .absolute(w - ui.margin - btn_w, h - ui.margin - btn_h)
        .size(btn_w, btn_h)
        .px(10.)
        .gap(5.)
        .items_center()
        .center()
        .radius(16.)
        .fill(Color::WHITE.alpha(0.32))
        .hover(Color::WHITE)
        .border(1., outline().alpha(0.45))
        .shadow(2., 10., ink().alpha(0.08))
        .cursor(Cursor::Pointer)
        .press_scale(0.95)
        .on_press(|s: &mut State, tx: &mut Tx| s.act(Action::ToggleUi, tx))
        .child(icon(&icons::EYE, 15.).color(ink().alpha(0.65)))
        .child(
            text("显示界面")
                .font(TextStyle::new(12., 540.))
                .color(ink().alpha(0.65)),
        )
}

pub fn mount(mut root: El, s: &State, (w, h): (f32, f32)) -> El {
    let ui = Layout::new(w);
    if !s.ui_hidden {
        root = root.child(identity(s, w, ui));
    }
    if s.ready && s.ui_hidden {
        root = root.child(ui_restore_button(w, h, ui));
    } else if s.ready {
        root = root
            .child(mode_switch(s, w, ui))
            .child(actions(s, w, ui))
            .child(history_island(s, h, ui))
            .child(toolbar(s, w, h, ui))
            .child(zoom(s, w, h, ui));
        if let Some(pop) = dock_flyout(s, w, h, ui) {
            root = root.child(pop);
        }
        if let Some(bar) = mindmap_bar(s, w, ui) {
            root = root.child(bar);
        }
        if s.color_brush {
            let y = if s.mindmap_config().enabled {
                top_bar_y() + ui.height() + 48.
            } else {
                top_bar_y() + ui.height() + 6.
            };
            let est_w = 276.0_f32.min(w - 2. * ui.margin);
            root = root.child(
                row()
                    .key("color-brush-banner")
                    .absolute(((w - est_w) * 0.5).max(ui.margin), y)
                    .h(32.)
                    .px(10.)
                    .gap(8.)
                    .items_center()
                    .radius(11.)
                    .fill(Color::WHITE)
                    .border(1.2, accent().alpha(0.55))
                    .shadow(4., 14., ink().alpha(0.11))
                    .child(icon(&icons::BRUSH, 14.).color(accent()))
                    .child(
                        text("连续刷色中 · 双击仍可编辑")
                            .font(TextStyle::new(12., 560.))
                            .color(accent()),
                    )
                    .child(
                        el().key("color-brush-exit")
                            .role("button")
                            .label("退出连续刷色 (Esc)")
                            .h(22.)
                            .px(8.)
                            .radius(6.)
                            .center()
                            .cursor(Cursor::Pointer)
                            .fill(Color::srgb(0xe9f0ed))
                            .on_press(|s: &mut State, tx: &mut Tx| s.act(Action::ColorBrush, tx))
                            .child(text("退出").font(TextStyle::new(11.5, 560.)).color(ink())),
                    ),
            );
        }
        if let Some(search) = search_bar(s, w, ui) {
            root = root.child(search);
        }
        if s.layers_open {
            root = root.child(layers_panel::view(s, (w, h), ui));
        } else {
            root = root.child(layers_panel::trigger(s, ui));
        }
        if s.backlinks.open {
            root = root.child(backlinks_panel::view(s, (w, h), ui));
        }
        if w >= 1100. {
            root = root.child(status(s, h, ui));
        }
        if let Some(bar) = selection(s, w, h, ui) {
            root = root.child(bar);
        }
        if let Some(map) = minimap::view(s, (w, h), ui) {
            root = root.child(map);
        }
    }
    if let Some(msg) = &s.message {
        let y = if s.audio.active() {
            top_bar_y() + 128.
        } else {
            top_bar_y() + ui.height() + 10.
        };
        root = root.child(
            row()
                .absolute(w * 0.5 - 230., y)
                .w(460.)
                .items_center()
                .padding(8.)
                .gap(6.)
                .radius(11.)
                .fill(Color::srgb(0xfff2de))
                .border(1., Color::srgb(0xe7c995))
                .child(
                    text(msg.clone())
                        .grow(1.)
                        .wrap()
                        .font(TextStyle::new(13., 450.))
                        .color(ink()),
                )
                .child(
                    ui.cell("dismiss", "关闭提示", None)
                        .on_press(|s: &mut State| s.message = None)
                        .child(icon(&icons::CLOSE, 17.).color(ink())),
                ),
        );
    } else if !s.ready {
        root = root.child(
            text("正在打开画布…")
                .absolute(w * 0.5 - 50., h * 0.5)
                .color(muted()),
        );
    }
    if s.confirm_close {
        root = root.child(confirm(w, h));
    } else if s.help {
        root = root.child(help(w, h, ui));
    } else if s.menu_open {
        root = root.child(menu(s, (w, h), ui));
    } else if s.settings_open {
        root = root.child(quick_settings::view(s, (w, h), ui));
    } else if s.history_open && s.ready {
        root = root.child(history_panel::view(s, (w, h), ui));
    }
    root
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_schema::Node;
    use rune::{Env, Runtime};

    fn window(mut state: State, size: (f32, f32)) -> Runtime<State> {
        state.ready = true;
        let mut rt = Runtime::new(
            state,
            |s, cx| mount(el().w_full().h_full(), s, cx.window_size()),
            size,
            Env::new(false, 1.),
        );
        rt.frame(0.);
        rt
    }

    fn tap(rt: &mut Runtime<State>, key: &str) {
        let (x, y) = rt.find(key).unwrap_or_else(|| panic!("未显示 {key}"));
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1. / 60.);
    }

    #[test]
    fn arrange_panel_fits_small_window_and_does_not_mutate_until_applied() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(Node::new(
            "area",
            180,
            155,
            240,
            175,
            NodeKind::Group {
                label: None,
                background: None,
                background_style: None,
            },
        ));
        let original = s.scene.canvas.clone();
        let mut rt = window(s, (640., 480.));
        assert!(rt.find("selection-ungroup").is_some());
        tap(&mut rt, "selection-arrange");
        assert!(rt.state.arrange_open);
        let [x, y, w, h] = rt.presented("arrange-panel").unwrap().0;
        assert!(x > 0. && y > 56. && x + w < 640. && y + h < rt.presented("tools").unwrap().0[1]);
        for key in [
            "arrange-distribute-y",
            "arrange-flow-down",
            "arrange-justify-x",
            "arrange-justify-y",
            "arrange-select-contents",
        ] {
            let (cx, cy) = rt.find(key).unwrap_or_else(|| panic!("未显示 {key}"));
            assert!((x..x + w).contains(&cx) && (y..y + h).contains(&cy));
        }
        let before = rt.state.arrange_options;
        tap(&mut rt, "arrange-gap-plus");
        tap(&mut rt, "arrange-padding-minus");
        tap(&mut rt, "arrange-columns-plus");
        tap(&mut rt, "arrange-order-reverse");
        tap(&mut rt, "arrange-auto-fit");
        let after = rt.state.arrange_options;
        assert_eq!(after.gap, before.gap + 4);
        assert_eq!(after.padding, before.padding - 4);
        assert_eq!(after.columns, 1);
        assert_eq!(after.order, arrange::Order::Reverse);
        assert_ne!(after.fit, before.fit);
        assert_eq!(rt.state.scene.canvas, original);
        assert!(!rt.state.dirty);
        // 空白区域的点击只负责关闭弹层。
        rt.pointer_down(6., 6.);
        rt.pointer_up(6., 6.);
        rt.frame(1. / 60.);
        assert!(!rt.state.arrange_open);
    }

    #[test]
    fn multiple_strokes_and_mixed_selections_offer_arrangement() {
        use animation::Point;
        use ink::{Brush, Ink, Sample, Stroke};
        for (stroke_count, node_count) in [(2, 0), (1, 1), (0, 2), (1, 0), (0, 1)] {
            let mut s = State::open(crate::state::DEMO.into());
            s.ink = Ink::new(
                (0..stroke_count)
                    .map(|i| {
                        Stroke::new(
                            format!("dot-{i}"),
                            Brush::Pen,
                            "#22675e",
                            2.,
                            1.,
                            vec![Sample::new(
                                Point::new(220. + i as f64 * 90., 224.),
                                None,
                                0.,
                            )],
                        )
                    })
                    .collect(),
            );
            s.ink.select_all();
            for i in 0..node_count {
                s.scene.add(Node::new(
                    format!("note-{i}"),
                    330 + 80 * i,
                    200,
                    70,
                    70,
                    NodeKind::Text {
                        text: "测试".into(),
                    },
                ));
            }
            s.scene.select_all();
            let rt = window(s, (720., 500.));
            assert_eq!(
                rt.find("selection-arrange").is_some(),
                stroke_count + node_count > 1
            );
            assert!(rt.find("selection-ungroup").is_none());
        }
    }

    #[test]
    fn settings_work_in_a_narrow_window_and_restore_defaults() {
        let mut state = State::open(crate::state::DEMO.into());
        state.palette_open = true;
        let mut rt = window(state, (720., 500.));
        let tap_s = |rt: &mut Runtime<State>, key: &str| {
            for _ in 0..10 {
                let (x, y) = rt.find(key).unwrap_or_else(|| panic!("未显示 {key}"));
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
            tap(rt, key);
        };
        tap(&mut rt, "settings");
        assert!(rt.state.settings_open && !rt.state.palette_open);
        let [x, y, w, h] = rt.presented("quick-settings").unwrap().0;
        assert!(x >= 0. && y >= 0. && x + w <= 720. && y + h <= 500.);

        // 常规与保存 Tab：保存方式下拉 + 保存间隔 + 关闭自动保存
        tap_s(&mut rt, "settings-auto-save-delay-plus");
        tap_s(&mut rt, "settings-save-mode");
        tap_s(&mut rt, "settings-save-mode-manual");
        tap_s(&mut rt, "settings-save-on-close");
        assert!(!rt.state.auto_save && rt.state.auto_save_delay == 3 && !rt.state.save_on_close);

        // 外观与网格 Tab：网格可见性、纹理样式下拉、吸附、间距
        tap(&mut rt, "settings-tab-appearance");
        tap_s(&mut rt, "settings-grid-style");
        tap_s(&mut rt, "settings-grid-style-lines");
        tap_s(&mut rt, "settings-grid-visible");
        tap_s(&mut rt, "settings-grid-snap");
        tap_s(&mut rt, "settings-grid-size-plus");
        assert!(!rt.state.grid_visible);
        assert_eq!(rt.state.grid_style, crate::preferences::GridStyle::Lines);

        // 视图与交互 Tab：围绕指针缩放
        tap(&mut rt, "settings-tab-interaction");
        tap_s(&mut rt, "settings-zoom-to-pointer");
        assert!(!rt.state.zoom_to_pointer);

        // 对齐与布局 Tab：参考线、吸附对象、容差、磁吸端口
        tap(&mut rt, "settings-tab-layout");
        tap_s(&mut rt, "settings-smart-guides");
        tap_s(&mut rt, "settings-snap-objects");
        tap_s(&mut rt, "settings-guide-tolerance-minus");
        tap_s(&mut rt, "settings-snap-ports");
        let snap = rt.state.scene.snap;
        assert!(!snap.grid_snap && !snap.smart_guides && !snap.snap_objects && !snap.snap_ports);
        assert_eq!((snap.grid_size, snap.guide_tolerance), (24, 5));

        // 恢复默认
        tap(&mut rt, "settings-reset");
        let snap = rt.state.scene.snap;
        assert!(rt.state.grid_visible && rt.state.zoom_to_pointer);
        assert!(rt.state.auto_save && rt.state.auto_save_delay == 2 && rt.state.save_on_close);
        assert_eq!(rt.state.grid_style, crate::preferences::GridStyle::Dots);
        assert!(snap.grid_snap && snap.smart_guides && snap.snap_objects && snap.snap_ports);
        assert_eq!((snap.grid_size, snap.guide_tolerance), (20, 6));
        tap(&mut rt, "settings-close");
        assert!(!rt.state.settings_open && !rt.state.dirty);
    }

    #[test]
    fn selection_secondary_flyout_and_edge_style_menus_work() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(Node::new(
            "a",
            220,
            240,
            180,
            120,
            NodeKind::Text { text: "测试".into() },
        ));
        let mut rt = window(s, (1000., 700.));

        // 卡片二次浮动子栏（卡片尺寸与折叠）
        tap(&mut rt, "selection-group-card");
        assert_eq!(rt.state.active_choice_group, Some(ChoiceGroup::CardOps));
        assert!(rt.find("selection-sub-bar").is_some());
        assert!(rt.find("selection-card-fold").is_some());
        assert!(rt.find("selection-fit-content").is_some());

        // 层级与隐藏二次浮动子栏
        tap(&mut rt, "selection-group-layer");
        assert_eq!(rt.state.active_choice_group, Some(ChoiceGroup::LayerOps));
        assert!(rt.find("selection-front").is_some());
        assert!(rt.find("selection-back").is_some());
        assert!(rt.find("selection-hide").is_some());

        // 连线样式二次浮动下拉（线型与粗细，不再循环盲切）
        rt.update(|s, _| {
            s.scene.add(Node::new(
                "b",
                560,
                240,
                180,
                120,
                NodeKind::Text { text: "目标".into() },
            ));
            s.scene
                .canvas
                .edges_mut()
                .push(canvas_schema::Edge::new("e1", "a", "b"));
            s.scene.select_edge(0);
            s.active_choice_group = None;
        });
        rt.frame(1. / 60.);
        tap(&mut rt, "edge-dash-group");
        tap(&mut rt, "edge-dash-dotted");
        assert_eq!(
            scene::EdgeStyle::of(&rt.state.scene.canvas.edges()[0]).dash,
            scene::EdgeDash::Dotted
        );
        tap(&mut rt, "edge-thickness-group");
        tap(&mut rt, "edge-thick-thicker");
        assert_eq!(
            scene::EdgeStyle::of(&rt.state.scene.canvas.edges()[0]).thickness,
            scene::EdgeThickness::Thicker
        );
    }

    #[test]
    fn menu_and_selection_controls_work_at_minimum_size() {
        let mut s = State::open(crate::state::DEMO.into());
        s.title = "宽度很长的画布标题".repeat(15);
        s.ready = true;
        s.scene.add(canvas_schema::Node::new(
            "note",
            0,
            0,
            120,
            90,
            NodeKind::Text {
                text: "画布".into(),
            },
        ));
        let mut rt = Runtime::new(
            s,
            |s, cx| mount(el().w_full().h_full(), s, cx.window_size()),
            (720., 500.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let rect = |key| rt.presented(key).unwrap().0;
        let disjoint = |a, b| {
            let [x, y, w, h] = rect(a);
            let [bx, by, bw, bh] = rect(b);
            x + w <= bx || bx + bw <= x || y + h <= by || by + bh <= y
        };
        assert!(disjoint("document", "selection-tools"));
        assert!(disjoint("selection-tools", "actions"));
        assert!(disjoint("tools", "zoom"));
        assert!(
            rect("selection-tools")[1] > 90.,
            "贴顶节点的工具栏应放到下方"
        );
        assert!(disjoint("selection-tools", "tools"));
        let (x, y) = rt.find("document").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1. / 60.);
        assert!(rt.state.menu_open);
        for key in [
            "menu-sub-file",
            "menu-sub-insert",
            "menu-sub-export",
            "menu-sub-view",
            "menu-sub-tools",
            "menu-settings",
            "menu-help",
        ] {
            let (x, y) = rt.find(key).unwrap();
            assert!((0.0..720.0).contains(&x) && (0.0..500.0).contains(&y));
        }
        // 展开「文件 ▸」二级及「附件目录 ▸」三级级联子菜单
        tap(&mut rt, "menu-sub-file");
        for key in ["menu-new", "menu-new-tab", "menu-open", "menu-save", "menu-sub-assets"] {
            let (x, y) = rt.find(key).unwrap();
            assert!((0.0..720.0).contains(&x) && (0.0..500.0).contains(&y));
        }
        tap(&mut rt, "menu-sub-assets");
        assert!(rt.find("menu-asset-root").is_some());

        // 展开「导出与另存为 ▸」二级子菜单
        tap(&mut rt, "menu-sub-export");
        for key in [
            "menu-save-canvas",
            "menu-save-excalidraw",
            "menu-save-excalidraw-md",
            "menu-mm-export",
        ] {
            let (x, y) = rt.find(key).unwrap();
            assert!((0.0..720.0).contains(&x) && (0.0..500.0).contains(&y));
        }

        // 展开「插入 ▸」二级与「嵌入对象 ▸」三级级联子菜单
        tap(&mut rt, "menu-sub-insert");
        for key in ["menu-note", "menu-import", "menu-link", "menu-sub-embed"] {
            let (x, y) = rt.find(key).unwrap();
            assert!((0.0..720.0).contains(&x) && (0.0..500.0).contains(&y));
        }
        tap(&mut rt, "menu-sub-embed");
        for key in ["menu-formula", "menu-mermaid", "menu-pdf"] {
            let (x, y) = rt.find(key).unwrap();
            assert!((0.0..720.0).contains(&x) && (0.0..500.0).contains(&y));
        }
        assert_eq!(
            rt.state.open_doc_menu_path,
            vec!["menu-sub-insert", "menu-sub-embed"]
        );

        // 展开「视图与面板 ▸」与「脑图模式 ▸」三级子菜单
        tap(&mut rt, "menu-sub-view");
        tap(&mut rt, "menu-sub-mindmap");
        assert!(rt.find("menu-mindmap").is_some());
        assert!(rt.find("menu-mm-layout").is_some());

        // Esc 逐层收起：三级 -> 二级 -> 一级关闭
        rt.key(rune::KeyEvent {
            key: Key::Escape,
            mods: rune::Mods::default(),
        });
        rt.frame(1. / 60.);
        assert_eq!(rt.state.open_doc_menu_path, vec!["menu-sub-view"]);
        rt.key(rune::KeyEvent {
            key: Key::Escape,
            mods: rune::Mods::default(),
        });
        rt.frame(1. / 60.);
        assert!(rt.state.open_doc_menu_path.is_empty() && rt.state.menu_open);
        rt.key(rune::KeyEvent {
            key: Key::Escape,
            mods: rune::Mods::default(),
        });
        rt.frame(1. / 60.);
        assert!(!rt.state.menu_open);
    }

    #[test]
    fn rails_fit_without_covering_one_another() {
        for width in [640., 714., 715., 759., 760., 770., 900., 1079., 1080., 1320.] {
            let ui = Layout::new(width);
            // 底部三段式悬浮岛：左下历史岛 + 居中 9 槽 Dock + 右下缩放岛（含小地图按钮）互不覆盖
            assert!(
                ui.width(5, 1) + ui.width(9, 3) + ui.zoom_width() + 10. + 2. * ui.margin <= width,
                "width={width}"
            );
            assert!(
                ui.title_limit(width) + 180. + 2. * ui.margin + ui.actions_width(width) < width
            );
        }
    }

    #[test]
    fn pdf_has_an_edit_control_without_markdown_source() {
        let mut s = State::open(crate::state::DEMO.into());
        s.ready = true;
        s.scene.add(canvas_schema::Node::new(
            "pdf",
            220,
            170,
            190,
            230,
            NodeKind::File {
                file: "guide.pdf".into(),
                subpath: Some("#page=3".into()),
            },
        ));
        let mut rt = Runtime::new(
            s,
            |s, cx| mount(el().w_full().h_full(), s, cx.window_size()),
            (720., 500.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        assert!(rt.find("selection-edit").is_some());
        assert!(rt.presented("selection-tools").unwrap().0[1] < 170.);
    }

    #[test]
    fn minimap_is_visible_by_default_toggles_cleanly_and_navigates_camera() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(canvas_schema::Node::new(
            "left",
            -600,
            -400,
            240,
            150,
            NodeKind::Text {
                text: "左上卡片".into(),
            },
        ));
        s.scene.add(canvas_schema::Node::new(
            "right",
            1400,
            900,
            240,
            150,
            NodeKind::Text {
                text: "右下卡片".into(),
            },
        ));
        let mut rt = window(s, (1200., 760.));

        // 默认常驻开启，minimap 按钮位于 zoom 栏最左侧
        assert!(rt.state.minimap_visible);
        assert!(rt.find("minimap").is_some());
        assert!(rt.find("minimap-stage").is_some());
        let zoom_rect = rt.presented("zoom").unwrap().0;
        let btn_rect = rt.presented("minimap").unwrap().0;
        let out_rect = rt.presented("zoom-out").unwrap().0;
        assert!(btn_rect[0] >= zoom_rect[0] && btn_rect[0] < out_rect[0]);

        // 切工具或 close_popovers 均不会收起常驻小地图
        rt.state.change_tool(Tool::Hand);
        rt.state.change_tool(Tool::Select);
        rt.state.close_popovers();
        rt.frame(1. / 60.);
        assert!(rt.state.minimap_visible && rt.find("minimap-stage").is_some());

        // 点击小地图按钮直接收起，再点重新展开
        tap(&mut rt, "minimap");
        assert!(!rt.state.minimap_visible && rt.find("minimap-stage").is_none());
        tap(&mut rt, "minimap");
        assert!(rt.state.minimap_visible && rt.find("minimap-stage").is_some());

        // 在小地图上点击拖动应平移主画布相机，滚轮应缩放且不标脏文档
        let before_offset = rt.state.camera.offset();
        let stage_rect = rt.presented("minimap-stage").unwrap().0;
        rt.pointer_down(stage_rect[0] + stage_rect[2] * 0.85, stage_rect[1] + stage_rect[3] * 0.85);
        rt.frame(1. / 60.);
        let after_down = rt.state.camera.offset();
        assert_ne!(after_down, before_offset);
        rt.pointer_move(stage_rect[0] + stage_rect[2] * 0.2, stage_rect[1] + stage_rect[3] * 0.2);
        rt.pointer_up(stage_rect[0] + stage_rect[2] * 0.2, stage_rect[1] + stage_rect[3] * 0.2);
        rt.frame(1. / 60.);
        let after_drag = rt.state.camera.offset();
        assert!(after_drag.x > after_down.x && after_drag.y > after_down.y);

        let before_target = rt.state.camera.target_zoom();
        let mut ev = rune::WheelEvent::new(0., 120.)
            .at(stage_rect[0] + stage_rect[2] * 0.5, stage_rect[1] + stage_rect[3] * 0.5)
            .precise(false)
            .notch(true);
        ev.ticks = Some(1.0);
        rt.wheel_event(ev);
        rt.frame(1. / 60.);
        assert!(rt.state.camera.target_zoom() > before_target);
        assert!(!rt.state.dirty);
    }
}
