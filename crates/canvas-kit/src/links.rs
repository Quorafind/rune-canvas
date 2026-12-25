//! 双链自动建边（Link-Nodes-In-Canvas）、8 方位智能端口路由与节点关联子图分析（Canvas-Tool）。
use std::collections::{HashMap, HashSet};

use canvas_schema::{Canvas, Edge, Node, NodeKind, Side};
use serde::{Deserialize, Serialize};

use crate::fresh_id;

/// 按两节点中心连线的 8 方位角自动选择最自然的出/入挂载边。
pub fn best_sides(from: &Node, to: &Node) -> (Side, Side) {
    let dx = (to.x as f64 + to.width as f64 * 0.5) - (from.x as f64 + from.width as f64 * 0.5);
    let dy = (to.y as f64 + to.height as f64 * 0.5) - (from.y as f64 + from.height as f64 * 0.5);
    let angle = dy.atan2(dx).to_degrees();
    let octant = (((angle + 180.0) / 45.0).round() as i32).rem_euclid(8);
    match octant {
        0 => (Side::Left, Side::Right),
        1 => (Side::Top, Side::Right),
        2 => (Side::Top, Side::Bottom),
        3 => (Side::Top, Side::Left),
        4 => (Side::Right, Side::Left),
        5 => (Side::Bottom, Side::Left),
        6 => (Side::Bottom, Side::Top),
        _ => (Side::Bottom, Side::Right),
    }
}

/// 从 Markdown 文本中提取 `[[wikilink]]` 与 `[label](target.md)` 的目标引用。
pub fn extract_markdown_links(markdown: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = markdown.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        // [[target|alias]] 或 [[target#heading]]
        if i + 1 < bytes.len()
            && bytes[i] == b'['
            && bytes[i + 1] == b'['
            && let Some(end_rel) = markdown[i + 2..].find("]]")
        {
            let raw = &markdown[i + 2..i + 2 + end_rel];
            let target = raw
                .split('|')
                .next()
                .unwrap_or("")
                .split('#')
                .next()
                .unwrap_or("")
                .trim();
            if !target.is_empty() && !target.contains('\n') {
                out.push(target.to_owned());
            }
            i += 4 + end_rel;
            continue;
        }
        // [label](path.md)
        if bytes[i] == b']'
            && i + 1 < bytes.len()
            && bytes[i + 1] == b'('
            && let Some(end_rel) = markdown[i + 2..].find(')')
        {
            let raw = markdown[i + 2..i + 2 + end_rel].trim();
            if !raw.starts_with("http://")
                && !raw.starts_with("https://")
                && !raw.starts_with('#')
            {
                let target = raw.split('#').next().unwrap_or("").trim();
                if !target.is_empty() && !target.contains('\n') {
                    out.push(target.to_owned());
                }
            }
            i += 3 + end_rel;
            continue;
        }
        i += 1;
    }
    out
}

pub(crate) fn normalize_note_key(path: &str) -> String {
    let cleaned = path.trim().replace('\\', "/");
    let stripped = cleaned.trim_start_matches("./");
    stripped
        .strip_suffix(".md")
        .or_else(|| stripped.strip_suffix(".MD"))
        .unwrap_or(stripped)
        .to_lowercase()
}

pub(crate) fn stem_key(path: &str) -> String {
    let norm = normalize_note_key(path);
    norm.rsplit('/').next().unwrap_or(&norm).to_owned()
}

pub(crate) fn build_resolved_stem_lookup<'a>(
    resolved_links: &'a HashMap<String, Vec<String>>,
) -> HashMap<String, Option<&'a [String]>> {
    let mut map: HashMap<String, Option<&'a [String]>> = HashMap::new();
    for (src, targets) in resolved_links {
        let stem = stem_key(src);
        map.entry(stem)
            .and_modify(|entry| *entry = None)
            .or_insert(Some(targets.as_slice()));
    }
    map
}

pub(crate) fn lookup_resolved_targets<'a>(
    file: &str,
    resolved_links: &'a HashMap<String, Vec<String>>,
    stem_lookup: &HashMap<String, Option<&'a [String]>>,
) -> Option<&'a [String]> {
    if let Some(list) = resolved_links.get(file) {
        return Some(list.as_slice());
    }
    let norm = normalize_note_key(file);
    for (k, v) in resolved_links {
        if normalize_note_key(k) == norm {
            return Some(v.as_slice());
        }
    }
    stem_lookup.get(&stem_key(file)).copied().flatten()
}

