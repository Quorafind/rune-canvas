use super::*;
use assets::Images;
use canvas_schema::{Edge, End, Extensions, NodeKind, Side};
use std::collections::{HashMap, HashSet};

/// 纯内存导出。新增本地图片若未提供字节，会导出带文件名的文本占位并完整保留引用。
pub fn to_excalidraw(canvas: &Canvas) -> Result<String, String> {
    to_excalidraw_with_images(canvas, |_| Ok(None))
}

fn tag_value(v: &mut Value, mut data: Value) {
    let key = id(v).to_owned();
    if !v["customData"].is_object() {
        v["customData"] = json!({});
    }
    data["id"] = json!(key);
    data["version"] = json!(1);
    v["customData"][TAG] = data;
}

fn picture(raw: &mut Value, id: &str) {
    raw["type"] = json!("image");
    raw["fileId"] = json!(id);
    raw["status"] = json!("saved");
    raw["scale"] = json!([1, 1]);
    raw["crop"] = Value::Null;
}

fn embedded_node(n: &Node, spec: &Embed, fid: &str, native: bool) -> Value {
    if !native {
        let mut v = base(
            &n.id,
            "text",
            geometry(n).map(|v| v as f64),
            hex(n.color.as_ref()),
        );
        as_text(&mut v, &embeds::label(spec, n), None);
        return v;
    }
    let mut v = if element(n).is_some_and(|raw| kind(raw) == "image") {
        node_element(n, Some(fid))
    } else {
        let mut v = base(
            &n.id,
            "image",
            geometry(n).map(|v| v as f64),
            hex(n.color.as_ref()),
        );
        picture(&mut v, fid);
        v
    };
    if let Embed::Mermaid { source } = spec {
        if !v["customData"].is_object() {
            v["customData"] = json!({});
        }
        v["customData"]["mermaidText"] = json!(source);
    } else if let Some(data) = v.get_mut("customData").and_then(Value::as_object_mut) {
        data.shift_remove("mermaidText");
    }
    v
}

pub(crate) fn node_element(n: &Node, image: Option<&str>) -> Value {
    let bounds = geometry(n).map(|v| v as f64);
    let mut v = element(n)
        .cloned()
        .unwrap_or_else(|| base(&n.id, "text", bounds, hex(n.color.as_ref())));
    if element(n).is_some() {
        shapes::apply_bounds(n, &mut v);
        if color(&v) != n.color {
            v["strokeColor"] = json!(hex(n.color.as_ref()));
        }
        match &n.kind {
            NodeKind::Text { text: s } if kind(&v) == "text" && text(&v) != s => {
                v["text"] = json!(s);
                v["originalText"] = json!(s);
            }
            NodeKind::Link { url } if v["link"] != *url => {
                if kind(&v) == "text" && v["link"] == text(&v) {
                    v["text"] = json!(url);
                    v["originalText"] = json!(url);
                }
                v["link"] = json!(url);
            }
            NodeKind::Group { label, .. } if v["name"].as_str() != label.as_deref() => {
                v["name"] = json!(label)
            }
            NodeKind::File { .. } if image.is_some() => v["fileId"] = json!(image),
            NodeKind::File { file, subpath } => {
                markdown::update_base(&mut v, file, subpath.as_deref())
            }
            _ => {}
        }
    } else {
        match &n.kind {
            NodeKind::Group { label, .. } => {
                v["type"] = json!("frame");
                v["name"] = json!(label);
            }
            NodeKind::File { file, subpath } => {
                if let Some(fid) = image {
                    picture(&mut v, fid);
                } else {
                    as_text(
                        &mut v,
                        &format!("{file}{}", subpath.as_deref().unwrap_or_default()),
                        None,
                    );
                }
            }
            NodeKind::Link { url } => {
                as_text(&mut v, url, None);
                v["link"] = json!(url);
            }
            // Excalidraw 会在载入时删除空白文字，以可继续添加标签的卡片保留空节点。
            NodeKind::Text { text } if text.trim().is_empty() => v["type"] = json!("rectangle"),
            NodeKind::Text { text } => as_text(&mut v, text, None),
        }
    }
    if id(&v) != n.id {
        // 复制元素后必须重新建立反向依赖及层序，不继承原节点的绑定。
        v["index"] = Value::Null;
        v["boundElements"] = json!([]);
        v["id"] = json!(n.id);
    }
    v
}

