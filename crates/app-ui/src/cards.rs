//! 卡片引用、共享笔记与反向链接。桌面端与 Obsidian 共用 `[[双链]]` 文本语义。

use std::{
    collections::HashSet,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver, TryRecvError},
    thread,
};

use canvas_schema::{Node, NodeKind};

/// 新建的共享笔记：`file` 是相对画布目录的引用，`path` 是规范绝对路径。
pub struct SharedNote {
    pub file: String,
    pub path: PathBuf,
    pub text: String,
}

/// 普通文本卡片才能转成共享笔记；形状文本框与公式/Mermaid 卡片保持原样。
pub fn plain_text(node: &Node) -> Option<&str> {
    if crate::shapes::is_textbox_shape(node) || exchange::embed(node).is_some() {
        return None;
    }
    match &node.kind {
        NodeKind::Text { text } => Some(text),
        _ => None,
    }
}

/// `![[file#subpath]]`；链接卡片直接复制网址，文本卡片需要先转为共享笔记。
pub fn reference_text(node: &Node) -> Result<String, String> {
    match &node.kind {
        NodeKind::File { file, subpath } => {
            if file.is_empty() || file.contains(['[', ']', '#', '|', '\n', '\r']) {
                return Err("文件名含有不能用于双链的字符".into());
            }
            Ok(format!(
                "![[{file}{}]]",
                subpath.as_deref().unwrap_or_default()
            ))
        }
        NodeKind::Link { url } if !url.trim().is_empty() => Ok(url.clone()),
        NodeKind::Link { .. } => Err("链接卡片为空".into()),
        _ => Err("文本卡片请先转为共享笔记".into()),
    }
}

/// 整行 `[[target#subpath]]` 或 `![[target#subpath]]`。别名 `|` 不参与引用。
pub fn parse_reference(line: &str) -> Option<(String, Option<String>)> {
    let line = line.trim();
    let line = line.strip_prefix('!').unwrap_or(line);
    let inner = line.strip_prefix("[[")?.strip_suffix("]]")?;
    if inner.contains(['[', ']', '\n', '\r']) {
        return None;
    }
    let reference = inner.split('|').next().unwrap_or("").trim();
    if reference.is_empty() {
        return None;
    }
    let (file, subpath) = match reference.find('#') {
        Some(index) => {
            let subpath = reference[index..].trim();
            (&reference[..index], (!subpath.is_empty()).then(|| subpath.to_owned()))
        }
        None => (reference, None),
    };
    let file = file.trim();
    (!file.is_empty()).then(|| (file.to_owned(), subpath))
}

/// 只有整块文本都是引用行时才按引用卡片粘贴，混排文本仍作为一张文本卡片。
pub fn parse_references(text: &str) -> Option<Vec<(String, Option<String>)>> {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if lines.is_empty() {
        return None;
    }
    lines
        .into_iter()
        .map(parse_reference)
        .collect::<Option<Vec<_>>>()
}

fn relative_parts(reference: &str) -> Option<Vec<String>> {
    let reference = reference.trim().replace('\\', "/");
    if reference.starts_with('/') || reference.contains(':') || reference.contains('\0') {
        return None;
    }
    let mut parts = Vec::new();
    for part in reference.split('/') {
        match part {
            "" | "." => {}
            ".." => return None,
            _ if cfg!(windows) && part.ends_with([' ', '.']) => return None,
            _ => parts.push(part.to_owned()),
        }
    }
    (!parts.is_empty()).then_some(parts)
}

fn checked_file(root: &Path, parts: &[String]) -> Option<PathBuf> {
    let mut path = root.to_owned();
    for part in parts {
        path.push(part);
    }
    let path = path.canonicalize().ok()?;
    (path.starts_with(root) && path.is_file()).then_some(path)
}

/// 把双链目标解析为画布目录或附件根目录内的真实文件；无扩展名时补 `.md`。
pub fn resolve_reference(dir: &Path, asset_root: Option<&Path>, reference: &str) -> Option<PathBuf> {
    let parts = relative_parts(reference)?;
    let roots = std::iter::once(dir).chain(asset_root.filter(|root| *root != dir));
    for root in roots {
        let root = root.canonicalize().ok()?;
        if let Some(path) = checked_file(&root, &parts) {
            return Some(path);
        }
        if Path::new(&parts[parts.len() - 1]).extension().is_none() {
            let mut md = parts.clone();
            md.last_mut().unwrap().push_str(".md");
            if let Some(path) = checked_file(&root, &md) {
                return Some(path);
            }
        }
    }
    None
}

