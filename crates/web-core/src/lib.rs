//! Web 和 Obsidian 共用的 WASM 接口。文件访问由宿主负责，核心仅处理内存数据。
#![forbid(unsafe_code)]

mod drawings;
mod kit;
mod markdown;
mod strokes;

use canvas_schema::{Canvas, Node};
use serde::Serialize;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

pub use drawings::{
    embedded_images, excalidraw_md_json, excalidraw_md_references, from_excalidraw,
    from_excalidraw_md, is_excalidraw_md, strip_embedded_images, to_excalidraw, to_excalidraw_md,
};
pub use kit::{
    KitSession, kit_auto_link, kit_connected, kit_fit_nodes, kit_fold_cards, kit_link_pair,
    kit_mindmap_op, kit_mindmap_state, kit_optimize_layout, kit_resize_node, kit_search,
    kit_smart_drop,
};
pub use markdown::{parse_markdown, toggle_task};
pub use strokes::{bounds, erase, hit, make_svg, outline, remove_svg_proxy};

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}

fn read(input: &str) -> Result<Canvas, String> {
    Canvas::from_json(input.trim_start_matches('\u{feff}')).map_err(|e| e.to_string())
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn canvas_json(input: &str, pretty: bool) -> Result<String, String> {
    let canvas = read(input)?;
    ink::read(&canvas).map_err(|e| e.to_string())?;
    if pretty {
        canvas.to_json().map_err(|e| e.to_string())
    } else {
        json(&canvas)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn make_shape(
    id: &str,
    kind: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    color: &str,
) -> Result<String, String> {
    let rect = [x, y, width, height];
    if rect
        .iter()
        .any(|v| !v.is_finite() || v.abs() > 9_007_199_254_740_991.)
    {
        return Err("形状坐标超出 JavaScript 安全整数范围".into());
    }
    let [x, y, width, height] = rect.map(|v| v.round() as i64);
    json(&exchange::make_shape(id, kind, x, y, width, height, color))
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn make_polyline(
    id: &str,
    kind: &str,
    points: &[f64],
    closed: bool,
    elbowed: bool,
    curved: bool,
    color: &str,
) -> Result<String, String> {
    let (pairs, rest) = points.as_chunks::<2>();
    if !rest.is_empty() {
        return Err("折线坐标对不完整".into());
    }
    json(&exchange::make_polyline(
        id, kind, pairs, closed, elbowed, curved, color,
    )?)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn update_shape_points(
    input: &str,
    points: &[f64],
    closed: Option<bool>,
) -> Result<String, String> {
    let (pairs, rest) = points.as_chunks::<2>();
    if !rest.is_empty() {
        return Err("折线坐标对不完整".into());
    }
    let mut node: Node = serde_json::from_str(input).map_err(|e| e.to_string())?;
    exchange::update_shape_points(&mut node, pairs, closed)?;
    json(&node)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn normalized_points(input: &str) -> Result<Vec<f64>, String> {
    let node: Node = serde_json::from_str(input).map_err(|e| e.to_string())?;
    Ok(exchange::normalized_points(&node).into_flattened())
}

/// 以紧凑数组穿过 Worker / WASM 边界。无需序列化笔记、媒体、笔迹采样或绘图元数据。
/// 输入每行是 x、y、宽、高、旋转角、标志。输出每行是变动下标和新的四项几何值。
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn arrange_items(rows: &[f64], links: &[u32], options: &str) -> Result<Vec<f64>, String> {
    const LIMIT: f64 = 9_007_199_254_740_991.;
    let (rows, rest) = rows.as_chunks::<6>();
    let (links, tail) = links.as_chunks::<2>();
    if !rest.is_empty() || !tail.is_empty() {
        return Err("排列数据不完整".into());
    }
    let options: arrange::Options = serde_json::from_str(options).map_err(|e| e.to_string())?;
    let mut items = Vec::with_capacity(rows.len());
    for &[x, y, width, height, angle, flags] in rows {
        if !angle.is_finite()
            || !(0.0..=15.0).contains(&flags)
            || flags.fract() != 0.
            || [x, y, width, height]
                .into_iter()
                .any(|n| n.fract() != 0. || n.abs() > LIMIT)
        {
            return Err("排列坐标超出安全整数范围".into());
        }
        let flags = flags as u8;
        items.push(arrange::Item {
            x: x as i64,
            y: y as i64,
            width: width as i64,
            height: height as i64,
            angle,
            selected: flags & 1 != 0,
            group: flags & 2 != 0,
            locked: flags & 4 != 0,
            fixed: flags & 8 != 0,
        });
    }
    let links: Vec<_> = links
        .iter()
        .map(|&[a, b]| [a as usize, b as usize])
        .collect();
    let changes = arrange::plan(&items, &links, options)?;
    let mut data = Vec::with_capacity(changes.len() * 5);
    for update in changes {
        let geometry = [update.x, update.y, update.width, update.height].map(|x| x as f64);
        if geometry.iter().any(|x| x.abs() > LIMIT) {
            return Err("排列结果超出安全整数范围".into());
        }
        data.push(update.index as f64);
        data.extend(geometry);
    }
    Ok(data)
}

#[cfg(test)]
mod tests;
