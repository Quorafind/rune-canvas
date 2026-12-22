//! 单卡片自身折叠（Collapse-Node）内核。
//! 使用 `runeFolded` + `runeExpandedHeight` 扩展字段，与脑图子树折叠 `collapsed` 严格正交。
use std::collections::HashSet;

use canvas_schema::{Canvas, Node, NodeKind};
use serde_json::Value;

pub const FOLDED_HEIGHT: i64 = 44;

pub fn is_card_folded(node: &Node) -> bool {
    node.extra.get("runeFolded").and_then(Value::as_bool) == Some(true)
}

pub fn card_title(node: &Node) -> String {
    if let Some(alias) = node
        .extra
        .get("alias")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return alias.to_owned();
    }
    let raw = match &node.kind {
        NodeKind::Text { text } => text
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("空白文本卡片")
            .trim_start_matches('#')
            .trim(),
        NodeKind::File { file, .. } => file
            .rsplit('/')
            .next()
            .unwrap_or(file)
            .strip_suffix(".md")
            .unwrap_or(file.rsplit('/').next().unwrap_or(file)),
        NodeKind::Link { url } => url
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_end_matches('/'),
        NodeKind::Group { label, .. } => label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("分组"),
    };
    let mut out = String::new();
    for (i, ch) in raw.chars().enumerate() {
        if i >= 28 {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    if out.is_empty() {
        "未命名卡片".into()
    } else {
        out
    }
}

fn is_foldable_card(node: &Node) -> bool {
    !matches!(node.kind, NodeKind::Group { .. }) && !node.extra.contains_key("excalidraw")
}

/// 折叠或展开指定卡片集合；`target` 为 `None` 时切换（只要选中有未折叠卡片则全部折叠，否则全部展开）。
/// `ids` 为空时作用于画布内所有可折叠卡片（全部折叠 / 全部展开）。
pub fn fold_cards(
    canvas: &Canvas,
    ids: &[String],
    target: Option<bool>,
) -> Option<(Canvas, usize)> {
    let filter: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let targets: Vec<usize> = canvas
        .nodes()
        .iter()
        .enumerate()
        .filter(|(_, n)| {
            is_foldable_card(n) && (filter.is_empty() || filter.contains(n.id.as_str()))
        })
        .map(|(i, _)| i)
        .collect();
    if targets.is_empty() {
        return None;
    }

    let fold = target.unwrap_or_else(|| targets.iter().any(|&i| !is_card_folded(&canvas.nodes()[i])));
    let mut next = canvas.clone();
    let mut changed = 0usize;
    let mut expanded_ids: HashSet<String> = HashSet::new();

    for idx in targets {
        let node = &mut next.nodes_mut()[idx];
        let currently = is_card_folded(node);
        if currently == fold {
            continue;
        }
        if fold {
            let prev_h = node.height.max(FOLDED_HEIGHT);
            node.extra.insert("runeFolded".into(), Value::Bool(true));
            node.extra
                .insert("runeExpandedHeight".into(), Value::from(prev_h));
            node.height = FOLDED_HEIGHT;
        } else {
            let restore = node
                .extra
                .remove("runeExpandedHeight")
                .and_then(|v| v.as_i64())
                .filter(|&h| h >= FOLDED_HEIGHT)
                .unwrap_or(180);
            node.extra.remove("runeFolded");
            node.height = restore;
            expanded_ids.insert(node.id.clone());
        }
        changed += 1;
    }

    if changed == 0 {
        return None;
    }

    // 展开单张卡片时提升到最前，避免被周围卡片遮挡（复刻 Collapse-Node 体验）。
    if !fold && expanded_ids.len() == 1 {
        let nodes = next.nodes_mut();
        if let Some(pos) = nodes.iter().position(|n| expanded_ids.contains(&n.id)) {
            let item = nodes.remove(pos);
            nodes.push(item);
        }
    }

    Some((next, changed))
}
