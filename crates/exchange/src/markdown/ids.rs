//! Obsidian 用恰好八个字符匹配锚点。只处理结构化的 ID 引用，不能替换正文或路径中的同名子串。
use super::*;
use std::collections::{HashMap, HashSet};

const BACKUP: &str = "runeMdIds";
#[derive(Default)]
pub struct Aliases {
    pub elements: HashMap<String, String>,
    pub files: HashMap<String, String>,
}

fn safe(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn reserve(s: &str, keys: &mut HashSet<String>, serial: &mut usize, files: bool) -> String {
    // 同一个 ID 在不同机器上获得相同的默认锚点。碰撞时依次试探未使用的名字。
    let n = s.bytes().fold(0u32, |sum, b| {
        sum.wrapping_mul(31).wrapping_add(u32::from(b))
    });
    loop {
        let i = n.wrapping_add(*serial as u32);
        let id = if files {
            format!("{i:040x}")
        } else {
            format!("r{:07x}", i & 0x0fff_ffff)
        };
        if keys.insert(id.clone()) {
            return id;
        }
        *serial += 1;
    }
}
fn mapped(v: &mut Value, key: &str, map: &HashMap<String, String>) {
    if let Some(name) = v.get(key).and_then(Value::as_str).and_then(|k| map.get(k)) {
        v[key] = json!(name);
    }
}
fn translated(v: &mut Value, ids: &HashMap<String, String>) {
    if let Some(next) = v.as_str().and_then(|s| ids.get(s)) {
        *v = json!(next);
    }
}
fn edit_refs(v: &mut Value, ids: &HashMap<String, String>) {
    for key in ["id", "containerId", "frameId"] {
        mapped(v, key, ids);
    }
    for key in ["startBinding", "endBinding"] {
        if let Some(target) = v.get_mut(key) {
            mapped(target, "elementId", ids);
        }
    }
    if let Some(links) = v.get_mut("boundElements").and_then(Value::as_array_mut) {
        for link in links {
            mapped(link, "id", ids);
        }
    }
    if let Some(links) = v.get_mut("boundElementIds").and_then(Value::as_array_mut) {
        for link in links {
            translated(link, ids);
        }
    }
}

impl Aliases {
    pub fn restore(scene: &mut Value) -> Result<Self, String> {
        let mut aliases = Aliases::default();
        let items = scene
            .get_mut("elements")
            .and_then(Value::as_array_mut)
            .ok_or("Drawing 中缺少 elements")?;
        let mut ids: HashSet<_> = items.iter().map(|v| id(v).to_owned()).collect();
        for v in items.iter_mut() {
            if !v.is_object() || !v["id"].is_string() || !v["type"].is_string() {
                return Err("Drawing 元素缺少 ID 或类型".into());
            }
            if v["customData"][BACKUP]["version"] != 1 {
                continue;
            }
            let Some(attrs) = v.get_mut("customData").and_then(Value::as_object_mut) else {
                continue;
            };
            let Some(info) = attrs.shift_remove(BACKUP) else {
                continue;
            };
            if attrs.is_empty()
                && info["absent"] == true
                && let Some(o) = v.as_object_mut()
            {
                o.shift_remove("customData");
            }
            if let Some(original) = info["original"].as_str()
                && info["alias"] == id(v)
                && ids.insert(original.to_owned())
            {
                aliases
                    .elements
                    .insert(id(v).to_owned(), original.to_owned());
            }
            if let Some(original) = info["originalFile"].as_str()
                && let Some(wire) = v["fileId"].as_str()
                && info["aliasFile"] == wire
            {
                aliases.files.insert(wire.to_owned(), original.to_owned());
            }
        }
        aliases.apply(scene)?;
        Ok(aliases)
    }

    pub fn prepare(scene: &mut Value) -> Result<Self, String> {
        let mut aliases = Aliases::default();
        let mut file_keys: HashSet<_> = scene["files"]
            .as_object()
            .into_iter()
            .flat_map(|m| m.keys())
            .cloned()
            .collect();
        let items = scene
            .get_mut("elements")
            .and_then(Value::as_array_mut)
            .ok_or("Drawing 中缺少 elements")?;
        let mut keys: HashSet<_> = items.iter().map(|v| id(v).to_owned()).collect();
        file_keys.extend(
            items
                .iter()
                .filter_map(|v| v["fileId"].as_str().map(str::to_owned)),
        );
        let (mut counter, mut fcounter) = (0, 0);
        for v in items {
            if !v.is_object() || v["isDeleted"] == true {
                continue;
            }
            let name = id(v);
            let mut backup = json!({"version":1,"absent":v.get("customData").is_none()});
            let mut changed = false;
            if (kind(v) == "text" || v["link"].is_string()) && (name.len() != 8 || !safe(name)) {
                let alias = reserve(name, &mut keys, &mut counter, false);
                aliases.elements.insert(name.to_string(), alias.clone());
                backup["original"] = json!(name);
                backup["alias"] = json!(alias);
                changed = true;
            }
            if let Some(key) = v["fileId"].as_str()
                && !safe(key)
            {
                let alias = aliases
                    .files
                    .entry(key.to_string())
                    .or_insert_with(|| reserve(key, &mut file_keys, &mut fcounter, true));
                backup["originalFile"] = json!(key);
                backup["aliasFile"] = json!(alias);
                changed = true;
            }
            if changed {
                if !v["customData"].is_object() {
                    v["customData"] = json!({});
                }
                v["customData"][BACKUP] = backup;
            }
        }
        aliases.apply(scene)?;
        Ok(aliases)
    }

    fn apply(&self, scene: &mut Value) -> Result<(), String> {
        if self.elements.is_empty() && self.files.is_empty() {
            return Ok(());
        }
        if let Some(items) = scene.get_mut("elements").and_then(Value::as_array_mut) {
            for v in items {
                edit_refs(v, &self.elements);
                mapped(v, "fileId", &self.files);
            }
        }
        if let Some(files) = scene.get_mut("files").and_then(Value::as_object_mut) {
            for (a, b) in &self.files {
                if let Some(mut record) = files.shift_remove(a) {
                    if files.contains_key(b) {
                        return Err("图片 ID 冲突".into());
                    }
                    mapped(&mut record, "id", &self.files);
                    files.insert(b.clone(), record);
                }
            }
        }
        Ok(())
    }
}
