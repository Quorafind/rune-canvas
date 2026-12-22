//! 卡片自适应尺寸（Node-Auto-Resize）、一键贴合内容（Canvas-Node-Resize）与递归碰撞避让内核。
use std::collections::{HashMap, HashSet};

use canvas_schema::{Canvas, NodeKind};
use serde::{Deserialize, Serialize};

use crate::fold::is_card_folded;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResizeOptions {
    #[serde(default = "default_min_width")]
    pub min_width: i64,
    #[serde(default = "default_max_width")]
    pub max_width: i64,
    #[serde(default = "default_min_height")]
    pub min_height: i64,
    #[serde(default = "default_max_height")]
    pub max_height: i64,
    #[serde(default = "default_padding")]
    pub padding: i64,
    #[serde(default = "default_cjk_factor")]
    pub cjk_factor: f64,
    #[serde(default = "default_push_gap")]
    pub push_gap: i64,
    #[serde(default = "default_true")]
    pub adjust_width: bool,
    #[serde(default = "default_true")]
    pub push_neighbors: bool,
}

fn default_min_width() -> i64 {
    160
}
fn default_max_width() -> i64 {
    520
}
fn default_min_height() -> i64 {
    64
}
fn default_max_height() -> i64 {
    960
}
fn default_padding() -> i64 {
    52
}
fn default_cjk_factor() -> f64 {
    1.85
}
fn default_push_gap() -> i64 {
    24
}
fn default_true() -> bool {
    true
}

impl Default for ResizeOptions {
    fn default() -> Self {
        Self {
            min_width: default_min_width(),
            max_width: default_max_width(),
            min_height: default_min_height(),
            max_height: default_max_height(),
            padding: default_padding(),
            cjk_factor: default_cjk_factor(),
            push_gap: default_push_gap(),
            adjust_width: true,
            push_neighbors: true,
        }
    }
}

fn is_cjk(ch: char) -> bool {
    let c = ch as u32;
    (0x4E00..=0x9FFF).contains(&c)
        || (0x3400..=0x4DBF).contains(&c)
        || (0xF900..=0xFAFF).contains(&c)
        || (0xFF00..=0xFFEF).contains(&c)
        || (0x3040..=0x30FF).contains(&c)
        || (0xAC00..=0xD7AF).contains(&c)
        || (0x3000..=0x303F).contains(&c)
}

fn heading_scale(line: &str) -> f64 {
    let trimmed = line.trim_start();
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if (1..=6).contains(&hashes) && trimmed.as_bytes().get(hashes) == Some(&b' ') {
        match hashes {
            1 => 1.75,
            2 => 1.48,
            3 => 1.28,
            4 => 1.15,
            _ => 1.05,
        }
    } else {
        1.0
    }
}

/// 基于 Markdown 行结构、标题倍率与 CJK 宽字符系数估算文本卡片的紧凑内容宽高。
pub fn estimate_text_size(text: &str, current_width: i64, opts: ResizeOptions) -> (i64, i64) {
    let base_char_px = 8.4_f64;
    let base_line_px = 24.0_f64;
    let pad = opts.padding.clamp(24, 140) as f64;
    let min_w = opts.min_width.clamp(120, 480);
    let max_w = opts.max_width.clamp(min_w, 960);

    let mut widest_px = 0.0_f64;
    let lines: Vec<&str> = if text.is_empty() {
        vec![""]
    } else {
        text.lines().collect()
    };

    for &line in &lines {
        let scale = heading_scale(line);
        let stripped = if scale > 1.0 {
            line.trim_start().trim_start_matches('#').trim_start()
        } else {
            line
        };
        let units: f64 = stripped
            .chars()
            .map(|ch| if is_cjk(ch) { opts.cjk_factor } else { 1.0 })
            .sum();
        widest_px = widest_px.max(units * base_char_px * scale);
    }

    let width = if opts.adjust_width {
        (widest_px + pad).ceil() as i64
    } else {
        current_width
    }
    .clamp(min_w, max_w);

    let inner_w = ((width as f64) - pad).max(80.0);
    let mut total_h = 34.0_f64;
    for &line in &lines {
        if line.trim().is_empty() {
            total_h += base_line_px * 0.72;
            continue;
        }
        let scale = heading_scale(line);
        let stripped = if scale > 1.0 {
            line.trim_start().trim_start_matches('#').trim_start()
        } else {
            line
        };
        let units: f64 = stripped
            .chars()
            .map(|ch| if is_cjk(ch) { opts.cjk_factor } else { 1.0 })
            .sum();
        let px = (units * base_char_px * scale).max(1.0);
        let wrapped = (px / inner_w).ceil().max(1.0);
        total_h += wrapped * base_line_px * scale.min(1.45);
        if scale > 1.0 {
            total_h += 6.0;
        }
    }

    let height = (total_h.ceil() as i64).clamp(opts.min_height.max(48), opts.max_height.max(120));
    (width, height)
}

