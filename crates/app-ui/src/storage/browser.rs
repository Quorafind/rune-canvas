//! Web 单文件只把附件解到会话临时目录。桌面另存为时由 export 迁移到目标目录。

use super::{Canvas, Files, MAX_CANVAS_DEPTH, NodeKind, Session, content, is_canvas, nested};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use canvas_schema::Extensions;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs, io,
    path::{Path, PathBuf},
};

const KEY: &str = "runeBrowser";
const BUDGET: usize = 96 * 1024 * 1024;

pub(super) struct Bundle {
    excalidraw: bool,
    markdown: bool,
    notes: HashMap<PathBuf, String>,
    note_budget: usize,
}

fn header(canvas: &mut Canvas, excalidraw: bool) -> Option<&mut Extensions> {
    if excalidraw {
        canvas
            .extra
            .get_mut("runeExcalidraw")?
            .get_mut("header")?
            .as_object_mut()
    } else {
        Some(&mut canvas.extra)
    }
}

fn valid_media(name: &str, mime: &str) -> bool {
    if super::is_draw_file(Path::new(name)) {
        return matches!(
            mime,
            "application/json" | "text/json" | "text/plain" | "application/octet-stream"
        );
    }
    if let Some(image) = exchange::image_mime(name) {
        return mime == image;
    }
    let ext = Path::new(name)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    matches!(
        (ext.as_str(), mime),
        ("md", "text/markdown" | "text/plain")
            | (
                "canvas",
                "application/json"
                    | "application/x-json-canvas"
                    | "application/canvas+json"
                    | "text/json"
                    | "text/plain"
                    | "application/octet-stream"
            )
            | (
                "base",
                "text/yaml"
                    | "application/yaml"
                    | "text/x-yaml"
                    | "application/x-yaml"
                    | "text/plain"
                    | "text/markdown"
                    | "application/octet-stream"
            )
            | ("pdf", "application/pdf")
            | ("weba", "audio/webm")
            | ("ogg" | "oga" | "opus", "audio/ogg" | "audio/opus")
            | ("m4a", "audio/mp4" | "audio/x-m4a")
            | ("wav", "audio/wav" | "audio/x-wav")
            | ("mp3", "audio/mpeg")
            | ("aac", "audio/aac")
            | ("flac", "audio/flac")
            | ("aif" | "aiff", "audio/aiff" | "audio/x-aiff")
            | ("mp4" | "m4v", "video/mp4" | "video/x-m4v")
            | ("webm", "video/webm")
            | ("mov", "video/quicktime")
            | ("mkv", "video/x-matroska")
            | ("avi", "video/x-msvideo")
            | ("mpg" | "mpeg", "video/mpeg")
            | ("ts", "video/mp2t")
            | ("tiff" | "tif", "image/tiff")
            | ("ico", "image/x-icon" | "image/vnd.microsoft.icon")
    )
}

fn limit() -> io::Error {
    io::Error::other("Web 画布内嵌附件合计超过 96 MiB")
}

