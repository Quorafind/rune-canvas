//! 将 `canvas-kit` 的 Rust 核心算法暴露给 WASM（Web / Obsidian / Morz 单一真相源）。
//!
//! 性能优化架构：
//! 提供常驻 WASM 线性内存的有状态会话 `KitSession` + 精简字段同步 + 差量 `CanvasDelta` 输出 + 2 槽快照缓存，
//! 彻底消除每次交互整板 JSON（含 `runeInk` / 媒体 / `excalidraw` 大对象）跨边界往返序列化的性能开销。
use std::collections::{HashMap, HashSet};

use canvas_kit::{fold, links, mindmap, resize, search, smart_drop};
use canvas_schema::{Canvas, Edge, Node, Side};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

use crate::{json as to_json, read};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MindmapOp {
    op: String,
    #[serde(default)]
    node_id: Option<String>,
    #[serde(default)]
    node_ids: Vec<String>,
    #[serde(default)]
    reparented: bool,
    #[serde(default)]
    side: Option<String>,
    #[serde(default)]
    direction: Option<String>,
    #[serde(default)]
    before: bool,
    #[serde(default)]
    delta: isize,
    #[serde(default)]
    preserve_sides: bool,
    #[serde(default)]
    markdown: Option<String>,
    #[serde(default)]
    hidden_ids: Vec<String>,
    #[serde(default)]
    note_texts: HashMap<String, String>,
    #[serde(default)]
    config: mindmap::Config,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NodePatch {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<i64>,
    /// `Some(None)` 表示删除 color；`Some(Some(c))` 表示更新 color。
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<Option<String>>,
    /// `Some(None)` 表示移除 collapsed 键；`Some(Some(v))` 表示设置 collapsed。
    #[serde(skip_serializing_if = "Option::is_none")]
    collapsed: Option<Option<bool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rune_folded: Option<Option<bool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rune_expanded_height: Option<Option<i64>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EdgePatch {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    from_side: Option<Option<Side>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to_side: Option<Option<Side>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    line_type: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    style_attributes: Option<Option<Value>>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct CanvasDelta {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    updated_nodes: Vec<NodePatch>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    added_nodes: Vec<Node>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    removed_node_ids: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    updated_edges: Vec<EdgePatch>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    added_edges: Vec<Edge>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    removed_edge_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mindmap: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bring_to_front_id: Option<String>,
}

fn node_bool_extra(node: &Node, key: &str) -> Option<bool> {
    node.extra.get(key).and_then(Value::as_bool)
}

fn node_i64_extra(node: &Node, key: &str) -> Option<i64> {
    node.extra.get(key).and_then(Value::as_i64)
}

fn diff_canvas(before: &Canvas, after: &Canvas) -> CanvasDelta {
    let mut delta = CanvasDelta::default();
    let before_nodes: HashMap<&str, (usize, &Node)> = before
        .nodes()
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.as_str(), (i, n)))
        .collect();
    let mut seen_nodes: HashSet<&str> = HashSet::with_capacity(after.nodes().len());

    for n in after.nodes() {
        seen_nodes.insert(n.id.as_str());
        if let Some((_, old)) = before_nodes.get(n.id.as_str()) {
            let x = (n.x != old.x).then_some(n.x);
            let y = (n.y != old.y).then_some(n.y);
            let width = (n.width != old.width).then_some(n.width);
            let height = (n.height != old.height).then_some(n.height);
            let color = (n.color != old.color)
                .then(|| n.color.as_ref().map(|c| c.as_str().to_owned()));
            let old_col = node_bool_extra(old, "collapsed");
            let new_col = node_bool_extra(n, "collapsed");
            let collapsed = (old_col != new_col).then_some(new_col);
            let old_rf = node_bool_extra(old, "runeFolded");
            let new_rf = node_bool_extra(n, "runeFolded");
            let rune_folded = (old_rf != new_rf).then_some(new_rf);
            let old_rh = node_i64_extra(old, "runeExpandedHeight");
            let new_rh = node_i64_extra(n, "runeExpandedHeight");
            let rune_expanded_height = (old_rh != new_rh).then_some(new_rh);

            if x.is_some()
                || y.is_some()
                || width.is_some()
                || height.is_some()
                || color.is_some()
                || collapsed.is_some()
                || rune_folded.is_some()
                || rune_expanded_height.is_some()
            {
                delta.updated_nodes.push(NodePatch {
                    id: n.id.clone(),
                    x,
                    y,
                    width,
                    height,
                    color,
                    collapsed,
                    rune_folded,
                    rune_expanded_height,
                });
            }
        } else {
            delta.added_nodes.push(n.clone());
        }
    }

    for old in before.nodes() {
        if !seen_nodes.contains(old.id.as_str()) {
            delta.removed_node_ids.push(old.id.clone());
        }
    }

    // 检测单卡展开置顶（元素集相同但末尾元素发生了前移到末尾的变化）
    if delta.added_nodes.is_empty()
        && delta.removed_node_ids.is_empty()
        && before.nodes().len() == after.nodes().len()
        && let (Some(b_last), Some(a_last)) = (before.nodes().last(), after.nodes().last())
        && b_last.id != a_last.id
    {
        delta.bring_to_front_id = Some(a_last.id.clone());
    }

    let before_edges: HashMap<&str, &Edge> =
        before.edges().iter().map(|e| (e.id.as_str(), e)).collect();
    let mut seen_edges: HashSet<&str> = HashSet::with_capacity(after.edges().len());
    for e in after.edges() {
        seen_edges.insert(e.id.as_str());
        if let Some(old) = before_edges.get(e.id.as_str()) {
            let from_side = (e.from_side != old.from_side).then_some(e.from_side);
            let to_side = (e.to_side != old.to_side).then_some(e.to_side);
            let color = (e.color != old.color)
                .then(|| e.color.as_ref().map(|c| c.as_str().to_owned()));
            let old_lt = old
                .extra
                .get("lineType")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let new_lt = e
                .extra
                .get("lineType")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let line_type = (old_lt != new_lt).then_some(new_lt);
            let old_sa = old.extra.get("styleAttributes").cloned();
            let new_sa = e.extra.get("styleAttributes").cloned();
            let style_attributes = (old_sa != new_sa).then_some(new_sa);
            if from_side.is_some()
                || to_side.is_some()
                || color.is_some()
                || line_type.is_some()
                || style_attributes.is_some()
            {
                delta.updated_edges.push(EdgePatch {
                    id: e.id.clone(),
                    from_side,
                    to_side,
                    color,
                    line_type,
                    style_attributes,
                });
            }
        } else {
            delta.added_edges.push(e.clone());
        }
    }
    for old in before.edges() {
        if !seen_edges.contains(old.id.as_str()) {
            delta.removed_edge_ids.push(old.id.clone());
        }
    }

    if before.extra.get("runeMindmap") != after.extra.get("runeMindmap") {
        delta.mindmap = after.extra.get("runeMindmap").cloned();
    }

    delta
}

struct CachedSlot {
    token: u32,
    canvas: Canvas,
    id_index: HashMap<String, usize>,
    collapsed_json: Option<String>,
}

impl CachedSlot {
    fn new(token: u32, canvas: Canvas) -> Self {
        let id_index = canvas
            .nodes()
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.clone(), i))
            .collect();
        Self {
            token,
            canvas,
            id_index,
            collapsed_json: None,
        }
    }
}