/// 画布保存时 `file` 字段优先相对画布目录，其次相对附件根目录。
pub fn relative_reference(dir: &Path, asset_root: Option<&Path>, path: &Path) -> Option<String> {
    let convert = |base: &Path| {
        // Windows 的 canonicalize 会加 \\?\ 前缀，比较前统一到规范路径。
        let base = base.canonicalize().ok()?;
        path.strip_prefix(&base)
            .ok()
            .and_then(Path::to_str)
            .map(|name| {
                let name = name.replace('\\', "/");
                name.strip_prefix("./").unwrap_or(&name).to_owned()
            })
    };
    convert(dir).or_else(|| asset_root.and_then(convert))
}

/// 文件名沿用 Obsidian 的可用附件名规则：首行标题、去非法字符、避开 Windows 设备名。
pub fn shared_note_stem(text: &str) -> String {
    let title = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim_start_matches(['#', ' ', '\t']);
    let stem: String = title
        .chars()
        .map(|ch| {
            if ch.is_control() || "[]#|\\/:*?\"<>".contains(ch) {
                ' '
            } else {
                ch
            }
        })
        .take(60)
        .collect();
    let stem = stem.trim_matches(['.', ' ']);
    let first = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(first.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (first.len() == 4 && (first.starts_with("COM") || first.starts_with("LPT")));
    if stem.is_empty() || reserved {
        "共享卡片".to_owned()
    } else {
        stem.to_owned()
    }
}

/// 在画布目录中新建笔记，绝不覆盖同名文件。
#[cfg(test)]
pub fn create_shared_note(dir: &Path, text: &str) -> Result<SharedNote, String> {
    create_note_in_dir(dir, dir, None, None, text)
}

/// 按目标目录与可选标题新建 Markdown 笔记，不覆盖同名文件，并返回相对画布/附件根目录的引用路径。
pub fn create_note_in_dir(
    canvas_dir: &Path,
    target_dir: &Path,
    asset_root: Option<&Path>,
    custom_stem: Option<&str>,
    text: &str,
) -> Result<SharedNote, String> {
    if canvas_dir.as_os_str().is_empty() || !canvas_dir.is_dir() {
        return Err("请先保存画布，再创建或转换笔记".into());
    }
    if target_dir.as_os_str().is_empty() || !target_dir.is_dir() {
        return Err("目标笔记目录不存在".into());
    }
    let stem = custom_stem
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(shared_note_stem)
        .unwrap_or_else(|| shared_note_stem(text));
    for serial in 1..=999 {
        let name = if serial == 1 {
            format!("{stem}.md")
        } else {
            format!("{stem}-{serial}.md")
        };
        let path = target_dir.join(&name);
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(text.as_bytes())
                    .and_then(|()| file.sync_all())
                    .map_err(|err| format!("写入笔记失败：{err}"))?;
                let path = path
                    .canonicalize()
                    .map_err(|err| format!("无法定位新建笔记：{err}"))?;
                let rel = relative_reference(canvas_dir, asset_root, &path).unwrap_or(name);
                return Ok(SharedNote {
                    file: rel,
                    path,
                    text: text.to_owned(),
                });
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("创建笔记失败：{err}")),
        }
    }
    Err("同名笔记过多，请先整理目录".into())
}

/// 反向链接条目：来源文件、命中片段与是否为画布。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Backlink {
    pub path: PathBuf,
    pub relative: String,
    pub title: String,
    pub canvas: bool,
    pub excerpt: String,
}

pub struct BacklinkScan {
    rx: Receiver<Result<Vec<Backlink>, String>>,
}

impl BacklinkScan {
    pub fn start(root: PathBuf, target: PathBuf) -> Self {
        let (tx, rx) = mpsc::channel();
        thread::Builder::new()
            .name("canvas-backlinks".into())
            .spawn(move || {
                let _ = tx.send(scan(&root, &target).map_err(|err| err.to_string()));
            })
            .ok();
        Self { rx }
    }

    pub fn poll(&mut self) -> Option<Result<Vec<Backlink>, String>> {
        match self.rx.try_recv() {
            Ok(result) => Some(result),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => Some(Err("反向链接扫描线程已退出".into())),
        }
    }
}

