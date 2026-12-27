//! 文件格式转换只在 I/O 线程进行。格式层拿到的是逻辑引用，不能自行打开任意路径。

use super::{
    Canvas, Document, Files, Links, NodeKind, Session, Snapshot, Stroke,
    assets::{attachment, check_local, drawing_attachment, extension, matches_disk, source, store},
    editable_note, is_board, is_canvas, is_excalidraw_md, nested,
};
use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

fn destination(path: &Path) -> io::Result<PathBuf> {
    check_local(path)?;
    let mut path = std::path::absolute(path)?;
    if path.extension().is_none() {
        path.set_extension("canvas");
    }
    if !is_board(&path) {
        return Err(io::Error::other(
            "文件名应以 .canvas、.excalidraw 或 .excalidraw.md 结尾",
        ));
    }
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::other("请选择文件名和保存目录"));
    };
    let path = parent.canonicalize()?.join(name);
    check_local(&path)?;
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(path),
        Err(e) => Err(e),
        Ok(_) => Err(io::Error::other("目标已存在，请选择新文件名")),
    }
}

/// 相同笔迹反复保存时复用同一份 SVG，先比对内容，避免覆盖同名用户文件。
fn ink_preview(dir: &Path, svg: &str, links: &Links) -> io::Result<String> {
    let mut hash = DefaultHasher::new();
    svg.hash(&mut hash);
    let name = format!("ink-{:016x}.svg", hash.finish());
    let key = format!("assets/{name}");
    if let Ok(path) = attachment(dir, &key)
        && matches_disk(&path, svg.as_bytes())?
    {
        return Ok(key);
    }
    store(dir, &name, svg.as_bytes(), links).map(|(file, _)| file)
}

