//! 画布全文模糊搜索内核（文本卡片、关联 Markdown 笔记、文件路径、URL、分组标题、连线标签）。
use std::collections::HashMap;

use canvas_schema::{Canvas, Node, NodeKind};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    #[serde(default = "default_true")]
    pub include_groups: bool,
    #[serde(default = "default_true")]
    pub include_edges: bool,
    #[serde(default = "default_limit")]
    pub limit: usize,
}

fn default_true() -> bool {
    true
}

fn default_limit() -> usize {
    200
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: String,
    pub id: String,
    pub score: i32,
    pub preview: String,
}

fn first_line_preview(raw: &str, max_chars: usize) -> String {
    let line = raw
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .trim_start_matches('#')
        .trim();
    let mut out = String::new();
    for (idx, ch) in line.chars().enumerate() {
        if idx >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn snippet_around(haystack: &str, needle_lower: &str, max_chars: usize) -> String {
    let lower = haystack.to_lowercase();
    if let Some(byte_pos) = lower.find(needle_lower) {
        let char_pos = lower[..byte_pos].chars().count();
        let chars: Vec<char> = haystack.chars().collect();
        let start = char_pos.saturating_sub(14);
        let end = (start + max_chars).min(chars.len());
        let mut s: String = chars[start..end].iter().collect();
        s = s.replace(['\r', '\n'], " ");
        let trimmed = s.trim();
        let mut out = String::new();
        if start > 0 {
            out.push('…');
        }
        out.push_str(trimmed);
        if end < chars.len() {
            out.push('…');
        }
        return out;
    }
    first_line_preview(haystack, max_chars)
}

/// 大小写无关的多词/子串/子序列综合模糊评分，兼容中英文。
pub fn fuzzy_score(query: &str, text: &str) -> Option<i32> {
    let q = query.trim().to_lowercase();
    if q.is_empty() || text.is_empty() {
        return None;
    }
    let hay = text.to_lowercase();

    // 1) 完整子串命中：最高优先级
    if let Some(pos) = hay.find(&q) {
        let bonus = if pos == 0 {
            120
        } else if hay[..pos]
            .chars()
            .next_back()
            .is_some_and(|c| !c.is_alphanumeric())
        {
            80
        } else {
            40
        };
        let penalty = (pos.min(400) as i32) / 8;
        return Some(1000 + bonus - penalty);
    }

    // 2) 多词空格拆分：全部词条必须命中
    let tokens: Vec<&str> = q.split_whitespace().collect();
    if tokens.len() > 1 {
        let mut total = 0i32;
        for tok in &tokens {
            let pos = hay.find(tok)?;
            total += 220 - (pos.min(400) as i32) / 10;
        }
        return Some(total);
    }

    // 3) 有序字符子序列回退（短查询或拼音/英文缩写友好）
    let q_chars: Vec<char> = q.chars().collect();
    if q_chars.len() > 48 {
        return None;
    }
    let mut qi = 0usize;
    let mut consecutive = 0i32;
    let mut score = 0i32;
    let mut prev_matched = false;
    let mut first_pos = None;
    for (idx, ch) in hay.chars().enumerate() {
        if ch == q_chars[qi] {
            if first_pos.is_none() {
                first_pos = Some(idx);
            }
            if prev_matched {
                consecutive += 1;
                score += 18 + consecutive * 6;
            } else {
                consecutive = 0;
                score += 12;
            }
            prev_matched = true;
            qi += 1;
            if qi == q_chars.len() {
                let spread = (idx - first_pos.unwrap_or(0)) as i32;
                let final_score = score - spread * 2;
                return (final_score > 0).then_some(final_score);
            }
        } else {
            prev_matched = false;
        }
    }
    None
}

fn node_searchable_text(node: &Node, note_texts: &HashMap<String, String>) -> Option<String> {
    match &node.kind {
        NodeKind::Text { text } => (!text.trim().is_empty()).then(|| text.clone()),
        NodeKind::File { file, subpath } => {
            let mut buf = file.clone();
            if let Some(sub) = subpath {
                buf.push(' ');
                buf.push_str(sub);
            }
            if let Some(body) = note_texts.get(file).or_else(|| note_texts.get(&node.id)) {
                buf.push('\n');
                buf.push_str(body);
            }
            Some(buf)
        }
        NodeKind::Link { url } => (!url.trim().is_empty()).then(|| url.clone()),
        NodeKind::Group { label, .. } => label.as_ref().filter(|s| !s.trim().is_empty()).cloned(),
    }
}

pub fn search_canvas(
    canvas: &Canvas,
    query: &str,
    note_texts: &HashMap<String, String>,
    options: SearchOptions,
) -> Vec<SearchHit> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let q_lower = trimmed.to_lowercase();
    let mut ranked: Vec<(i32, i64, i64, SearchHit)> = Vec::new();

    for node in canvas.nodes() {
        if matches!(node.kind, NodeKind::Group { .. }) && !options.include_groups {
            continue;
        }
        let Some(hay) = node_searchable_text(node, note_texts) else {
            continue;
        };
        if let Some(score) = fuzzy_score(trimmed, &hay) {
            let preview = snippet_around(&hay, &q_lower, 44);
            ranked.push((
                score,
                node.y,
                node.x,
                SearchHit {
                    kind: "node".into(),
                    id: node.id.clone(),
                    score,
                    preview,
                },
            ));
        }
    }

    if options.include_edges {
        for edge in canvas.edges() {
            if edge.from_node == edge.to_node {
                continue;
            }
            let Some(label) = edge.label.as_deref().filter(|s| !s.trim().is_empty()) else {
                continue;
            };
            if let Some(score) = fuzzy_score(trimmed, label) {
                ranked.push((
                    score,
                    i64::MAX / 2,
                    0,
                    SearchHit {
                        kind: "edge".into(),
                        id: edge.id.clone(),
                        score,
                        preview: snippet_around(label, &q_lower, 44),
                    },
                ));
            }
        }
    }

    ranked.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.3.id.cmp(&b.3.id))
    });
    let limit = if options.limit == 0 {
        default_limit()
    } else {
        options.limit
    };
    ranked.into_iter().take(limit).map(|(_, _, _, hit)| hit).collect()
}
