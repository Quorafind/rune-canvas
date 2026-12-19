use std::ops::Range;

/// 每行的 UTF-8 字节区间，不含换行符。空文档和末尾换行后均保留可编辑空行。
pub(crate) fn ranges(source: &str) -> impl Iterator<Item = Range<usize>> {
    let mut next = Some(0);
    std::iter::from_fn(move || {
        let start = next.take()?;
        let Some(offset) = source[start..].find(['\r', '\n']) else {
            return Some(start..source.len());
        };
        let end = start + offset;
        next = Some(
            end + if source[end..].starts_with("\r\n") {
                2
            } else {
                1
            },
        );
        Some(start..end)
    })
}

/// 将光标字节位置映射到从 0 开始的行号。已有预览时优先使用 [crate::Preview::line_at]。
pub fn line_at(source: &str, byte: usize) -> usize {
    // 编辑时只扫描光标之前的字节，避免在超长首行上查找下一个换行。
    let bytes = source.as_bytes();
    bytes[..byte.min(bytes.len())]
        .iter()
        .enumerate()
        .filter(|&(i, &b)| b == b'\n' || (b == b'\r' && bytes.get(i + 1) != Some(&b'\n')))
        .count()
}

pub fn line_range(source: &str, index: usize) -> Option<Range<usize>> {
    ranges(source).nth(index)
}

/// 仅替换指定行内容，保留原有行尾，包括混用的 CR、LF、CRLF。
pub fn replace_line(source: &str, index: usize, text: &str) -> Option<String> {
    let range = line_range(source, index)?;
    let mut result = String::with_capacity(source.len() - range.len() + text.len());
    result.push_str(&source[..range.start]);
    result.push_str(text);
    result.push_str(&source[range.end..]);
    Some(result)
}

/// 只做局部文本修改。调用方需先根据 [crate::LineKind::Task] 排除代码块等上下文。
pub fn toggle_task(source: &str, index: usize) -> Option<String> {
    let range = line_range(source, index)?;
    let raw = &source[range.clone()];
    let (prefix, _) = raw.split_once('[')?;
    if !prefix.ends_with([' ', '\t']) {
        return None;
    }
    let bullet = prefix.trim_start_matches([' ', '\t', '>']).trim_end();
    let ordered = bullet
        .strip_suffix(['.', ')'])
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()));
    if !ordered && !matches!(bullet, "-" | "*" | "+") {
        return None;
    }
    toggle_at(source, range.start + prefix.len())
}

pub(crate) fn toggle_at(source: &str, start: usize) -> Option<String> {
    let marker = source.get(start..)?;
    if marker
        .as_bytes()
        .get(3)
        .is_some_and(|c| !c.is_ascii_whitespace())
    {
        return None;
    }
    let replacement = match marker.get(..3)? {
        "[x]" | "[X]" => " ",
        "[ ]" | "[-]" | "[/]" | "[>]" | "[!]" | "[?]" => "x",
        _ => return None,
    };
    let mut result = source.to_owned();
    result.replace_range(start + 1..start + 2, replacement);
    Some(result)
}
