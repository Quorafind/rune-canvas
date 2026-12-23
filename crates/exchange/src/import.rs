use super::*;
use canvas_schema::{Edge, End, Extensions, NodeKind, Side};
use std::collections::{HashMap, HashSet};

fn active(v: &Value) -> bool {
    v["isDeleted"] != true && kind(v) != "selection"
}

fn binding_ids(v: &Value) -> Option<(&str, &str)> {
    Some((
        v["startBinding"]["elementId"].as_str()?,
        v["endBinding"]["elementId"].as_str()?,
    ))
}

fn side(binding: &Value) -> Option<Side> {
    let p = &binding["fixedPoint"];
    let x = p[0].as_f64()?;
    let y = p[1].as_f64()?;
    [
        (x.abs(), Side::Left),
        ((x - 1.).abs(), Side::Right),
        (y.abs(), Side::Top),
        ((y - 1.).abs(), Side::Bottom),
    ]
    .into_iter()
    .min_by(|a, b| a.0.total_cmp(&b.0))
    .map(|(_, s)| s)
}

pub(crate) fn ends(v: &Value) -> (End, End) {
    let from = if v["startArrowhead"].is_string() {
        End::Arrow
    } else {
        End::None
    };
    let to = if v["endArrowhead"].is_string()
        || (v.get("endArrowhead").is_none() && kind(v) == "arrow")
    {
        End::Arrow
    } else {
        End::None
    };
    (from, to)
}

pub(crate) fn sides(v: &Value) -> (Option<Side>, Option<Side>) {
    (side(&v["startBinding"]), side(&v["endBinding"]))
}

fn saved(raw: &Value, key: &str) -> Option<Value> {
    let t = tag(raw)?;
    if t.get("id").is_some() && t["id"] != id(raw) {
        return None;
    }
    t.get(key).cloned()
}

fn raw_style(raw: &Value, expected: &Value) -> Option<Value> {
    // 外部编辑器对样式或形状的修改优先于随元素携带的兼容快照。
    const STYLE: &[&str] = &[
        "type",
        "angle",
        "fillStyle",
        "strokeStyle",
        "strokeWidth",
        "opacity",
        "backgroundColor",
        "fontFamily",
        "fontSize",
        "lineHeight",
        "textAlign",
        "verticalAlign",
        "roughness",
        "roundness",
        "scale",
        "crop",
        "locked",
        "arc",
        "groupIds",
        "points",
        "polygon",
        "elbowed",
        "fixedSegments",
        "elbowVertical",
        "startArrowhead",
        "endArrowhead",
    ];
    let changed = STYLE.iter().any(|key| raw[*key] != expected[*key]);
    let custom = raw["customData"].as_object().is_some_and(|attrs| {
        attrs
            .iter()
            .any(|(key, val)| key != TAG && val != &expected["customData"][key])
    });
    if !changed && !custom {
        return None;
    }
    let mut clean = raw.clone();
    if let Some(data) = clean["customData"].as_object_mut() {
        data.shift_remove(TAG);
        if data.is_empty()
            && let Some(attrs) = clean.as_object_mut()
        {
            attrs.shift_remove("customData");
        }
    }
    Some(clean)
}

fn text_update(s: &str, raw: &Value) -> String {
    let current = text(raw);
    if current == s
        && let Some(changed) = raw["text"].as_str()
        && changed != s
        && !s.is_empty()
        && !changed
            .chars()
            .filter(|c| !c.is_whitespace())
            .eq(s.chars().filter(|c| !c.is_whitespace()))
    {
        return changed.into();
    }
    current.into()
}

