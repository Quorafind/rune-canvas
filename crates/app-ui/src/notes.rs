use std::ops::Range;

use canvas_schema::NodeKind;
use editor::{CalloutKind, Decorations, Line, LineFillKind, LineKind, Style, TableAlign};
use rune::{Color, Cursor, El, LineFill, Span, TextStyle, col, el, icon, row, text, text_input};

use crate::{
    icons,
    paint::{accent, ink, muted},
    state::State,
};

pub fn line_height(kind: LineKind, empty: bool) -> f32 {
    match kind {
        LineKind::Heading(1) => 38.,
        LineKind::Heading(2) => 33.,
        LineKind::Heading(3) => 29.,
        LineKind::Heading(_) => 26.,
        LineKind::Task(_) => 29.,
        LineKind::CalloutHeader(_) => 30.,
        LineKind::CalloutBody(_) => 24.,
        LineKind::TableHeader | LineKind::TableRow => 28.,
        LineKind::TableDelimiter | LineKind::FrontmatterFence => 6.,
        LineKind::FrontmatterProp => 22.,
        LineKind::Code | LineKind::MathBlock => 22.,
        LineKind::Fence => 16.,
        LineKind::Rule => 18.,
        _ if empty => 10.,
        _ => 25.,
    }
}

pub(crate) fn styled(
    mut element: El,
    styles: impl Iterator<Item = (Range<usize>, Style)>,
    z: f32,
) -> El {
    let mut spans = Vec::new();
    for (range, style) in styles {
        let mut span = Span::new(range.start, range.end);
        if let Some(level) = style.heading {
            let (size, weight, color) = match level {
                1 => (26., 700., ink()),
                2 => (22., 670., ink()),
                3 => (19., 640., ink()),
                4 => (17., 620., ink()),
                5 => (15.5, 600., ink()),
                _ => (14.5, 600., muted()),
            };
            span = span.size(size * z).weight(weight).color(color);
        } else if style.bold {
            span = span.bold().color(ink());
        }
        if style.italic {
            span = span.italic();
        }
        if style.highlight {
            span = span
                .bg(Color::srgb(0xffe875).alpha(0.65), 2. * z)
                .color(ink());
        }
        if style.code {
            span = span
                .mono()
                .color(Color::srgb(0x1f6257))
                .size(14. * z)
                .bg(Color::srgb(0xe5eeeb), 1.8 * z);
        }
        if style.link {
            span = span.underline(accent()).color(accent());
        }
        if style.wikilink {
            let wiki = Color::srgb(0x6246ea);
            span = span.underline(wiki.alpha(0.55)).color(wiki);
        }
        if style.tag {
            span = span
                .size(13. * z)
                .weight(530.)
                .color(Color::srgb(0x1e665c))
                .bg(Color::srgb(0xe3f1ed), 2.5 * z);
        }
        if style.math {
            span = span
                .mono()
                .italic()
                .color(Color::srgb(0x284b63))
                .bg(Color::srgb(0xedf2f7), 1.5 * z);
        }
        if style.footnote {
            span = span.size(12. * z).weight(600.).color(accent());
        }
        if style.muted {
            span = span.color(muted());
        }
        if style.strike {
            span = span.color(muted());
            element = element.strike(range.start, range.end, Some(muted()));
        }
        spans.push(span);
    }
    element.spans(spans)
}

