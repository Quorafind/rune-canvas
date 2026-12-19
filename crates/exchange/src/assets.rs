use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use canvas_schema::{Canvas, Extensions, NodeKind};
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hasher};
use std::path::Path;

const MAX_BYTES: usize = 32 * 1024 * 1024;
const TOTAL: usize = 4 * MAX_BYTES;
const TYPES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpeg", "image/jpeg"),
    ("jpg", "image/jpeg"),
    ("webp", "image/webp"),
    ("gif", "image/gif"),
    ("bmp", "image/bmp"),
    ("avif", "image/avif"),
    ("svg", "image/svg+xml"),
];

pub fn image_mime(file: &str) -> Option<&'static str> {
    let ext = Path::new(file).extension()?.to_str()?;
    TYPES
        .iter()
        .find(|(k, _)| ext.eq_ignore_ascii_case(k))
        .map(|(_, m)| *m)
}

pub(crate) fn filename(index: usize, file: &Value) -> String {
    // 原 fileId 完全不可信，不能用于生成磁盘路径。
    let mime = file["mimeType"].as_str().unwrap_or_default();
    let ext = TYPES
        .iter()
        .find(|(_, v)| *v == mime)
        .map_or("png", |(ext, _)| *ext);
    format!("rune-media/excalidraw-{index}.{ext}")
}

pub(crate) fn reference(node: &Node) -> Option<&str> {
    match &node.kind {
        NodeKind::File { file, .. }
        | NodeKind::Group {
            background: Some(file),
            ..
        } => Some(file),
        _ => None,
    }
}

/// 已校验 MIME 与大小的 data URL 借用视图，避免 Web 层跨边界反复编解码。
pub fn embedded_data_urls(canvas: &Canvas) -> Result<Vec<(&str, &str)>, String> {
    let Some(meta) = foreign(canvas) else {
        return Ok(Vec::new());
    };
    let files = &meta["header"]["files"];
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut bytes = 0;
    for file in canvas.nodes().iter().filter_map(reference) {
        let Some(mime) = image_mime(file) else {
            continue;
        };
        let Some(id) = meta["images"][file].as_str() else {
            continue;
        };
        if !seen.insert(file) {
            continue;
        }
        let Some(url) = files[id]["dataURL"].as_str() else {
            continue;
        };
        let data = url
            .strip_prefix(&format!("data:{mime};base64,"))
            .ok_or_else(|| format!("内嵌图片类型与 {file} 不匹配"))?;
        if data.len() > MAX_BYTES.div_ceil(3) * 4 {
            return Err(format!("内嵌图片 {file} 超过 32 MiB"));
        }
        let size = (data.len() / 4 * 3).saturating_sub(if data.ends_with("==") {
            2
        } else if data.ends_with('=') {
            1
        } else {
            0
        });
        bytes += size;
        if size > MAX_BYTES || bytes > TOTAL {
            return Err("内嵌图片超过单张 32 MiB 或总计 128 MiB 限制".into());
        }
        result.push((file, url));
    }
    Ok(result)
}

/// 调用方负责文件目录与命名冲突检查。返回的引用只用作映射键，不可信任为磁盘路径。
pub fn embedded_images(canvas: &Canvas) -> Result<Vec<(String, Vec<u8>)>, String> {
    embedded_data_urls(canvas)?
        .into_iter()
        .map(|(file, url)| {
            let data = url.split_once(',').map_or("", |(_, contents)| contents);
            let decoded = STANDARD
                .decode(data)
                .map_err(|e| format!("内嵌图片 {file} 的 Base64 无效，{e}"))?;
            Ok((file.to_owned(), decoded))
        })
        .collect()
}

/// 调用方重新定位附件时同步修改路径和 fileId 的索引，保留原始文件元数据。
pub fn remap_images(canvas: &mut Canvas, renamed: &HashMap<String, String>) {
    markdown::remap(canvas, renamed);
    for node in canvas.nodes.iter_mut().flatten() {
        if let Some(entry) = node.extra.get_mut(EMBED_KEY)
            && entry["type"] == "pdf"
            && let NodeKind::File { file, .. } = &node.kind
        {
            entry["file"] = json!(renamed.get(file).unwrap_or(file));
        }
    }
    let Some(images) = canvas
        .extra
        .get_mut(FOREIGN)
        .and_then(|m| m.get_mut("images"))
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    *images = std::mem::take(images)
        .into_iter()
        .map(|(path, id)| (renamed.get(&path).cloned().unwrap_or(path), id))
        .collect();
}