fn edge(v: &Value, from: &str, to: &str, label: Option<&Value>) -> Result<Edge, String> {
    let (from_side, to_side) = sides(v);
    let (from_end, to_end) = ends(v);
    if let Some(value) = saved(v, "edge") {
        let mut e = serde_json::from_value::<Edge>(value).map_err(|e| e.to_string())?;
        e.from_node = from.to_owned();
        e.to_node = to.to_owned();
        if tag(v).is_none_or(|t| t["sides"] != json!([from_side, to_side])) {
            e.from_side = from_side;
            e.to_side = to_side;
        }
        if from_end != e.from_end() {
            e.from_end = Some(from_end);
        }
        if to_end != e.to_end() {
            e.to_end = Some(to_end);
        }
        if v["strokeColor"] != hex(e.color.as_ref()) {
            e.color = color(v);
        }
        if v["elbowed"] == true && e.extra.get("lineType").is_none() {
            e.extra.insert("lineType".into(), json!("cs-line-elbow"));
        }
        if let Some(style) = v["strokeStyle"].as_str() {
            let expected_dash = match e.extra.get("lineStyle").and_then(Value::as_str) {
                Some("cs-line-dashed" | "cs-line-dashed-round" | "cs-line-dotted-line") => "dashed",
                Some("cs-line-dotted") => "dotted",
                _ => "solid",
            };
            if style != expected_dash {
                match style {
                    "dashed" => {
                        e.extra.insert("lineStyle".into(), json!("cs-line-dashed"));
                    }
                    "dotted" => {
                        e.extra.insert("lineStyle".into(), json!("cs-line-dotted"));
                    }
                    _ => {
                        e.extra.remove("lineStyle");
                    }
                }
            }
        }
        if let Some(sw) = v["strokeWidth"].as_f64() {
            let expected_w = match e.extra.get("lineThickness").and_then(Value::as_str) {
                Some("cs-line-thick") => 3.0,
                Some("cs-line-thicker") => 4.5,
                _ => 2.0,
            };
            if (sw - expected_w).abs() > 0.5 {
                if sw >= 4.0 {
                    e.extra.insert("lineThickness".into(), json!("cs-line-thicker"));
                } else if sw >= 2.8 {
                    e.extra.insert("lineThickness".into(), json!("cs-line-thick"));
                } else {
                    e.extra.remove("lineThickness");
                }
            }
        }
        let has_csm_edge = e.extra.contains_key("lineType")
            || e.extra.contains_key("lineStyle")
            || e.extra.contains_key("lineThickness")
            || e.extra.contains_key("runeStyle");
        if !has_csm_edge
            && (v["points"].as_array().is_some_and(|pts| pts.len() > 2)
                || v["elbowed"] == true
                || v["strokeStyle"]
                    .as_str()
                    .is_some_and(|style| style != "solid")
                || ["startArrowhead", "endArrowhead"]
                    .iter()
                    .any(|k| v[*k].as_str().is_some_and(|a| a != "arrow")))
        {
            let mut raw = v.clone();
            if let Some(data) = raw["customData"].as_object_mut() {
                data.shift_remove(TAG);
            }
            e.extra.insert(ELEMENT.into(), raw);
            if let Some(l) = label {
                e.extra.insert(LABEL.into(), l.clone());
            }
        }
        e.label = label.map(|l| text_update(e.label.as_deref().unwrap_or_default(), l));
        return Ok(e);
    }
    let mut e = Edge::new(id(v), from, to);
    e.from_side = from_side;
    e.to_side = to_side;
    e.from_end = Some(from_end);
    e.to_end = Some(to_end);
    e.color = color(v);
    e.label = label.map(|l| text(l).to_owned());
    e.extra.insert(ELEMENT.into(), v.clone());
    if let Some(l) = label {
        e.extra.insert(LABEL.into(), l.clone());
    }
    Ok(e)
}