pub(crate) fn apply_decorations(mut element: El, d: &Decorations, z: f32) -> El {
    let fills: Vec<LineFill> = d
        .line_fills
        .iter()
        .map(|(r, kind)| {
            let base = LineFill::new(r.start, r.end);
            match *kind {
                LineFillKind::Code => base
                    .bg(Color::srgb(0xeaf2ef))
                    .radius(4. * z)
                    .outset(5. * z, 1. * z),
                LineFillKind::Quote(depth) => base
                    .left_bar(2.5 * z, Color::srgb(0x8eb4aa))
                    .bg(Color::srgb(0x22675e).alpha(0.025 * f32::from(depth.min(3))))
                    .radius(3. * z)
                    .outset(4. * z, 0.),
                LineFillKind::CalloutHeader(k) => {
                    let c = Color::srgb(k.rgb());
                    base.left_bar(3.5 * z, c)
                        .bg(c.alpha(0.12))
                        .radius(5. * z)
                        .outset(6. * z, 2. * z)
                }
                LineFillKind::CalloutBody(k) => {
                    let c = Color::srgb(k.rgb());
                    base.left_bar(3.5 * z, c)
                        .bg(c.alpha(0.055))
                        .radius(5. * z)
                        .outset(6. * z, 1. * z)
                }
                LineFillKind::Frontmatter => base
                    .left_bar(2. * z, Color::srgb(0x9fb3ae))
                    .bg(Color::srgb(0xf0f4f2))
                    .radius(4. * z)
                    .outset(4. * z, 1. * z),
                LineFillKind::TableHeader => base
                    .bg(Color::srgb(0xedf2f0))
                    .radius(4. * z)
                    .outset(4. * z, 1. * z),
                LineFillKind::Math => base
                    .bg(Color::srgb(0xf1f5f9))
                    .radius(5. * z)
                    .outset(6. * z, 1. * z),
            }
        })
        .collect();
    element = element
        .conceal(d.concealed.iter().cloned())
        .replace_ranges(d.replacements.iter().cloned());
    if !fills.is_empty() {
        element = element.line_fills(fills);
    }
    styled(element, d.styles.iter().cloned(), z)
}

fn render_inline_text(line: &Line, skip_spans: usize, width: f32, lh: f32, z: f32, color: Color) -> El {
    let leading: usize = line.spans.iter().take(skip_spans).map(|s| s.text.len()).sum();
    let full = line.text();
    let body = text(full[leading..].to_owned())
        .w(width.max(1.))
        .wrap()
        .font(TextStyle::new(15.5 * z, 400.).lh(lh))
        .color(color);
    styled(
        body,
        line.styled_ranges()
            .skip(skip_spans)
            .map(|(r, s)| (r.start - leading..r.end - leading, s)),
        z,
    )
}

fn task_checkbox(status: char, index: usize, line_idx: usize, label: String, z: f32) -> El {
    let done = matches!(status, 'x' | 'X');
    let (fill, border, symbol) = match status {
        'x' | 'X' => (accent(), accent(), None),
        '-' => (Color::srgb(0x95a5a1), Color::srgb(0x95a5a1), Some("−")),
        '/' => (Color::srgb(0xe3f1ed), accent(), Some("◐")),
        '>' => (Color::srgb(0xe8f0fe), Color::srgb(0x086ddd), Some("›")),
        '!' => (Color::srgb(0xfff1e0), Color::srgb(0xec7500), Some("!")),
        '?' => (Color::srgb(0xf3eeff), Color::srgb(0x7852ee), Some("?")),
        _ => (Color::WHITE, Color::srgb(0xa6b6b2), None),
    };
    let mut box_view = el()
        .key(format!("task-{index}-{line_idx}"))
        .size(16. * z, 16. * z)
        .radius(4. * z)
        .center()
        .cursor(Cursor::Pointer)
        .role("checkbox")
        .checked(done)
        .label(label)
        .fill(fill)
        .border(1.4 * z, border)
        .on_press(move |s: &mut State| {
            let Some(node) = s.scene.canvas.nodes().get(index) else {
                return;
            };
            if let Some(p) = s.previews.get(&node.id)
                && s.source(index) == Some(p.source.as_ref())
                && let Some(new) = p.toggle_task(line_idx)
            {
                s.write_source(index, new);
            }
        });
    if done {
        box_view = box_view.child(icon(&icons::CHECK, 14. * z).color(Color::WHITE));
    } else if let Some(sym) = symbol {
        let fg = if status == '-' { Color::WHITE } else { border };
        box_view = box_view.child(
            text(sym.to_owned())
                .font(TextStyle::new(11. * z, 700.))
                .color(fg),
        );
    }
    box_view
}