fn fixed(side: Side) -> [f64; 2] {
    match side {
        Side::Top => [0.5, 0.],
        Side::Bottom => [0.5, 1.],
        Side::Left => [0., 0.5],
        Side::Right => [1., 0.5],
    }
}

fn anchor(node: &Node, side: Side) -> [f64; 2] {
    let [fx, fy] = fixed(side);
    [
        node.x as f64 + node.width as f64 * fx,
        node.y as f64 + node.height as f64 * fy,
    ]
}

fn towards(a: &Node, b: &Node) -> Side {
    let dx = (b.x as f64 - a.x as f64) + (b.width as f64 - a.width as f64) * 0.5;
    let dy = (b.y as f64 - a.y as f64) + (b.height as f64 - a.height as f64) * 0.5;
    if dx.abs() >= dy.abs() {
        if dx >= 0. { Side::Right } else { Side::Left }
    } else if dy > 0. {
        Side::Bottom
    } else {
        Side::Top
    }
}

fn arrowhead(end: End) -> Value {
    if end == End::Arrow {
        json!("arrow")
    } else {
        Value::Null
    }
}

fn moved(node: &Node) -> bool {
    element(node).is_none_or(|v| shapes::bbox(v) != geometry(node))
}

fn explicit_edge_style(e: &Edge) -> (Option<&'static str>, Option<&'static str>, Option<f64>) {
    let rs = e.extra.get("runeStyle");
    let shape = e
        .extra
        .get("lineType")
        .and_then(Value::as_str)
        .or_else(|| rs.and_then(|v| v.get("shape")).and_then(Value::as_str))
        .and_then(|s| match s {
            "straight" | "cs-line-straight" => Some("straight"),
            "elbow" | "cs-line-elbow" => Some("elbow"),
            "wavy" | "cs-line-wavy" => Some("wavy"),
            "curve" => Some("curve"),
            _ => None,
        });
    let dash = e
        .extra
        .get("lineStyle")
        .and_then(Value::as_str)
        .or_else(|| rs.and_then(|v| v.get("dash")).and_then(Value::as_str))
        .and_then(|s| match s {
            "dashed" | "cs-line-dashed" | "dashed-round" | "cs-line-dashed-round"
            | "dotted-line" | "cs-line-dotted-line" => Some("dashed"),
            "dotted" | "cs-line-dotted" => Some("dotted"),
            "solid" => Some("solid"),
            _ => None,
        });
    let width = e
        .extra
        .get("lineThickness")
        .and_then(Value::as_str)
        .and_then(|s| match s {
            "thick" | "cs-line-thick" => Some(3.0),
            "thicker" | "cs-line-thicker" => Some(4.5),
            _ => None,
        });
    (shape, dash, width)
}

fn wavy_arrow_points(dx: f64, dy: f64) -> Vec<[f64; 2]> {
    let total = dx.hypot(dy);
    if total < 12.0 {
        return vec![[0., 0.], [dx, dy]];
    }
    let steps = ((total / 10.0).ceil() as usize).clamp(8, 64);
    let tx = dx / total;
    let ty = dy / total;
    let wavelength = 24.0;
    let amp = 5.0;
    let lead = (total * 0.2).min(16.0);
    let mut pts = Vec::with_capacity(steps + 1);
    for i in 0..=steps {
        let s = total * i as f64 / steps as f64;
        let edge_dist = s.min(total - s);
        let env = if edge_dist < lead {
            (std::f64::consts::FRAC_PI_2 * edge_dist / lead).sin()
        } else {
            1.0
        };
        let off = amp * env * (std::f64::consts::TAU * s / wavelength).sin();
        pts.push([tx * s - ty * off, ty * s + tx * off]);
    }
    pts[0] = [0., 0.];
    pts[steps] = [dx, dy];
    pts
}

