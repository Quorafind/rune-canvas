//! 不信任文档里的路径。只允许相对引用；用户直接选择的本地文件可导入到 assets。

use super::{
    Attachment, Drawing, Links, Session, content, editable_text, is_base, is_canvas, is_draw_file,
    is_pdf, nested,
};
use media_engine::MediaKind;
use std::{
    fs,
    io::{self, Read, Seek},
    path::{Component, Path, PathBuf, Prefix},
};
use tempfile::NamedTempFile;

pub(super) fn extension(path: &Path, ext: &str) -> bool {
    path.extension()
        .is_some_and(|s| s.eq_ignore_ascii_case(ext))
}

pub(super) fn checked_metadata(path: &Path) -> io::Result<fs::Metadata> {
    let info = path.symlink_metadata()?;
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        // 同时拒绝目录联接点等重解析点，避免只拦截普通符号链接。
        info.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let linked = info.is_symlink();
    if linked {
        return Err(io::Error::other("不能通过链接访问文档或附件"));
    }
    Ok(info)
}

pub(super) fn attachment(root: &Path, reference: &str) -> io::Result<PathBuf> {
    // 在所有平台识别两种分隔符，拒绝 UNC、盘符、设备路径、URL 和 NTFS 数据流。
    if reference.starts_with(['/', '\\']) || reference.contains([':', '\0']) {
        return Err(io::Error::other("只允许画布目录内的相对路径"));
    }
    let mut path = root.to_owned();
    for part in reference.split(['/', '\\']) {
        if matches!(part, "" | ".") {
            continue;
        }
        if part == ".." || cfg!(windows) && part.ends_with([' ', '.']) {
            return Err(io::Error::other("附件路径含非法分量"));
        }
        path.push(part);
        checked_metadata(&path)?;
    }
    let path = path.canonicalize()?;
    if !path.starts_with(root) || !path.is_file() {
        return Err(io::Error::other("附件必须是画布目录内的常规文件"));
    }
    Ok(path)
}

