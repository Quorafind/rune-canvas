use super::*;
use canvas_schema::NodeKind;

/// 原生字段供渲染器读取。节点的当前坐标和尺寸来自 Node。
pub fn element(node: &Node) -> Option<&Value> {
    node.extra.get(ELEMENT).filter(|v| v["type"].is_string())
}

/// 已合并到节点正文的绑定标签，保留字体、对齐方式、位置与样式。
pub fn bound_text(node: &Node) -> Option<&Value> {
    node.extra.get(LABEL).filter(|v| kind(v) == "text")
}

pub(crate) fn points(raw: &Value) -> Vec<[f64; 2]> {
    raw["points"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|pt| {
            let p = [pt.get(0)?.as_f64()?, pt.get(1)?.as_f64()?];
            p.iter().all(|v| v.is_finite()).then_some(p)
        })
        .collect()
}

pub(crate) fn span(points: &[[f64; 2]]) -> [f64; 4] {
    let Some(&[x, y]) = points.first() else {
        return [0.; 4];
    };
    let mut bounds = [x, y, x, y];
    for &[a, b] in points {
        bounds[0] = bounds[0].min(a);
        bounds[1] = bounds[1].min(b);
        bounds[2] = bounds[2].max(a);
        bounds[3] = bounds[3].max(b);
    }
    [
        bounds[0],
        bounds[1],
        bounds[2] - bounds[0],
        bounds[3] - bounds[1],
    ]
}

pub(crate) fn bbox(raw: &Value) -> [i64; 4] {
    let x = num(&raw["x"], 0.);
    let y = num(&raw["y"], 0.);
    let mut rect = [x, y, num(&raw["width"], 100.), num(&raw["height"], 50.)];
    if matches!(kind(raw), "line" | "arrow" | "draw") {
        let pts = points(raw);
        if !pts.is_empty() {
            let [a, b, w, h] = span(&pts);
            rect = [x + a, y + b, w, h];
        }
    }
    let [x, y, w, h] = rect;
    [
        x.round() as i64,
        y.round() as i64,
        w.round().max(1.) as i64,
        h.round().max(1.) as i64,
    ]
}

/// 线段采用其包围盒局部坐标。[0,0] 对应左上角；竖直/水平线放置于中心轴。
pub fn normalized_points(node: &Node) -> Vec<[f64; 2]> {
    let Some(raw) = element(node) else {
        return Vec::new();
    };
    let mut pts = points(raw);
    let [x, y, w, h] = span(&pts);
    for pt in &mut pts {
        pt[0] = if w > 0. { (pt[0] - x) / w } else { 0.5 };
        pt[1] = if h > 0. { (pt[1] - y) / h } else { 0.5 };
    }
    pts
}

/// 保留负方向线段的起点。矩形等形状的负宽/高反向归一化。
pub fn make_shape(
    id: impl Into<String>,
    kind: &str,
    x: i64,
    y: i64,
    width: i64,
    height: i64,
    color: &str,
) -> Node {
    let id = id.into();
    let shape = match kind {
        "line" | "arrow" | "ellipse" | "diamond" | "stickynote" | "rectangle" => kind,
        _ => "rectangle",
    };
    let mut node = Node::new(
        id.clone(),
        x.saturating_add(width.min(0)),
        y.saturating_add(height.min(0)),
        width.saturating_abs().max(1),
        height.saturating_abs().max(1),
        NodeKind::Text {
            text: String::new(),
        },
    );
    node.color = color.parse().ok();
    let mut raw = base(
        &id,
        shape,
        geometry(&node).map(|v| v as f64),
        hex(node.color.as_ref()),
    );
    match shape {
        "line" | "arrow" => {
            raw["x"] = json!(x);
            raw["y"] = json!(y);
            raw["width"] = json!(width.saturating_abs());
            raw["height"] = json!(height.saturating_abs());
            raw["points"] = json!([[0, 0], [width, height]]);
            raw["startBinding"] = Value::Null;
            raw["endBinding"] = Value::Null;
            raw["startArrowhead"] = Value::Null;
            raw["endArrowhead"] = if shape == "arrow" {
                json!("arrow")
            } else {
                Value::Null
            };
            if shape == "arrow" {
                raw["elbowed"] = json!(false)
            } else {
                raw["polygon"] = json!(false)
            }
        }
        "ellipse" => raw["arc"] = Value::Null,
        "stickynote" => raw["baseHeight"] = json!(node.height),
        _ => {}
    }
    node.extra.insert(ELEMENT.into(), raw);
    node
}

pub(crate) fn apply_bounds(node: &Node, raw: &mut Value) -> bool {
    let before = bbox(raw);
    if before == geometry(node) {
        return false;
    }
    let relative = normalized_points(node);
    if matches!(kind(raw), "line" | "arrow" | "draw") && !relative.is_empty() {
        let xs = node.x as f64;
        let ys = node.y as f64;
        let w = node.width as f64;
        let h = node.height as f64;
        let [a, b] = relative[0];
        let local: Vec<[f64; 2]> = relative
            .iter()
            .map(|[x, y]| [(x - a) * w, (y - b) * h])
            .collect();
        let [_, _, nw, nh] = span(&local);
        raw["x"] = json!(xs + a * w);
        raw["y"] = json!(ys + b * h);
        raw["width"] = json!(nw);
        raw["height"] = json!(nh);
        raw["points"] = json!(local);
    } else {
        for ((field, v), old) in ["x", "y", "width", "height"]
            .into_iter()
            .zip(geometry(node))
            .zip(before)
        {
            if old != v {
                raw[field] = json!(v);
            }
        }
    }
    true
}