/// 常驻 WASM 线性内存的图算法会话。
/// 保留 2 槽快照（主槽 + 预备槽），实现连续写操作、撤销及只读查询的零整板序列化命中。
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct KitSession {
    primary: CachedSlot,
    staging: Option<CachedSlot>,
    next_token: u32,
    note_texts: HashMap<String, String>,
    resolved_links: HashMap<String, Vec<String>>,
}

impl Default for KitSession {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl KitSession {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    pub fn new() -> Self {
        Self {
            primary: CachedSlot::new(0, Canvas::default()),
            staging: None,
            next_token: 1,
            note_texts: HashMap::new(),
            resolved_links: HashMap::new(),
        }
    }

    /// 尝试按令牌切换到已缓存的快照（主槽或预备槽）；命中返回 true，零序列化开销。
    pub fn activate(&mut self, token: u32) -> bool {
        if token != 0 && self.primary.token == token {
            return true;
        }
        if let Some(staged) = &self.staging
            && staged.token == token
            && token != 0
        {
            let staged = self.staging.take().unwrap();
            let old = std::mem::replace(&mut self.primary, staged);
            self.staging = Some(old);
            return true;
        }
        false
    }

    /// 仅在画布加载或大规模拓扑改变时同步一次精简画布（无 `runeInk` / 媒体大字段），返回快照令牌。
    pub fn sync_slim(&mut self, slim_canvas_json: &str) -> Result<u32, String> {
        let canvas: Canvas = serde_json::from_str(slim_canvas_json).map_err(|e| e.to_string())?;
        let token = self.alloc_token();
        let old = std::mem::replace(&mut self.primary, CachedSlot::new(token, canvas));
        if old.token != 0 {
            self.staging = Some(old);
        }
        Ok(token)
    }