fn decode(name: &str, data: &Value, remaining: &mut usize) -> io::Result<Vec<u8>> {
    let invalid = || io::Error::other(format!("无效的 Web 附件或 MIME 类型不匹配 · {name}"));
    if name.split('/').any(|s| {
        s.is_empty()
            || matches!(s, "." | "..")
            || s.ends_with([' ', '.'])
            || s.chars()
                .any(|c| c.is_control() || r#"<>:"\|?*"#.contains(c))
    }) {
        return Err(invalid());
    }
    let (mime, encoded) = data
        .as_str()
        .and_then(|s| s.strip_prefix("data:"))
        .and_then(|s| s.split_once(";base64,"))
        .ok_or_else(invalid)?;
    if !valid_media(name, mime) {
        return Err(invalid());
    }
    if encoded.len() > remaining.div_ceil(3) * 4 {
        return Err(limit());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    *remaining = remaining.checked_sub(bytes.len()).ok_or_else(limit)?;
    if super::is_pdf(Path::new(name)) {
        super::assets::pdf_header(&bytes)?;
    }
    if super::editable_text(Path::new(name)) {
        std::str::from_utf8(&bytes).map_err(io::Error::other)?;
    }
    Ok(bytes)
}

impl Session {
    pub(super) fn extract_browser(&mut self, excalidraw: bool) -> io::Result<()> {
        let Some(root) = header(&mut self.canvas, excalidraw) else {
            return Ok(());
        };
        if root.get(KEY).and_then(|m| m["version"].as_u64()) != Some(1) {
            return Ok(());
        }
        let manifest = root.shift_remove(KEY).unwrap_or_default();
        let files = manifest["files"]
            .as_object()
            .ok_or_else(|| io::Error::other("Web 画布缺少附件表"))?;
        let mut refs: HashMap<String, Vec<&str>> = HashMap::new();
        for node in self.canvas.nodes() {
            let file = match &node.kind {
                NodeKind::File { file, .. }
                | NodeKind::Group {
                    background: Some(file),
                    ..
                } => file,
                _ => continue,
            };
            refs.entry(nested::key(file)).or_default().push(file);
        }
        // EX 原生图片优先，且与 Web 附件共享总预算。
        let mut remaining = BUDGET;
        for native in self.attachments.values() {
            remaining = remaining
                .checked_sub(native.metadata()?.len() as usize)
                .ok_or_else(limit)?;
        }
        let dir = match &self.temporary {
            Some(work) => work.path().canonicalize()?,
            None => self
                .temporary
                .insert(tempfile::tempdir()?)
                .path()
                .canonicalize()?,
        };
        let mut notes = HashMap::new();
        let mut note_bytes = 0;
        let dir = dir.join("portable");
        fs::create_dir(&dir)?;
        // 清单是全局相对路径表，子图内部的引用则从各自目录开始。只解包可达的文件。
        let mut seen: HashSet<String> = refs.keys().cloned().collect();
        let mut queue: VecDeque<_> = seen.iter().map(|name| (name.clone(), 0usize)).collect();
        while let Some((name, owner_depth)) = queue.pop_front() {
            let Some(data) = files.get(&name) else {
                continue;
            };
            let relative = Path::new(&name);
            if is_canvas(relative) && owner_depth >= MAX_CANVAS_DEPTH {
                continue;
            }
            let bytes = decode(&name, data, &mut remaining)?;
            if is_canvas(relative) {
                let board = nested::parse(std::str::from_utf8(&bytes).map_err(io::Error::other)?)?;
                let prefix = name.rfind('/').map_or("", |i| &name[..=i]);
                for reference in nested::external_refs(&board) {
                    let child = format!("{prefix}{}", nested::key(reference));
                    if files.contains_key(&child) && seen.insert(child.clone()) {
                        queue.push_back((child, owner_depth + 1));
                    }
                }
            }
            let path = nested::write_entry(&dir, relative, bytes.as_slice())?;
            if super::editable_text(&path) {
                note_bytes += bytes.len();
                notes.insert(path.clone(), name.clone());
            }
            for &raw in refs.get(&name).into_iter().flatten() {
                self.attachments
                    .entry(raw.to_owned())
                    .or_insert_with(|| path.clone());
            }
        }
        self.browser = Some(Bundle {
            excalidraw,
            markdown: self.path.as_deref().is_some_and(super::is_excalidraw_md),
            notes,
            note_budget: remaining + note_bytes,
        });
        Ok(())
    }
}

impl Bundle {
    pub(super) fn changed(&self, edits: &Files) -> bool {
        edits.keys().any(|path| self.notes.contains_key(path))
    }

    /// 仅显式保存时恢复原 Web 封装，二进制和未知扩展字段直接沿用原数据。
    pub(super) fn restore(
        &self,
        canvas: &mut Canvas,
        original: &str,
        edits: &[(PathBuf, String, fs::Permissions)],
    ) -> io::Result<()> {
        let drawing;
        let raw = if self.markdown {
            drawing = exchange::excalidraw_md_json(content(original)).map_err(io::Error::other)?;
            drawing.as_str()
        } else {
            content(original)
        };
        let mut root: Value = serde_json::from_str(raw).map_err(io::Error::other)?;
        let mut manifest = root[KEY].take();
        for (path, text, _) in edits {
            if let Some(key) = self.notes.get(path) {
                if text.len() > self.note_budget {
                    return Err(limit());
                }
                let mime = if super::is_base(path) {
                    "text/yaml"
                } else {
                    "text/markdown"
                };
                manifest["files"][key] =
                    Value::String(format!("data:{mime};base64,{}", STANDARD.encode(text)));
            }
        }
        // 编辑后仍应能在相同的解码预算下重新打开，避免写入无法恢复的文档。
        let mut budget = self.note_budget;
        for key in self.notes.values() {
            let encoded = manifest["files"][key]
                .as_str()
                .and_then(|s| s.split_once(','))
                .ok_or_else(|| io::Error::other("Web 笔记内容缺失"))?
                .1;
            let padding = encoded.len() - encoded.trim_end_matches('=').len();
            budget = budget
                .checked_sub(encoded.len() / 4 * 3 - padding)
                .ok_or_else(limit)?;
        }
        header(canvas, self.excalidraw)
            .ok_or_else(|| io::Error::other("缺失 Web 画布文件头"))?
            .insert(KEY.into(), manifest);
        Ok(())
    }
}