fn preview_row(line: &Line, index: usize, w: f32, z: f32) -> El {
    let lh = line_height(line.kind, line.range.is_empty()) * z;
    if line.kind == LineKind::Rule {
        return col()
            .w(w)
            .h(lh)
            .shrink_by(0.)
            .justify_center()
            .child(el().w(w).h((1.2 * z).max(1.)).fill(Color::srgb(0xd4deda)));
    }
    if line.spans.is_empty() {
        return el().h(lh).shrink_by(0.);
    }
    if line.kind == LineKind::Quote {
        let depth = usize::from(line.depth.clamp(1, 4));
        let mut r = row().w(w).shrink_by(0.).gap(8. * z);
        for _ in 0..depth {
            r = r.child(
                el().w((2.5 * z).max(1.))
                    .h_full()
                    .radius(1.5 * z)
                    .fill(Color::srgb(0x8eb4aa)),
            );
        }
        let inner_w = (w - depth as f32 * 10.5 * z).max(1.);
        return r.child(render_inline_text(
            line,
            0,
            inner_w,
            lh,
            z,
            Color::srgb(0x526965),
        ));
    }
    let indent_levels = usize::from(line.depth.min(5));
    let indent_w = indent_levels as f32 * 16. * z;
    let task = matches!(line.kind, LineKind::Task(_));
    let body_w = (w - indent_w - if task { 25. * z } else { 0. }).max(1.);
    let body = render_inline_text(
        line,
        usize::from(task),
        body_w,
        lh,
        z,
        Color::srgb(0x394443),
    );
    let mut r = row().w(w).shrink_by(0.).items_center().gap(9. * z);
    if indent_levels > 0 {
        let mut guides = row().h_full().shrink_by(0.);
        for _ in 0..indent_levels {
            guides = guides.child(
                row()
                    .w(16. * z)
                    .h_full()
                    .child(el().w(1. * z).h_full().fill(Color::srgb(0xdce5e2))),
            );
        }
        r = r.child(guides);
    }
    if task {
        let status = line
            .task_status
            .unwrap_or(if line.kind == LineKind::Task(true) { 'x' } else { ' ' });
        r = r.child(task_checkbox(status, index, line.index, line.text(), z));
    }
    r.child(body)
}

fn callout_block(kind: CalloutKind, lines: &[Line], w: f32, z: f32) -> El {
    let color = Color::srgb(kind.rgb());
    let inner_w = (w - 28. * z).max(1.);
    let mut box_col = col()
        .w(w)
        .shrink_by(0.)
        .px(12. * z)
        .py(9. * z)
        .gap(4. * z)
        .radius(8. * z)
        .fill(color.alpha(0.08))
        .border(1. * z, color.alpha(0.28));
    for (idx, line) in lines.iter().enumerate() {
        if idx == 0 {
            let title_text = line.text();
            let title = text(title_text)
                .w(inner_w)
                .wrap()
                .font(TextStyle::new(15. * z, 650.).lh(22. * z))
                .color(color);
            box_col = box_col.child(
                row()
                    .w(inner_w)
                    .items_center()
                    .gap(6. * z)
                    .child(el().w(3. * z).h(16. * z).radius(1.5 * z).fill(color))
                    .child(title),
            );
        } else if !line.spans.is_empty() {
            box_col = box_col.child(render_inline_text(
                line,
                0,
                inner_w,
                23. * z,
                z,
                Color::srgb(0x2f3e3d),
            ));
        }
    }
    box_col
}

fn frontmatter_block(lines: &[Line], w: f32, z: f32) -> El {
    let inner_w = (w - 22. * z).max(1.);
    let mut box_col = col()
        .w(w)
        .shrink_by(0.)
        .px(11. * z)
        .py(8. * z)
        .gap(3. * z)
        .radius(7. * z)
        .fill(Color::srgb(0xf2f5f3))
        .border(1. * z, Color::srgb(0xdbe3e0));
    box_col = box_col.child(
        text("PROPERTIES".to_owned())
            .font(TextStyle::new(10.5 * z, 650.))
            .color(muted()),
    );
    for line in lines {
        if line.kind == LineKind::FrontmatterProp && !line.spans.is_empty() {
            box_col = box_col.child(render_inline_text(
                line,
                0,
                inner_w,
                20. * z,
                z,
                Color::srgb(0x394443),
            ));
        }
    }
    box_col
}

