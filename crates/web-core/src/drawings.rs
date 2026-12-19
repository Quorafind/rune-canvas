//! 两种 Excalidraw 封装共用附件白名单。只读取宿主显式提供的图片数据。

use super::{json, read};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::collections::BTreeMap;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn from_excalidraw(input: &str) -> Result<String, String> {
    json(&exchange::from_excalidraw(input)?)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn is_excalidraw_md(source: &str) -> bool {
    exchange::is_excalidraw_md(source)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn excalidraw_md_json(source: &str) -> Result<String, String> {
    exchange::excalidraw_md_json(source)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn from_excalidraw_md(source: &str) -> Result<String, String> {
    let mut canvas = exchange::from_excalidraw_md(source)?;
    // 浏览器的单文件附件包和 .canvas 同样挂在顶层。移动而非复制大块 Base64。
    if !canvas.extra.contains_key("runeBrowser")
        && let Some(header) = canvas
            .extra
            .get_mut("runeExcalidraw")
            .and_then(|m| m.get_mut("header"))
            .and_then(Value::as_object_mut)
        && header
            .get("runeBrowser")
            .is_some_and(|pack| pack["version"] == 1 && pack["files"].is_object())
        && let Some(pack) = header.shift_remove("runeBrowser")
    {
        canvas.extra.insert("runeBrowser".into(), pack);
    }
    json(&canvas)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn excalidraw_md_references(input: &str) -> Result<String, String> {
    let canvas = read(input)?;
    let paths: BTreeMap<_, _> = exchange::excalidraw_md_references(&canvas)
        .into_iter()
        .collect();
    json(&paths)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn to_excalidraw(input: &str, images: &str) -> Result<String, String> {
    export(input, images, Format::Json)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn to_excalidraw_md(
    input: &str,
    images: &str,
    compressed: Option<bool>,
) -> Result<String, String> {
    export(input, images, Format::Markdown { compressed })
}

enum Format {
    Json,
    Markdown { compressed: Option<bool> },
}

fn export(input: &str, images: &str, format: Format) -> Result<String, String> {
    let mut canvas = read(input)?;
    ink::remove_svg_proxy(&mut canvas);
    let mut data: BTreeMap<String, String> =
        serde_json::from_str(images).map_err(|e| e.to_string())?;
    let load = |path: &str| {
        let Some(url) = data.remove(path) else {
            return Ok(None);
        };
        let mime = exchange::image_mime(path).ok_or_else(|| format!("无法识别图片类型 {path}"))?;
        let encoded = url
            .strip_prefix(&format!("data:{mime};base64,"))
            .ok_or_else(|| format!("附件 {path} 的 MIME 类型与文件扩展名不符"))?;
        // 在解码分配前执行和桌面端相同的单文件上限。
        if encoded.len() > (32_usize * 1024 * 1024).div_ceil(3) * 4 {
            return Err(format!("附件 {path} 超过 32 MiB"));
        }
        STANDARD
            .decode(encoded)
            .map(Some)
            .map_err(|e| format!("附件 {path} 的 Base64 无效，{e}"))
    };
    match format {
        Format::Json => exchange::to_excalidraw_with_images(&canvas, load),
        Format::Markdown { compressed } => {
            exchange::to_excalidraw_md_with_options(&canvas, compressed, load)
        }
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn embedded_images(input: &str) -> Result<String, String> {
    let canvas = read(input)?;
    let urls: BTreeMap<_, _> = exchange::embedded_data_urls(&canvas)?.into_iter().collect();
    json(&urls)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn strip_embedded_images(input: &str, renamed: &str) -> Result<String, String> {
    let mut canvas = read(input)?;
    let paths = serde_json::from_str(renamed).map_err(|e| e.to_string())?;
    exchange::strip_embedded_images(&mut canvas);
    exchange::remap_images(&mut canvas, &paths);
    json(&canvas)
}
