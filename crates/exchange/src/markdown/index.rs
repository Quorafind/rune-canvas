//! 只替换有归属的索引条目。公式、未知的块锚点、注释和正文均留在原位置。
use std::collections::{HashMap, HashSet};
use std::ops::Range;

pub const TEXT: usize = 0;
pub const LINKS: usize = 1;
pub const FILES: usize = 2;
const NAMES: [&str; 3] = ["Text Elements", "Element Links", "Embedded Files"];

fn heading(line: &str) -> Option<usize> {
    let name = line
        .strip_prefix("## ")
        .or_else(|| line.strip_prefix("# "))?;
    NAMES.iter().position(|s| name.eq_ignore_ascii_case(s))
}
fn key_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 256 && !s.contains(char::is_whitespace)
}

/// 2.6.0 按整个标题组的长度截取首段正文。两个标题间有空行时，回退分支
/// 只截掉第二个标题的长度，反而把该标题拼进第一条文本。只规范系统标题
/// 和第一条锚点前的空白，不改 YAML、用户正文、段内空行或独立的旧版标题。
fn align_text_section(out: &mut String, newline: &str) {
    const DATA: &str = "# Excalidraw Data";
    let Some(begin) = out
        .rmatch_indices(DATA)
        .find(|(i, _)| *i == 0 || out[..*i].ends_with('\n'))
        .map(|(i, _)| i + DATA.len())
    else {
        return;
    };
    let tail = &out[begin..];
    let skip_blank = |part: &str| {
        part.split_inclusive('\n')
            .take_while(|line| line.trim().is_empty())
            .map(str::len)
            .sum::<usize>()
    };
    let mut idx = skip_blank(tail);
    if idx == 0 {
        return;
    }
    let mut end = None;
    // 旧版错误回写有时已留下连续两个重复的系统标题。
    while let Some(line) = tail[idx..].split_inclusive('\n').next() {
        if heading(line.trim()) != Some(TEXT) {
            break;
        }
        idx += line.len();
        end = Some(idx);
        idx += skip_blank(&tail[idx..]);
    }
    let Some(header_end) = end else {
        return;
    };
    let first = tail[idx..].lines().next().unwrap_or_default().trim();
    if first.is_empty() || matches!(first, "%%" | "^_dummy!_") || heading(first).is_some() {
        idx = header_end;
    }
    let canonical = format!("{newline}## Text Elements{newline}");
    if tail[..idx] != canonical {
        out.replace_range(begin..begin + idx, &canonical);
    }
}

pub fn equation(value: &str) -> Option<&str> {
    value.trim().strip_prefix("$$")?.strip_suffix("$$")
}

/// 插件索引没有转义语法。正文可能伪装成系统分节、围栏或块引用时，仅保留 Drawing 原始文字。
pub fn safe_body(body: &str) -> bool {
    !body.starts_with(['\r', '\n'])
        && !body.ends_with(['\r', '\n'])
        && !body.contains('\r')
        && !body.lines().any(|s| {
            let line = s.trim();
            heading(line).is_some()
                || matches!(
                    line,
                    "%%" | "# Excalidraw Data" | "# Drawing" | "## Drawing" | "^_dummy!_"
                )
                || line.starts_with("```")
                || line.rsplit_once('^').is_some_and(|(a, b)| {
                    (a.is_empty() || a.ends_with(char::is_whitespace)) && key_ok(b)
                })
        })
}

pub struct Entry<'a> {
    pub key: &'a str,
    pub value: &'a str,
    data: Range<usize>,
    line: Range<usize>,
}

pub struct Index<'a> {
    pub entries: [Vec<Entry<'a>>; 3],
    bounds: [Option<Range<usize>>; 3],
    before: &'a str,
    end: usize,
}

impl<'a> Index<'a> {
    pub fn read(before: &'a str) -> Result<Self, String> {
        const LIMIT: usize = 200_000;
        let mut this = Self {
            entries: Default::default(),
            bounds: Default::default(),
            before,
            end: before.len(),
        };
        let mut offset = 0;
        let mut active = None::<usize>;
        let mut start = None;
        let mut count = 0;
        let mut formula = None::<(&str, usize, usize)>;
        let begin = before.rfind("\n# Excalidraw Data").map_or(0, |at| at + 1);
        for part in before.split_inclusive('\n') {
            let at = offset;
            offset += part.len();
            if at < begin {
                continue;
            }
            let line = part.trim_end_matches(['\n', '\r']);
            let trimmed = line.trim();
            if let Some((key, from, first)) = formula {
                if trimmed.ends_with("$$") {
                    let to = at + line.trim_end().len();
                    this.entries[FILES].push(Entry {
                        key,
                        value: &before[from..to],
                        data: from..to,
                        line: first..offset,
                    });
                    formula = None;
                    count += 1;
                }
                continue;
            }
            if let Some(slot) = heading(trimmed) {
                if this.bounds[slot].is_some() {
                    continue;
                }
                if let Some(old) = active
                    && let Some(range) = &mut this.bounds[old]
                {
                    range.end = at;
                }
                this.bounds[slot] = Some(at..before.len());
                active = Some(slot);
                start = None;
                continue;
            }
            if trimmed == "%%" && before[offset..].trim().is_empty() {
                this.end = at;
                if let Some(old) = active
                    && let Some(range) = &mut this.bounds[old]
                {
                    range.end = at;
                }
                break;
            }
            let Some(slot) = active else { continue };
            if trimmed.is_empty() {
                continue;
            }
            if count >= LIMIT {
                return Err("Excalidraw Markdown 索引超过 20 万项".into());
            }
            if slot == TEXT {
                if trimmed == "^_dummy!_" {
                    start = None;
                    continue;
                }
                let from = *start.get_or_insert(at);
                let Some((body, key)) = line.trim_end().rsplit_once('^') else {
                    continue;
                };
                if !key_ok(key) || (!body.is_empty() && !body.ends_with(char::is_whitespace)) {
                    continue;
                }
                let to = if body.is_empty() {
                    before[..at].trim_end_matches(['\n', '\r']).len().max(from)
                } else {
                    at + body.trim_end_matches(' ').len().max(body.len() - 1)
                };
                let range = from..to;
                this.entries[slot].push(Entry {
                    key,
                    value: &before[range.clone()],
                    data: range,
                    line: from..offset,
                });
                start = None;
                count += 1;
            } else if let Some((key, raw)) = line.split_once(':')
                && key_ok(key)
            {
                let value = raw.trim();
                let from = at + key.len() + 1 + raw.len() - raw.trim_start().len();
                if slot == FILES && value.starts_with("$$") && equation(value).is_none() {
                    formula = Some((key, from, at));
                    continue;
                }
                this.entries[slot].push(Entry {
                    key,
                    value,
                    data: from..from + value.len(),
                    line: at..offset,
                });
                count += 1;
            }
        }
        if formula.is_some() {
            return Err("Embedded Files 中的 LaTeX 公式缺少结束分隔符".into());
        }
        Ok(this)
    }