fn table_block(lines: &[Line], w: f32, z: f32) -> El {
    let cols = lines
        .iter()
        .map(|l| l.table_aligns.len().max(l.table_cells.len()))
        .max()
        .unwrap_or(1)
        .max(1);
    let cell_w = ((w - 2. * z) / cols as f32).max(20. * z);
    let mut table = col()
        .w(w)
        .shrink_by(0.)
        .radius(7. * z)
        .border(1. * z, Color::srgb(0xd4deda))
        .clip_soft(0.);
    let mut row_idx = 0usize;
    for line in lines {
        if line.kind == LineKind::TableDelimiter {
            continue;
        }
        let is_header = line.kind == LineKind::TableHeader;
        let bg = if is_header {
            Color::srgb(0xedf2f0)
        } else if row_idx % 2 == 1 {
            Color::srgb(0xf8faf9)
        } else {
            Color::WHITE
        };
        let mut r = row().w(w).shrink_by(0.).fill(bg);
        for c in 0..cols {
            let align = line.table_aligns.get(c).copied().unwrap_or(TableAlign::None);
            let cell_text = if let Some(span_range) = line.table_cells.get(c) {
                let spans = &line.spans[span_range.clone()];
                let content: String = spans.iter().map(|s| s.text.as_str()).collect();
                let mut pos = 0;
                let styled_ranges: Vec<_> = spans
                    .iter()
                    .map(|s| {
                        let start = pos;
                        pos += s.text.len();
                        (start..pos, s.style)
                    })
                    .collect();
                let t = text(content)
                    .w((cell_w - 12. * z).max(1.))
                    .wrap()
                    .font(TextStyle::new(14. * z, if is_header { 640. } else { 400. }).lh(20. * z))
                    .color(ink());
                styled(t, styled_ranges.into_iter(), z)
            } else {
                el().h(20. * z)
            };
            let mut cell = row()
                .w(cell_w)
                .shrink_by(0.)
                .px(6. * z)
                .py(5. * z)
                .child(cell_text);
            cell = match align {
                TableAlign::Center => cell.justify_center(),
                TableAlign::Right => cell.justify_end(),
                _ => cell,
            };
            r = r.child(cell);
        }
        if row_idx > 0 {
            table = table.child(el().w(w).h(1. * z).fill(Color::srgb(0xe2eae7)));
        }
        table = table.child(r);
        row_idx += 1;
    }
    table
}

fn code_block(lines: &[Line], w: f32, z: f32) -> El {
    let lang = lines.first().and_then(|l| l.lang.as_deref()).unwrap_or("");
    let inner_w = (w - 20. * z).max(1.);
    let mut box_col = col()
        .w(w)
        .shrink_by(0.)
        .px(10. * z)
        .py(8. * z)
        .gap(2. * z)
        .radius(7. * z)
        .fill(Color::srgb(0xedf3f1))
        .border(1. * z, Color::srgb(0xd8e4e0));
    if !lang.is_empty() {
        box_col = box_col.child(
            row().w(inner_w).justify_end().child(
                text(lang.to_owned())
                    .font(TextStyle::new(11. * z, 600.).mono())
                    .color(muted()),
            ),
        );
    }
    for line in lines {
        if line.kind == LineKind::Fence {
            continue;
        }
        box_col = box_col.child(
            text(line.text())
                .w(inner_w)
                .wrap()
                .font(TextStyle::new(13.5 * z, 400.).mono().lh(20. * z))
                .color(Color::srgb(0x1d584e)),
        );
    }
    box_col
}

fn math_block(lines: &[Line], w: f32, z: f32) -> El {
    let body: String = lines
        .iter()
        .map(Line::text)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    col()
        .w(w)
        .shrink_by(0.)
        .px(12. * z)
        .py(8. * z)
        .radius(7. * z)
        .fill(Color::srgb(0xf2f6fa))
        .border(1. * z, Color::srgb(0xdbe5ef))
        .items_center()
        .child(
            text(body)
                .font(TextStyle::new(15. * z, 450.).mono().italic().lh(22. * z))
                .color(Color::srgb(0x284b63)),
        )
}