fn node(v: &Value, label: Option<&Value>, file: Option<&str>) -> Result<Node, String> {
    let [x, y, w, h] = shapes::bbox(v);
    if let Some(value) = saved(v, "node") {
        let mut n = serde_json::from_value::<Node>(value).map_err(|e| e.to_string())?;
        if embeds::restore(&mut n, v)? {
            return Ok(n);
        }
        let expected = export::node_element(&n, v["fileId"].as_str());
        if let Some(raw) = raw_style(v, &expected) {
            n.extra.insert(ELEMENT.into(), raw);
            if let Some(l) = label {
                n.extra.insert(LABEL.into(), l.clone());
            }
        }
        let original = geometry(&n);
        [n.x, n.y, n.width, n.height] = [x, y, w, h];
        for (i, field) in [&mut n.x, &mut n.y, &mut n.width, &mut n.height]
            .into_iter()
            .enumerate()
        {
            if *field as f64 == original[i] as f64 || (i >= 2 && original[i] <= 0 && *field == 1) {
                *field = original[i];
            }
        }
        if kind(v) != "image" && v["strokeColor"] != hex(n.color.as_ref()) {
            n.color = color(v);
        }
        match &mut n.kind {
            NodeKind::Text { text: s } if kind(v) == "text" => *s = text_update(s, v),
            NodeKind::Text { text: s } if let Some(l) = label => *s = text_update(s, l),
            NodeKind::Text { text: s }
                if matches!(
                    kind(v),
                    "rectangle" | "stickynote" | "diamond" | "ellipse" | "arrow" | "line"
                ) =>
            {
                s.clear()
            }
            NodeKind::Group { label, .. } => *label = v["name"].as_str().map(str::to_owned),
            NodeKind::Link { url } => {
                if let Some(href) = v["link"].as_str() {
                    *url = href.to_owned();
                }
            }
            _ => {}
        }
        return Ok(n);
    }
    let body = match kind(v) {
        "frame" | "magicframe" => NodeKind::Group {
            label: v["name"].as_str().map(str::to_owned),
            background: None,
            background_style: None,
        },
        "image" => NodeKind::File {
            file: file.unwrap_or("rune-media/missing.png").into(),
            subpath: None,
        },
        "embeddable" | "iframe" if v["link"].is_string() => NodeKind::Link {
            url: v["link"].as_str().unwrap_or_default().into(),
        },
        "text" if v["link"].is_string() && v["link"] == text(v) => NodeKind::Link {
            url: text(v).to_owned(),
        },
        "text" => NodeKind::Text {
            text: text(v).to_owned(),
        },
        _ => NodeKind::Text {
            text: label.map_or("", text).to_owned(),
        },
    };
    let mut n = Node::new(id(v), x, y, w, h, body);
    n.color = color(v);
    n.extra.insert(ELEMENT.into(), v.clone());
    if let Some(l) = label {
        n.extra.insert(LABEL.into(), l.clone());
    }
    if let Some(spec) = embeds::from_raw(v) {
        set_embed(&mut n, spec)?;
    }
    Ok(n)
}

fn manifest<'a>(header: &'a Value, elements: &'a [Value]) -> Option<&'a Value> {
    header
        .get(TAG)
        .into_iter()
        .chain(elements.iter().filter_map(|raw| tag(raw)?.get("doc")))
        .find(|m| {
            m["version"].as_u64() == Some(1)
                && m["hadNodes"].is_boolean()
                && m["hadEdges"].is_boolean()
        })
}

struct Relations<'a> {
    live: HashMap<&'a str, &'a Value>,
    labels: HashMap<&'a str, &'a Value>,
    bound: HashSet<&'a str>,
}

impl<'a> Relations<'a> {
    fn read(elements: &'a [Value]) -> Result<Self, String> {
        let mut live = HashMap::new();
        let mut ids = HashSet::new();
        let mut labels = HashMap::new();
        let mut bound = HashSet::new();
        for v in elements {
            if !v["type"].is_string() || !v["id"].is_string() || !ids.insert(id(v)) {
                return Err(format!(
                    "Excalidraw 元素缺少类型或 ID 重复，位置 {}",
                    ids.len()
                ));
            }
            if active(v) {
                live.insert(id(v), v);
            }
        }
        for v in elements.iter().filter(|v| active(v)) {
            if !matches!(
                kind(v),
                "rectangle" | "stickynote" | "ellipse" | "diamond" | "arrow" | "line"
            ) {
                continue;
            }
            if let Some(label) = v["boundElements"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|b| kind(b) == "text")
                .filter_map(|b| live.get(id(b)).copied())
                .find(|t| kind(t) == "text" && t["containerId"].as_str().is_none_or(|c| c == id(v)))
                && bound.insert(id(label))
            {
                labels.insert(id(v), label);
            }
        }
        for t in elements.iter().filter(|v| active(v) && kind(v) == "text") {
            if let Some(c) = t["containerId"].as_str()
                && live.get(c).is_some_and(|v| {
                    matches!(
                        kind(v),
                        "rectangle" | "stickynote" | "ellipse" | "diamond" | "arrow" | "line"
                    )
                })
                && !labels.contains_key(c)
                && bound.insert(id(t))
            {
                labels.insert(c, t);
            }
        }
        Ok(Self {
            live,
            labels,
            bound,
        })
    }