fn elbow_arrow_points(a: Side, b: Side, dx: f64, dy: f64) -> Vec<[f64; 2]> {
    let horiz_a = matches!(a, Side::Left | Side::Right);
    let horiz_b = matches!(b, Side::Left | Side::Right);
    if horiz_a && horiz_b {
        let mx = dx * 0.5;
        vec![[0., 0.], [mx, 0.], [mx, dy], [dx, dy]]
    } else if !horiz_a && !horiz_b {
        let my = dy * 0.5;
        vec![[0., 0.], [0., my], [dx, my], [dx, dy]]
    } else if horiz_a {
        vec![[0., 0.], [dx, 0.], [dx, dy]]
    } else {
        vec![[0., 0.], [0., dy], [dx, dy]]
    }
}

fn arrow_element(e: &Edge, key: &str, from: &Node, to: &Node, origin: Option<&Value>) -> Value {
    let a = e.from_side.unwrap_or_else(|| towards(from, to));
    let b = e.to_side.unwrap_or_else(|| {
        if from.id == to.id {
            Side::Top
        } else {
            towards(to, from)
        }
    });
    let [mut x, mut y] = anchor(from, a);
    let [mut tx, mut ty] = anchor(to, b);
    let raw = e
        .extra
        .get(ELEMENT)
        .filter(|v| matches!(kind(v), "arrow" | "line"));
    let mut v = raw
        .cloned()
        .unwrap_or_else(|| base(key, "arrow", [x, y, 0., 0.], hex(e.color.as_ref())));
    let (start, end) = import::sides(&v);
    // Canvas 的自动方位导出后会成为 fixedPoint，未曾显式设置方位并不等于用户要求重接。
    let same_side = |field: &str, side: Option<Side>, prior: Option<Side>| {
        if let Some(record) = origin.and_then(|o| o[compat::KEY].get(key)) {
            let was = record["initial"]
                .get(field)
                .unwrap_or(&record["tag"]["edge"][field]);
            return *was == json!(side);
        }
        side == prior
    };
    let change_from = raw.is_none()
        || !same_side("fromSide", e.from_side, start)
        || v["startBinding"]["elementId"] != e.from_node;
    let change_to = raw.is_none()
        || !same_side("toSide", e.to_side, end)
        || v["endBinding"]["elementId"] != e.to_node;
    if change_from {
        v["startBinding"] = json!({"elementId":from.id,"mode":"orbit","fixedPoint":fixed(a)});
    }
    if change_to {
        v["endBinding"] = json!({"elementId":to.id,"mode":"orbit","fixedPoint":fixed(b)});
    }
    let relocate_from = change_from || moved(from);
    let relocate_to = change_to || moved(to);
    if relocate_from || relocate_to {
        let mut points = shapes::points(&v);
        if points.len() < 2 {
            points = vec![[0., 0.], [tx - x, ty - y]];
        } else {
            // 与 scene::native_route 共享同一几何规则。起止点几乎重合的轴上按相对位置分配位移。
            let [x0, y0] = points[0];
            let [x1, y1] = points[points.len() - 1];
            // 单端移动不应把另一端从原版手调的位置吸附到取整后矩形的边缘中点。
            if !relocate_from {
                x = num(&v["x"], x) + x0;
                y = num(&v["y"], y) + y0;
            }
            if !relocate_to {
                tx = num(&v["x"], tx) + x1;
                ty = num(&v["y"], ty) + y1;
            }
            let reach = points.iter().fold([0f64, 0f64], |[a, b], p| {
                [a.max((p[0] - x0).abs()), b.max((p[1] - y0).abs())]
            });
            let last = (points.len() - 1) as f64;
            for (i, p) in points.iter_mut().enumerate() {
                let t = i as f64 / last;
                let project = |delta: f64, old: f64, new: f64, reach: f64| {
                    if old.abs() < (reach * 0.1).max(1e-6) {
                        delta + t * (new - old)
                    } else {
                        delta / old * new
                    }
                };
                p[0] = project(p[0] - x0, x1 - x0, tx - x, reach[0]);
                p[1] = project(p[1] - y0, y1 - y0, ty - y, reach[1]);
            }
        }
        let [_, _, w, h] = shapes::span(&points);
        v["x"] = json!(x);
        v["y"] = json!(y);
        v["width"] = json!(w);
        v["height"] = json!(h);
        v["points"] = json!(points);
    }
    if raw.is_none() {
        v["elbowed"] = json!(false);
    }
    // 将 Canvas Style Menu (`lineType`/`lineStyle`/`lineThickness`) 与旧版 `runeStyle` 投影为原生 Excalidraw 属性。
    let (style_shape, style_dash, style_width) = explicit_edge_style(e);
    if let Some(shape) = style_shape {
        match shape {
            "elbow" => {
                v["elbowed"] = json!(true);
                v["roundness"] = Value::Null;
                if raw.is_none() || shapes::points(&v).len() <= 2 {
                    let pts = elbow_arrow_points(a, b, tx - x, ty - y);
                    let [_, _, w, h] = shapes::span(&pts);
                    v["x"] = json!(x);
                    v["y"] = json!(y);
                    v["width"] = json!(w);
                    v["height"] = json!(h);
                    v["points"] = json!(pts);
                }
            }
            "straight" => {
                v["elbowed"] = json!(false);
                v["roundness"] = Value::Null;
                if raw.is_none() {
                    let pts = vec![[0., 0.], [tx - x, ty - y]];
                    let [_, _, w, h] = shapes::span(&pts);
                    v["x"] = json!(x);
                    v["y"] = json!(y);
                    v["width"] = json!(w);
                    v["height"] = json!(h);
                    v["points"] = json!(pts);
                }
            }
            "wavy" => {
                v["elbowed"] = json!(false);
                v["roundness"] = json!({"type": 2});
                if raw.is_none() || shapes::points(&v).len() <= 2 {
                    let pts = wavy_arrow_points(tx - x, ty - y);
                    let [_, _, w, h] = shapes::span(&pts);
                    v["x"] = json!(x);
                    v["y"] = json!(y);
                    v["width"] = json!(w);
                    v["height"] = json!(h);
                    v["points"] = json!(pts);
                }
            }
            _ => {}
        }
    }
    if let Some(dash) = style_dash {
        v["strokeStyle"] = json!(dash);
    }
    if let Some(sw) = style_width {
        v["strokeWidth"] = json!(sw);
    }
    let (prev_from, prev_to) = import::ends(&v);
    if raw.is_none() || prev_from != e.from_end() {
        v["startArrowhead"] = arrowhead(e.from_end());
    }
    if raw.is_none() || prev_to != e.to_end() {
        v["endArrowhead"] = arrowhead(e.to_end());
    }
    if e.color != color(&v) {
        v["strokeColor"] = json!(hex(e.color.as_ref()));
    }
    if id(&v) != key {
        v["index"] = Value::Null;
        v["boundElements"] = json!([]);
        v["id"] = json!(key);
    }
    v
}