pub fn note(s: &State, i: usize, w: f32, h: f32, z: f32) -> El {
    let node = &s.scene.canvas.nodes()[i];
    let source = s.source(i).unwrap_or_default();
    let preview = s
        .previews
        .get(&node.id)
        .filter(|p| p.source.as_ref() == source);
    let mut block = col().size(w, h).padding(19. * z).gap(2. * z).clip_soft(0.);
    let mut top = 19.;
    if let NodeKind::File { file, subpath } = &node.kind {
        top += 30.;
        let name = format!("{}{}", file, subpath.as_deref().unwrap_or_default());
        let reserve_yaml = s.attachment(i).is_some_and(crate::storage::is_base) && w > 165. * z;
        let mut header = row()
            .h(30. * z)
            .shrink_by(0.)
            .gap(6. * z)
            .items_center();
        if reserve_yaml {
            header = header.pr(54. * z);
        }
        block = block.child(
            header
                .child(icon(&icons::FILE, 14. * z).color(accent()))
                .child(
                    text(name)
                        .font(TextStyle::new(12.5 * z, 500.))
                        .color(accent())
                        .truncate(),
                ),
        );
    }
    let width = (w - 38. * z).max(1.);
    let height = (h - (top + 9.) * z).max(1.);
    let font = TextStyle::new(15.5 * z, 400.).lh(25. * z);
    if s.editing.index == Some(i) {
        let mut input = text_input(&s.editing.buffer, font)
            .key("editor")
            .size(width, height)
            .wrap()
            .color(ink())
            .caret(accent(), accent().alpha(0.18))
            .placeholder("输入 Markdown…", muted())
            .return_inserts_newline(!s.should_enter_finish())
            .on_key(move |s: &mut State, e, tx| {
                if s.editing.index == Some(i) && e.key == rune::Key::Enter && e.mods.cmd {
                    s.finish_edit();
                    tx.blur();
                    return true;
                }
                false
            })
            .on_submit(move |s: &mut State, tx| {
                if s.editing.index == Some(i) {
                    s.finish_edit();
                    tx.blur();
                }
            })
            .on_edit_opt(move |s: &mut State| {
                (s.editing.index == Some(i)).then_some(&mut s.editing.buffer)
            })
            .on_input_change(|s: &mut State, _| s.sync_edit())
            .on_input_selection(|s: &mut State, _| s.sync_edit())
            .on_focus_change(move |s: &mut State, focused, _| {
                if !focused && s.editing.index == Some(i) {
                    s.finish_edit();
                }
            });
        // 装饰只作用于完全匹配的文档版本。输入、选区、撤销及 IME 都由 Rune 按源字节维护。
        if let Some(preview) = preview {
            input = apply_decorations(input, preview.decorations(), z);
        }
        return block.child(input);
    }
    if let Some(preview) = preview {
        let lines = &preview.lines;
        let mut remaining = height;
        let mut idx = 0;
        while idx < lines.len() && remaining > 0. {
            let line = &lines[idx];
            match line.kind {
                LineKind::FrontmatterFence | LineKind::FrontmatterProp => {
                    let start = idx;
                    while idx < lines.len()
                        && matches!(
                            lines[idx].kind,
                            LineKind::FrontmatterFence | LineKind::FrontmatterProp
                        )
                    {
                        remaining -= line_height(lines[idx].kind, false) * z;
                        idx += 1;
                    }
                    block = block.child(frontmatter_block(&lines[start..idx], width, z));
                }
                LineKind::CalloutHeader(kind) => {
                    let start = idx;
                    remaining -= line_height(line.kind, false) * z;
                    idx += 1;
                    while idx < lines.len() && lines[idx].kind == LineKind::CalloutBody(kind) {
                        remaining -= line_height(lines[idx].kind, false) * z;
                        idx += 1;
                    }
                    block = block.child(callout_block(kind, &lines[start..idx], width, z));
                }
                LineKind::TableHeader | LineKind::TableDelimiter | LineKind::TableRow => {
                    let start = idx;
                    while idx < lines.len()
                        && matches!(
                            lines[idx].kind,
                            LineKind::TableHeader | LineKind::TableDelimiter | LineKind::TableRow
                        )
                    {
                        remaining -= line_height(lines[idx].kind, false) * z;
                        idx += 1;
                    }
                    block = block.child(table_block(&lines[start..idx], width, z));
                }
                LineKind::Fence | LineKind::Code => {
                    let start = idx;
                    while idx < lines.len()
                        && matches!(lines[idx].kind, LineKind::Fence | LineKind::Code)
                    {
                        remaining -= line_height(lines[idx].kind, false) * z;
                        idx += 1;
                    }
                    block = block.child(code_block(&lines[start..idx], width, z));
                }
                LineKind::MathBlock => {
                    let start = idx;
                    while idx < lines.len() && lines[idx].kind == LineKind::MathBlock {
                        remaining -= line_height(lines[idx].kind, false) * z;
                        idx += 1;
                    }
                    block = block.child(math_block(&lines[start..idx], width, z));
                }
                _ => {
                    block = block.child(preview_row(line, i, width, z));
                    remaining -= line_height(line.kind, line.range.is_empty()) * z;
                    idx += 1;
                }
            }
        }
    } else {
        block = block.child(
            text(source.to_owned())
                .font(font)
                .w(width)
                .wrap()
                .color(ink()),
        );
    }
    block
}