    fn targets(&self, v: &Value) -> Option<(&'a str, &'a str)> {
        if !matches!(kind(v), "arrow" | "line") {
            return None;
        }
        let (from, to) = binding_ids(v)?;
        let endpoint = |sid: &str| {
            let elem = *self.live.get(sid)?;
            (!self.bound.contains(sid)
                && (tag(elem).is_some_and(|t| t["node"].is_object())
                    || !matches!(kind(elem), "freedraw" | "line" | "arrow")))
            .then_some(id(elem))
        };
        Some((endpoint(from)?, endpoint(to)?))
    }
}

/// 将 Excalidraw v2 本地 JSON 或剪贴板 JSON 投影为可编辑画布。
/// 使用节点、边的原生扩展保留具体样式，集中保存文件表与元素排列顺序。
pub fn from_excalidraw(source: &str) -> Result<Canvas, String> {
    let root: Value =
        serde_json::from_str(source.trim_start_matches('\u{feff}')).map_err(|e| e.to_string())?;
    let mut canvas = from_value(root)?;
    for n in canvas.nodes.iter_mut().flatten() {
        if let Some(v) = element(n)
            && kind(v) == "embeddable"
            && let Some((path, view)) = v["link"].as_str().and_then(markdown::base_link)
        {
            n.kind = NodeKind::File {
                file: path.to_owned(),
                subpath: (!view.is_empty()).then(|| view.to_owned()),
            };
        }
    }
    Ok(canvas)
}