const MAX_FILES: usize = 20_000;
const MAX_DEPTH: usize = 12;
const MAX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_HITS: usize = 200;

fn scan_text(path: &Path) -> bool {
    path.extension().is_some_and(|ext| {
        let ext = ext.to_string_lossy();
        ext.eq_ignore_ascii_case("md")
            || ext.eq_ignore_ascii_case("canvas")
            || ext.eq_ignore_ascii_case("excalidraw")
            || ext.eq_ignore_ascii_case("base")
    })
}

fn hidden(name: &str) -> bool {
    name.starts_with('.')
}

fn path_key(path: &Path) -> String {
    let mut key = path
        .to_string_lossy()
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_ascii_lowercase();
    if let Some(stripped) = key.strip_suffix(".md") {
        key = stripped.to_owned();
    }
    key
}

fn normalize_key(reference: &str) -> Option<String> {
    let reference = reference.trim().replace('\\', "/");
    let reference = reference.trim_start_matches("./").trim_start_matches('/');
    if reference.is_empty() || reference.contains('\0') {
        return None;
    }
    let mut key = reference.to_ascii_lowercase();
    if let Some(stripped) = key.strip_suffix(".md") {
        key = stripped.to_owned();
    }
    Some(key)
}

fn matches_reference(
    reference: &str,
    source_dir: &str,
    keys: &HashSet<String>,
) -> bool {
    let reference = reference.split('#').next().unwrap_or("").trim();
    if reference.is_empty() {
        return false;
    }
    let mut candidates = vec![reference.to_owned()];
    if !source_dir.is_empty() {
        candidates.push(format!("{source_dir}/{reference}"));
    }
    for candidate in candidates {
        let Some(key) = normalize_key(&candidate) else {
            continue;
        };
        if keys.contains(&key) {
            return true;
        }
        if keys.iter().any(|target| target.ends_with(&format!("/{key}"))) {
            return true;
        }
    }
    false
}

fn target_keys(root: &Path, target: &Path) -> HashSet<String> {
    let mut keys = HashSet::new();
    if let Ok(relative) = target.strip_prefix(root) {
        keys.insert(path_key(relative));
        if let Some(name) = relative.file_stem() {
            keys.insert(name.to_string_lossy().to_ascii_lowercase());
        }
    }
    keys.insert(crate::storage::display_title(target).to_ascii_lowercase());
    keys.retain(|key| !key.is_empty());
    keys
}

fn excerpt_line(line: &str) -> String {
    let line = line.trim();
    let chars: String = line.chars().take(140).collect();
    if chars.len() < line.len() {
        format!("{chars}…")
    } else {
        chars
    }
}

fn markdown_hit(text: &str, source_dir: &str, keys: &HashSet<String>) -> Option<String> {
    for line in text.lines() {
        let targets = canvas_kit::links::extract_markdown_links(line);
        if targets
            .iter()
            .any(|target| matches_reference(target, source_dir, keys))
        {
            return Some(excerpt_line(line));
        }
    }
    None
}

fn canvas_hit(text: &str, source_dir: &str, keys: &HashSet<String>) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    for node in value.get("nodes")?.as_array()? {
        match node.get("type").and_then(serde_json::Value::as_str) {
            Some("file") => {
                let Some(file) = node.get("file").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                if matches_reference(file, source_dir, keys) {
                    return Some(format!("文件卡片：{file}"));
                }
            }
            Some("text") => {
                let Some(text) = node.get("text").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                let targets = canvas_kit::links::extract_markdown_links(text);
                if targets
                    .iter()
                    .any(|target| matches_reference(target, source_dir, keys))
                {
                    return Some(excerpt_line(text));
                }
            }
            _ => {}
        }
    }
    None
}

