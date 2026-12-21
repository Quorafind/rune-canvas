//! Excalidraw v2 与 JSON Canvas 的双向适配。
//!
//! 不在这里读写文件。调用方在后台解析文档，提供已通过目录边界检查的附件内容。
//! [文件结构](https://docs.excalidraw.com/docs/codebase/json-schema)
//! [原生元素](https://github.com/excalidraw/excalidraw/blob/master/packages/element/src/types.ts)

#![forbid(unsafe_code)]

mod assets;
mod compat;
mod drawing;
mod embeds;
mod export;
mod import;
mod lz;
mod markdown;
mod shapes;

pub use assets::{
    embedded_data_urls, embedded_images, image_mime, remap_images, strip_embedded_images,
};
pub use embeds::{EMBED_KEY, Embed, embed, make_embed, set_embed};
pub use export::{to_excalidraw, to_excalidraw_with_images};
pub use import::from_excalidraw;
pub use markdown::{
    excalidraw_md_json, excalidraw_md_references, from_excalidraw_md, is_excalidraw_md,
    to_excalidraw_md, to_excalidraw_md_with_images, to_excalidraw_md_with_options,
};
pub use shapes::{
    bound_text, element, make_polyline, make_shape, normalized_points, update_shape_points,
};

use canvas_schema::{Canvas, Color, Node};
use serde_json::{Value, json};

const ELEMENT: &str = "excalidraw";
const LABEL: &str = "excalidrawBoundText";
const FOREIGN: &str = "runeExcalidraw";
const TAG: &str = "runeCanvas";
const DEFAULT: &str = "#1e1e1e";

fn foreign(canvas: &Canvas) -> Option<&Value> {
    canvas.extra.get(FOREIGN).filter(|m| {
        m["version"].as_u64() == Some(1) && m["header"].is_object() && m["order"].is_array()
    })
}

fn kind(value: &Value) -> &str {
    value["type"].as_str().unwrap_or_default()
}

fn id(value: &Value) -> &str {
    value["id"].as_str().unwrap_or_default()
}

fn num(v: &Value, default: f64) -> f64 {
    v.as_f64().filter(|v| v.is_finite()).unwrap_or(default)
}

fn color(value: &Value) -> Option<Color> {
    value["strokeColor"].as_str()?.parse().ok()
}

fn hex(color: Option<&Color>) -> &str {
    let Some(c) = color else { return DEFAULT };
    if let Some(n) = c.preset() {
        [
            "#d45151", "#dc8746", "#c69b29", "#43916c", "#348eaf", "#8a64c1",
        ][usize::from(n - 1)]
    } else {
        c.as_str()
    }
}

fn text(value: &Value) -> &str {
    value["originalText"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| value["text"].as_str())
        .unwrap_or_default()
}

fn geometry(node: &Node) -> [i64; 4] {
    [node.x, node.y, node.width, node.height]
}

fn base(id: &str, kind: &str, [x, y, w, h]: [f64; 4], color: &str) -> Value {
    json!({"id":id,"type":kind,"x":x,"y":y,"width":w,"height":h,"angle":0,
         "strokeColor":color,"backgroundColor":"transparent","fillStyle":"solid",
         "strokeWidth":2,"strokeStyle":"solid","roughness":1,"opacity":100,
         "roundness":null,"seed":1,"version":1,"versionNonce":1,"index":null,
         "isDeleted":false,"groupIds":[],"frameId":null,"boundElements":[],
         "updated":1,"created":null,"link":null,"locked":false})
}

fn as_text(v: &mut Value, s: &str, container: Option<&str>) {
    v["type"] = json!("text");
    v["text"] = json!(s);
    v["originalText"] = json!(s);
    v["fontSize"] = json!(18);
    v["baseFontSize"] = Value::Null;
    v["fontFamily"] = json!(2);
    v["textAlign"] = json!(if container.is_some() {
        "center"
    } else {
        "left"
    });
    v["verticalAlign"] = json!(if container.is_some() { "middle" } else { "top" });
    v["containerId"] = json!(container);
    v["lineHeight"] = json!(1.25);
    v["autoResize"] = json!(false);
}

fn tag(raw: &Value) -> Option<&Value> {
    let tag = &raw["customData"][TAG];
    (tag["version"].as_u64() == Some(1)).then_some(tag)
}
