//! 其它 JSON Canvas 读取器用普通 SVG 文件节点展示笔迹，原始矢量数据由 runeInk 保留。

use std::fmt::Write;

use animation::Rect;
use canvas_schema::{Canvas, Color, Node, NodeKind};
use serde_json::Value;

use crate::{KEY, Stroke, gesture::union};

const PROXY: &str = "runeInkProxy";
const ABSENT: &str = "runeNodesOmitted";
const BASE: &str = "rune-ink-preview";

/// 使用整像素外包围盒，与 JSON Canvas 整数位置精确对应。
pub fn svg(strokes: &[Stroke]) -> Option<(Rect, String)> {
    let bounds = strokes
        .iter()
        .filter(|s| !s.hidden && !s.outline().is_empty())
        .map(Stroke::bounds)
        .reduce(union)?;
    let x = bounds.x.floor();
    let y = bounds.y.floor();
    let w = ((bounds.x + bounds.width).ceil() - x).max(1.);
    let h = ((bounds.y + bounds.height).ceil() - y).max(1.);
    let rect = Rect::new(x, y, w, h);
    let mut xml = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">"#
    );
    for stroke in strokes {
        if stroke.hidden {
            continue;
        }
        let Some((first, rest)) = stroke.outline().split_first() else {
            continue;
        };
        // 从颜色解码后的字节生成属性，避免将外部 JSON 字符串直接拼入 XML。
        let [r, g, b, a] = stroke
            .color
            .parse::<Color>()
            .ok()
            .and_then(|c| c.rgba8())
            .unwrap_or([32, 38, 42, 255]);
        let alpha = stroke.opacity * f64::from(a) / 255.;
        write!(xml,r##"<path fill="#{r:02x}{g:02x}{b:02x}" fill-opacity="{alpha}" fill-rule="nonzero" d="M{:.4} {:.4}"##,first.x-x,first.y-y).ok()?;
        for p in rest {
            write!(xml, " L{:.4} {:.4}", p.x - x, p.y - y).ok()?;
        }
        xml.push_str(" Z\"/>");
    }
    xml.push_str("</svg>");
    Some((rect, xml))
}

pub fn add_svg_proxy(canvas: &mut Canvas, rect: Rect, file: String) {
    remove_svg_proxy(canvas);
    let mut id = BASE.to_owned();
    let mut index = 0;
    while canvas.nodes().iter().any(|node| node.id == id) {
        index += 1;
        id = format!("{BASE}-{index}");
    }
    let mut node = Node::new(
        id,
        rect.x.floor() as i64,
        rect.y.floor() as i64,
        rect.width.ceil().max(1.) as i64,
        rect.height.ceil().max(1.) as i64,
        NodeKind::File {
            file,
            subpath: None,
        },
    );
    node.extra.insert(PROXY.to_owned(), Value::Bool(true));
    if canvas.nodes.is_none() {
        node.extra.insert(ABSENT.to_owned(), Value::Bool(true));
    }
    canvas.nodes_mut().push(node);
}

pub fn remove_svg_proxy(canvas: &mut Canvas) {
    if !canvas.extra.contains_key(KEY) {
        return;
    }
    let mut absent = false;
    let Some(nodes) = canvas.nodes.as_mut() else {
        return;
    };
    nodes.retain(|node| {
        // 若第三方已将预览作为真实连线端点，则保留节点，避免遗失其语义或产生悬空引用。
        if node.id.starts_with(BASE)
            && node.extra.get(PROXY) == Some(&Value::Bool(true))
            && matches!(&node.kind,NodeKind::File{file,..} if file.ends_with(".svg"))
            && !canvas
                .edges
                .as_deref()
                .unwrap_or_default()
                .iter()
                .any(|e| e.from_node == node.id || e.to_node == node.id)
        {
            absent |= node.extra.get(ABSENT) == Some(&Value::Bool(true));
            return false;
        }
        true
    });
    if absent && nodes.is_empty() {
        canvas.nodes = None;
    }
}
