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
/// 同时支持 Excalidraw 扩展形状：圆角矩形、直角/曲线箭头、独立文本以及多边形/流程图预设。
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
    let w = node.width as f64;
    let h = node.height as f64;

    if let Some((unit_pts, smooth)) = preset_polygon(kind) {
        let mut pts: Vec<[f64; 2]> = unit_pts
            .iter()
            .map(|&[ux, uy]| [ux * w, uy * h])
            .collect();
        if let Some(&first) = pts.first() {
            let origin_x = node.x as f64 + first[0];
            let origin_y = node.y as f64 + first[1];
            for pt in &mut pts {
                pt[0] -= first[0];
                pt[1] -= first[1];
            }
            pts.push([0.0, 0.0]);
            let mut raw = base(&id, "line", [origin_x, origin_y, w, h], hex(node.color.as_ref()));
            raw["points"] = json!(pts);
            raw["startBinding"] = Value::Null;
            raw["endBinding"] = Value::Null;
            raw["startArrowhead"] = Value::Null;
            raw["endArrowhead"] = Value::Null;
            raw["polygon"] = json!(true);
            if smooth {
                raw["roundness"] = json!({"type": 2});
            }
            raw["customData"] = json!({"runeShape": kind});
            node.extra.insert(ELEMENT.into(), raw);
            return node;
        }
    }

    let shape = match kind {
        "line" | "arrow" | "ellipse" | "diamond" | "stickynote" | "rectangle" | "text" => kind,
        "rounded-rectangle" => "rectangle",
        "elbow-arrow" | "curve-arrow" => "arrow",
        "polygon" => "line",
        _ => "rectangle",
    };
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
            if kind == "elbow-arrow" && width != 0 && height != 0 {
                let mid_x = (width as f64) / 2.0;
                raw["points"] = json!([[0, 0], [mid_x, 0], [mid_x, height], [width, height]]);
            } else if kind == "curve-arrow" && (width != 0 || height != 0) {
                let mx = (width as f64) * 0.5;
                let my = (height as f64) * 0.5;
                let dist = ((width as f64).hypot(height as f64)).max(1.0);
                let bend = (dist * 0.16).min(64.0);
                let nx = -(height as f64) / dist;
                let ny = (width as f64) / dist;
                raw["points"] = json!([[0, 0], [mx + nx * bend, my + ny * bend], [width, height]]);
                raw["roundness"] = json!({"type": 2});
            } else {
                raw["points"] = json!([[0, 0], [width, height]]);
            }
            raw["startBinding"] = Value::Null;
            raw["endBinding"] = Value::Null;
            raw["startArrowhead"] = Value::Null;
            raw["endArrowhead"] = if shape == "arrow" {
                json!("arrow")
            } else {
                Value::Null
            };
            if shape == "arrow" {
                raw["elbowed"] = json!(kind == "elbow-arrow");
            } else {
                raw["polygon"] = json!(kind == "polygon");
            }
        }
        "rectangle" => {
            if kind == "rounded-rectangle" {
                raw["roundness"] = json!({"type": 3});
            }
        }
        "ellipse" => raw["arc"] = Value::Null,
        "stickynote" => {
            raw["baseHeight"] = json!(node.height);
            raw["backgroundColor"] = json!("#fff3bf");
        }
        "text" => {
            as_text(&mut raw, "", None);
            raw["fontSize"] = json!(20);
            raw["autoResize"] = json!(true);
        }
        _ => {}
    }
    node.extra.insert(ELEMENT.into(), raw);
    node
}

fn preset_polygon(kind: &str) -> Option<(&'static [[f64; 2]], bool)> {
    const TRIANGLE: &[[f64; 2]] = &[[0.5, 0.0], [1.0, 1.0], [0.0, 1.0]];
    const PARALLELOGRAM: &[[f64; 2]] = &[[0.2, 0.0], [1.0, 0.0], [0.8, 1.0], [0.0, 1.0]];
    const HEXAGON: &[[f64; 2]] = &[
        [0.25, 0.0],
        [0.75, 0.0],
        [1.0, 0.5],
        [0.75, 1.0],
        [0.25, 1.0],
        [0.0, 0.5],
    ];
    const STAR: &[[f64; 2]] = &[
        [0.50, 0.00],
        [0.62, 0.36],
        [1.00, 0.36],
        [0.69, 0.59],
        [0.81, 0.96],
        [0.50, 0.73],
        [0.19, 0.96],
        [0.31, 0.59],
        [0.00, 0.36],
        [0.38, 0.36],
    ];
    const BLOCK_ARROW: &[[f64; 2]] = &[
        [0.0, 0.28],
        [0.62, 0.28],
        [0.62, 0.0],
        [1.0, 0.5],
        [0.62, 1.0],
        [0.62, 0.72],
        [0.0, 0.72],
    ];
    const CLOUD: &[[f64; 2]] = &[
        [0.24, 0.78],
        [0.06, 0.72],
        [0.04, 0.48],
        [0.18, 0.32],
        [0.26, 0.12],
        [0.50, 0.06],
        [0.72, 0.16],
        [0.86, 0.30],
        [0.98, 0.50],
        [0.90, 0.74],
        [0.68, 0.84],
        [0.44, 0.86],
    ];
    match kind {
        "triangle" => Some((TRIANGLE, false)),
        "parallelogram" => Some((PARALLELOGRAM, false)),
        "hexagon" => Some((HEXAGON, false)),
        "star" => Some((STAR, false)),
        "block-arrow" => Some((BLOCK_ARROW, false)),
        "cloud" => Some((CLOUD, true)),
        _ => None,
    }
}

