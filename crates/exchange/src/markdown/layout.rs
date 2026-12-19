//! 围栏外的 Markdown 永远按原始 UTF-8 切片处理，不对 YAML 和用户正文重新排版。
use crate::lz;
use serde_json::Value;

const TEXT_LIMIT: usize = 128 * 1024 * 1024;
const MAX_MARKDOWN: usize = 224 * 1024 * 1024;
const ENVELOPE_LIMIT: usize = 16 * 1024 * 1024;
const STANDARD: &str = "---\nexcalidraw-plugin: parsed\ntags:\n  - excalidraw\n---\n\n# Excalidraw Data\n## Text Elements\n%%\n";

pub(super) fn marker(s: &str) -> bool {
    let mut lines = s.trim_start_matches('\u{feff}').lines();
    if lines.next().is_none_or(|l| l.trim_end() != "---") {
        return false;
    }
    for line in lines {
        if matches!(line.trim_end(), "---" | "...") {
            break;
        }
        if let Some((key, _)) = line.split_once(':')
            && key.trim_end().trim_matches(['\'', '"']) == "excalidraw-plugin"
        {
            return true;
        }
    }
    false
}

#[derive(Debug)]
pub(super) struct Layout<'a> {
    pub before: &'a str,
    pub heading: &'a str,
    pub after: &'a str,
    pub compressed: bool,
    pub newline: &'a str,
    pub payload: &'a str,
}

fn clean(s: &str) -> &str {
    s.trim_start_matches('\u{feff}').trim()
}
fn end_line(s: &str) -> &str {
    s.strip_suffix("\r\n")
        .or_else(|| s.strip_suffix('\n'))
        .unwrap_or(s)
}

impl<'a> Layout<'a> {
    pub fn parse(s: &'a str) -> Result<Self, String> {
        if s.len() > MAX_MARKDOWN {
            return Err("Excalidraw Markdown 超过 224 MiB".into());
        }
        let mut offset = 0;
        let mut drawing = None;
        let mut candidate = None;
        let mut in_fence = false;
        let mut data = false;
        for line in s.split_inclusive('\n') {
            let at = offset;
            offset += line.len();
            let trimmed = clean(line);
            if in_fence {
                if matches!(trimmed, "```" | "```%%") {
                    in_fence = false;
                }
                continue;
            }
            if trimmed == "# Excalidraw Data" {
                data = true;
                candidate = None;
            }
            if matches!(trimmed, "# Drawing" | "## Drawing") {
                drawing = Some(at);
                continue;
            }
            if trimmed.is_empty() {
                continue;
            }
            if let Some(head) = drawing.take() {
                let compressed = trimmed == "```compressed-json";
                let bare = trimmed.starts_with('{');
                if compressed || bare || trimmed == "```json" {
                    if candidate.is_some() && data {
                        return Err("存在多个 Drawing 区块，无法安全选择".into());
                    }
                    candidate = Some((head, at, if bare { at } else { offset }, compressed, bare));
                }
            }
            if trimmed.starts_with("```") {
                in_fence = true;
            }
        }
        let (head, open, start, compressed, bare) =
            candidate.ok_or("没有可用的 Excalidraw Drawing 围栏")?;
        let mut end = start;
        let mut after = None;
        for line in s[start..].split_inclusive('\n') {
            let c = line.trim();
            if !bare && matches!(c, "```" | "```%%") {
                after = Some(end + line.find("```").unwrap_or(0) + 3);
                break;
            }
            if bare && c == "%%" {
                after = Some(end);
                break;
            }
            end += line.len();
        }
        let tail = if bare {
            after.unwrap_or(end)
        } else {
            after.ok_or("Excalidraw Drawing 缺少结束围栏")?
        };
        if open + s.len() - tail > ENVELOPE_LIMIT {
            return Err("绘图之外的笔记和索引超过 16 MiB".into());
        }
        let payload = end_line(&s[start..end]);
        if payload.trim().is_empty() {
            return Err("Excalidraw Drawing 为空".into());
        }
        let newline = if s[head..start].contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        Ok(Self {
            before: &s[..head],
            heading: &s[head..open],
            after: &s[tail..],
            compressed,
            newline,
            payload,
        })
    }

    pub fn from_meta(meta: &'a Value) -> Self {
        Self {
            before: meta["before"].as_str().unwrap_or(STANDARD),
            heading: meta["heading"].as_str().unwrap_or("## Drawing\n"),
            after: meta["after"].as_str().unwrap_or("\n%%\n"),
            compressed: meta["compressed"].as_bool().unwrap_or(true),
            newline: if meta["newline"] == "\r\n" {
                "\r\n"
            } else {
                "\n"
            },
            payload: "",
        }
    }

    pub fn decode(&self) -> Result<String, String> {
        if self.compressed {
            lz::decompress_base64(self.payload)
        } else if self.payload.len() > TEXT_LIMIT {
            Err("Excalidraw Drawing 超过 128 MiB".into())
        } else {
            Ok(self.payload.trim_start_matches('\u{feff}').to_owned())
        }
    }

    pub fn render(
        &self,
        mut output: String,
        scene: &Value,
        compression: Option<bool>,
    ) -> Result<String, String> {
        let newline = self.newline;
        let compressed = compression.unwrap_or(self.compressed);
        if output.len() + self.heading.len() + self.after.len() > ENVELOPE_LIMIT {
            return Err("绘图之外的笔记和索引超过 16 MiB".into());
        }
        let source = serde_json::to_string_pretty(scene).map_err(|e| e.to_string())?;
        if source.len() > TEXT_LIMIT {
            return Err("Excalidraw Drawing 超过 128 MiB".into());
        }
        output.push_str(self.heading);
        if !output.ends_with('\n') {
            output.push_str(newline);
        }
        output.push_str(if compressed {
            "```compressed-json"
        } else {
            "```json"
        });
        output.push_str(newline);
        if compressed {
            // 插件 2.6.0 与新版均按 256 字符分段，段间空一行。
            let encoded = lz::compress_base64(&source)?;
            for (i, chunk) in encoded.as_bytes().chunks(256).enumerate() {
                if i > 0 {
                    output.push_str(newline);
                    output.push_str(newline);
                }
                output.push_str(std::str::from_utf8(chunk).map_err(|e| e.to_string())?);
            }
        } else if newline == "\n" {
            output.push_str(&source);
        } else {
            output.push_str(&source.replace('\n', newline));
        }
        output.push_str(newline);
        output.push_str("```");
        if self.after.starts_with("%%") {
            output.push_str(newline);
        }
        output.push_str(self.after);
        if output.len() > MAX_MARKDOWN {
            return Err("导出的 Excalidraw Markdown 超过 224 MiB".into());
        }
        Ok(output)
    }
}