fn attach(container: &mut Value, id: &str, ty: &str) {
    if !container["boundElements"].is_array() {
        container["boundElements"] = json!([]);
    }
    if let Some(items) = container["boundElements"].as_array_mut()
        && !items.iter().any(|entry| entry["id"] == id)
    {
        items.push(json!({"id":id,"type":ty}));
    }
}

fn center(v: &Value) -> [f64; 2] {
    let x = num(&v["x"], 0.);
    let y = num(&v["y"], 0.);
    if matches!(kind(v), "line" | "arrow") {
        let points = shapes::points(v);
        if !points.is_empty() {
            let a = points[(points.len() - 1) / 2];
            let b = points[points.len() / 2];
            return [x + (a[0] + b[0]) * 0.5, y + (a[1] + b[1]) * 0.5];
        }
    }
    [
        x + num(&v["width"], 0.) * 0.5,
        y + num(&v["height"], 0.) * 0.5,
    ]
}

#[derive(Default)]
struct Scene {
    ids: HashSet<String>,
    items: Vec<Value>,
    index: HashMap<String, usize>,
}

impl Scene {
    fn unique(&mut self, candidate: &str) -> String {
        if self.ids.insert(candidate.to_string()) {
            return candidate.to_string();
        }
        let mut serial = self.ids.len();
        loop {
            let key = format!("rune-{serial}");
            if self.ids.insert(key.clone()) {
                return key;
            }
            serial += 1;
        }
    }
    fn push(&mut self, v: Value) {
        self.index.insert(id(&v).to_owned(), self.items.len());
        self.items.push(v);
    }