pub(crate) fn from_value(mut root: Value) -> Result<Canvas, String> {
    if !matches!(kind(&root), "excalidraw" | "excalidraw/clipboard") {
        return Err("不是 Excalidraw 场景".into());
    }
    if kind(&root) == "excalidraw/clipboard" {
        root["type"] = json!("excalidraw");
        root["version"] = json!(2);
        root["source"] = json!("https://excalidraw.com");
        if !root["appState"].is_object() {
            root["appState"] = json!({});
        }
    }
    let Value::Array(items) = root
        .as_object_mut()
        .and_then(|o| o.shift_remove("elements"))
        .unwrap_or_default()
    else {
        return Err("缺少 Excalidraw elements 数组".into());
    };
    let doc = manifest(&root, &items).cloned();
    let original_doc = root.get(TAG).cloned();
    let indexed = items
        .iter()
        .any(|v| v["index"].is_string() || v.get("lastCommittedPoint").is_some())
        || root["source"]
            .as_str()
            .is_some_and(|url| url.contains("obsidian-excalidraw-plugin"));
    let mut tags = Extensions::new();
    if doc.is_some()
        && let Some(map) = root.as_object_mut()
    {
        map.shift_remove(TAG);
    }
    let meta = doc.as_ref().unwrap_or(&Value::Null);
    let links = Relations::read(&items)?;
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    let mut strokes = Vec::new();
    let mut images = Extensions::new();
    let mut image_names = HashMap::new();
    let mut excluded = Vec::new();
    let mut original_strokes = Extensions::new();
    let mut native = doc.is_none()
        || root["appState"] != json!({"gridSize":20,"viewBackgroundColor":"#ffffff"})
        || root["source"] != "https://excalidraw.com"
        || root.as_object().is_some_and(|o| {
            o.keys().any(|key| {
                !matches!(
                    key.as_str(),
                    "type" | "version" | "source" | "appState" | "files"
                )
            })
        });
    for v in &items {
        if !active(v) {
            excluded.push(v);
            native = true;
            continue;
        }
        if links.bound.contains(id(v)) {
            continue;
        }
        let label = links.labels.get(id(v)).copied();
        if tag(v).is_none() {
            native = true;
        }
        if kind(v) == "freedraw" {
            strokes.push(drawing::decode(v)?);
            if indexed
                || tag(v).is_none_or(|t| t["native"] == true)
                || v["customData"]
                    .as_object()
                    .is_some_and(|data| data.keys().any(|k| k != TAG))
            {
                native = true;
                original_strokes.insert(id(v).to_owned(), v.clone());
            }
            continue;
        }
        if let Some((from, to)) = links.targets(v) {
            let mut converted = edge(v, from, to, label)?;
            if indexed && let Some(source) = compat::record(v, "edge", &converted, &mut tags)? {
                converted.extra.insert(ELEMENT.into(), source);
                if let Some(label) = label {
                    converted.extra.insert(LABEL.into(), label.clone());
                }
            }
            edges.push(converted);
            continue;
        }
        if let Some(file) = tag(v).and_then(|t| t["background"].as_str()) {
            images.insert(file.into(), v["fileId"].clone());
            continue;
        }
        let mut path = None;
        if kind(v) == "image"
            && let Some(image_id) = v["fileId"].as_str()
        {
            let next = image_names.len();
            let name = image_names
                .entry(image_id)
                .or_insert_with(|| assets::filename(next, &root["files"][image_id]));
            path = Some(name.as_str());
        }
        let mut n = node(v, label, path)?;
        if indexed && let Some(source) = compat::record(v, "node", &n, &mut tags)? {
            n.extra.insert(ELEMENT.into(), source);
            if let Some(label) = label {
                n.extra.insert(LABEL.into(), label.clone());
            }
        }
        if kind(v) == "image"
            && let Some(p) = assets::reference(&n)
        {
            images.insert(p.into(), v["fileId"].clone());
        }
        nodes.push(n);
    }
    if let Some(original) = meta["nodeOrder"].as_array() {
        let order: HashMap<_, _> = original
            .iter()
            .filter_map(Value::as_str)
            .enumerate()
            .map(|(i, key)| (key, i))
            .collect();
        nodes.sort_by_key(|n| order.get(n.id.as_str()).copied().unwrap_or(usize::MAX));
    } else {
        // Excalidraw 的 frame 在子项之后，Canvas 在下层绘制分组才不会遮挡文字与命中测试。
        nodes.sort_by_key(|n| !matches!(n.kind, NodeKind::Group { .. }));
    }
    let mut canvas = Canvas {
        nodes: (!nodes.is_empty() || meta["hadNodes"] != false).then_some(nodes),
        edges: (!edges.is_empty() || meta["hadEdges"] != false).then_some(edges),
        extra: meta["extra"].as_object().cloned().unwrap_or_default(),
    };
    ink::write(&mut canvas, &strokes).map_err(|e| e.to_string())?;
    if strokes.is_empty() && meta["hadInk"] == true {
        canvas.extra.insert(ink::KEY.into(), json!([]));
    }
    if native
        || !tags.is_empty()
        || !images.is_empty()
        || root["files"]
            .as_object()
            .is_some_and(|files| !files.is_empty())
    {
        let order: Vec<_> = items.iter().map(id).collect();
        let mut preserved = json!({"version":1,"order":order,"excluded":excluded});
        preserved["images"] = Value::Object(images);
        preserved["strokes"] = Value::Object(original_strokes);
        if !tags.is_empty() {
            preserved[compat::KEY] = Value::Object(tags);
            if let Some(original) = original_doc {
                root[TAG] = original;
            }
        }
        preserved["header"] = root;
        canvas.extra.insert(FOREIGN.into(), preserved);
    }
    canvas.validate().map_err(|e| e.to_string())?;
    Ok(canvas)
}
