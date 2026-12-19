use crate::source;
use rune_markdown::{Alignment, CodeBlockKind, Event, Options, Parser, Tag, TagEnd};
use std::ops::Range;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Style {
    pub heading: Option<u8>,
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub highlight: bool,
    pub code: bool,
    pub link: bool,
    pub wikilink: bool,
    pub tag: bool,
    pub math: bool,
    pub footnote: bool,
    pub comment: bool,
    pub muted: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CalloutKind {
    Note,
    Abstract,
    Info,
    Todo,
    Tip,
    Success,
    Question,
    Warning,
    Failure,
    Danger,
    Bug,
    Example,
    Quote,
}

impl CalloutKind {
    pub fn from_keyword(raw: &str) -> Self {
        match raw.to_ascii_lowercase().as_str() {
            "abstract" | "summary" | "tldr" => Self::Abstract,
            "info" => Self::Info,
            "todo" => Self::Todo,
            "tip" | "hint" | "important" => Self::Tip,
            "success" | "check" | "done" => Self::Success,
            "question" | "help" | "faq" => Self::Question,
            "warning" | "caution" | "attention" => Self::Warning,
            "failure" | "fail" | "missing" => Self::Failure,
            "danger" | "error" => Self::Danger,
            "bug" => Self::Bug,
            "example" => Self::Example,
            "quote" | "cite" => Self::Quote,
            _ => Self::Note,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::Abstract => "abstract",
            Self::Info => "info",
            Self::Todo => "todo",
            Self::Tip => "tip",
            Self::Success => "success",
            Self::Question => "question",
            Self::Warning => "warning",
            Self::Failure => "failure",
            Self::Danger => "danger",
            Self::Bug => "bug",
            Self::Example => "example",
            Self::Quote => "quote",
        }
    }

    pub const fn default_title(self) -> &'static str {
        match self {
            Self::Note => "Note",
            Self::Abstract => "Abstract",
            Self::Info => "Info",
            Self::Todo => "Todo",
            Self::Tip => "Tip",
            Self::Success => "Success",
            Self::Question => "Question",
            Self::Warning => "Warning",
            Self::Failure => "Failure",
            Self::Danger => "Danger",
            Self::Bug => "Bug",
            Self::Example => "Example",
            Self::Quote => "Quote",
        }
    }

    pub const fn glyph(self) -> &'static str {
        match self {
            Self::Note => "✎",
            Self::Abstract => "▤",
            Self::Info => "ℹ",
            Self::Todo => "☑",
            Self::Tip => "✦",
            Self::Success => "✓",
            Self::Question => "?",
            Self::Warning => "▲",
            Self::Failure => "✕",
            Self::Danger => "⚡",
            Self::Bug => "◉",
            Self::Example => "≡",
            Self::Quote => "❝",
        }
    }

    /// 返回 Obsidian 默认主题对应的 sRGB24 主题色。
    pub const fn rgb(self) -> u32 {
        match self {
            Self::Note | Self::Info | Self::Todo => 0x086ddd,
            Self::Abstract | Self::Tip => 0x00bfbc,
            Self::Success => 0x08b94e,
            Self::Question | Self::Warning => 0xec7500,
            Self::Failure | Self::Danger | Self::Bug => 0xe93147,
            Self::Example => 0x7852ee,
            Self::Quote => 0x7f8885,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TableAlign {
    #[default]
    None,
    Left,
    Center,
    Right,
}

impl From<Alignment> for TableAlign {
    fn from(a: Alignment) -> Self {
        match a {
            Alignment::None => Self::None,
            Alignment::Left => Self::Left,
            Alignment::Center => Self::Center,
            Alignment::Right => Self::Right,
        }
    }
}

impl TableAlign {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineKind {
    Paragraph,
    Heading(u8),
    List,
    Task(bool),
    Code,
    Fence,
    Quote,
    CalloutHeader(CalloutKind),
    CalloutBody(CalloutKind),
    TableHeader,
    TableDelimiter,
    TableRow,
    FrontmatterFence,
    FrontmatterProp,
    MathBlock,
    FootnoteDef,
    Rule,
    Source,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineFillKind {
    Code,
    Quote(u8),
    CalloutHeader(CalloutKind),
    CalloutBody(CalloutKind),
    Frontmatter,
    TableHeader,
    Math,
}

#[derive(Clone, Debug)]
pub struct Span {
    /// 原文中的全局 UTF-8 字节区间，替换后的字符数与字节数均可能改变。
    pub range: Range<usize>,
    pub text: String,
    pub style: Style,
}

#[derive(Clone, Debug)]
pub struct Line {
    pub index: usize,
    pub range: Range<usize>,
    pub kind: LineKind,
    /// 列表或引用嵌套深度（从 0 开始）。
    pub depth: u8,
    /// 扩展任务复选框字符（' ' / 'x' / '-' / '/' / '>' / '!' / '?'）。
    pub task_status: Option<char>,
    /// 围栏代码块语言标识。
    pub lang: Option<String>,
    /// 表格行的列对齐方式。
    pub table_aligns: Vec<TableAlign>,
    /// 表格行中每个单元格在 `spans` 里的起止下标区间。
    pub table_cells: Vec<Range<usize>>,
    pub spans: Vec<Span>,
}

impl Line {
    pub fn raw<'a>(&self, source: &'a str) -> &'a str {
        &source[self.range.clone()]
    }

    pub fn text(&self) -> String {
        self.spans.iter().map(|s| s.text.as_str()).collect()
    }

    /// 用于独立绘制行，返回相对于 [Line::text] 的显示字节位置。
    pub fn styled_ranges(&self) -> impl Iterator<Item = (Range<usize>, Style)> {
        self.spans.iter().scan(0, |pos, span| {
            let start = *pos;
            *pos += span.text.len();
            Some((start..*pos, span.style))
        })
    }

    fn push(&mut self, mut range: Range<usize>, text: &str, mut style: Style) {
        // 整行块事件可能包含 CRLF。换行符始终由原文模型管理。
        range.start = range.start.max(self.range.start);
        range.end = range.end.min(self.range.end);
        if range.start >= range.end || text.is_empty() {
            return;
        }
        // 严格保证区间单调不重叠，防止嵌套或异常输入破坏光标/隐藏映射。
        if let Some(last) = self.spans.last()
            && range.start < last.range.end
        {
            return;
        }
        let done_task = matches!(self.kind, LineKind::Task(true))
            || matches!(self.task_status, Some('x' | 'X' | '-'));
        style.strike |= done_task && !self.spans.is_empty();
        self.spans.push(Span {
            range,
            text: text.to_owned(),
            style,
        });
    }
}

/// 可直接交给 Rune 的 conceal、replace_ranges、spans、line_fills 与 highlights。
/// 所有区间都相对于 [Preview::source]，不能与另一个版本的文本混用。
#[derive(Clone, Debug, Default)]
pub struct Decorations {
    pub concealed: Vec<Range<usize>>,
    pub replacements: Vec<(Range<usize>, String)>,
    pub styles: Vec<(Range<usize>, Style)>,
    pub line_fills: Vec<(Range<usize>, LineFillKind)>,
    pub highlights: Vec<Range<usize>>,
}

impl Decorations {
    fn build(source: &str, lines: &[Line]) -> Self {
        let mut result = Self::default();
        for line in lines {
            if !line.range.is_empty() {
                let fill = match line.kind {
                    LineKind::Code | LineKind::Fence => Some(LineFillKind::Code),
                    LineKind::Quote => Some(LineFillKind::Quote(line.depth.max(1))),
                    LineKind::CalloutHeader(k) => Some(LineFillKind::CalloutHeader(k)),
                    LineKind::CalloutBody(k) => Some(LineFillKind::CalloutBody(k)),
                    LineKind::FrontmatterFence | LineKind::FrontmatterProp => {
                        Some(LineFillKind::Frontmatter)
                    }
                    LineKind::TableHeader => Some(LineFillKind::TableHeader),
                    LineKind::MathBlock => Some(LineFillKind::Math),
                    _ => None,
                };
                if let Some(kind) = fill {
                    result.line_fills.push((line.range.clone(), kind));
                }
            }
            let mut pos = line.range.start;
            for span in &line.spans {
                let range = span.range.clone();
                if pos < range.start {
                    result.concealed.push(pos..range.start);
                }
                if source[range.clone()] != span.text {
                    result.replacements.push((range.clone(), span.text.clone()));
                }
                if span.style.highlight {
                    result.highlights.push(range.clone());
                }
                pos = range.end;
                result.styles.push((range, span.style));
            }
            if pos < line.range.end {
                result.concealed.push(pos..line.range.end);
            }
        }
        result
    }
}

#[derive(Clone, Debug)]
pub struct Preview {
    pub id: String,
    pub revision: u64,
    pub source: Arc<str>,
    pub lines: Vec<Line>,
    decorations: Decorations,
}

impl Preview {
    pub fn decorations(&self) -> &Decorations {
        &self.decorations
    }

    pub fn line_at(&self, byte: usize) -> usize {
        line_index(&self.lines, byte)
    }

    /// 只改变解析器确认的任务框，不触碰代码示例或正文中相似的字符。
    pub fn toggle_task(&self, index: usize) -> Option<String> {
        let line = self.lines.get(index)?;
        if !matches!(line.kind, LineKind::Task(_)) {
            return None;
        }
        source::toggle_at(&self.source, line.spans.first()?.range.start)
    }

    /// 同步生成一份预览。桌面端由 [crate::PreviewPool] 调度，Web 端应在 Worker 中调用。
    pub fn parse(id: String, revision: u64, source: Arc<str>, active: Option<usize>) -> Self {
        let mut lines = render(&source);
        // 先解析整篇，以保留跨行的围栏、列表、引用、Callout、表格与样式上下文，再展开当前行。
        if let Some(line) = active.and_then(|i| lines.get_mut(i)) {
            line.kind = LineKind::Source;
            line.task_status = None;
            line.table_cells.clear();
            line.spans.clear();
            line.push(line.range.clone(), line.raw(&source), Style::default());
        }
        let decorations = Decorations::build(&source, &lines);
        Self {
            id,
            revision,
            source,
            lines,
            decorations,
        }
    }
}

fn line_index(lines: &[Line], byte: usize) -> usize {
    lines
        .partition_point(|line| line.range.start <= byte)
        .saturating_sub(1)
}

/// 识别文档顶部的 YAML Frontmatter（Obsidian Properties）区间，返回正文起始字节偏移。
fn parse_frontmatter(source: &str, lines: &mut [Line]) -> usize {
    if lines.len() < 2 {
        return 0;
    }
    if lines[0].raw(source).trim_end_matches([' ', '\t']) != "---" {
        return 0;
    }
    let Some(close) = (1..lines.len())
        .find(|&i| lines[i].raw(source).trim_end_matches([' ', '\t']) == "---")
    else {
        return 0;
    };
    // 要求至少存在一行像 YAML 属性或列表项的内容，避免把两个普通水平线误判为属性块。
    let has_yaml = (1..close).any(|i| {
        let trimmed = lines[i].raw(source).trim();
        trimmed.is_empty()
            || trimmed.starts_with("- ")
            || trimmed.starts_with('#')
            || trimmed.split_once(':').is_some_and(|(k, _)| {
                let k = k.trim();
                !k.is_empty()
                    && !k.contains(['[', ']', '`'])
                    && k.chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | ' '))
            })
    });
    if close == 1 || !has_yaml {
        return 0;
    }

    lines[0].kind = LineKind::FrontmatterFence;
    lines[close].kind = LineKind::FrontmatterFence;
    for line in &mut lines[1..close] {
        line.kind = LineKind::FrontmatterProp;
        let raw = line.raw(source);
        let base = line.range.start;
        if let Some(colon) = raw.find(':') {
            let key_style = Style {
                bold: true,
                muted: true,
                ..Style::default()
            };
            line.push(base..base + colon + 1, &raw[..colon + 1], key_style);
            if colon + 1 < raw.len() {
                line.push(
                    base + colon + 1..line.range.end,
                    &raw[colon + 1..],
                    Style::default(),
                );
            }
        } else {
            line.push(line.range.clone(), raw, Style::default());
        }
    }
    lines
        .get(close + 1)
        .map_or(source.len(), |line| line.range.start)
}