    fn emit(&mut self, mut v: Value, caption: Option<&str>, original: &Extensions) {
        if let Some(s) = caption {
            let old = original.get(LABEL).filter(|v| kind(v) == "text");
            let copied = original.get(ELEMENT).is_some_and(|raw| id(raw) != id(&v));
            let key = self.unique(
                &old.filter(|_| !copied)
                    .map_or_else(|| format!("{}-label", id(&v)), |l| id(l).to_owned()),
            );
            let mut label = if let Some(prev) = old {
                let mut l = prev.clone();
                if text(prev) != s {
                    l["text"] = json!(s);
                    l["originalText"] = json!(s);
                }
                if let Some(src) = original.get(ELEMENT) {
                    for ((axis, next), before) in
                        ["x", "y"].into_iter().zip(center(&v)).zip(center(src))
                    {
                        if next != before {
                            l[axis] = json!(num(&l[axis], 0.) + next - before);
                        }
                    }
                }
                l
            } else {
                let [x, y] = center(&v);
                let line_count = s.lines().count().max(1);
                let max_chars = s
                    .lines()
                    .map(|line| line.chars().count())
                    .max()
                    .unwrap_or(1)
                    .max(1);
                let container_w = num(&v["width"], 240.).max(40.);
                let width = (max_chars as f64 * 14.).min((container_w - 16.).max(48.).min(360.));
                let height = (line_count as f64 * 23.).max(24.);
                let mut l = base(
                    &key,
                    "text",
                    [x - width * 0.5, y - height * 0.5, width, height],
                    DEFAULT,
                );
                as_text(&mut l, s, Some(id(&v)));
                l
            };
            if old.is_none() || old.is_some_and(|t| id(t) != key) || copied {
                label["containerId"] = json!(id(&v));
                label["id"] = json!(key);
                label["frameId"] = v["frameId"].clone();
                label["index"] = Value::Null;
                attach(&mut v, &key, "text");
            }
            self.push(v);
            self.push(label);
        } else {
            if let Some(previous) = original.get(LABEL)
                && let Some(bound) = v["boundElements"].as_array_mut()
            {
                bound.retain(|entry| id(entry) != id(previous));
            }
            self.push(v);
        }
    }

    fn repair(&mut self, prior: &HashMap<&str, usize>) {
        // 仅移除本次编辑失效的反向引用，未知插件生成的关系保持原值。
        let endpoints: HashMap<_, _> = self
            .items
            .iter()
            .filter(|v| matches!(kind(v), "arrow" | "line"))
            .map(|v| {
                (
                    id(v).to_owned(),
                    ["startBinding", "endBinding"]
                        .map(|key| v[key]["elementId"].as_str().map(str::to_owned)),
                )
            })
            .collect();
        for v in &mut self.items {
            if v["isDeleted"] == true {
                continue;
            }
            let owner = id(v).to_owned();
            if let Some(bound) = v.get_mut("boundElements").and_then(Value::as_array_mut) {
                bound.retain(|link| {
                    if kind(link) != "arrow" {
                        return true;
                    }
                    endpoints.get(id(link)).map_or_else(
                        || !prior.contains_key(id(link)),
                        |ends| ends.iter().flatten().any(|sid| sid == &owner),
                    )
                });
            }
            if v["frameId"]
                .as_str()
                .is_some_and(|frame| prior.contains_key(frame) && !self.index.contains_key(frame))
            {
                v["frameId"] = Value::Null;
            }
        }
    }

    // Excalidraw 希望子项连续排列在 frame 之前，Canvas 的组通常在孩子之后会遮挡命中。
    fn frames_last(&mut self) {
        let slot = &self.index;
        self.items.sort_by_key(|v| {
            let frame = v["frameId"].as_str().and_then(|key| slot.get(key)).copied();
            (frame.unwrap_or(slot[id(v)]), frame.is_none())
        });
    }
}