/// 已经将附件写入本地后，移除冗余的内嵌副本。原始 fileId、时间戳、未知字段仍会保留。
pub fn strip_embedded_images(canvas: &mut Canvas) {
    // 公式和 PDF 页不是可提取的本地图像。只剥离宿主实际可读到的位图，
    // 避免删除第三方保存的专有图元预览。
    let protected: HashSet<&str> = canvas
        .nodes
        .iter()
        .flatten()
        .filter(|n| n.extra.contains_key(EMBED_KEY))
        .filter_map(|n| element(n)?["fileId"].as_str())
        .collect();
    let Some(meta) = canvas.extra.get_mut(FOREIGN).filter(|m| m["version"] == 1) else {
        return;
    };
    let Some(paths) = meta["images"].as_object() else {
        return;
    };
    let ids: Vec<String> = paths
        .values()
        .filter_map(|v| {
            v.as_str()
                .filter(|id| !protected.contains(id))
                .map(str::to_owned)
        })
        .collect();
    for id in ids {
        if let Some(item) = meta
            .get_mut("header")
            .and_then(|h| h.get_mut("files"))
            .and_then(|files| files.get_mut(&id))
            .and_then(Value::as_object_mut)
        {
            item.shift_remove("dataURL");
        }
    }
}

/// 每个源只编码一次，同图引用共享 fileId。
pub(crate) struct Images<'a, F> {
    load: F,
    total: usize,
    previous: Option<&'a Value>,
    cache: HashMap<String, Option<String>>,
    md: bool,
    reserved: HashSet<String>,
    assigned: HashMap<String, Embed>,
}

impl<'a, F: FnMut(&str) -> Result<Option<Vec<u8>>, String>> Images<'a, F> {
    pub fn new(canvas: &'a Canvas, load: F, md: bool) -> Self {
        Self {
            load,
            total: 0,
            previous: foreign(canvas).map(|m| &m["images"]),
            cache: HashMap::new(),
            assigned: HashMap::new(),
            md,
            reserved: if md {
                canvas
                    .nodes()
                    .iter()
                    .filter_map(|n| element(n)?["fileId"].as_str().map(str::to_owned))
                    .collect()
            } else {
                HashSet::new()
            },
        }
    }

    fn next_id(&mut self, files: &Extensions) -> String {
        let mut serial = files.len() + self.reserved.len();
        loop {
            let id = if self.md {
                format!("{serial:040x}")
            } else {
                format!("rune-{serial}")
            };
            if !files.contains_key(&id) && self.reserved.insert(id.clone()) {
                return id;
            }
            serial += 1;
        }
    }

    // 文件名相同的 PDF 可以有多个页码和裁剪框。按图元保留身份，不走按路径去重的图片缓存。
    pub fn special_id(&mut self, node: &Node, spec: &Embed, files: &Extensions) -> String {
        if let Some(src) = element(node)
            && id(src) == node.id
            && let Some(fid) = src["fileId"].as_str().filter(|s| !s.is_empty())
            && self
                .assigned
                .get(fid)
                .is_none_or(|previous| previous == spec)
        {
            self.assigned
                .entry(fid.to_owned())
                .or_insert_with(|| spec.clone());
            return fid.to_owned();
        }
        // Obsidian 在整个 Vault 范围缓存公式。不同绘图中的首个公式不能共享固定编号。
        let mut salt = 0u64;
        loop {
            let mut hash = DefaultHasher::new();
            hash.write(node.id.as_bytes());
            hash.write(&salt.to_le_bytes());
            let prefix = hash.finish();
            hash.write_u8(1);
            let middle = hash.finish();
            hash.write_u8(2);
            let generated = format!("{prefix:016x}{middle:016x}{:08x}", hash.finish() as u32);
            if !files.contains_key(&generated) && self.reserved.insert(generated.clone()) {
                return generated;
            }
            salt += 1;
        }
    }

    pub fn add(&mut self, path: &str, files: &mut Extensions) -> Result<Option<String>, String> {
        let mime = image_mime(path);
        let note = self.md
            && Path::new(path).extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("pdf")
            });
        if mime.is_none() && !note {
            return Ok(None);
        };
        if let Some(value) = self.cache.get(path) {
            return Ok(value.clone());
        }
        let prev = self
            .previous
            .and_then(|map| map[path].as_str())
            .map(str::to_owned);
        let id = if let Some(mime) = mime
            && let Some(bytes) = (self.load)(path)?
        {
            self.total = self.total.saturating_add(bytes.len());
            if bytes.len() > MAX_BYTES || self.total > TOTAL {
                return Err("内嵌图片超过单张 32 MiB 或总计 128 MiB 限制".into());
            }
            let id = prev.unwrap_or_else(|| self.next_id(files));
            let item = files
                .entry(id.clone())
                .or_insert_with(|| json!({"id":id,"created":1,"mimeType":mime}));
            if !item.is_object() {
                return Err("无效的 Excalidraw 图片记录".into());
            }
            item["dataURL"] = json!(format!("data:{mime};base64,{}", STANDARD.encode(bytes)));
            Some(id)
        } else if self.md {
            Some(prev.unwrap_or_else(|| self.next_id(files)))
        } else {
            prev.filter(|id| files.get(id).is_some_and(|v| v["dataURL"].is_string()))
        };
        self.cache.insert(path.to_string(), id.clone());
        Ok(id)
    }
}