/// 与 exchange 的单张上限保持一致，避免先分配一个完整的超大文件。
fn image_bytes(path: &Path) -> io::Result<Vec<u8>> {
    const MAX: usize = 32 * 1024 * 1024;
    let mut bytes = Vec::new();
    source(path)?.take(MAX as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX {
        return Err(io::Error::other("单张内嵌图片不能超过 32 MiB"));
    }
    Ok(bytes)
}

#[cfg(test)]
pub(super) fn encode(
    path: &Path,
    canvas: &Canvas,
    strokes: &[Stroke],
    links: &Links,
) -> io::Result<String> {
    encode_with_root(path, canvas, strokes, links, None)
}

pub(super) fn encode_with_root(
    path: &Path,
    canvas: &Canvas,
    strokes: &[Stroke],
    links: &Links,
    asset_root: Option<&Path>,
) -> io::Result<String> {
    let markdown = is_excalidraw_md(path);
    if markdown || extension(path, "excalidraw") {
        let load = |name: &str| {
            let Some(file) = links.get(name) else {
                return Ok(None);
            };
            // 保持 Obsidian 的相对附件引用。仅临时解出的原生图片需要重新嵌入 Drawing。
            let in_dir = path
                .parent()
                .is_some_and(|dir| drawing_attachment(dir, name).is_ok_and(|p| p == *file));
            let in_root =
                asset_root.is_some_and(|root| drawing_attachment(root, name).is_ok_and(|p| p == *file));
            if markdown && (in_dir || in_root) {
                return Ok(None);
            }
            image_bytes(file)
                .map(Some)
                .map_err(|err| format!("无法嵌入 {name} · {err}"))
        };
        return if markdown {
            exchange::to_excalidraw_md_with_images(canvas, load)
        } else {
            exchange::to_excalidraw_with_images(canvas, load)
        }
        .map_err(io::Error::other);
    }
    if let Some((rect, svg)) = ink::svg(strokes) {
        let dir = path
            .parent()
            .ok_or_else(|| io::Error::other("无法定位笔迹目录"))?;
        let file = ink_preview(dir, &svg, links)?;
        let mut copy = canvas.clone();
        ink::add_svg_proxy(&mut copy, rect, file);
        return copy.to_json().map_err(io::Error::other);
    }
    canvas.to_json().map_err(io::Error::other)
}

impl Session {
    pub(super) fn extract_images(&mut self) -> io::Result<()> {
        let images = exchange::embedded_images(&self.canvas).map_err(io::Error::other)?;
        if images.is_empty() {
            return Ok(());
        }
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        for (file, bytes) in images {
            let (_, path) = store(&dir, &file, bytes.as_slice(), &self.attachments)?;
            self.attachments.insert(file, path);
        }
        self.temporary = Some(scratch);
        // 画布快照会送往 UI，避免每次编辑都复制整批 base64 数据。
        exchange::strip_embedded_images(&mut self.canvas);
        Ok(())
    }

    /// 能嵌入 Excalidraw 的图片交给编码器；视频、录音和跨目录的其他附件随文件复制。
    /// 修改过的 Markdown 另写副本，不向原文档回写未保存的改动。
    fn relocate(
        &self,
        canvas: &mut Canvas,
        edits: &Files,
        dir: &Path,
        target: &Path,
    ) -> io::Result<Links> {
        let mut links = Links::new();
        let embed = extension(target, "excalidraw");
        let markdown = is_excalidraw_md(target);
        let mut moved: HashMap<&Path, String> = HashMap::new();
        let mut renamed = HashMap::new();
        let from_embedded =
            self.browser.is_none() && self.path.is_some() && self.temporary.is_some();
        for node in canvas.nodes.iter_mut().flatten() {
            let file = match &mut node.kind {
                NodeKind::File { file, .. }
                | NodeKind::Group {
                    background: Some(file),
                    ..
                } => file,
                _ => continue,
            };
            let Some(path) = self.attachments.get(file) else {
                continue;
            };
            if let Some(key) = moved.get(path.as_path()) {
                renamed.insert(file.clone(), key.clone());
                file.clone_from(key);
                continue;
            }
            let note = edits.get(path);
            let is_image = exchange::image_mime(file).is_some();
            if embed && is_image {
                links.insert(file.clone(), path.clone());
                continue;
            }
            if markdown && note.is_none() && drawing_attachment(dir, file).is_ok_and(|p| p == *path)
            {
                links.insert(file.clone(), path.clone());
                continue;
            }
            // 跨目录复制时还原省略的 .md 后缀，以便独立的 JSON Canvas 读取器定位笔记。
            let filename = if note.is_none()
                && dir == self.dir
                && drawing_attachment(dir, file).is_ok_and(|p| p == *path)
                && let Ok(local) = path.strip_prefix(dir)
                && let Some(local) = local.to_str()
                && attachment(dir, file).is_err()
            {
                local.replace('\\', "/")
            } else if editable_note(path) && !extension(Path::new(file), "md") {
                format!("{file}.md")
            } else {
                file.clone()
            };
            // 原目录内的 .canvas → .excalidraw → .canvas 应继续引用原图。
            if note.is_none()
                && let Ok(existing) = attachment(dir, &filename)
                && (existing == *path
                    || from_embedded && is_image && matches_disk(&existing, &image_bytes(path)?)?)
            {
                if !markdown && *file != filename {
                    renamed.insert(file.clone(), filename.clone());
                    *file = filename;
                }
                links.insert(file.clone(), existing);
                continue;
            }
            let (key, target) = if let Some(text) = note {
                store(dir, &filename, text.as_bytes(), &links)?
            } else if is_canvas(path) {
                nested::copy_board(dir, path)?
            } else {
                store(dir, &filename, source(path)?, &links)?
            };
            links.insert(key.clone(), target);
            moved.insert(path, key.clone());
            renamed.insert(file.clone(), key.clone());
            *file = key;
        }
        // 同步图片 fileId、Embedded Files、PDF 的 runeEmbed.file。保留原始页码和裁剪参数。
        exchange::remap_images(canvas, &renamed);
        Ok(links)
    }

    #[cfg(test)]
    pub(super) fn save_as(&mut self, path: &Path, snapshot: Snapshot) -> io::Result<Document> {
        self.save_as_with_notes(path, snapshot, Files::new(), Links::new())
    }

    pub(super) fn save_as_with_notes(
        &mut self,
        path: &Path,
        snapshot: Snapshot,
        adopted: Files,
        links: Links,
    ) -> io::Result<Document> {
        let Snapshot {
            mut canvas,
            markdown,
            strokes,
        } = snapshot;
        let target = destination(path)?;
        let dir = target
            .parent()
            .ok_or_else(|| io::Error::other("无法定位目标目录"))?;
        if let Some(temp) = &self.temporary
            && dir.starts_with(temp.path().canonicalize()?)
        {
            return Err(io::Error::other("请在临时工作目录以外保存画布"));
        }
        canvas.validate().map_err(io::Error::other)?;
        self.write_ink(&mut canvas, &strokes)?;
        self.adopt(&markdown, &adopted, &links)?;
        let notes = self.changed_notes(markdown)?;
        let links = self.relocate(&mut canvas, &notes, dir, &target)?;
        let text = encode_with_root(&target, &canvas, &strokes, &links, self.asset_root.as_deref())?;
        let mut file = NamedTempFile::new_in(dir)?;
        file.write_all(text.as_bytes())?;
        file.as_file().sync_all()?;
        file.persist_noclobber(&target).map_err(|err| err.error)?;
        let (next, document) = Self::load_with_root(&target, self.asset_root.clone()).map_err(|err| {
            io::Error::other(format!(
                "已另存 {}，重新打开失败 · {err}",
                super::display_path(&target)
            ))
        })?;
        *self = next;
        Ok(document)
    }
}