pub fn scan(root: &Path, target: &Path) -> io::Result<Vec<Backlink>> {    let root = root.canonicalize()?;
    let target = target.canonicalize()?;
    if !target.starts_with(&root) || !target.is_file() {
        return Ok(Vec::new());
    }
    let keys = target_keys(&root, &target);
    let mut hits = Vec::new();
    let mut stack = vec![(root.clone(), 0usize)];
    let mut seen = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_DEPTH {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if seen >= MAX_FILES || hits.len() >= MAX_HITS {
                return Ok(hits);
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                if !hidden(&name) {
                    stack.push((entry.path(), depth + 1));
                }
                continue;
            }
            if !meta.is_file() || hidden(&name) || meta.len() > MAX_BYTES {
                continue;
            }
            let path = entry.path();
            if path == target || !scan_text(&path) {
                continue;
            }
            seen += 1;
            let source_dir = path
                .parent()
                .and_then(|parent| parent.strip_prefix(&root).ok())
                .map(|relative| relative.to_string_lossy().replace('\\', "/").to_ascii_lowercase())
                .unwrap_or_default();
            let Ok(text) = fs::read_to_string(&path) else {
                continue;
            };
            let canvas = path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("canvas"));
            let excerpt = if canvas {
                canvas_hit(&text, &source_dir, &keys)
            } else {
                markdown_hit(&text, &source_dir, &keys)
            };
            let Some(excerpt) = excerpt else {
                continue;
            };
            let relative = path
                .strip_prefix(&root)
                .map(|relative| relative.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            let title = crate::storage::display_title(&path);
            hits.push(Backlink {
                path,
                relative,
                title,
                canvas,
                excerpt,
            });
        }
    }
    Ok(hits)
}

/// 反链面板锁定的当前卡片；来源文件可插入或与它连线。
#[derive(Clone)]
pub struct BacklinkTarget {
    pub node_id: String,
    pub path: PathBuf,
    pub title: String,
    pub relative: String,
}

#[derive(Default)]
pub struct BacklinkPanel {
    pub open: bool,
    pub target: Option<BacklinkTarget>,
    pub entries: Vec<Backlink>,
    pub loading: bool,
    pub error: Option<String>,
    scan: Option<BacklinkScan>,
}

impl BacklinkPanel {
    pub fn close(&mut self) {
        self.open = false;
        self.target = None;
        self.entries.clear();
        self.loading = false;
        self.error = None;
        self.scan = None;
    }

    pub fn start(&mut self, root: &Path, target: BacklinkTarget) {
        self.open = true;
        self.error = None;
        self.entries.clear();
        self.loading = true;
        self.scan = Some(BacklinkScan::start(root.to_owned(), target.path.clone()));
        self.target = Some(target);
    }

    pub fn refresh(&mut self, root: &Path) {
        if let Some(target) = self.target.clone() {
            self.start(root, target);
        }
    }

