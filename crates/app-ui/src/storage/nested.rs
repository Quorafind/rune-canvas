//! 嵌套画布按引用复制；不枚举源目录、不改写 JSON，也不跟随符号链接。

use super::{
    Canvas, MAX_CANVAS_DEPTH, NodeKind,
    assets::{asset_dir, attachment, checked_metadata, source},
    content, is_canvas,
};
use std::{
    collections::{HashSet, VecDeque},
    fs,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

pub(super) fn parse(raw: &str) -> io::Result<Canvas> {
    let text = content(raw);
    if text.trim().is_empty() {
        Ok(Canvas::default())
    } else {
        Canvas::from_json(text).map_err(io::Error::other)
    }
}

pub(super) fn read_board(path: &Path) -> io::Result<(String, Canvas)> {
    let mut raw = String::new();
    source(path)?.read_to_string(&mut raw)?;
    let board = parse(&raw)
        .map_err(|e| io::Error::other(format!("{} · {e}", super::display_path(path))))?;
    Ok((raw, board))
}

pub(super) fn key(reference: &str) -> String {
    let normalized = reference.replace('\\', "/");
    normalized
        .strip_prefix("./")
        .unwrap_or(&normalized)
        .to_owned()
}

/// 如果子图本身是 Web 单文件，内嵌资源优先，不读取同名的真实文件。
pub(super) fn external_refs(canvas: &Canvas) -> impl Iterator<Item = &str> {
    let inline = canvas
        .extra
        .get("runeBrowser")
        .filter(|m| m["version"].as_u64() == Some(1))
        .and_then(|m| m["files"].as_object());
    canvas
        .nodes()
        .iter()
        .filter_map(|node| match &node.kind {
            NodeKind::File { file, .. }
            | NodeKind::Group {
                background: Some(file),
                ..
            } => Some(file.as_str()),
            _ => None,
        })
        .filter(move |name| !inline.is_some_and(|files| files.contains_key(&key(name))))
}

/// 在新建的独立目录中严格按相对层级创建文件。路径检查同时适用于不可信的 Web 清单。
pub(super) fn write_entry(
    root: &Path,
    relative: &Path,
    mut input: impl Read,
) -> io::Result<PathBuf> {
    let mut parts = relative.components().peekable();
    let mut target = root.to_owned();
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(io::Error::other("子画布附件路径越界"));
        };
        if name.as_encoded_bytes().contains(&b':') {
            return Err(io::Error::other("不支持子画布数据流路径"));
        }
        target.push(name);
        if parts.peek().is_some() {
            match fs::create_dir(&target) {
                Err(err) if err.kind() != io::ErrorKind::AlreadyExists => return Err(err),
                _ => {}
            }
            if !checked_metadata(&target)?.is_dir() {
                return Err(io::Error::other("子画布附件目录冲突"));
            }
        }
    }
    let mut output = fs::File::create_new(&target)?;
    io::copy(&mut input, &mut output)?;
    output.sync_all()?;
    drop(output);
    let actual = target.canonicalize()?;
    if !actual.starts_with(root) {
        return Err(io::Error::other("子画布附件越界"));
    }
    Ok(actual)
}

/// 一张外部画布独占 assets 下的新目录，原来同名的图片和笔记不会互相覆盖。
pub(super) fn copy_board(dir: &Path, input: &Path) -> io::Result<(String, PathBuf)> {
    let root = input
        .parent()
        .ok_or_else(|| io::Error::other("无法定位子画布目录"))?;
    let work = tempfile::Builder::new()
        .prefix("canvas-")
        .tempdir_in(asset_dir(dir)?)?;
    let target = work.path().canonicalize()?;
    let mut queue = VecDeque::from([(input.to_owned(), 1usize)]);
    let mut seen = HashSet::from([input.to_owned()]);
    // 广度优先，第一次碰到同一画布就是最浅深度；双向引用也只复制一次。
    while let Some((path, depth)) = queue.pop_front() {
        let relative = path.strip_prefix(root).map_err(io::Error::other)?;
        let (raw, canvas) = read_board(&path)?;
        write_entry(&target, relative, raw.as_bytes())?;
        let parent = path
            .parent()
            .ok_or_else(|| io::Error::other("找不到画布所在目录"))?;
        for reference in external_refs(&canvas) {
            // 缺失、越界、网络或链接均不复制，画布原文保留引用供预览提示。
            let Ok(child) = attachment(parent, reference) else {
                continue;
            };
            if !seen.insert(child.clone()) {
                continue;
            }
            if is_canvas(&child) {
                if depth < MAX_CANVAS_DEPTH {
                    queue.push_back((child, depth + 1));
                }
            } else {
                let local = child.strip_prefix(root).map_err(io::Error::other)?;
                write_entry(&target, local, source(&child)?)?;
            }
        }
    }
    let path = target.join(
        input
            .file_name()
            .ok_or_else(|| io::Error::other("缺少子画布文件名"))?,
    );
    let file = path
        .strip_prefix(dir)
        .map_err(io::Error::other)?
        .to_str()
        .ok_or_else(|| io::Error::other("子画布文件名不是 UTF-8"))?
        .replace('\\', "/");
    let _ = work.keep();
    Ok((file, path))
}
