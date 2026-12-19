//! Obsidian Excalidraw Markdown。字段及分段依据插件 2.6.0 与
//! [上游 ExcalidrawData](https://github.com/zsviczian/obsidian-excalidraw-plugin/blob/master/src/shared/ExcalidrawData.ts)。
//! 输入输出均为 UTF-8 内存字符串。外链、命令和嵌入公式不执行，不主动联网。
mod ids;
mod index;
mod layout;
mod media;
pub(crate) use media::{base_link, update_base};

use super::*;
use canvas_schema::{Extensions, NodeKind};
use ids::Aliases;
use index::{FILES, Index, LINKS, TEXT};
use layout::Layout;
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::atomic::{AtomicU32, Ordering};

pub(crate) const KEY: &str = "runeExcalidrawMd";

// 插件热同步按 version 与 versionNonce 判断更新。摘要只用于变更检测，固定宽度字符串避免 JS 丢精度。
fn revision(v: &Value) -> String {
    let mut hasher = DefaultHasher::new();
    if let Some(obj) = v.as_object() {
        // 兼容标记与别名拆装会改变对象键的顺序，但不代表内容修改。
        let mut ordered: Vec<_> = obj.iter().collect();
        ordered.sort_unstable_by_key(|(k, _)| *k);
        for (k, field) in ordered {
            if !matches!(k.as_str(), "version" | "versionNonce" | "updated") {
                k.hash(&mut hasher);
                field.hash(&mut hasher);
            }
        }
    }
    format!("{:016x}", hasher.finish())
}

fn update_revision(element: &mut Value, prior: &Value, changed_source: bool) {
    static GENERATION: AtomicU32 = AtomicU32::new(1);
    let Some(old) = prior["version"].as_u64() else {
        return;
    };
    if !changed_source && prior["stamp"] == revision(element) {
        for key in ["version", "versionNonce", "updated"] {
            if !prior[key].is_null() {
                element[key] = prior[key].clone();
            }
        }
        return;
    }
    let step = u64::from(GENERATION.fetch_add(1, Ordering::Relaxed));
    let nonce = prior["versionNonce"]
        .as_u64()
        .unwrap_or(0)
        .wrapping_add(step);
    let time = prior["updated"].as_u64().unwrap_or(0).saturating_add(step);
    #[cfg(not(target_arch = "wasm32"))]
    let time = time.max(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
    );
    element["version"] = json!(old.saturating_add(step));
    element["versionNonce"] = json!(nonce & 0x7fff_ffff);
    element["updated"] = json!(time);
}

/// 前言中的插件专用键，或包含标准 Excalidraw Data 小节的旧笔记。
pub fn is_excalidraw_md(source: &str) -> bool {
    layout::marker(source)
        || (source.lines().any(|s| s.trim() == "# Excalidraw Data")
            && Layout::parse(source).is_ok())
}

/// 直接取得解压后的 Drawing 原文。保留原始数值精度、字段顺序和缩进。
pub fn excalidraw_md_json(source: &str) -> Result<String, String> {
    Layout::parse(source)?.decode()
}

/// 返回图片 fileId 或原生嵌入元素 ID 到本地路径的映射。别名、视图、片段和颜色字典不属于文件名。
pub fn excalidraw_md_references(canvas: &Canvas) -> Vec<(String, String)> {
    canvas
        .extra
        .get(KEY)
        .and_then(|m| m["references"].as_object())
        .into_iter()
        .flatten()
        .filter_map(|(id, value)| Some((id.clone(), value.as_str()?.to_owned())))
        .collect()
}

pub(crate) fn remap(canvas: &mut Canvas, renamed: &HashMap<String, String>) {
    if let Some(refs) = canvas
        .extra
        .get_mut(KEY)
        .and_then(|m| m.get_mut("references"))
        .and_then(Value::as_object_mut)
    {
        for path in refs.values_mut() {
            if let Some(new) = path.as_str().and_then(|old| renamed.get(old)) {
                *path = json!(new);
            }
        }
    }
}

fn raw_text<'a>(v: &'a mut Value, indexed: Option<&'a str>, display: &mut Extensions) {
    let raw = v["rawText"].as_str().unwrap_or_else(|| text(v));
    let effective = indexed.unwrap_or(raw);
    if raw == effective && text(v) != effective {
        // parsed 模式下 JSON 的 text 可能已经展开双链、换行。仅在用户修改时重写展示文本。
        display.insert(
            id(v).to_string(),
            json!({"source":raw,"text":v["text"],"originalText":v["originalText"]}),
        );
    }
    if text(v) != effective || raw != effective {
        let body = json!(effective);
        v["text"] = body.clone();
        v["originalText"] = body.clone();
        v["rawText"] = body;
    }
}