/// 检查引用首行是否符合 Obsidian `[!type]` Callout 语法，返回类型与 `[!...]` 在该行中的局部字节终点。
fn parse_callout_header(raw_line: &str) -> Option<(CalloutKind, usize, usize)> {
    let bytes = raw_line.as_bytes();
    let mut pos = 0;
    while pos < bytes.len() && matches!(bytes[pos], b' ' | b'\t' | b'>') {
        pos += 1;
    }
    if !raw_line[pos..].starts_with("[!") {
        return None;
    }
    let close = raw_line[pos + 2..].find(']')?;
    let kw = &raw_line[pos + 2..pos + 2 + close];
    if kw.is_empty() || !kw.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return None;
    }
    let mut end = pos + 2 + close + 1;
    if matches!(bytes.get(end), Some(b'+' | b'-')) {
        end += 1;
    }
    while matches!(bytes.get(end), Some(b' ' | b'\t')) {
        end += 1;
    }
    Some((CalloutKind::from_keyword(kw), pos, end))
}

fn task_glyph(status: char) -> &'static str {
    match status {
        'x' | 'X' => "☑ ",
        '-' => "⊟ ",
        '/' => "◐ ",
        '>' => "➤ ",
        '!' => "⚠ ",
        '?' => "❓ ",
        _ => "☐ ",
    }
}