    /// 仅当少量节点变动且边不变时增量补丁同步，避免整板重传，返回新令牌。
    pub fn patch_nodes(&mut self, base_token: u32, patched_nodes_json: &str) -> Result<u32, String> {
        if !self.activate(base_token) {
            return Err("基准快照未命中".into());
        }
        let patches: Vec<Node> =
            serde_json::from_str(patched_nodes_json).map_err(|e| e.to_string())?;
        let mut next = self.primary.canvas.clone();
        for node in patches {
            if let Some(&idx) = self.primary.id_index.get(&node.id)
                && idx < next.nodes().len()
            {
                next.nodes_mut()[idx] = node;
            }
        }
        let token = self.alloc_token();
        let old = std::mem::replace(&mut self.primary, CachedSlot::new(token, next));
        self.staging = Some(old);
        Ok(token)
    }

    /// 同步常驻笔记文本缓存（仅在笔记变化时调用）。
    pub fn set_notes(&mut self, notes_json: &str) -> Result<(), String> {
        self.note_texts = serde_json::from_str(notes_json).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 同步宿主解析后的双链索引缓存。
    pub fn set_resolved_links(&mut self, links_json: &str) -> Result<(), String> {
        self.resolved_links = serde_json::from_str(links_json).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 环安全脑图森林折叠态（带缓存，画布未变动时 O(1) 返回）。
    pub fn mindmap_state(&mut self) -> Result<String, String> {
        if let Some(cached) = &self.primary.collapsed_json {
            return Ok(cached.clone());
        }
        let out = to_json(&mindmap::collapsed_state(&self.primary.canvas))?;
        self.primary.collapsed_json = Some(out.clone());
        Ok(out)
    }

    /// 脑图读/写操作：写操作仅返回极小 `CanvasDelta` 差量补丁，并把新快照预缓存进 `staging` 槽。
    pub fn mindmap_op(&mut self, request_json: &str) -> Result<String, String> {
        let req: MindmapOp = serde_json::from_str(request_json).map_err(|e| e.to_string())?;
        let cfg = req.config.clamp();
        let canvas = &self.primary.canvas;
        let idx_of = |id: &str| self.primary.id_index.get(id).copied();

        match req.op.as_str() {
            "has-parent" => {
                let has = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .is_some_and(|i| mindmap::has_parent(canvas, i));
                to_json(&json!({ "hasParent": has }))
            }
            "find-root" => {
                let root_id = req
                    .node_id
                    .as_deref()
                    .and_then(|id| mindmap::find_root_id(canvas, id));
                to_json(&json!({ "rootId": root_id }))
            }
            "subtree" => {
                let ids = req
                    .node_id
                    .as_deref()
                    .map(|id| mindmap::subtree_ids(canvas, id))
                    .unwrap_or_default();
                to_json(&json!({ "ids": ids }))
            }
            "navigate" => {
                let side = req
                    .side
                    .as_deref()
                    .and_then(mindmap::parse_side)
                    .ok_or_else(|| "无效导航方向".to_string())?;
                let hidden: HashSet<&str> = req.hidden_ids.iter().map(String::as_str).collect();
                let target_id = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .and_then(|i| {
                        mindmap::navigate(canvas, i, side, |idx| {
                            hidden.contains(canvas.nodes()[idx].id.as_str())
                        })
                    })
                    .map(|idx| canvas.nodes()[idx].id.clone());
                to_json(&json!({ "targetId": target_id }))
            }
            "export-md" => {
                let notes = if req.note_texts.is_empty() {
                    &self.note_texts
                } else {
                    &req.note_texts
                };
                let md = mindmap::export_markdown_outline(canvas, req.node_id.as_deref(), notes);
                to_json(&json!({ "markdown": md }))
            }
            "layout" => {
                let mut next = canvas.clone();
                let changed = req.node_id.as_deref().and_then(idx_of).is_some_and(|i| {
                    mindmap::layout_tree(&mut next, i, cfg, req.preserve_sides, None)
                });
                if !changed {
                    return to_json(&json!({ "changed": false }));
                }
                let delta = diff_canvas(canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({ "changed": true, "token": token, "delta": delta }))
            }
            "layout-all" => {
                let mut next = canvas.clone();
                let changed = mindmap::layout_all(&mut next, cfg, req.preserve_sides);
                if !changed {
                    return to_json(&json!({ "changed": false }));
                }
                let delta = diff_canvas(canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({ "changed": true, "token": token, "delta": delta }))
            }
            "child" => {
                let side = req.side.as_deref().and_then(mindmap::parse_side);
                let res = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .and_then(|i| mindmap::create_child(canvas, i, cfg, side));
                match res {
                    Some((next, created_id)) => {
                        let delta = diff_canvas(canvas, &next);
                        let token = self.stage_next(next);
                        to_json(&json!({ "createdId": created_id, "token": token, "delta": delta }))
                    }
                    None => to_json(&Value::Null),
                }
            }
            "sibling" => {
                let res = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .and_then(|i| mindmap::create_sibling(canvas, i, cfg, req.before));
                match res {
                    Some((next, created_id)) => {
                        let delta = diff_canvas(canvas, &next);
                        let token = self.stage_next(next);
                        to_json(&json!({ "createdId": created_id, "token": token, "delta": delta }))
                    }
                    None => to_json(&Value::Null),
                }
            }
            "floating" => {
                let side = req
                    .side
                    .as_deref()
                    .and_then(mindmap::parse_side)
                    .unwrap_or(Side::Right);
                let res = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .and_then(|i| mindmap::create_floating(canvas, i, side, cfg));
                match res {
                    Some((next, created_id)) => {
                        let delta = diff_canvas(canvas, &next);
                        let token = self.stage_next(next);
                        to_json(&json!({ "createdId": created_id, "token": token, "delta": delta }))
                    }
                    None => to_json(&Value::Null),
                }
            }
            "collapse" => {
                let res = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .and_then(|i| mindmap::toggle_collapse(canvas, i, cfg));
                match res {
                    Some((next, collapsed)) => {
                        let delta = diff_canvas(canvas, &next);
                        let token = self.stage_next(next);
                        to_json(&json!({ "collapsed": collapsed, "token": token, "delta": delta }))
                    }
                    None => to_json(&Value::Null),
                }
            }
            "reorder" => {
                let res = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .and_then(|i| mindmap::reorder_sibling(canvas, i, req.delta, cfg));
                match res {
                    Some(next) => {
                        let delta = diff_canvas(canvas, &next);
                        let token = self.stage_next(next);
                        to_json(&json!({ "token": token, "delta": delta }))
                    }
                    None => to_json(&Value::Null),
                }
            }
            "delete" => {
                let res = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .and_then(|i| mindmap::delete_node(canvas, i, cfg));
                match res {
                    Some((next, next_focus)) => {
                        let delta = diff_canvas(canvas, &next);
                        let token = self.stage_next(next);
                        to_json(&json!({ "nextFocus": next_focus, "token": token, "delta": delta }))
                    }
                    None => to_json(&Value::Null),
                }
            }
            "split-headings" => {
                let md = req.markdown.as_deref().unwrap_or("");
                let res = req
                    .node_id
                    .as_deref()
                    .and_then(idx_of)
                    .and_then(|i| mindmap::split_markdown_headings(canvas, i, md, cfg));
                match res {
                    Some((next, added_ids)) => {
                        let delta = diff_canvas(canvas, &next);
                        let token = self.stage_next(next);
                        to_json(&json!({ "addedIds": added_ids, "token": token, "delta": delta }))
                    }
                    None => to_json(&Value::Null),
                }
            }
            "set-direction" => {
                let dir = req
                    .direction
                    .as_deref()
                    .and_then(mindmap::Direction::from_code)
                    .ok_or_else(|| "无效脑图方向".to_string())?;
                let next_cfg = mindmap::Config {
                    enabled: true,
                    direction: dir,
                    ..cfg
                };
                let mut next = canvas.clone();
                next_cfg.write_to_canvas(&mut next);
                mindmap::layout_all(&mut next, next_cfg, false);
                let delta = diff_canvas(canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({ "token": token, "delta": delta }))
            }
            "sync-drag" => {
                match mindmap::sync_after_drag(canvas, &req.node_ids, cfg, req.reparented) {
                    Some(next) => {
                        let delta = diff_canvas(canvas, &next);
                        let token = self.stage_next(next);
                        to_json(&json!({ "changed": true, "token": token, "delta": delta }))
                    }
                    None => to_json(&json!({ "changed": false })),
                }
            }
            other => Err(format!("未知的脑图操作: {other}")),
        }
    }

    /// 全文模糊搜索（0 字节画板同步，直接扫常驻内存与常驻笔记缓存）。
    pub fn search(&self, query: &str, include_groups: bool, include_edges: bool, limit: usize) -> Result<String, String> {
        let options = search::SearchOptions {
            include_groups,
            include_edges,
            limit: if limit == 0 { 200 } else { limit },
        };
        to_json(&search::search_canvas(
            &self.primary.canvas,
            query,
            &self.note_texts,
            options,
        ))
    }

    /// 单卡片自身折叠（仅返回变动卡片的差量 Patch）。
    pub fn fold_cards(&mut self, ids_json: &str, target_state: Option<bool>) -> Result<String, String> {
        let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
        match fold::fold_cards(&self.primary.canvas, &ids, target_state) {
            Some((next, changed)) => {
                let delta = diff_canvas(&self.primary.canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({ "changed": changed, "token": token, "delta": delta }))
            }
            None => to_json(&Value::Null),
        }
    }

    /// 单卡片缩放并递归推开相邻节点（仅返回受影响卡片差量 Patch）。
    pub fn resize_node(
        &mut self,
        node_id: &str,
        width: f64,
        height: f64,
        options_json: &str,
    ) -> Result<String, String> {
        let options: resize::ResizeOptions =
            serde_json::from_str(options_json).map_err(|e| e.to_string())?;
        match resize::resize_with_push(
            &self.primary.canvas,
            node_id,
            width.round() as i64,
            height.round() as i64,
            options,
        ) {
            Some(next) => {
                let delta = diff_canvas(&self.primary.canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({ "token": token, "delta": delta }))
            }
            None => to_json(&Value::Null),
        }
    }

    /// 一键贴合内容尺寸与碰撞推开（仅返回差量 Patch）。
    pub fn fit_nodes(&mut self, ids_json: &str, options_json: &str) -> Result<String, String> {
        let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
        let options: resize::ResizeOptions =
            serde_json::from_str(options_json).map_err(|e| e.to_string())?;
        match resize::fit_nodes_to_content(&self.primary.canvas, &ids, &self.note_texts, options) {
            Some((next, changed)) => {
                let delta = diff_canvas(&self.primary.canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({ "changed": changed, "token": token, "delta": delta }))
            }
            None => to_json(&Value::Null),
        }
    }

    /// 双链自动补齐连线（仅返回新增边差量 Patch）。
    pub fn auto_link(&mut self, ids_json: &str) -> Result<String, String> {
        let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
        match links::auto_link_nodes(
            &self.primary.canvas,
            &ids,
            &self.note_texts,
            &self.resolved_links,
        ) {
            Some((next, added)) => {
                let delta = diff_canvas(&self.primary.canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({ "added": added, "token": token, "delta": delta }))
            }
            None => to_json(&Value::Null),
        }
    }

    /// 批量拖入智能排版、双链自动连线与防穿卡/防压线几何路由（仅返回差量 Patch）。
    pub fn smart_drop(
        &mut self,
        inserted_ids_json: &str,
        options_json: &str,
    ) -> Result<String, String> {
        let ids: Vec<String> =
            serde_json::from_str(inserted_ids_json).map_err(|e| e.to_string())?;
        let options: smart_drop::SmartDropOptions =
            serde_json::from_str(options_json).map_err(|e| e.to_string())?;
        match smart_drop::smart_drop_layout(
            &self.primary.canvas,
            &ids,
            &self.note_texts,
            &self.resolved_links,
            &options,
        ) {
            Some((next, summary)) => {
                let delta = diff_canvas(&self.primary.canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({
                    "addedEdges": summary.added_edges,
                    "groupId": summary.group_id,
                    "token": token,
                    "delta": delta,
                }))
            }
            None => to_json(&Value::Null),
        }
    }

    /// 选中对象或单组优化布局：跨层虚拟走廊避障 + 已有连线防穿卡重路由（仅返回差量 Patch）。
    pub fn optimize_layout(
        &mut self,
        ids_json: &str,
        options_json: &str,
    ) -> Result<String, String> {
        let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
        let options: smart_drop::OptimizeLayoutOptions =
            serde_json::from_str(options_json).map_err(|e| e.to_string())?;
        match smart_drop::optimize_layout(&self.primary.canvas, &ids, &options) {
            Some((next, summary)) => {
                let delta = diff_canvas(&self.primary.canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({
                    "movedNodes": summary.moved_nodes,
                    "reroutedEdges": summary.rerouted_edges,
                    "token": token,
                    "delta": delta,
                }))
            }
            None => to_json(&Value::Null),
        }
    }

    /// 快速选两节点建边（仅返回新增单边差量 Patch）。
    pub fn link_pair(
        &mut self,
        from_id: &str,
        to_id: &str,
        label: Option<String>,
    ) -> Result<String, String> {
        match links::link_pair(&self.primary.canvas, from_id, to_id, label) {
            Some((next, edge_id)) => {
                let delta = diff_canvas(&self.primary.canvas, &next);
                let token = self.stage_next(next);
                to_json(&json!({ "edgeId": edge_id, "token": token, "delta": delta }))
            }
            None => to_json(&Value::Null),
        }
    }

    /// 选中节点关联边与邻居子图（0 字节板同步）。
    pub fn connected(&self, ids_json: &str) -> Result<String, String> {
        let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
        to_json(&links::connected_subgraph(&self.primary.canvas, &ids))
    }
}

impl KitSession {
    fn alloc_token(&mut self) -> u32 {
        let t = self.next_token;
        self.next_token = self.next_token.wrapping_add(1).max(1);
        t
    }

    fn stage_next(&mut self, next: Canvas) -> u32 {
        let token = self.alloc_token();
        self.staging = Some(CachedSlot::new(token, next));
        token
    }
}

// ---------- 保留无状态兼容入口（供独立工具/一次性单测调用） ----------

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_mindmap_state(canvas_input: &str) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    to_json(&mindmap::collapsed_state(&canvas))
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_mindmap_op(canvas_input: &str, request_json: &str) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let req: MindmapOp = serde_json::from_str(request_json).map_err(|e| e.to_string())?;
    let cfg = req.config.clamp();
    let idx_of = |id: &str| canvas.nodes().iter().position(|n| n.id == id);

    match req.op.as_str() {
        "has-parent" => {
            let has = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .is_some_and(|i| mindmap::has_parent(&canvas, i));
            to_json(&json!({ "hasParent": has }))
        }
        "find-root" => {
            let root_id = req
                .node_id
                .as_deref()
                .and_then(|id| mindmap::find_root_id(&canvas, id));
            to_json(&json!({ "rootId": root_id }))
        }
        "subtree" => {
            let ids = req
                .node_id
                .as_deref()
                .map(|id| mindmap::subtree_ids(&canvas, id))
                .unwrap_or_default();
            to_json(&json!({ "ids": ids }))
        }
        "layout" => {
            let mut next = canvas.clone();
            let changed = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .is_some_and(|i| mindmap::layout_tree(&mut next, i, cfg, req.preserve_sides, None));
            to_json(&json!({ "canvas": next, "changed": changed }))
        }
        "layout-all" => {
            let mut next = canvas.clone();
            let changed = mindmap::layout_all(&mut next, cfg, req.preserve_sides);
            to_json(&json!({ "canvas": next, "changed": changed }))
        }
        "child" => {
            let side = req.side.as_deref().and_then(mindmap::parse_side);
            let res = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .and_then(|i| mindmap::create_child(&canvas, i, cfg, side));
            match res {
                Some((next, created_id)) => to_json(&json!({ "canvas": next, "createdId": created_id })),
                None => to_json(&Value::Null),
            }
        }
        "sibling" => {
            let res = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .and_then(|i| mindmap::create_sibling(&canvas, i, cfg, req.before));
            match res {
                Some((next, created_id)) => to_json(&json!({ "canvas": next, "createdId": created_id })),
                None => to_json(&Value::Null),
            }
        }
        "floating" => {
            let side = req
                .side
                .as_deref()
                .and_then(mindmap::parse_side)
                .unwrap_or(Side::Right);
            let res = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .and_then(|i| mindmap::create_floating(&canvas, i, side, cfg));
            match res {
                Some((next, created_id)) => to_json(&json!({ "canvas": next, "createdId": created_id })),
                None => to_json(&Value::Null),
            }
        }
        "collapse" => {
            let res = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .and_then(|i| mindmap::toggle_collapse(&canvas, i, cfg));
            match res {
                Some((next, collapsed)) => to_json(&json!({ "canvas": next, "collapsed": collapsed })),
                None => to_json(&Value::Null),
            }
        }
        "reorder" => {
            let res = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .and_then(|i| mindmap::reorder_sibling(&canvas, i, req.delta, cfg));
            match res {
                Some(next) => to_json(&json!({ "canvas": next })),
                None => to_json(&Value::Null),
            }
        }
        "delete" => {
            let res = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .and_then(|i| mindmap::delete_node(&canvas, i, cfg));
            match res {
                Some((next, next_focus)) => to_json(&json!({ "canvas": next, "nextFocus": next_focus })),
                None => to_json(&Value::Null),
            }
        }
        "navigate" => {
            let side = req
                .side
                .as_deref()
                .and_then(mindmap::parse_side)
                .ok_or_else(|| "无效导航方向".to_string())?;
            let hidden: HashSet<&str> = req.hidden_ids.iter().map(String::as_str).collect();
            let target_id = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .and_then(|i| {
                    mindmap::navigate(&canvas, i, side, |idx| {
                        hidden.contains(canvas.nodes()[idx].id.as_str())
                    })
                })
                .map(|idx| canvas.nodes()[idx].id.clone());
            to_json(&json!({ "targetId": target_id }))
        }
        "split-headings" => {
            let md = req.markdown.as_deref().unwrap_or("");
            let res = req
                .node_id
                .as_deref()
                .and_then(idx_of)
                .and_then(|i| mindmap::split_markdown_headings(&canvas, i, md, cfg));
            match res {
                Some((next, added_ids)) => to_json(&json!({ "canvas": next, "addedIds": added_ids })),
                None => to_json(&Value::Null),
            }
        }
        "export-md" => {
            let md = mindmap::export_markdown_outline(&canvas, req.node_id.as_deref(), &req.note_texts);
            to_json(&json!({ "markdown": md }))
        }
        "set-direction" => {
            let dir = req
                .direction
                .as_deref()
                .and_then(mindmap::Direction::from_code)
                .ok_or_else(|| "无效脑图方向".to_string())?;
            let next_cfg = mindmap::Config {
                enabled: true,
                direction: dir,
                ..cfg
            };
            let mut next = canvas.clone();
            next_cfg.write_to_canvas(&mut next);
            mindmap::layout_all(&mut next, next_cfg, false);
            to_json(&json!({ "canvas": next }))
        }
        "sync-drag" => match mindmap::sync_after_drag(&canvas, &req.node_ids, cfg, req.reparented) {
            Some(next) => to_json(&json!({ "canvas": next, "changed": true })),
            None => to_json(&json!({ "canvas": canvas, "changed": false })),
        },
        other => Err(format!("未知的脑图操作: {other}")),
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_search(
    canvas_input: &str,
    query: &str,
    note_texts_json: &str,
    options_json: &str,
) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let notes: HashMap<String, String> =
        serde_json::from_str(note_texts_json).map_err(|e| e.to_string())?;
    let options: search::SearchOptions =
        serde_json::from_str(options_json).map_err(|e| e.to_string())?;
    to_json(&search::search_canvas(&canvas, query, &notes, options))
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_fold_cards(
    canvas_input: &str,
    ids_json: &str,
    target_state: Option<bool>,
) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
    match fold::fold_cards(&canvas, &ids, target_state) {
        Some((next, changed)) => to_json(&json!({ "canvas": next, "changed": changed })),
        None => to_json(&Value::Null),
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_resize_node(
    canvas_input: &str,
    node_id: &str,
    width: f64,
    height: f64,
    options_json: &str,
) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let options: resize::ResizeOptions =
        serde_json::from_str(options_json).map_err(|e| e.to_string())?;
    match resize::resize_with_push(
        &canvas,
        node_id,
        width.round() as i64,
        height.round() as i64,
        options,
    ) {
        Some(next) => to_json(&json!({ "canvas": next })),
        None => to_json(&Value::Null),
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_fit_nodes(
    canvas_input: &str,
    ids_json: &str,
    note_texts_json: &str,
    options_json: &str,
) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
    let notes: HashMap<String, String> =
        serde_json::from_str(note_texts_json).map_err(|e| e.to_string())?;
    let options: resize::ResizeOptions =
        serde_json::from_str(options_json).map_err(|e| e.to_string())?;
    match resize::fit_nodes_to_content(&canvas, &ids, &notes, options) {
        Some((next, changed)) => to_json(&json!({ "canvas": next, "changed": changed })),
        None => to_json(&Value::Null),
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_auto_link(
    canvas_input: &str,
    ids_json: &str,
    note_texts_json: &str,
    resolved_links_json: &str,
) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
    let notes: HashMap<String, String> =
        serde_json::from_str(note_texts_json).map_err(|e| e.to_string())?;
    let resolved: HashMap<String, Vec<String>> =
        serde_json::from_str(resolved_links_json).map_err(|e| e.to_string())?;
    match links::auto_link_nodes(&canvas, &ids, &notes, &resolved) {
        Some((next, added)) => to_json(&json!({ "canvas": next, "added": added })),
        None => to_json(&Value::Null),
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_link_pair(
    canvas_input: &str,
    from_id: &str,
    to_id: &str,
    label: Option<String>,
) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    match links::link_pair(&canvas, from_id, to_id, label) {
        Some((next, edge_id)) => to_json(&json!({ "canvas": next, "edgeId": edge_id })),
        None => to_json(&Value::Null),
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_connected(canvas_input: &str, ids_json: &str) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
    to_json(&links::connected_subgraph(&canvas, &ids))
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_smart_drop(
    canvas_input: &str,
    inserted_ids_json: &str,
    note_texts_json: &str,
    resolved_links_json: &str,
    options_json: &str,
) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let ids: Vec<String> = serde_json::from_str(inserted_ids_json).map_err(|e| e.to_string())?;
    let notes: HashMap<String, String> =
        serde_json::from_str(note_texts_json).map_err(|e| e.to_string())?;
    let resolved: HashMap<String, Vec<String>> =
        serde_json::from_str(resolved_links_json).map_err(|e| e.to_string())?;
    let options: smart_drop::SmartDropOptions =
        serde_json::from_str(options_json).map_err(|e| e.to_string())?;
    match smart_drop::smart_drop_layout(&canvas, &ids, &notes, &resolved, &options) {
        Some((next, summary)) => to_json(&json!({
            "canvas": next,
            "addedEdges": summary.added_edges,
            "groupId": summary.group_id,
        })),
        None => to_json(&Value::Null),
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn kit_optimize_layout(
    canvas_input: &str,
    ids_json: &str,
    options_json: &str,
) -> Result<String, String> {
    let canvas = read(canvas_input)?;
    let ids: Vec<String> = serde_json::from_str(ids_json).map_err(|e| e.to_string())?;
    let options: smart_drop::OptimizeLayoutOptions =
        serde_json::from_str(options_json).map_err(|e| e.to_string())?;
    match smart_drop::optimize_layout(&canvas, &ids, &options) {
        Some((next, summary)) => to_json(&json!({
            "canvas": next,
            "movedNodes": summary.moved_nodes,
            "reroutedEdges": summary.rerouted_edges,
        })),
        None => to_json(&Value::Null),
    }
}
