//! Obsidian 音视频和 Bases 视图通过 embeddable.link 引用库内原文件。
use super::*;

fn local(path: &str) -> bool {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains(['\\', '<', '>', ':', '"', '|', '?', '*', '#', '[', ']'])
        || path.contains(char::is_control)
        || path.split('/').any(|part| part == "..")
    {
        return false;
    }
    path.rsplit_once('.').is_some_and(|(_, ext)| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "mp4"
                | "m4v"
                | "mkv"
                | "mov"
                | "webm"
                | "avi"
                | "mpeg"
                | "mpg"
                | "ts"
                | "ogv"
                | "wav"
                | "mp3"
                | "aac"
                | "m4a"
                | "flac"
                | "aif"
                | "aiff"
                | "ogg"
                | "oga"
                | "opus"
                | "weba"
                | "base"
        )
    })
}

pub fn wiki(link: &str) -> Option<(&str, &str)> {
    let (path, fragment) = index::vault_link(link.trim())?;
    (local(path) && !link.contains(['\n', '\r']) && link.trim().ends_with("]]"))
        .then_some((path, fragment))
}

pub(crate) fn base_link(link: &str) -> Option<(&str, &str)> {
    wiki(link).filter(|(path, _)| {
        path.rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("base"))
    })
}

pub(crate) fn update_base(item: &mut Value, path: &str, fragment: Option<&str>) {
    if kind(item) == "embeddable"
        && let Some(link) = item["link"].as_str()
        && base_link(link).is_some()
        && local(path)
    {
        item["link"] = json!(index::rename(
            link,
            path,
            Some(fragment.unwrap_or_default())
        ));
    }
}

fn generated(item: &Value) -> Option<&Value> {
    let saved = tag(item)?;
    let alias = &item["customData"]["runeMdIds"];
    let own = saved["id"] == id(item)
        || (alias["version"] == 1
            && alias["alias"] == id(item)
            && alias["original"] == saved["id"]);
    (saved["node"]["type"] == "file" && own).then_some(&saved["node"])
}

/// 如果原版仅更新了 JSON 的 link，而旧索引仍是 Rune 的文件名，优先使用新链接。
pub fn sync_link<'a>(item: &'a Value, indexed: Option<&'a str>) -> Option<&'a str> {
    if kind(item) == "embeddable"
        && let Some((old, fragment)) = indexed.and_then(wiki)
        && let Some(src) = generated(item)
        && src["file"] == old
        && src["subpath"].as_str().unwrap_or_default() == fragment
        && let Some(current) = item["link"].as_str()
        && !current.trim().is_empty()
        && wiki(current).is_none_or(|target| target != (old, fragment))
    {
        return Some(current);
    }
    indexed
}

/// 旧版 Rune 曾将文件路径生成为文字。原版编辑器可能把视频高度改写成一行文字的行高。
/// 仅修复带 file 标记的单行路径，普通笔记里的相同文字绝不转换。
pub fn recover(items: &mut [Value]) -> HashSet<String> {
    let mut tagged = HashSet::new();
    for item in items {
        let Some(saved) = generated(item) else {
            continue;
        };
        let Some(file) = saved["file"].as_str() else {
            continue;
        };
        if !local(file) {
            continue;
        }
        tagged.insert(id(item).to_owned());
        if kind(item) == "text"
            && num(&item["height"], 0.)
                <= num(&item["fontSize"], 18.) * num(&item["lineHeight"], 1.25) + 2.
            && num(&saved["height"], 0.) > 32.
        {
            item["height"] = saved["height"].clone();
        }
    }
    tagged
}

pub fn project(node: &mut Node, tagged: bool, refs: &mut Extensions, styles: &mut Extensions) {
    if let Some(raw) = element(node)
        && kind(raw) == "embeddable"
    {
        if let Some((file, fragment)) = raw["link"].as_str().and_then(wiki) {
            node.kind = NodeKind::File {
                file: file.into(),
                subpath: (!fragment.is_empty()).then(|| fragment.to_owned()),
            };
        } else if tagged {
            // 外链不能复用兼容字段中可能已经过期的本地路径。
            node.kind = NodeKind::Link {
                url: raw["link"].as_str().unwrap_or_default().to_string(),
            };
        }
    }
    let NodeKind::File { file, .. } = &node.kind else {
        return;
    };
    if !local(file) {
        return;
    }
    if tagged
        && element(node).is_some_and(|v| matches!(kind(v), "text" | "embeddable"))
        && let Some(raw) = node.extra.shift_remove(ELEMENT)
        && kind(&raw) == "embeddable"
    {
        styles.insert(node.id.clone(), raw);
    }
    let key = if refs.contains_key(&node.id) {
        format!("media:{}", node.id)
    } else {
        node.id.clone()
    };
    refs.insert(key, json!(file));
}

pub fn prepare(item: &mut Value, node: &Node, stored: &Value) {
    let NodeKind::File { file, subpath } = &node.kind else {
        return;
    };
    let path = file.replace('\\', "/");
    if !local(&path) || !matches!(kind(item), "text" | "embeddable") {
        return;
    }
    let fragment = subpath.as_deref().unwrap_or_default();
    if fragment.contains(['\r', '\n', '[', ']', '|']) {
        return;
    }
    if kind(item) == "text" {
        if kind(stored) == "embeddable" {
            let mut old = stored.clone();
            shapes::apply_bounds(node, &mut old);
            if let Some(data) = tag(item) {
                if !old["customData"].is_object() {
                    old["customData"] = json!({});
                }
                old["customData"][TAG] = data.clone();
            }
            for field in ["id", "boundElements", "frameId", "groupIds"] {
                old[field] = item[field].clone();
            }
            if let Some(c) = node.color.as_ref() {
                old["strokeColor"] = json!(hex(Some(c)));
            } else if color(&old).is_some() {
                old["strokeColor"] = json!("transparent");
            }
            *item = old;
        } else {
            if let Some(attrs) = item.as_object_mut() {
                for k in [
                    "text",
                    "originalText",
                    "rawText",
                    "fontSize",
                    "fontFamily",
                    "baseFontSize",
                    "textAlign",
                    "verticalAlign",
                    "autoResize",
                    "lineHeight",
                    "containerId",
                    "labelPosition",
                ] {
                    attrs.shift_remove(k);
                }
            }
            item["type"] = json!("embeddable");
            item["scale"] = json!([1, 1]);
            if node.color.is_none() {
                item["strokeColor"] = json!("transparent");
            }
            if !item["customData"].is_object() {
                item["customData"] = json!({});
            }
            item["customData"]["mdProps"] =
                json!({"useObsidianDefaults":true,"filenameVisible":false});
        }
    }
    let target = if let Some(old) = item["link"].as_str().filter(|link| wiki(link).is_some()) {
        index::rename(old, &path, Some(fragment))
    } else {
        format!("[[{path}{fragment}]]")
    };
    item["link"] = json!(target);
}