fn render(source: &str) -> Vec<Line> {
    let mut lines: Vec<_> = source::ranges(source)
        .enumerate()
        .map(|(index, range)| Line {
            index,
            range,
            kind: LineKind::Paragraph,
            depth: 0,
            task_status: None,
            lang: None,
            table_aligns: Vec::new(),
            table_cells: Vec::new(),
            spans: Vec::new(),
        })
        .collect();

    let body_offset = parse_frontmatter(source, &mut lines);
    if body_offset >= source.len() {
        return lines;
    }

    let options = Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_AUTOLINKS
        | Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_MATH
        | Options::ENABLE_GFM;
    let mut stack = Vec::<Style>::new();
    let mut lists = Vec::<Option<u64>>::new();
    let mut quote_depth: u8 = 0;
    let mut table_aligns: Vec<TableAlign> = Vec::new();
    let mut table_end_line: usize = 0;
    let mut in_table_head = false;
    let mut in_table_row = false;
    let mut cell_span_start: Option<usize> = None;
    let mut callout_header_consumed: Option<(usize, CalloutKind, usize, usize)> = None;

    for (event, rel_range) in Parser::new_ext(&source[body_offset..], options).into_offset_iter() {
        let range = (rel_range.start + body_offset)..(rel_range.end + body_offset);
        let i = line_index(&lines, range.start);
        let mut style = stack.last().copied().unwrap_or_default();
        match event {
            Event::Start(tag) => {
                match tag {
                    Tag::Heading { level, .. } => {
                        style.heading = Some(level as u8);
                        style.bold = true;
                        lines[i].kind = LineKind::Heading(level as u8);
                    }
                    Tag::BlockQuote(_) => {
                        quote_depth = quote_depth.saturating_add(1);
                        let end = line_index(&lines, range.end.saturating_sub(1));
                        let first_raw = lines[i].raw(source);
                        if quote_depth == 1
                            && let Some((kind, marker_start, marker_end)) =
                                parse_callout_header(first_raw)
                        {
                            lines[i].kind = LineKind::CalloutHeader(kind);
                            lines[i].depth = 1;
                            let base = lines[i].range.start;
                            let has_title = marker_end < first_raw.trim_end().len();
                            let prefix = if has_title {
                                format!("{} ", kind.glyph())
                            } else {
                                format!("{} {}", kind.glyph(), kind.default_title())
                            };
                            let header_style = Style {
                                bold: true,
                                ..Style::default()
                            };
                            lines[i].push(
                                base + marker_start..base + marker_end,
                                &prefix,
                                header_style,
                            );
                            callout_header_consumed =
                                Some((i, kind, base + marker_start, base + marker_end));
                            for line in &mut lines[(i + 1).min(end + 1)..=end] {
                                line.kind = LineKind::CalloutBody(kind);
                                line.depth = 1;
                            }
                        } else {
                            style.italic = true;
                            for line in &mut lines[i..=end] {
                                if !matches!(
                                    line.kind,
                                    LineKind::CalloutHeader(_) | LineKind::CalloutBody(_)
                                ) {
                                    line.kind = LineKind::Quote;
                                }
                                line.depth = line.depth.max(quote_depth);
                            }
                        }
                    }
                    Tag::CodeBlock(kind) => {
                        style.code = true;
                        if let CodeBlockKind::Fenced(info) = kind {
                            let end = line_index(&lines, range.end.saturating_sub(1));
                            lines[end].kind = LineKind::Fence;
                            let line = &mut lines[i];
                            line.kind = LineKind::Fence;
                            if !info.is_empty() {
                                line.lang = Some(info.to_string());
                            }
                            let raw = range.start..line.range.end;
                            line.push(content_range(source, raw, &info), &info, style);
                        }
                    }
                    Tag::List(number) => lists.push(number),
                    Tag::Item => {
                        let depth = lists.len().saturating_sub(1) as u8;
                        let mut marker = indent(&lists);
                        if let Some(Some(n)) = lists.last_mut() {
                            marker.push_str(&format!("{n}. "));
                            *n += 1;
                        } else {
                            marker.push_str("• ");
                        }
                        let line = &mut lines[i];
                        line.depth = depth;
                        line.kind = LineKind::List;
                        let raw = &source[range.start..line.range.end];
                        let end = range.start + raw.find([' ', '\t']).unwrap_or(raw.len());
                        // 检查 Obsidian 扩展任务状态（如 `- [-]`, `- [/]`, `- [>]`, `- [!]`, `- [?]`）
                        let after_space = &source[end..line.range.end];
                        let trimmed = after_space.trim_start_matches([' ', '\t']);
                        let ws_len = after_space.len() - trimmed.len();
                        let ext_status = trimmed.as_bytes().get(..4).and_then(|b| {
                            (b[0] == b'['
                                && b[2] == b']'
                                && b[3].is_ascii_whitespace()
                                && matches!(b[1], b'-' | b'/' | b'>' | b'!' | b'?'))
                            .then_some(b[1] as char)
                        });
                        if let Some(ch) = ext_status {
                            let bracket_start = end + ws_len;
                            line.kind = LineKind::Task(ch == '-');
                            line.task_status = Some(ch);
                            let mut task_prefix = indent(&lists);
                            task_prefix.push_str(task_glyph(ch));
                            line.push(bracket_start..bracket_start + 3, &task_prefix, style);
                        } else {
                            line.push(range.start..end, &marker, style);
                        }
                    }
                    Tag::Table(aligns) => {
                        table_aligns = aligns.into_iter().map(TableAlign::from).collect();
                        table_end_line = line_index(&lines, range.end.saturating_sub(1));
                    }
                    Tag::TableHead => {
                        in_table_head = true;
                        lines[i].kind = LineKind::TableHeader;
                        lines[i].table_aligns = table_aligns.clone();
                        // 表头下一行在 GFM 中必为分隔行（| --- | --- |）
                        if i + 1 <= table_end_line {
                            lines[i + 1].kind = LineKind::TableDelimiter;
                            lines[i + 1].table_aligns = table_aligns.clone();
                        }
                    }
                    Tag::TableRow => {
                        in_table_row = true;
                        lines[i].kind = LineKind::TableRow;
                        lines[i].table_aligns = table_aligns.clone();
                    }
                    Tag::TableCell => {
                        if in_table_head || in_table_row {
                            let line = &mut lines[i];
                            if !line.table_cells.is_empty() {
                                // 在编辑态单元格间保留轻量视觉分隔，使用两单元格之间的 `|` 字节位。
                                let prev_end = line.spans.last().map_or(line.range.start, |s| s.range.end);
                                if prev_end < range.start
                                    && let Some(pipe_rel) = source[prev_end..range.start].find('|')
                                {
                                    let pipe_at = prev_end + pipe_rel;
                                    line.push(
                                        pipe_at..pipe_at + 1,
                                        " │ ",
                                        Style {
                                            muted: true,
                                            ..Style::default()
                                        },
                                    );
                                }
                            }
                            cell_span_start = Some(line.spans.len());
                        }
                        if in_table_head {
                            style.bold = true;
                        }
                    }
                    Tag::FootnoteDefinition(label) => {
                        let line = &mut lines[i];
                        line.kind = LineKind::FootnoteDef;
                        let raw = &source[range.start..line.range.end];
                        if let Some(colon) = raw.find("]:") {
                            let prefix = format!("{label}. ");
                            line.push(
                                range.start..range.start + colon + 2,
                                &prefix,
                                Style {
                                    footnote: true,
                                    bold: true,
                                    ..Style::default()
                                },
                            );
                        }
                    }
                    Tag::Strong => style.bold = true,
                    Tag::Emphasis => style.italic = true,
                    Tag::Strikethrough => style.strike = true,
                    Tag::Link { .. } | Tag::Image { .. } => style.link = true,
                    _ => {}
                }
                stack.push(style);
            }
            Event::End(tag) => {
                stack.pop();
                match tag {
                    TagEnd::List(_) => {
                        lists.pop();
                    }
                    TagEnd::BlockQuote(_) => {
                        quote_depth = quote_depth.saturating_sub(1);
                    }
                    TagEnd::TableHead => in_table_head = false,
                    TagEnd::TableRow => in_table_row = false,
                    TagEnd::Table => {
                        table_aligns.clear();
                        table_end_line = 0;
                    }
                    TagEnd::TableCell => {
                        if let Some(start) = cell_span_start.take() {
                            let end = lines[i].spans.len();
                            lines[i].table_cells.push(start..end);
                        }
                    }
                    _ => {}
                }
            }
            Event::TaskListMarker(checked) => {
                let line = &mut lines[i];
                line.spans.clear();
                line.kind = LineKind::Task(checked);
                line.task_status = Some(if checked { 'x' } else { ' ' });
                let mut marker = indent(&lists);
                marker.push_str(if checked { "☑ " } else { "☐ " });
                line.push(range, &marker, style);
            }
            Event::Text(value) | Event::Html(value) => {
                // 如果处于 Callout 首行，跳过已经被替换为图标前缀的 `[!type]` 区间，并加粗自定义标题。
                let mut eff_range = range.clone();
                let mut eff_style = style;
                if let Some((ci, _, _, marker_end)) = callout_header_consumed
                    && i == ci
                {
                    eff_style.bold = true;
                    eff_style.italic = false;
                    if eff_range.end <= marker_end {
                        continue;
                    }
                    if eff_range.start < marker_end {
                        eff_range.start = marker_end;
                    }
                }
                // 如果扩展任务已把 `[c]` 作为首 span，则裁剪正文起始位跳过 `[c] `。
                if let Some(last) = lines[i].spans.last()
                    && lines[i].task_status.is_some()
                    && matches!(lines[i].task_status, Some('-' | '/' | '>' | '!' | '?'))
                    && eff_range.start < last.range.end + 1
                {
                    let skip_to = (last.range.end + 1).min(eff_range.end);
                    if skip_to >= eff_range.end {
                        continue;
                    }
                    eff_range.start = skip_to;
                }

                let line = &mut lines[i];
                if eff_style.code {
                    line.kind = LineKind::Code;
                    line.push(eff_range, value.trim_end_matches(['\r', '\n']), eff_style);
                } else {
                    if let Some(level) = eff_style.heading {
                        line.kind = LineKind::Heading(level);
                    }
                    let slice = if eff_range == range {
                        value.trim_end_matches(['\r', '\n'])
                    } else {
                        source[eff_range.clone()].trim_end_matches(['\r', '\n'])
                    };
                    if eff_style.link || eff_style.math || slice != source[eff_range.clone()].trim_end_matches(['\r', '\n']) {
                        line.push(eff_range, slice, eff_style);
                    } else {
                        push_obsidian_inlines(line, source, eff_range, eff_style);
                    }
                }
            }
            Event::Code(value) => {
                style.code = true;
                let raw = &source[range.clone()];
                if raw.contains(['\r', '\n']) {
                    let ticks = raw.bytes().take_while(|&c| c == b'\x60').count();
                    push_literal(
                        &mut lines,
                        source,
                        range.start + ticks..range.end - ticks,
                        style,
                    );
                } else {
                    lines[i].push(content_range(source, range, &value), &value, style);
                }
            }
            Event::InlineMath(value) => {
                style.math = true;
                let raw = &source[range.clone()];
                if raw.contains(['\r', '\n']) {
                    let dollars = raw.bytes().take_while(|&c| c == b'$').count();
                    push_literal(
                        &mut lines,
                        source,
                        range.start + dollars..range.end - dollars,
                        style,
                    );
                } else {
                    lines[i].push(content_range(source, range, &value), &value, style);
                }
            }
            Event::DisplayMath(value) => {
                style.math = true;
                let first = line_index(&lines, range.start);
                let last = line_index(&lines, range.end.saturating_sub(1));
                if first == last {
                    lines[first].kind = LineKind::MathBlock;
                    lines[first].push(content_range(source, range, &value), &value, style);
                } else {
                    for idx in first..=last {
                        let line = &mut lines[idx];
                        line.kind = LineKind::MathBlock;
                        let raw = line.raw(source);
                        if raw.trim() == "$$" {
                            continue;
                        }
                        let start = line.range.start + if idx == first && raw.trim_start().starts_with("$$") {
                            raw.find("$$").unwrap_or(0) + 2
                        } else {
                            0
                        };
                        let end = if idx == last && raw.trim_end().ends_with("$$") {
                            line.range.start + raw.rfind("$$").unwrap_or(raw.len())
                        } else {
                            line.range.end
                        };
                        if start < end {
                            line.push(start..end, &source[start..end], style);
                        }
                    }
                }
            }
            Event::FootnoteReference(label) => {
                let text = format!("[{label}]");
                lines[i].push(
                    range,
                    &text,
                    Style {
                        footnote: true,
                        ..style
                    },
                );
            }
            Event::InlineHtml(_) => push_literal(&mut lines, source, range, style),
            Event::Rule => {
                lines[i].kind = LineKind::Rule;
                lines[i].push(range, "────────", style);
            }
            _ => {}
        }
    }
    lines
}