    pub fn fields(&self, slot: usize) -> HashMap<&'a str, &'a str> {
        self.entries[slot]
            .iter()
            .map(|e| (e.key, e.value))
            .collect()
    }

    pub fn render(
        &self,
        values: [Vec<(String, String)>; 3],
        tracked: &HashSet<&str>,
        newline: &str,
        has_mermaid: bool,
    ) -> Result<String, String> {
        let mut patches = Vec::new();
        let mut inserted = 0usize;
        for (slot, rows) in values.into_iter().enumerate() {
            let mut updates: HashMap<_, _> =
                rows.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            for e in &self.entries[slot] {
                if let Some(value) = updates.remove(e.key) {
                    let data = value.replace("\r\n", "\n").replace('\n', newline);
                    if data != e.value {
                        inserted = inserted.saturating_add(data.len());
                        patches.push((e.data.clone(), data));
                    }
                } else if tracked.contains(e.key) {
                    patches.push((e.line.clone(), String::new()));
                }
            }
            let mut add = String::new();
            let pos = if let Some(range) = &self.bounds[slot] {
                range.end
            } else {
                if updates.is_empty() && slot != TEXT && !(slot == FILES && has_mermaid) {
                    continue;
                }
                add.push_str("## ");
                add.push_str(NAMES[slot]);
                add.push_str(newline);
                self.bounds[slot + 1..]
                    .iter()
                    .flatten()
                    .map(|r| r.start)
                    .next()
                    .unwrap_or(self.end)
            };
            for (key, body) in &rows {
                if updates.remove(key.as_str()).is_none() {
                    continue;
                }
                if !key_ok(key) {
                    return Err("索引的元素或文件 ID 无效".into());
                }
                let value = body.replace("\r\n", "\n").replace('\n', newline);
                if slot == TEXT {
                    add.push_str(&value);
                    add.push_str(" ^");
                    add.push_str(key);
                } else {
                    if value.contains(['\n', '\r'])
                        && !(slot == FILES && equation(&value).is_some())
                    {
                        return Err("链接或附件路径不能含换行".into());
                    }
                    add.push_str(key);
                    add.push_str(": ");
                    add.push_str(&value);
                }
                add.push_str(newline);
                add.push_str(newline);
                if add.len() > 16 * 1024 * 1024 {
                    return Err("绘图索引过大".into());
                }
            }
            if !add.is_empty() {
                inserted = inserted.saturating_add(add.len());
                patches.push((pos..pos, add));
            }
        }
        if inserted > 16 * 1024 * 1024 {
            return Err("绘图索引过大".into());
        }
        patches.sort_by_key(|(span, _)| (span.start, span.end));
        let mut out = String::with_capacity(self.before.len() + inserted);
        let mut prev = 0;
        for (span, data) in patches {
            if span.start < prev {
                return Err("Excalidraw 索引存在重叠区间".into());
            }
            out.push_str(&self.before[prev..span.start]);
            out.push_str(&data);
            prev = span.end;
        }
        out.push_str(&self.before[prev..]);
        align_text_section(&mut out, newline);
        Ok(out)
    }
}

/// 文件名、片段和尾部样式分开处理，不能把颜色映射或别名写进文件名。
pub fn vault_link(raw: &str) -> Option<(&str, &str)> {
    let (link, _) = raw
        .strip_prefix('!')
        .unwrap_or(raw)
        .strip_prefix("[[")?
        .split_once("]]")?;
    let target = link.split('|').next()?.trim();
    let path = target.split('#').next()?.trim_end();
    if path.is_empty() {
        return None;
    }
    Some((path, target[path.len()..].trim()))
}

pub fn rename(raw: &str, path: &str, fragment: Option<&str>) -> String {
    let Some((before, old_fragment)) = vault_link(raw) else {
        return raw.to_owned();
    };
    let next = fragment.unwrap_or(old_fragment);
    if before == path && next == old_fragment {
        return raw.to_owned();
    }
    let Some((prefix, tail)) = raw.split_once("[[") else {
        return raw.to_owned();
    };
    let post = [tail.find('|'), tail.find("]]")]
        .into_iter()
        .flatten()
        .min()
        .unwrap_or(tail.len());
    format!("{prefix}[[{path}{next}{}", &tail[post..])
}
