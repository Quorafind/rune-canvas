use super::{json, read};
use animation::Point;
use ink::{Ink, Sample, Stroke};
use serde::Serialize;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

fn stroke(input: &str) -> Result<Stroke, String> {
    serde_json::from_str(input).map_err(|e| e.to_string())
}

/// 将轮廓直接送入 Float64Array，避免逐点编码并再次解析 JSON。
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn outline(input: &str) -> Result<Vec<f64>, String> {
    Ok(stroke(input)?
        .outline()
        .iter()
        .flat_map(|p| [p.x, p.y])
        .collect())
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn bounds(input: &str) -> Result<Vec<f64>, String> {
    let rect = stroke(input)?.bounds();
    Ok(vec![rect.x, rect.y, rect.width, rect.height])
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn hit(input: &str, x: f64, y: f64, tolerance: f64) -> Result<bool, String> {
    Ok(stroke(input)?.hit(Point::new(x, y), tolerance))
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn erase(
    input: &str,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    radius: f64,
    whole: bool,
) -> Result<String, String> {
    let mut ink = Ink::new(serde_json::from_str(input).map_err(|e| e.to_string())?);
    if whole {
        ink.begin_erase(Point::new(x1, y1), radius);
    } else {
        ink.begin_cut(Point::new(x1, y1), radius);
    }
    ink.push(Sample::new(Point::new(x2, y2), None, 0.0));
    ink.finish();
    json(&ink.strokes())
}

#[derive(Serialize)]
struct SvgExport {
    canvas: canvas_schema::Canvas,
    svg: Option<String>,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn make_svg(input: &str, file: &str) -> Result<String, String> {
    let mut canvas = read(input)?;
    let strokes = ink::read(&canvas).map_err(|e| e.to_string())?;
    ink::remove_svg_proxy(&mut canvas);
    let svg = if let Some((rect, xml)) = ink::svg(&strokes) {
        if !std::path::Path::new(file)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"))
        {
            return Err("笔迹预览附件须使用 .svg 后缀".into());
        }
        ink::add_svg_proxy(&mut canvas, rect, file.to_owned());
        Some(xml)
    } else {
        None
    };
    json(&SvgExport { canvas, svg })
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn remove_svg_proxy(input: &str) -> Result<String, String> {
    let mut canvas = read(input)?;
    ink::remove_svg_proxy(&mut canvas);
    json(&canvas)
}