type LocalPoints = ([f64; 4], [f64; 2], Vec<[f64; 2]>);

fn build_local_points(world: &[[f64; 2]], close_loop: bool) -> Result<LocalPoints, String> {
    if world.len() < 2 {
        return Err("折线至少需要两个点".into());
    }
    if world
        .iter()
        .any(|p| !p[0].is_finite() || !p[1].is_finite() || p[0].abs() > 9_007_199_254_740_991. || p[1].abs() > 9_007_199_254_740_991.)
    {
        return Err("折线坐标超出有效数值范围".into());
    }
    let origin = world[0];
    let mut local: Vec<[f64; 2]> = world
        .iter()
        .map(|&[px, py]| [px - origin[0], py - origin[1]])
        .collect();
    if close_loop
        && local.len() >= 3
        && let Some(&last) = local.last()
        && last[0].hypot(last[1]) > 1e-6
    {
        local.push([0.0, 0.0]);
    }
    let [min_x, min_y, w, h] = span(&local);
    Ok(([origin[0] + min_x, origin[1] + min_y, w, h], origin, local))
}

/// 通过世界坐标顶点集合创建多点折线、多点箭头、直角折线或闭合多边形。
pub fn make_polyline(
    id: impl Into<String>,
    kind: &str,
    world_points: &[[f64; 2]],
    closed: bool,
    elbowed: bool,
    curved: bool,
    color: &str,
) -> Result<Node, String> {
    let id = id.into();
    let is_arrow = matches!(kind, "arrow" | "elbow-arrow" | "curve-arrow");
    let shape = if is_arrow { "arrow" } else { "line" };
    let polygon = !is_arrow && (closed || kind == "polygon");
    let use_elbow = is_arrow && (elbowed || kind == "elbow-arrow");
    let use_curve = !use_elbow && (curved || kind == "curve-arrow");
    let ([bx, by, bw, bh], origin, local) = build_local_points(world_points, polygon)?;
    let mut node = Node::new(
        id.clone(),
        bx.round() as i64,
        by.round() as i64,
        bw.round().max(1.) as i64,
        bh.round().max(1.) as i64,
        NodeKind::Text {
            text: String::new(),
        },
    );
    node.color = color.parse().ok();
    let mut raw = base(&id, shape, [origin[0], origin[1], bw, bh], hex(node.color.as_ref()));
    raw["points"] = json!(local);
    raw["startBinding"] = Value::Null;
    raw["endBinding"] = Value::Null;
    raw["startArrowhead"] = Value::Null;
    raw["endArrowhead"] = if is_arrow { json!("arrow") } else { Value::Null };
    if is_arrow {
        raw["elbowed"] = json!(use_elbow);
    } else {
        raw["polygon"] = json!(polygon);
    }
    if use_curve {
        raw["roundness"] = json!({"type": 2});
    }
    node.extra.insert(ELEMENT.into(), raw);
    Ok(node)
}

/// 按编辑后的世界坐标顶点精确更新线型/多边形节点，保留所有原样式与元数据。
pub fn update_shape_points(
    node: &mut Node,
    world_points: &[[f64; 2]],
    closed: Option<bool>,
) -> Result<(), String> {
    let Some(raw) = node.extra.get_mut(ELEMENT) else {
        return Err("节点不包含可编辑的矢量图形数据".into());
    };
    let shape = raw["type"].as_str().unwrap_or_default().to_owned();
    if !matches!(shape.as_str(), "line" | "arrow") {
        return Err("仅折线、箭头或多边形支持顶点编辑".into());
    }
    let polygon = if shape == "line" {
        closed.unwrap_or_else(|| raw["polygon"] == true)
    } else {
        false
    };
    let ([bx, by, bw, bh], origin, local) = build_local_points(world_points, polygon)?;
    node.x = bx.round() as i64;
    node.y = by.round() as i64;
    node.width = bw.round().max(1.) as i64;
    node.height = bh.round().max(1.) as i64;
    raw["x"] = json!(origin[0]);
    raw["y"] = json!(origin[1]);
    raw["width"] = json!(bw);
    raw["height"] = json!(bh);
    raw["points"] = json!(local);
    if shape == "line" {
        raw["polygon"] = json!(polygon);
    }
    let next_ver = raw["version"].as_u64().unwrap_or(1).saturating_add(1);
    raw["version"] = json!(next_ver);
    Ok(())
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