fn frame<'a>(node: &Node, groups: &[&'a Node]) -> Option<&'a str> {
    groups
        .iter()
        .filter(|g| {
            node.id != g.id
                && node.x >= g.x
                && node.y >= g.y
                && node.x.saturating_add(node.width) <= g.x.saturating_add(g.width)
                && node.y.saturating_add(node.height) <= g.y.saturating_add(g.height)
        })
        .min_by_key(|g| i128::from(g.width) * i128::from(g.height))
        .map(|g| g.id.as_str())
}

/// `load` 接收文档中的相对名称。只应从经当前文档目录检查的文件映射加载对应字节。
pub fn to_excalidraw_with_images(
    canvas: &Canvas,
    load: impl FnMut(&str) -> Result<Option<Vec<u8>>, String>,
) -> Result<String, String> {
    serde_json::to_string_pretty(&scene_json(canvas, load, false)?).map_err(|e| e.to_string())
}

pub(crate) fn scene_json(
    canvas: &Canvas,
    load: impl FnMut(&str) -> Result<Option<Vec<u8>>, String>,
    md: bool,
) -> Result<Value, String> {
    canvas.validate().map_err(|e| e.to_string())?;
    let origin = foreign(canvas);
    let mut header = origin.map(|m| m["header"].clone()).unwrap_or_else(|| {
        json!({
            "type":"excalidraw","version":2,"source":"https://excalidraw.com",
            "appState":{"gridSize":20,"viewBackgroundColor":"#ffffff"},"files":{}
        })
    });
    let had_files = header["files"].is_object();
    let mut files = header
        .get_mut("files")
        .and_then(Value::as_object_mut)
        .map(std::mem::take)
        .unwrap_or_default();
    let mut images = Images::new(canvas, load, md);
    let mut scene = Scene::default();
    let groups: Vec<_> = canvas
        .nodes()
        .iter()
        .filter(|n| matches!(n.kind, NodeKind::Group { .. }))
        .collect();
    let nodes: HashMap<_, _> = canvas.nodes().iter().map(|n| (n.id.as_str(), n)).collect();
    scene.ids.extend(nodes.keys().map(|id| id.to_string()));
    // 大型内嵌图片和笔迹不复制进每个元素的兼容字段。
    let extra: Extensions = canvas
        .extra
        .iter()
        .filter(|&(key, _)| {
            key != ink::KEY
                && (origin.is_none() || key != FOREIGN)
                && !(md && (key == markdown::KEY || key == "runeBrowser"))
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let mut mapped = origin.is_none() || !extra.is_empty();
    let mut doc = json!({"version":1,"hadNodes":canvas.nodes.is_some(),"hadEdges":canvas.edges.is_some(),"hadInk":canvas.extra.contains_key(ink::KEY)});
    doc["extra"] = Value::Object(extra);

    for n in canvas.nodes() {
        let spec = embed(n).filter(|_| md || n.extra.contains_key(EMBED_KEY));
        if spec.is_none()
            && n.extra
                .get(EMBED_KEY)
                .is_some_and(|raw| matches!(kind(raw), "latex" | "mermaid" | "pdf"))
        {
            return Err(format!("节点 {} 的嵌入源码或 PDF 页参数无效", n.id));
        }
        let image = if let Some(value) = &spec {
            Some(images.special_id(n, value, &files))
        } else if let Some(file) = assets::reference(n) {
            images.add(file, &mut files)?
        } else {
            None
        };
        let mut v = if let (Some(spec), Some(fid)) = (&spec, &image) {
            let same = element(n).and_then(embeds::from_raw).as_ref() == Some(spec);
            let original = same
                && (!canvas.extra.contains_key(markdown::KEY)
                    || files
                        .get(fid)
                        .is_some_and(|item| item["dataURL"].is_string()));
            embedded_node(n, spec, fid, md || original)
        } else {
            node_element(n, image.as_deref())
        };
        if matches!(n.kind, NodeKind::Group { .. })
            && let Some(pid) = image.as_deref()
        {
            let key = scene.unique(&format!("{}-background", n.id));
            let mut bg = base(&key, "image", geometry(n).map(|v| v as f64), DEFAULT);
            picture(&mut bg, pid);
            bg["frameId"] = json!(n.id);
            bg["locked"] = json!(true);
            tag_value(&mut bg, json!({"background":assets::reference(n)}));
            scene.push(bg);
        }
        let retained = compat::apply(&mut v, element(n), "node", n, origin)?;
        if !retained
            && (element(n).is_none()
                || origin.is_none()
                || n.extra.keys().any(|k| {
                    k != ELEMENT
                        && k != LABEL
                        && !(k == EMBED_KEY && spec.is_some() && kind(&v) == "image")
                }))
        {
            if !matches!(n.kind, NodeKind::Group { .. }) {
                v["frameId"] = json!(frame(n, &groups));
            }
            tag_value(&mut v, json!({"node":n}));
            mapped = true;
        }
        let caption = match &n.kind {
            NodeKind::Text { text }
                if matches!(
                    kind(&v),
                    "rectangle" | "stickynote" | "diamond" | "ellipse" | "arrow" | "line"
                ) && !text.is_empty() =>
            {
                Some(text.as_str())
            }
            _ => None,
        };
        scene.emit(v, caption, &n.extra);
    }
    for e in canvas.edges() {
        let key = scene.unique(&e.id);
        let mut arrow = arrow_element(
            e,
            &key,
            nodes[e.from_node.as_str()],
            nodes[e.to_node.as_str()],
            origin,
        );
        let retained = compat::apply(&mut arrow, e.extra.get(ELEMENT), "edge", e, origin)?;
        if !retained
            && (!e.extra.contains_key(ELEMENT)
                || origin.is_none()
                || e.extra.keys().any(|k| k != ELEMENT && k != LABEL))
        {
            let (a, b) = import::sides(&arrow);
            tag_value(&mut arrow, json!({"edge":e,"sides":[a,b]}));
            mapped = true;
        }
        for (node, part) in [(&e.from_node, "startBinding"), (&e.to_node, "endBinding")] {
            if e.extra
                .get(ELEMENT)
                .is_none_or(|old| old[part]["elementId"] != *node)
            {
                let index = scene.index[node];
                attach(&mut scene.items[index], &key, "arrow");
            }
        }
        scene.emit(arrow, e.label.as_deref(), &e.extra);
    }
    for stroke in ink::read(canvas).map_err(|e| e.to_string())? {
        let key = scene.unique(&stroke.id);
        let old = origin
            .and_then(|v| v["strokes"].get(&stroke.id))
            .filter(|v| kind(v) == "freedraw");
        let v = drawing::encode(&stroke, &key, old)?;
        mapped |= tag(&v).is_some() && old != Some(&v);
        scene.push(v);
    }
    if let Some(meta) = origin {
        let order: HashMap<_, _> = meta["order"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .enumerate()
            .map(|(i, id)| (id, i))
            .collect();
        scene.repair(&order);
        if let Some(skipped) = meta["excluded"].as_array() {
            scene.items.extend(
                skipped
                    .iter()
                    .filter(|v| !scene.index.contains_key(id(v)))
                    .cloned(),
            );
        }
        scene
            .items
            .sort_by_key(|v| order.get(id(v)).copied().unwrap_or(usize::MAX));
    } else if !groups.is_empty() {
        scene.frames_last();
    }
    if mapped {
        doc["nodeOrder"] = Value::Array(canvas.nodes().iter().map(|node| json!(node.id)).collect());
        // 原生编辑器仅挑选规定的顶层字段另存，故同时在第一个可用元素的 customData 保留文档扩展。
        if let Some(first) = scene.items.iter_mut().find(|v| tag(v).is_some()) {
            first["customData"][TAG]["doc"] = doc.clone();
        }
        header[TAG] = doc;
    }
    if had_files || !files.is_empty() {
        header["files"] = Value::Object(files);
    }
    header["elements"] = Value::Array(scene.items);
    if md && let Some(bundle) = canvas.extra.get("runeBrowser") {
        header["runeBrowser"] = bundle.clone();
    }
    Ok(header)
}
