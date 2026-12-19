use crate::json;
use editor::{LineKind, Preview};
use serde::Serialize;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
struct WebLine<'a> {
    index: usize,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    level: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    checked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<char>,
    #[serde(skip_serializing_if = "Option::is_none")]
    depth: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    callout: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lang: Option<&'a str>,
    spans: Vec<WebSpan<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WebSpan<'a> {
    text: &'a str,
    // UTF-8 字节偏移相对于当前行。宿主在 DOM 命中测试时再转换为 UTF-16 偏移。
    raw_start: usize,
    raw_end: usize,
    style: WebStyle,
}

#[derive(Serialize)]
struct WebStyle {
    heading: Option<u8>,
    bold: bool,
    italic: bool,
    strike: bool,
    #[serde(skip_serializing_if = "is_false")]
    highlight: bool,
    code: bool,
    link: bool,
    #[serde(skip_serializing_if = "is_false")]
    wikilink: bool,
    #[serde(skip_serializing_if = "is_false")]
    tag: bool,
    #[serde(skip_serializing_if = "is_false")]
    math: bool,
    #[serde(skip_serializing_if = "is_false")]
    footnote: bool,
    #[serde(skip_serializing_if = "is_false")]
    muted: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// Web 仅在专用 Worker 中调用，避免将整篇 Markdown 的解析工作放到绘制线程。
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn parse_markdown(source: &str, active: Option<u32>) -> Result<String, String> {
    let preview = Preview::parse(String::new(), 0, source.into(), active.map(|x| x as usize));
    let lines = preview
        .lines
        .iter()
        .map(|line| {
            let (kind, level, checked, callout) = match line.kind {
                LineKind::Paragraph => ("paragraph", None, None, None),
                LineKind::Heading(level) => ("heading", Some(level), None, None),
                LineKind::List => ("list", None, None, None),
                LineKind::Task(checked) => ("task", None, Some(checked), None),
                LineKind::Code => ("code", None, None, None),
                LineKind::Fence => ("fence", None, None, None),
                LineKind::Quote => ("quote", None, None, None),
                LineKind::CalloutHeader(k) => ("callout-header", None, None, Some(k.as_str())),
                LineKind::CalloutBody(k) => ("callout-body", None, None, Some(k.as_str())),
                LineKind::TableHeader => ("table-header", None, None, None),
                LineKind::TableDelimiter => ("table-delimiter", None, None, None),
                LineKind::TableRow => ("table-row", None, None, None),
                LineKind::FrontmatterFence => ("frontmatter-fence", None, None, None),
                LineKind::FrontmatterProp => ("frontmatter-prop", None, None, None),
                LineKind::MathBlock => ("math-block", None, None, None),
                LineKind::FootnoteDef => ("footnote-def", None, None, None),
                LineKind::Rule => ("rule", None, None, None),
                LineKind::Source => ("source", None, None, None),
            };
            let spans = line
                .spans
                .iter()
                .map(|span| {
                    let editor::Style {
                        heading,
                        bold,
                        italic,
                        strike,
                        highlight,
                        code,
                        link,
                        wikilink,
                        tag,
                        math,
                        footnote,
                        comment: _,
                        muted,
                    } = span.style;
                    WebSpan {
                        text: &span.text,
                        raw_start: span.range.start.saturating_sub(line.range.start),
                        raw_end: span.range.end.saturating_sub(line.range.start),
                        style: WebStyle {
                            heading,
                            bold,
                            italic,
                            strike,
                            highlight,
                            code,
                            link,
                            wikilink,
                            tag,
                            math,
                            footnote,
                            muted,
                        },
                    }
                })
                .collect();
            WebLine {
                index: line.index,
                kind,
                level,
                checked,
                status: line.task_status,
                depth: (line.depth > 0).then_some(line.depth),
                callout,
                lang: line.lang.as_deref(),
                spans,
            }
        })
        .collect::<Vec<_>>();
    json(&lines)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn toggle_task(source: &str, index: usize) -> String {
    Preview::parse(String::new(), 0, source.into(), None)
        .toggle_task(index)
        .unwrap_or_else(|| source.to_owned())
}