/// Text Elements 是插件中的原始 Markdown 来源。读入后，桌面、Web 和插件共享同一份可编辑文稿。
pub fn from_excalidraw_md(source: &str) -> Result<Canvas, String> {
    let layout = Layout::parse(source)?;
    let mut scene: Value =
        serde_json::from_str(&layout.decode()?).map_err(|e| format!("Drawing JSON 无效，{e}"))?;
    let idx = Index::read(layout.before)?;
    let texts = idx.fields(TEXT);
    let links = idx.fields(LINKS);
    let files = idx.fields(FILES);
    let mut tracked = HashSet::new();
    let mut display = Extensions::new();
    let mut original_links = Extensions::new();
    let mut revisions = Extensions::new();
    {
        let elements = scene
            .get_mut("elements")
            .and_then(Value::as_array_mut)
            .ok_or("Drawing 的 elements 不是数组")?;
        if elements.len() > 200_000 {
            return Err("绘图元素超过 20 万个".into());
        }
        for element in elements {
            if !element.is_object() || element["isDeleted"] == true {
                continue;
            }
            let key = id(element).to_string();
            if element["version"].is_u64() {
                revisions.insert(key.clone(),json!({"stamp":revision(element),"version":element["version"],"versionNonce":element["versionNonce"],"updated":element["updated"]}));
            }
            let indexed = texts.get(key.as_str()).map(|s| s.replace("\r\n", "\n"));
            let mut link = links.get(key.as_str()).copied();
            if kind(element) == "text" {
                let mut body = indexed.as_deref();
                if let Some(legacy) =
                    body.and_then(|s| s.strip_prefix("%%***>>>text element-link:"))
                    && let Some((target, contents)) = legacy.split_once("<<<***%%")
                {
                    link = link.or(Some(target));
                    body = Some(contents);
                }
                raw_text(element, body, &mut display);
            } else {
                link = link.or(indexed.as_deref());
            }
            if let Some(target) = media::sync_link(element, link) {
                element["link"] = json!(target);
            } else if element["link"].is_string() {
                original_links.insert(key.clone(), element["link"].clone());
            }
            if indexed.is_some() || link.is_some() {
                tracked.insert(key);
            }
            if let Some(file) = element["fileId"].as_str()
                && files.get(file).is_some_and(|raw| {
                    index::vault_link(raw).is_some() || index::equation(raw).is_some()
                })
            {
                tracked.insert(file.to_string());
            }
        }
    }
    let aliases = Aliases::restore(&mut scene)?;
    let media_ids = media::recover(scene["elements"].as_array_mut().ok_or("绘图缺少元素")?);
    let mut media_styles = Extensions::new();
    let mut references = Extensions::new();
    let mut fragments = HashMap::new();
    let mut formulas = HashMap::new();
    for entry in &idx.entries[FILES] {
        let key = aliases
            .files
            .get(entry.key)
            .map_or(entry.key, String::as_str);
        if let Some(src) = index::equation(entry.value) {
            formulas.insert(key, src.replace("\r\n", "\n"));
            continue;
        }
        if let Some((path, frag)) = index::vault_link(entry.value) {
            references.insert(key.into(), json!(path));
            if !frag.is_empty() {
                fragments.insert(key.to_string(), frag);
            }
        }
    }
    let image_ids: HashMap<_, _> = scene["elements"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| kind(v) == "image")
        .filter_map(|v| Some((id(v).to_owned(), v["fileId"].as_str()?.to_owned())))
        .collect();
    let mut canvas = import::from_value(scene)?;
    let mut renamed = HashMap::new();
    for node in canvas.nodes.iter_mut().flatten() {
        if let Some(fid) = image_ids.get(&node.id) {
            if let Some(source) = formulas.get(fid.as_str()) {
                set_embed(
                    node,
                    Embed::Latex {
                        source: source.clone(),
                    },
                )?;
                continue;
            }
            if let Some(file) = references.get(fid).and_then(Value::as_str)
                && let Some(pdf) = Embed::from_pdf(file, fragments.get(fid).copied())
            {
                let previous = if let NodeKind::File { file, .. } = &node.kind {
                    Some(file.clone())
                } else {
                    None
                };
                set_embed(node, pdf)?;
                if let NodeKind::File { subpath, .. } = &mut node.kind {
                    *subpath = fragments.get(fid).map(|s| s.to_string());
                }
                if let Some(prev) = previous
                    && prev != file
                {
                    renamed.insert(prev, file.to_owned());
                }
                continue;
            }
        }
        media::project(
            node,
            media_ids.contains(&node.id),
            &mut references,
            &mut media_styles,
        );
        if let NodeKind::File { file, subpath } = &mut node.kind
            && let Some(fid) = image_ids.get(&node.id)
            && let Some(path) = references.get(fid).and_then(Value::as_str)
        {
            if file != path {
                renamed.insert(file.clone(), path.into());
                *file = path.into();
            }
            if let Some(frag) = fragments.get(fid) {
                *subpath = Some((*frag).to_owned());
            }
        }
    }
    assets::remap_images(&mut canvas, &renamed);
    let mut keys: Vec<_> = tracked.into_iter().collect();
    keys.sort();
    let mut metadata = json!({"version":1,"before":layout.before,"heading":layout.heading,"after":layout.after,
        "newline":layout.newline,"compressed":layout.compressed,"tracked":keys});
    // 一个 Vault 文件可有多个图片实例和不同别名。原版有时把长路径全部改成同一短名，
    // 不能只用文件路径做反向查找，否则第二次保存会把不同 fileId 合成一个。
    if !image_ids.is_empty() {
        metadata["imageIds"] = json!(image_ids);
    }
    metadata["references"] = Value::Object(references);
    metadata["display"] = Value::Object(display);
    metadata["unindexedLinks"] = Value::Object(original_links);
    metadata["revisions"] = Value::Object(revisions);
    if !media_styles.is_empty() {
        metadata["media"] = Value::Object(media_styles);
    }
    canvas.extra.insert(KEY.into(), metadata);
    canvas.validate().map_err(|e| e.to_string())?;
    Ok(canvas)
}