fn rects_overlap(a: (i64, i64, i64, i64), b: (i64, i64, i64, i64), gap: i64) -> bool {
    a.0 < b.0 + b.2 + gap
        && a.0 + a.2 + gap > b.0
        && a.1 < b.1 + b.3 + gap
        && a.1 + a.3 + gap > b.1
}

/// 调整指定节点尺寸，并递归推开下方/右侧与新矩形碰撞的相邻卡片（带 visited 集合防死循环）。
pub fn resize_with_push(
    canvas: &Canvas,
    node_id: &str,
    new_width: i64,
    new_height: i64,
    opts: ResizeOptions,
) -> Option<Canvas> {
    let idx = canvas.nodes().iter().position(|n| n.id == node_id)?;
    let orig = &canvas.nodes()[idx];
    if is_card_folded(orig) || matches!(orig.kind, NodeKind::Group { .. }) {
        return None;
    }
    let w = new_width.max(80);
    let h = new_height.max(44);
    if orig.width == w && orig.height == h {
        return None;
    }

    let dw = w - orig.width;
    let dh = h - orig.height;
    let mut next = canvas.clone();
    next.nodes_mut()[idx].width = w;
    next.nodes_mut()[idx].height = h;

    if opts.push_neighbors && (dw > 0 || dh > 0) {
        let gap = opts.push_gap.clamp(0, 120);
        let mut queue = vec![(idx, dw.max(0), dh.max(0))];
        let mut visited = HashSet::from([idx]);
        let mut steps = 0usize;

        while let Some((src, push_x, push_y)) = queue.pop() {
            if steps >= 512 {
                break;
            }
            steps += 1;
            let s = &next.nodes()[src];
            let s_rect = (s.x, s.y, s.width, s.height);
            let s_cx = s.x + s.width / 2;
            let s_cy = s.y + s.height / 2;

            let mut pushed = Vec::new();
            for (j, other) in next.nodes().iter().enumerate() {
                if visited.contains(&j) || matches!(other.kind, NodeKind::Group { .. }) {
                    continue;
                }
                let o_rect = (other.x, other.y, other.width, other.height);
                if !rects_overlap(s_rect, o_rect, gap) {
                    continue;
                }
                let o_cx = other.x + other.width / 2;
                let o_cy = other.y + other.height / 2;
                let move_y = if push_y > 0 && o_cy >= s_cy {
                    (s.y + s.height + gap - other.y).max(0)
                } else {
                    0
                };
                let move_x = if move_y == 0 && push_x > 0 && o_cx >= s_cx {
                    (s.x + s.width + gap - other.x).max(0)
                } else {
                    0
                };
                if move_x > 0 || move_y > 0 {
                    pushed.push((j, move_x, move_y));
                }
            }
            for (j, mx, my) in pushed {
                visited.insert(j);
                next.nodes_mut()[j].x += mx;
                next.nodes_mut()[j].y += my;
                queue.push((j, mx, my));
            }
        }
    }

    Some(next)
}

/// 一键将选中节点（文本、Markdown 笔记卡片、带自由笔迹的卡片）紧凑贴合到内容尺寸。
pub fn fit_nodes_to_content(
    canvas: &Canvas,
    node_ids: &[String],
    note_texts: &HashMap<String, String>,
    opts: ResizeOptions,
) -> Option<(Canvas, usize)> {
    let filter: HashSet<&str> = node_ids.iter().map(String::as_str).collect();
    if filter.is_empty() {
        return None;
    }
    let mut cur = canvas.clone();
    let mut changed = 0usize;

    for id in node_ids {
        let Some(node) = cur.nodes().iter().find(|n| n.id == *id).cloned() else {
            continue;
        };
        if is_card_folded(&node)
            || matches!(node.kind, NodeKind::Group { .. })
            || node.extra.contains_key("excalidraw")
            || node.extra.contains_key("runeEmbed")
        {
            continue;
        }
        let content = match &node.kind {
            NodeKind::Text { text } => Some(text.as_str()),
            NodeKind::File { file, .. } => note_texts
                .get(file)
                .or_else(|| note_texts.get(&node.id))
                .map(String::as_str),
            NodeKind::Link { url } => Some(url.as_str()),
            NodeKind::Group { .. } => None,
        };
        let Some(text) = content else { continue };
        let (w, h) = estimate_text_size(text, node.width, opts);
        if let Some(updated) = resize_with_push(&cur, &node.id, w, h, opts) {
            cur = updated;
            changed += 1;
        }
    }

    (changed > 0).then_some((cur, changed))
}