/// 扫描选中（或全部）节点间的双链关系（结合文本 `[[...]]` 与宿主提供的 `resolved_links`），
/// 在画布已有节点之间去重补齐有向连线，并按 8 方位自动选择最佳端口。
pub fn auto_link_nodes(
    canvas: &Canvas,
    selected_ids: &[String],
    note_texts: &HashMap<String, String>,
    resolved_links: &HashMap<String, Vec<String>>,
) -> Option<(Canvas, usize)> {
    let scope: HashSet<&str> = selected_ids.iter().map(String::as_str).collect();
    let single_anchor = scope.len() == 1;
    let pool_indices: Vec<usize> = canvas
        .nodes()
        .iter()
        .enumerate()
        .filter(|(_, n)| {
            !matches!(n.kind, NodeKind::Group { .. })
                && (scope.is_empty() || single_anchor || scope.contains(n.id.as_str()))
        })
        .map(|(i, _)| i)
        .collect();
    if pool_indices.len() < 2 {
        return None;
    }

    // 构建目标路径与短名 -> 节点索引映射表
    let mut by_full: HashMap<String, Vec<usize>> = HashMap::new();
    let mut by_stem: HashMap<String, Vec<usize>> = HashMap::new();
    for &idx in &pool_indices {
        if let NodeKind::File { file, .. } = &canvas.nodes()[idx].kind {
            by_full.entry(normalize_note_key(file)).or_default().push(idx);
            by_stem.entry(stem_key(file)).or_default().push(idx);
        }
    }

    let mut existing: HashSet<(String, String)> = canvas
        .edges()
        .iter()
        .map(|e| (e.from_node.clone(), e.to_node.clone()))
        .collect();

    let mut next = canvas.clone();
    let mut added = 0usize;
    let resolved_stems = build_resolved_stem_lookup(resolved_links);

    for &from_idx in &pool_indices {
        let from_node = &canvas.nodes()[from_idx];
        let mut refs: Vec<String> = Vec::new();
        match &from_node.kind {
            NodeKind::File { file, .. } => {
                if let Some(host_targets) =
                    lookup_resolved_targets(file, resolved_links, &resolved_stems)
                {
                    refs.extend(host_targets.iter().cloned());
                }
                if let Some(body) = note_texts.get(file).or_else(|| note_texts.get(&from_node.id)) {
                    refs.extend(extract_markdown_links(body));
                }
            }
            NodeKind::Text { text } => {
                refs.extend(extract_markdown_links(text));
            }
            _ => {}
        }

        for r in refs {
            let full_k = normalize_note_key(&r);
            let stem_k = stem_key(&r);
            let targets = by_full.get(&full_k).or_else(|| by_stem.get(&stem_k));
            let Some(target_indices) = targets else {
                continue;
            };
            for &to_idx in target_indices {
                if to_idx == from_idx {
                    continue;
                }
                let to_node = &canvas.nodes()[to_idx];
                // 单选某张卡片时，仅补齐与该卡片直接相关的出链与入链。
                if single_anchor
                    && !scope.contains(from_node.id.as_str())
                    && !scope.contains(to_node.id.as_str())
                {
                    continue;
                }
                let pair = (from_node.id.clone(), to_node.id.clone());
                if existing.contains(&pair) {
                    continue;
                }
                existing.insert(pair);
                let (from_side, to_side) = best_sides(from_node, to_node);
                let mut edge = Edge::new(
                    fresh_id(&next, "edge"),
                    from_node.id.clone(),
                    to_node.id.clone(),
                );
                edge.from_side = Some(from_side);
                edge.to_side = Some(to_side);
                next.edges_mut().push(edge);
                added += 1;
            }
        }
    }

    (added > 0).then_some((next, added))
}

/// 在画布内两节点间按 8 方位自动创建一条新边（防自环与重复边）。
pub fn link_pair(
    canvas: &Canvas,
    from_id: &str,
    to_id: &str,
    label: Option<String>,
) -> Option<(Canvas, String)> {
    if from_id == to_id {
        return None;
    }
    let from = canvas.nodes().iter().find(|n| n.id == from_id)?;
    let to = canvas.nodes().iter().find(|n| n.id == to_id)?;
    if canvas
        .edges()
        .iter()
        .any(|e| e.from_node == from_id && e.to_node == to_id)
    {
        return None;
    }
    let (from_side, to_side) = best_sides(from, to);
    let mut next = canvas.clone();
    let id = fresh_id(&next, "edge");
    let mut edge = Edge::new(id.clone(), from_id.to_owned(), to_id.to_owned());
    edge.from_side = Some(from_side);
    edge.to_side = Some(to_side);
    if let Some(text) = label.filter(|s| !s.trim().is_empty()) {
        edge.label = Some(text);
    }
    next.edges_mut().push(edge);
    Some((next, id))
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedSubgraph {
    pub outgoing_edges: Vec<String>,
    pub incoming_edges: Vec<String>,
    pub neighbor_nodes: Vec<String>,
}

/// 计算选中节点集合的直连出边、入边及邻居节点，供聚焦高亮与连续刷色联动使用。
pub fn connected_subgraph(canvas: &Canvas, selected_ids: &[String]) -> ConnectedSubgraph {
    let selected: HashSet<&str> = selected_ids.iter().map(String::as_str).collect();
    if selected.is_empty() {
        return ConnectedSubgraph::default();
    }
    let mut outgoing = Vec::new();
    let mut incoming = Vec::new();
    let mut neighbors = HashSet::new();
    for edge in canvas.edges() {
        if edge.from_node == edge.to_node {
            continue;
        }
        let from_sel = selected.contains(edge.from_node.as_str());
        let to_sel = selected.contains(edge.to_node.as_str());
        if from_sel {
            outgoing.push(edge.id.clone());
            if !to_sel {
                neighbors.insert(edge.to_node.clone());
            }
        }
        if to_sel && !from_sel {
            incoming.push(edge.id.clone());
            neighbors.insert(edge.from_node.clone());
        }
    }
    let mut neighbor_nodes: Vec<String> = neighbors.into_iter().collect();
    neighbor_nodes.sort();
    ConnectedSubgraph {
        outgoing_edges: outgoing,
        incoming_edges: incoming,
        neighbor_nodes,
    }
}