    /// 返回 true 表示面板内容变化，需要重绘。
    pub fn poll(&mut self) -> bool {
        let Some(scan) = self.scan.as_mut() else {
            return false;
        };
        let Some(result) = scan.poll() else {
            return false;
        };
        self.loading = false;
        self.scan = None;
        match result {
            Ok(entries) => {
                self.entries = entries;
                self.entries.sort_by(|a, b| a.relative.cmp(&b.relative));
                self.error = None;
            }
            Err(err) => self.error = Some(err),
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file_node(file: &str, subpath: Option<&str>) -> Node {
        Node::new(
            "file",
            0,
            0,
            300,
            200,
            NodeKind::File {
                file: file.into(),
                subpath: subpath.map(str::to_owned),
            },
        )
    }

    #[test]
    fn references_use_obsidian_wikilink_syntax_and_reject_unsafe_names() {
        assert_eq!(
            reference_text(&file_node("笔记/架构.md", Some("#^设计"))).unwrap(),
            "![[笔记/架构.md#^设计]]"
        );
        assert_eq!(
            reference_text(&Node::new(
                "link",
                0,
                0,
                10,
                10,
                NodeKind::Link {
                    url: "https://example.com".into()
                }
            ))
            .unwrap(),
            "https://example.com"
        );
        assert!(reference_text(&file_node("a|b.md", None)).is_err());
        assert!(
            reference_text(&Node::new(
                "text",
                0,
                0,
                10,
                10,
                NodeKind::Text {
                    text: "正文".into()
                }
            ))
            .is_err()
        );
    }

    #[test]
    fn multiline_references_accept_aliases_and_require_whole_lines() {
        let refs = parse_references("![[笔记/甲.md]]\n[[笔记/乙.md#标题|别名]]\n").unwrap();
        assert_eq!(refs[0], ("笔记/甲.md".into(), None));
        assert_eq!(
            refs[1],
            ("笔记/乙.md".into(), Some("#标题".into()))
        );
        assert!(parse_references("说明\n[[笔记/甲.md]]").is_none());
        assert!(parse_references("[[笔记/甲.md]] 之后还有正文").is_none());
        assert!(parse_references("   ").is_none());
    }

    #[test]
    fn shared_notes_sanitize_titles_and_never_overwrite_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(shared_note_stem("# 标题:草稿?|x\n正文"), "标题 草稿  x");
        assert_eq!(shared_note_stem("CON\n正文"), "共享卡片");
        assert_eq!(shared_note_stem("\n\n"), "共享卡片");
        let first = create_shared_note(dir.path(), "# 计划\n第一步").unwrap();
        assert_eq!(first.file, "计划.md");
        assert_eq!(
            fs::read_to_string(&first.path).unwrap(),
            "# 计划\n第一步"
        );
        let second = create_shared_note(dir.path(), "# 计划\n第二步").unwrap();
        assert_eq!(second.file, "计划-2.md");
        assert_eq!(
            fs::read_to_string(&first.path).unwrap(),
            "# 计划\n第一步"
        );
    }

    #[test]
    fn references_resolve_inside_canvas_dir_or_attachment_root() {
        let root = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        fs::write(root.path().join("手记.md"), "正文").unwrap();
        fs::create_dir_all(vault.path().join("笔记")).unwrap();
        fs::write(vault.path().join("笔记/架构.md"), "标题").unwrap();
        assert_eq!(
            resolve_reference(root.path(), Some(vault.path()), "手记.md"),
            Some(root.path().join("手记.md").canonicalize().unwrap())
        );
        assert_eq!(
            resolve_reference(root.path(), Some(vault.path()), "笔记/架构"),
            Some(
                vault
                    .path()
                    .join("笔记/架构.md")
                    .canonicalize()
                    .unwrap()
            )
        );
        assert!(resolve_reference(root.path(), Some(vault.path()), "../越界.md").is_none());
        assert!(
            resolve_reference(root.path(), Some(vault.path()), "不存在.md").is_none()
        );
        assert_eq!(
            relative_reference(
                root.path(),
                Some(vault.path()),
                &vault.path().join("笔记/架构.md").canonicalize().unwrap()
            ),
            Some("笔记/架构.md".into())
        );
    }

    #[test]
    fn backlink_scan_matches_note_and_canvas_without_self_hits() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("笔记")).unwrap();
        fs::create_dir_all(root.path().join("画板")).unwrap();
        fs::write(root.path().join("目标.md"), "# 目标\n内容").unwrap();
        fs::write(
            root.path().join("笔记/来源.md"),
            "# 来源\n引用 [[目标]] 与 [[目标#标题|别名]]\n",
        )
        .unwrap();
        fs::write(
            root.path().join("笔记/无关.md"),
            "这里只引用 [[别的笔记]]",
        )
        .unwrap();
        fs::write(
            root.path().join("画板/看板.canvas"),
            r##"{"nodes":[
                {"id":"f","type":"file","file":"目标.md","x":0,"y":0,"width":10,"height":10},
                {"id":"t","type":"text","text":"参见 [[目标#小节]]","x":0,"y":0,"width":10,"height":10}
            ],"edges":[]}"##,
        )
        .unwrap();
        let target = root.path().join("目标.md").canonicalize().unwrap();
        let hits = scan(root.path(), &target).unwrap();
        let mut names: Vec<_> = hits.iter().map(|hit| hit.relative.as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, vec!["画板/看板.canvas", "笔记/来源.md"]);
        let note = hits.iter().find(|hit| hit.relative == "笔记/来源.md").unwrap();
        let canvas = hits.iter().find(|hit| hit.relative == "画板/看板.canvas").unwrap();
        assert!(note.excerpt.contains("[[目标]]"));
        assert!(canvas.canvas);
        assert!(hits.iter().all(|hit| hit.path != target));
    }

    #[test]
    fn backlink_scan_reports_short_path_links_and_ignores_hidden_and_large_files() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("笔记/深层")).unwrap();
        fs::create_dir_all(root.path().join(".obsidian")).unwrap();
        fs::write(root.path().join("笔记/深层/甲.md"), "正文").unwrap();
        fs::write(
            root.path().join("引用.md"),
            "[[深层/甲]] 与 [链接](笔记/深层/甲.md)",
        )
        .unwrap();
        fs::write(root.path().join(".obsidian/忽略.md"), "[[甲]]").unwrap();
        let target = root
            .path()
            .join("笔记/深层/甲.md")
            .canonicalize()
            .unwrap();
        let hits = scan(root.path(), &target).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].relative, "引用.md");
    }
}