/// 单遍扫描 Obsidian 专属行内语法：`%%注释%%`、`==高亮==`、`[[Wikilink|别名]]`、`![[嵌入]]`、`#tag`。
/// 所有输出区间严格落在 `range` 内且单调不重叠。
fn push_obsidian_inlines(line: &mut Line, source: &str, mut range: Range<usize>, base: Style) {
    range.end = range.end.min(line.range.end);
    if range.start >= range.end {
        return;
    }
    let slice = &source[range.clone()];
    let bytes = slice.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut plain_start = 0;

    let flush_plain = |line: &mut Line, start: usize, end: usize| {
        if start < end {
            let abs_s = range.start + start;
            let abs_e = range.start + end;
            line.push(abs_s..abs_e, &source[abs_s..abs_e], base);
        }
    };

    while i < len {
        // 1. Obsidian 注释 %%...%%（非光标行隐藏）
        if bytes[i] == b'%' && bytes.get(i + 1) == Some(&b'%') {
            if let Some(rel_end) = slice[i + 2..].find("%%") {
                flush_plain(line, plain_start, i);
                i = i + 2 + rel_end + 2;
                plain_start = i;
                continue;
            }
        }

        // 2. Obsidian 高亮 ==...==
        if bytes[i] == b'=' && bytes.get(i + 1) == Some(&b'=') {
            if let Some(rel_end) = slice[i + 2..].find("==")
                && rel_end > 0
                && !slice[i + 2..i + 2 + rel_end].starts_with(' ')
                && !slice[i + 2..i + 2 + rel_end].ends_with(' ')
            {
                flush_plain(line, plain_start, i);
                let content_s = range.start + i + 2;
                let content_e = content_s + rel_end;
                line.push(
                    content_s..content_e,
                    &source[content_s..content_e],
                    Style {
                        highlight: true,
                        ..base
                    },
                );
                i = i + 2 + rel_end + 2;
                plain_start = i;
                continue;
            }
        }

        // 3. Obsidian 双向链接 [[target|alias]] 与嵌入 ![[target|alias]]
        let is_embed = bytes[i] == b'!'
            && bytes.get(i + 1) == Some(&b'[')
            && bytes.get(i + 2) == Some(&b'[');
        let is_wiki = !is_embed && bytes[i] == b'[' && bytes.get(i + 1) == Some(&b'[');
        if is_embed || is_wiki {
            let open_len = if is_embed { 3 } else { 2 };
            if let Some(rel_end) = slice[i + open_len..].find("]]")
                && rel_end > 0
                && !slice[i + open_len..i + open_len + rel_end].contains(['[', ']'])
            {
                flush_plain(line, plain_start, i);
                let inner_s = i + open_len;
                let inner = &slice[inner_s..inner_s + rel_end];
                let (disp_s, disp_e) = if let Some(pipe) = inner.find('|')
                    && pipe + 1 < inner.len()
                {
                    (range.start + inner_s + pipe + 1, range.start + inner_s + rel_end)
                } else {
                    (range.start + inner_s, range.start + inner_s + rel_end)
                };
                let link_style = Style {
                    wikilink: true,
                    ..base
                };
                line.push(disp_s..disp_e, &source[disp_s..disp_e], link_style);
                i = inner_s + rel_end + 2;
                plain_start = i;
                continue;
            }
        }

        // 4. Obsidian 标签 #tag/sub-tag（前导须为空白或行首，且不可为纯数字）
        if bytes[i] == b'#' {
            let at_boundary = i == 0 || {
                let prev = slice[..i].chars().next_back();
                prev.is_some_and(|c| c.is_whitespace() || matches!(c, '(' | '[' | ',' | '，' | '、'))
            };
            if at_boundary && i + 1 < len {
                let mut end = i + 1;
                let mut has_non_digit = false;
                for (off, ch) in slice[i + 1..].char_indices() {
                    if ch.is_alphanumeric() || matches!(ch, '_' | '-' | '/') {
                        if !ch.is_ascii_digit() {
                            has_non_digit = true;
                        }
                        end = i + 1 + off + ch.len_utf8();
                    } else {
                        break;
                    }
                }
                if end > i + 1 && has_non_digit {
                    flush_plain(line, plain_start, i);
                    let abs_s = range.start + i;
                    let abs_e = range.start + end;
                    line.push(
                        abs_s..abs_e,
                        &source[abs_s..abs_e],
                        Style { tag: true, ..base },
                    );
                    i = end;
                    plain_start = i;
                    continue;
                }
            }
        }

        i += slice[i..].chars().next().map_or(1, char::len_utf8);
    }
    flush_plain(line, plain_start, len);
}

fn indent(lists: &[Option<u64>]) -> String {
    "  ".repeat(lists.len().saturating_sub(1))
}

/// 行内代码等事件的范围含定界符，优先隐藏定界符，保留内容逐字符的光标映射。
fn content_range(source: &str, raw: Range<usize>, text: &str) -> Range<usize> {
    if let Some(offset) = source[raw.clone()].find(text) {
        let start = raw.start + offset;
        start..start + text.len()
    } else {
        raw
    }
}

fn push_literal(lines: &mut [Line], source: &str, range: Range<usize>, style: Style) {
    let first = line_index(lines, range.start);
    let last = line_index(lines, range.end);
    for line in &mut lines[first..=last] {
        let part = line.range.start.max(range.start)..line.range.end.min(range.end);
        if !part.is_empty() {
            line.push(part.clone(), &source[part], style);
        }
    }
}
