//! 原版编辑器调整过的元素有两份不同的数据：原生图元与 Rune 最初嵌入的字段。
//! 保留分离的原生图元和兼容标记，只同步从本次打开以来确实变化的字段。
use super::*;
use canvas_schema::Extensions;
use serde::Serialize;

pub const KEY: &str = "nativeTags";

fn projection(value: &impl Serialize) -> Result<Extensions, String> {
    let Value::Object(mut object) = serde_json::to_value(value).map_err(|err| err.to_string())?
    else {
        return Err("图元字段无效".into());
    };
    object.shift_remove(ELEMENT);
    object.shift_remove(LABEL);
    Ok(object)
}

pub fn record(
    raw: &Value,
    key: &str,
    value: &impl Serialize,
    table: &mut Extensions,
) -> Result<Option<Value>, String> {
    let Some(info) = tag(raw).filter(|t| t["id"] == id(raw) && t[key].is_object()) else {
        return Ok(None);
    };
    let mut initial = projection(value)?;
    let missing: Vec<_> = info[key]
        .as_object()
        .into_iter()
        .flat_map(|m| m.keys())
        .filter(|k| k.as_str() != ELEMENT && k.as_str() != LABEL && !initial.contains_key(*k))
        .collect();
    // 只有原版已修改的字段需要额外保留 Canvas 侧基线，避免重复正文。
    initial.retain(|name, v| info[key].get(name.as_str()) != Some(v));
    let entry = json!({"tag":info,"initial":initial,"missing":missing});
    table.insert(id(raw).into(), entry);
    let mut source = raw.clone();
    if let Some(custom) = source.get_mut("customData").and_then(Value::as_object_mut) {
        custom.shift_remove(TAG);
    }
    Ok(Some(source))
}

pub fn apply(
    raw: &mut Value,
    source: Option<&Value>,
    key: &str,
    value: &impl Serialize,
    origin: Option<&Value>,
) -> Result<bool, String> {
    let Some(entry) = origin.and_then(|o| o[KEY].get(id(raw))) else {
        return Ok(false);
    };
    if source.is_none_or(|v| id(v) != id(raw) || kind(v) != kind(raw)) {
        return Ok(false);
    }
    let mut info = entry["tag"].clone();
    let Some(fields) = info.get_mut(key).and_then(Value::as_object_mut) else {
        return Ok(false);
    };
    let current = projection(value)?;
    fields.retain(|k, _| {
        k == ELEMENT
            || k == LABEL
            || current.contains_key(k)
            || entry["missing"]
                .as_array()
                .is_some_and(|missing| missing.iter().any(|old| old == k))
    });
    for (name, new) in current {
        let old = entry["initial"].get(&name).or_else(|| fields.get(&name));
        if old != Some(&new) {
            fields.insert(name, new);
        }
    }
    if key == "edge" {
        let (a, b) = import::sides(raw);
        if let Some(old) = source
            && import::sides(old) != (a, b)
        {
            info["sides"] = json!([a, b]);
        }
    }
    if !raw["customData"].is_object() {
        raw["customData"] = json!({});
    }
    raw["customData"][TAG] = info;
    Ok(true)
}