/// Obsidian 的 [[笔记#标题]] 可省略扩展名，库根路径也可能重复画布所在目录的后缀。
/// 始终优先原路径；只在不存在时去掉精确匹配的最长前缀，不向上扫描。
pub(super) fn drawing_attachment(root: &Path, reference: &str) -> io::Result<PathBuf> {
    let lookup = |name: &str| match attachment(root, name) {
        Err(err)
            if err.kind() == io::ErrorKind::NotFound && Path::new(name).extension().is_none() =>
        {
            attachment(root, &format!("{name}.md"))
        }
        other => other,
    };
    let direct = lookup(reference);
    if !matches!(&direct, Err(err) if err.kind() == io::ErrorKind::NotFound) {
        return direct;
    }
    let normalized = reference.replace('\\', "/");
    let name = normalized.strip_prefix("./").unwrap_or(&normalized);
    if name
        .split('/')
        .any(|part| matches!(part, "" | "." | "..") || part.contains([':', '\0']))
    {
        return direct;
    }
    for (offset, _) in name.rmatch_indices('/') {
        if root.ends_with(&name[..offset]) {
            return lookup(&name[offset + 1..]);
        }
    }
    // 原版重新保存可能将目录链接缩写成 [[图片.png]]。只查画布内常见的附件目录，
    // 不遍历其他笔记，多个同名文件时拒绝猜测。仍由 attachment 校验每一层路径。
    if name == reference
        && !name.contains('/')
        && (MediaKind::of(Path::new(name)).is_some()
            || recorder::is_audio(Path::new(name))
            || is_pdf(Path::new(name))
            || is_base(Path::new(name))
            || is_canvas(Path::new(name))
            || is_draw_file(Path::new(name)))
    {
        let mut found = None;
        for folder in ["assets", "media", "attachments", "附件"] {
            match attachment(root, &format!("{folder}/{name}")) {
                Ok(path) if found.as_ref().is_some_and(|first| *first != path) => {
                    return Err(io::Error::other("多个附件同名，请在原版中使用完整相对路径"));
                }
                Ok(path) => found = Some(path),
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
        if let Some(path) = found {
            return Ok(path);
        }
    }
    direct
}

pub(super) fn checked_dir(path: &Path) -> io::Result<PathBuf> {
    check_local(path)?;
    if !checked_metadata(path)?.is_dir() {
        return Err(io::Error::other("附件查找目录必须是本地文件夹"));
    }
    let dir = path.canonicalize()?;
    check_local(&dir)?;
    Ok(dir)
}

pub(super) fn resolve_attachment(
    dir: &Path,
    asset_root: Option<&Path>,
    reference: &str,
    drawing: bool,
) -> io::Result<PathBuf> {
    let find = |root: &Path| {
        if drawing {
            drawing_attachment(root, reference)
        } else {
            attachment(root, reference)
        }
    };
    let primary = find(dir);
    if matches!(&primary, Err(err) if err.kind() == io::ErrorKind::NotFound)
        && let Some(root) = asset_root
        && root != dir
    {
        return find(root);
    }
    primary
}

pub(super) fn check_local(path: &Path) -> io::Result<()> {
    if let Some(Component::Prefix(prefix)) = path.components().next()
        && !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
    {
        return Err(io::Error::other("不支持网络共享或设备路径"));
    }
    let has_stream = path.components().any(
        |part| matches!(part, Component::Normal(name) if name.as_encoded_bytes().contains(&b':')),
    );
    if path.as_os_str().as_encoded_bytes().starts_with(b"//") || has_stream {
        return Err(io::Error::other("不能使用网络或数据流路径"));
    }
    Ok(())
}

/// 文件选择、拖入、Web 解包和另存共同使用的预检，页树与裁剪区域由 PDF 渲染器验证。
pub(super) fn pdf_header(bytes: &[u8]) -> io::Result<()> {
    if matches!(
        bytes.strip_prefix(b"%PDF-"),
        Some([b'0'..=b'9', b'.', b'0'..=b'9', ..])
    ) {
        Ok(())
    } else {
        Err(io::Error::other("PDF 文件头无效"))
    }
}

pub(super) fn validate_attachment(path: PathBuf) -> io::Result<PathBuf> {
    if is_pdf(&path) {
        source(&path)
            .map_err(|err| io::Error::other(format!("{} · {err}", super::display_path(&path))))?;
    }
    Ok(path)
}

/// 只打开本会话已验证的规范路径。导出前重新检查，避免被换成目录或链接。
pub(super) fn source(path: &Path) -> io::Result<fs::File> {
    if !checked_metadata(path)?.is_file() || path.canonicalize()? != path {
        return Err(io::Error::other(format!(
            "附件已变更 {}",
            super::display_path(path)
        )));
    }
    let mut file = fs::File::open(path)?;
    if is_pdf(path) {
        let mut header = [0; 8];
        file.read_exact(&mut header)
            .map_err(|err| io::Error::other(format!("无法读取 PDF 文件头 · {err}")))?;
        pdf_header(&header)?;
        file.rewind()?;
    }
    Ok(file)
}

/// 大型 Excalidraw 可能附带上百 MiB 的图片，冲突检查不再分配整个文件。
pub(super) fn matches_disk(path: &Path, expected: &[u8]) -> io::Result<bool> {
    let mut file = source(path)?;
    if file.metadata()?.len() != expected.len() as u64 {
        return Ok(false);
    }
    let mut buffer = [0; 32 * 1024];
    for chunk in expected.chunks(buffer.len()) {
        let part = &mut buffer[..chunk.len()];
        file.read_exact(part)?;
        if part != chunk {
            return Ok(false);
        }
    }
    Ok(file.read(&mut buffer[..1])? == 0)
}

/// `截图.canvas.png` 里的 `.canvas` 来自 Obsidian 画布粘贴，不属于图片标题。
fn image_stem(name: &str) -> &str {
    let lower = name.to_ascii_lowercase();
    for suffix in [".canvas", ".excalidraw"] {
        if lower.ends_with(suffix) {
            return &name[..name.len() - suffix.len()];
        }
    }
    name
}

/// 始终只取最后一段，隔离 Excalidraw 的不可信文件名和外部卷上的特殊字符。
fn filename(name: &str) -> (String, String) {
    let base = Path::new(name.rsplit(['/', '\\']).next().unwrap_or_default());
    let pdf = is_pdf(base);
    let sanitize = |s: &str| {
        s.chars()
            .map(|c| {
                if c.is_control()
                    || "<>:\"/\\|?*".contains(c)
                    || pdf && matches!(c, '#' | '[' | ']')
                {
                    '_'
                } else {
                    c
                }
            })
            .collect::<String>()
    };
    let raw = base
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let raw = if is_draw_file(base) {
        Path::new(raw)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(raw)
    } else if MediaKind::of(base) == Some(MediaKind::Image) {
        // Obsidian 粘贴的图片可能带 xxx.canvas.png 这类画布后缀，附件名只保留标题。
        image_stem(raw)
    } else {
        raw
    };
    let mut stem = sanitize(raw.trim_matches([' ', '.']))
        .chars()
        .take(48)
        .collect::<String>();
    let first = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if stem.is_empty()
        || matches!(first.as_str(), "CON" | "AUX" | "NUL" | "PRN")
        || (first.len() == 4 && (first.starts_with("COM") || first.starts_with("LPT")))
    {
        stem.insert_str(0, "file-");
    }
    // 冲突编号放在双后缀之前，保证改名后仍能识别为绘图附件。
    let ext = if is_draw_file(base) {
        base.to_string_lossy()[raw.len()..].to_owned()
    } else {
        base.extension()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .map_or_else(String::new, |s| {
                format!(".{}", sanitize(s).chars().take(12).collect::<String>())
            })
    };
    (stem, ext)
}

pub(super) fn asset_dir(dir: &Path) -> io::Result<PathBuf> {
    if !checked_metadata(dir)?.is_dir() || dir.canonicalize()? != dir {
        return Err(io::Error::other("画布目录已更改"));
    }
    let folder = dir.join("assets");
    match fs::create_dir(&folder) {
        Err(err) if err.kind() != io::ErrorKind::AlreadyExists => return Err(err),
        _ => {}
    }
    let info = checked_metadata(&folder)?;
    let folder = folder.canonicalize()?;
    if !info.is_dir() || folder.parent() != Some(dir) {
        return Err(io::Error::other("assets 必须是本地目录"));
    }
    Ok(folder)
}

/// 流式复制大附件。同一文件夹内临时落盘，再以不覆盖的方式提交，避免写出半个附件。
pub(super) fn store(
    dir: &Path,
    name: &str,
    mut reader: impl Read,
    reserved: &Links,
) -> io::Result<(String, PathBuf)> {
    let folder = asset_dir(dir)?;
    let prefix = folder.file_name().unwrap_or_default().to_string_lossy();
    let mut temp = NamedTempFile::new_in(&folder)?;
    io::copy(&mut reader, &mut temp)?;
    temp.as_file().sync_all()?;
    let mut temp = temp.into_temp_path();
    let (stem, ext) = filename(name);
    for n in 1..=9999 {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!("-{n}")
        };
        let leaf = format!("{stem}{suffix}{ext}");
        let file = format!("{prefix}/{leaf}");
        let path = folder.join(&leaf);
        if reserved.contains_key(&file) || path.symlink_metadata().is_ok() {
            continue;
        }
        match temp.persist_noclobber(&path) {
            Ok(()) => return Ok((file, path.canonicalize()?)),
            Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists => temp = err.path,
            Err(err) => return Err(err.error),
        }
    }
    Err(io::Error::other("同名附件过多，请先重命名"))
}

fn supported_attachment_path(path: &Path) -> bool {
    is_canvas(path)
        || is_draw_file(path)
        || editable_text(path)
        || MediaKind::of(path).is_some()
        || recorder::is_audio(path)
        || is_pdf(path)
}

fn collect_folder_files(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) -> io::Result<()> {
    const MAX_DEPTH: usize = 6;
    const MAX_FILES: usize = 200;
    if depth > MAX_DEPTH || out.len() >= MAX_FILES {
        return Ok(());
    }
    let mut entries: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .collect();
    entries.sort();
    for path in entries {
        if out.len() >= MAX_FILES {
            break;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = checked_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            collect_folder_files(&path, out, depth + 1)?;
        } else if meta.is_file() && supported_attachment_path(&path) {
            out.push(path);
        }
    }
    Ok(())
}

fn dropped_file(path: &Path) -> io::Result<PathBuf> {
    check_local(path)?;
    if !path.is_absolute()
        || !checked_metadata(path)?.is_file()
        || !supported_attachment_path(path)
    {
        return Err(io::Error::other(format!(
            "请选择本地图片、音视频、PDF、Markdown、.base、.draw.json 或 .canvas 文件，收到 {}",
            super::display_path(path)
        )));
    }
    let path = path.canonicalize()?;
    check_local(&path)?;
    validate_attachment(path)
}

impl Session {
    #[cfg(test)]
    pub(super) fn attach(&mut self, paths: Vec<PathBuf>) -> io::Result<Vec<Attachment>> {
        self.attach_batch(paths).map(|b| b.files)
    }

    pub(super) fn attach_batch(&mut self, paths: Vec<PathBuf>) -> io::Result<super::AttachBatch> {
        let mut expanded = Vec::new();
        let mut folder_names = Vec::new();
        for path in paths {
            check_local(&path)?;
            if !path.is_absolute() {
                return Err(io::Error::other(format!(
                    "附件路径必须为绝对路径：{}",
                    super::display_path(&path)
                )));
            }
            let meta = checked_metadata(&path)?;
            if meta.is_dir() {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    folder_names.push(name.to_owned());
                }
                let mut collected = Vec::new();
                collect_folder_files(&path, &mut collected, 0)?;
                for file in collected {
                    let canonical = file.canonicalize()?;
                    check_local(&canonical)?;
                    if self.path.as_ref() != Some(&canonical) {
                        expanded.push(validate_attachment(canonical)?);
                    }
                }
            } else {
                expanded.push(dropped_file(&path)?);
            }
        }
        if expanded.is_empty() {
            return Err(io::Error::other("所选文件夹中没有可插入的笔记、画布或媒体文件"));
        }
        let files = expanded
            .into_iter()
            .map(|path| self.attach_one(path))
            .collect::<io::Result<Vec<_>>>()?;
        let folder_label = if folder_names.len() == 1 {
            folder_names.pop()
        } else if folder_names.len() > 1 {
            Some(format!("{} 等 {} 个文件夹", folder_names[0], folder_names.len()))
        } else {
            None
        };
        Ok(super::AttachBatch {
            files,
            folder_label,
        })
    }

    fn attach_one(&mut self, original: PathBuf) -> io::Result<Attachment> {
        if self.path.as_ref() == Some(&original) {
            return Err(io::Error::other("不能将当前画布嵌入自身"));
        }
        let mut drawing = None;
        let relative_in = |base: &Path| {
            original
                .strip_prefix(base)
                .ok()
                .and_then(Path::to_str)
                .map(|s| s.replace('\\', "/"))
                // PDF 页码以 # 分隔。仅新导入且文件名与双链语法冲突时，创建合法命名的副本。
                .filter(|name| !is_pdf(&original) || exchange::Embed::from_pdf(name, None).is_some())
                .filter(|file| {
                    self.attachments
                        .get(file)
                        .is_none_or(|known| known == &original)
                })
                .filter(|file| attachment(base, file).is_ok_and(|p| p == original))
        };
        let (file, path) = if let Some(file) = self.imported.get(&original) {
            let path = validate_attachment(resolve_attachment(
                &self.dir,
                self.asset_root.as_deref(),
                file,
                false,
            )?)?;
            if path != self.attachments[file] {
                return Err(io::Error::other("已导入的附件路径发生变化"));
            }
            (file.clone(), path)
        } else if let Some(file) = relative_in(&self.dir)
            .or_else(|| self.asset_root.as_deref().and_then(relative_in))
        {
            // 画布目录或已设定的附件查找目录内的原有素材直接引用。
            if is_canvas(&original) {
                nested::read_board(&original)?;
            }
            (file, original.clone())
        } else if is_canvas(&original) {
            nested::copy_board(&self.dir, &original)?
        } else {
            let name = original.file_name().unwrap_or_default().to_string_lossy();
            let mut input = source(&original)?;
            if editable_text(&original) || is_draw_file(&original) {
                // 先确认完整 UTF-8，再提交同名保护副本；原文包含 BOM 和原始换行。
                let mut raw = String::new();
                input.read_to_string(&mut raw)?;
                if is_draw_file(&original) {
                    drawing = Some(std::sync::Arc::new(Drawing::parse(content(&raw))?));
                }
                let (file, path) = store(&self.dir, &name, raw.as_bytes(), &self.attachments)?;
                self.originals.insert(path.clone(), raw);
                (file, path)
            } else {
                store(&self.dir, &name, input, &self.attachments)?
            }
        };
        let markdown = if editable_text(&path) || is_draw_file(&path) {
            if !self.originals.contains_key(&path) {
                let mut text = String::new();
                source(&path)?.read_to_string(&mut text)?;
                self.originals.insert(path.clone(), text);
            }
            let raw = content(&self.originals[&path]);
            if is_draw_file(&path) && drawing.is_none() {
                drawing = Some(std::sync::Arc::new(Drawing::parse(raw)?));
            }
            Some(raw.to_owned())
        } else {
            None
        };
        let size = if MediaKind::of(&path) == Some(MediaKind::Image) {
            image::image_dimensions(&path).ok()
        } else {
            drawing.as_ref().map(|d| d.size())
        };
        self.imported.insert(original, file.clone());
        self.attachments.insert(file.clone(), path.clone());
        Ok(Attachment {
            file,
            path,
            markdown,
            drawing,
            size,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasted_image_names_drop_canvas_and_excalidraw_suffixes() {
        assert_eq!(filename("截图.canvas.png").0, "截图");
        assert_eq!(filename("草稿.v2.canvas.webp").0, "草稿.v2");
        assert_eq!(filename("绘图.excalidraw.png").0, "绘图");
        // 普通笔记里的 .canvas 是标题的一部分，不做清理。
        assert_eq!(filename("普通.canvas.md").0, "普通.canvas");
    }
}
