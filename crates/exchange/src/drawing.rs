use super::*;
use ink::{Brush, Sample, Stroke};

// Excalidraw packages/element/src/shape.ts 中笔尖外径与 strokeWidth 的比例。
fn factor(brush: Brush) -> f64 {
    if brush == Brush::Highlighter {
        1.4
    } else {
        4.25
    }
}

pub fn decode(raw: &Value) -> Result<Stroke, String> {
    let stored: Option<Stroke> = tag(raw)
        .filter(|s| s["id"].is_null() || s["id"] == id(raw))
        .and_then(|s| s.get("stroke"))
        .and_then(|s| serde_json::from_value(s.clone()).ok());
    let mut pts = shapes::points(raw);
    if pts.is_empty() {
        pts.push([0., 0.]);
    }
    let n = pts.len();
    let x = num(&raw["x"], 0.);
    let y = num(&raw["y"], 0.);
    let a = num(&raw["angle"], 0.);
    let (sin, cos) = a.sin_cos();
    let [left, top, w, h] = shapes::span(&pts);
    let center = [left + w / 2., top + h / 2.];
    let brush = if raw["strokeOptions"]["variability"] == "constant" {
        Brush::Highlighter
    } else if stored.as_ref().is_some_and(|s| s.brush == Brush::Pencil) {
        Brush::Pencil
    } else {
        Brush::Pen
    };
    let pressure = raw["simulatePressure"] != true;
    let samples = pts
        .into_iter()
        .enumerate()
        .map(|(i, [px, py])| {
            let dx = px - center[0];
            let dy = py - center[1];
            let old = stored.as_ref().and_then(|s| s.samples.get(i));
            let mut point = Sample {
                x: x + center[0] + dx * cos - dy * sin,
                y: y + center[1] + dx * sin + dy * cos,
                time: old.map_or(i as f64 / 60., |v| v.time),
                pressure: if pressure {
                    raw["pressures"][i].as_f64()
                } else {
                    None
                },
            };
            // 抵消一次相对坐标变换的浮点误差，混合压感的不完整样本保留原始 None。
            if let Some(src) = old {
                if (src.x - point.x).abs() < 1e-9 {
                    point.x = src.x;
                }
                if (src.y - point.y).abs() < 1e-9 {
                    point.y = src.y;
                }
                if src.pressure.is_none() && point.pressure == Some(0.5) {
                    point.pressure = None;
                }
            }
            point
        })
        .collect();
    let id = stored.as_ref().map_or(id(raw), |s| s.id.as_str());
    let opacity = (num(&raw["opacity"], 100.) / 100.).clamp(0., 1.);
    let width = num(&raw["strokeWidth"], 1.) * factor(brush);
    let exact = |v: f64, old: Option<f64>| old.filter(|o| (*o - v).abs() < 1e-10).unwrap_or(v);
    let group_id = raw["groupIds"]
        .as_array()
        .and_then(|arr| arr.iter().find_map(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| stored.as_ref().and_then(|s| s.group_id.clone()));
    let hidden = stored.as_ref().is_some_and(|s| s.hidden);
    let stroke = Stroke::new(
        id,
        brush,
        raw["strokeColor"].as_str().unwrap_or(DEFAULT),
        exact(width, stored.as_ref().map(|s| s.width)),
        exact(opacity, stored.as_ref().map(|s| s.opacity)),
        samples,
    )
    .with_meta(group_id, hidden);
    if stroke.samples.len() != n {
        return Err("笔迹坐标无效".into());
    }
    Ok(stroke)
}

pub fn encode(stroke: &Stroke, id: &str, original: Option<&Value>) -> Result<Value, String> {
    if let Some(raw) = original
        && decode(raw)? == *stroke
    {
        return Ok(raw.clone());
    }
    let Some(first) = stroke.samples.first() else {
        return Err("无法写入空笔迹".into());
    };
    let points: Vec<_> = stroke
        .samples
        .iter()
        .map(|p| [p.x - first.x, p.y - first.y])
        .collect();
    let [_, _, w, h] = shapes::span(&points);
    let mut raw = original
        .cloned()
        .unwrap_or_else(|| base(id, "freedraw", [first.x, first.y, w, h], &stroke.color));
    raw["x"] = json!(first.x);
    raw["y"] = json!(first.y);
    raw["width"] = json!(w);
    raw["height"] = json!(h);
    raw["angle"] = json!(0);
    raw["strokeColor"] = json!(stroke.color);
    raw["opacity"] = json!(stroke.opacity * 100.);
    raw["strokeWidth"] = json!(stroke.width / factor(stroke.brush));
    raw["points"] = json!(points);
    let simulated = stroke.samples.iter().all(|p| p.pressure.is_none());
    raw["simulatePressure"] = json!(simulated);
    raw["pressures"] = if simulated {
        json!([])
    } else {
        Value::Array(
            stroke
                .samples
                .iter()
                .map(|s| json!(s.pressure.unwrap_or(0.5)))
                .collect(),
        )
    };
    if !raw["strokeOptions"].is_object() {
        raw["strokeOptions"] = json!({"streamline":0.5});
    }
    raw["strokeOptions"]["variability"] = json!(if stroke.brush == Brush::Highlighter {
        "constant"
    } else {
        "variable"
    });
    if let Some(gid) = stroke.group_id.as_deref() {
        let has_gid = raw["groupIds"]
            .as_array()
            .is_some_and(|arr| arr.iter().any(|v| v.as_str() == Some(gid)));
        if !has_gid {
            raw["groupIds"] = json!([gid]);
        }
    } else {
        raw["groupIds"] = json!([]);
    }
    if !raw["customData"].is_object() {
        raw["customData"] = json!({});
    }
    raw["id"] = json!(id);
    raw["customData"][TAG] =
        json!({"version":1,"id":id,"stroke":stroke,"native":original.is_some()});
    Ok(raw)
}