pub fn to_excalidraw_md(canvas: &Canvas) -> Result<String, String> {
    to_excalidraw_md_with_images(canvas, |_| Ok(None))
}

pub fn to_excalidraw_md_with_images(
    canvas: &Canvas,
    load: impl FnMut(&str) -> Result<Option<Vec<u8>>, String>,
) -> Result<String, String> {
    to_excalidraw_md_with_options(canvas, None, load)
}

/// compressed 为 None 时沿用原笔记模式，新笔记默认使用 LZ-String。
/// 返回 Some(bytes) 将同步写入 files，返回 None 则保留 Obsidian 原生的逻辑引用。
pub fn to_excalidraw_md_with_options(
    canvas: &Canvas,
    compressed: Option<bool>,
    load: impl FnMut(&str) -> Result<Option<Vec<u8>>, String>,
) -> Result<String, String> {
    let meta = canvas
        .extra
        .get(KEY)
        .filter(|v| v["version"] == 1)
        .unwrap_or(&Value::Null);
    let layout = Layout::from_meta(meta);
    let idx = Index::read(layout.before)?;
    let mut scene = export::scene_json(canvas, load, true)?;
    let embedded = idx.fields(FILES);
    let by_node: HashMap<_, _> = canvas.nodes().iter().map(|n| (n.id.as_str(), n)).collect();
    let mut equations = HashMap::new();
    let mut has_mermaid = false;
    let embedded_ids: HashSet<String> = scene["files"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, record)| record["dataURL"].is_string())
        .map(|(fid, _)| fid.clone())
        .collect();
    for item in scene["elements"].as_array_mut().into_iter().flatten() {
        if let Some(node) = by_node.get(id(item)) {
            if let Some(spec) = embed(node) {
                match spec {
                    Embed::Latex { source } => {
                        if let Some(fid) = item["fileId"].as_str() {
                            equations.insert(fid.to_owned(), format!("{0}{source}{0}", "$$"));
                        }
                    }
                    Embed::Mermaid { .. } => has_mermaid = true,
                    Embed::Pdf { file, .. } => {
                        if let Some(fid) = item["fileId"].as_str()
                            && let Some(old) = embedded.get(fid)
                            && let Some((original, fragment)) = index::vault_link(old)
                            && let NodeKind::File { subpath, .. } = &node.kind
                            && let Some(link) = item["link"].as_str()
                            && let Some((target, _)) = index::vault_link(link)
                            && (target == original
                                || target.rsplit('/').next() == original.rsplit('/').next())
                            && (original != file
                                || fragment != subpath.as_deref().unwrap_or_default())
                        {
                            item["link"] = json!(index::rename(link, &file, subpath.as_deref()));
                        }
                    }
                }
            } else if kind(item) == "image"
                && let Some(prior) = meta["imageIds"][&node.id].as_str()
                && let Some(path) = assets::reference(node)
                && meta["references"][prior] == path
                && let Some(current) = item["fileId"].as_str()
                && prior != current
                && !embedded_ids.contains(current)
            {
                item["fileId"] = json!(prior);
            }
            media::prepare(item, node, &meta["media"][&node.id]);
        }
    }
    let mut paths = HashMap::new();
    for item in scene["elements"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| kind(v) == "image")
    {
        let Some(fid) = item["fileId"].as_str() else {
            continue;
        };
        let reference = if let Some(n) = by_node.get(id(item))
            && let NodeKind::File { file, subpath } = &n.kind
        {
            Some((file.as_str(), subpath.as_deref()))
        } else {
            tag(item)
                .and_then(|t| t["background"].as_str())
                .map(|s| (s, None))
        };
        if let Some((path, fragment)) = reference {
            paths.insert(
                fid.to_owned(),
                (path.to_owned(), fragment.map(str::to_owned)),
            );
        }
    }
    let aliases = Aliases::prepare(&mut scene)?;
    for (original, alias) in aliases.files {
        if let Some(value) = equations.remove(&original) {
            equations.insert(alias.clone(), value);
        }
        if let Some(value) = paths.remove(&original) {
            paths.insert(alias, value);
        }
    }
    let mut index: [Vec<(String, String)>; 3] = Default::default();
    let mut used = HashSet::new();
    let text_links = idx.fields(TEXT);
    let element_links = idx.fields(LINKS);
    let inline: HashSet<_> = scene["files"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, v)| v["dataURL"].is_string())
        .map(|(k, _)| k.clone())
        .collect();
    let tracked: HashSet<_> = meta["tracked"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let Some(items) = scene["elements"].as_array_mut() else {
        return Err("Drawing 无法生成元素数组".into());
    };
    for item in items {
        if item["isDeleted"] == true {
            continue;
        }
        let key = id(item).to_string();
        if kind(item) == "text" {
            let body = text(item).to_owned();
            let rendered = &meta["display"][&key];
            if rendered["source"] == body {
                item["originalText"] = rendered["originalText"].clone();
                item["text"] = rendered["text"].clone();
            }
            item["rawText"] = json!(body);
            if index::safe_body(&body) {
                index[TEXT].push((key.clone(), body));
            }
        }
        let current_id = item["fileId"].as_str().unwrap_or_default();
        let old = embedded.get(current_id);
        let changed = equations
            .get(current_id)
            .is_some_and(|s| old.is_none_or(|prev| s != &prev.replace("\r\n", "\n")))
            || paths.get(current_id).is_some_and(|(path, fragment)| {
                old.is_some_and(|prev| index::rename(prev, path, fragment.as_deref()) != **prev)
            });
        update_revision(item, &meta["revisions"][&key], changed);
        if let Some(url) = item["link"].as_str().filter(|s| !s.is_empty()) {
            // 2.6.0 的自动化可把 embeddable 链接写入 Text Elements。沿用已有索引类型；
            // 新建与旧路径占位迁移统一使用 Element Links。
            let playable = kind(item) == "embeddable" && media::wiki(url).is_some();
            if playable
                && !element_links.contains_key(key.as_str())
                && text_links
                    .get(key.as_str())
                    .is_some_and(|raw| media::wiki(raw).is_some())
            {
                index[TEXT].push((key, url.into()));
            } else if playable || meta["unindexedLinks"][&key] != url {
                index[LINKS].push((key, url.into()));
            }
        }
        if let Some(fid) = item["fileId"].as_str()
            && used.insert(fid.to_owned())
        {
            if let Some(value) = equations.remove(fid) {
                index[FILES].push((fid.to_owned(), value));
                continue;
            }
            let Some((path, fragment)) = paths.get(fid) else {
                continue;
            };
            let value = if let Some(raw) = embedded
                .get(fid)
                .filter(|raw| index::equation(raw).is_none())
            {
                if index::vault_link(raw).is_none() {
                    continue;
                }
                index::rename(raw, path, fragment.as_deref())
            } else {
                // 合成文件名来自 EX 的原生 files，不能虚构同名的 Vault 附件。
                if path.starts_with("rune-media/excalidraw-") && inline.contains(fid)
                    || path.contains("://")
                {
                    continue;
                }
                format!("[[{path}{}]]", fragment.as_deref().unwrap_or_default())
            };
            if value.contains(['\r', '\n']) {
                return Err("嵌入文件名不能含换行".into());
            }
            index[FILES].push((fid.to_owned(), value));
        }
    }
    let before = idx.render(index, &tracked, layout.newline, has_mermaid)?;
    let output = layout.render(before, &scene, compressed)?;
    Layout::parse(&output)?;
    Ok(output)
}
