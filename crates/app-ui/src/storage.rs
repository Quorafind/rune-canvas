//! 一个文档对应一个 I/O 线程。原始文件快照只在该线程维护，显式保存时再检查冲突。

mod assets;
mod browser;
mod export;
mod nested;

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Arc,
    sync::mpsc::{self, Receiver, Sender, TryRecvError},
    thread,
};

use crate::draw_file::Drawing;
use canvas_schema::{Canvas, NodeKind};
use ink::{Ink, Stroke};
use tempfile::{NamedTempFile, TempDir};

#[cfg(test)]
use assets::attachment;
use assets::{check_local, checked_dir, checked_metadata, extension, resolve_attachment};

pub fn validate_asset_root(path: &Path) -> Result<PathBuf, String> {
    checked_dir(path).map_err(|err| err.to_string())
}

type Files = HashMap<PathBuf, String>;
type Links = HashMap<String, PathBuf>;
type OpenResult = Result<Box<Document>, String>;

/// 当前打开的根画布为 0，可以继续进入五层子画布。
pub const MAX_CANVAS_DEPTH: usize = 5;

pub fn is_canvas(path: &Path) -> bool {
    extension(path, "canvas")
}

pub fn is_excalidraw_md(path: &Path) -> bool {
    extension(path, "md")
        && path
            .file_stem()
            .is_some_and(|stem| extension(Path::new(stem), "excalidraw"))
}

pub fn is_board(path: &Path) -> bool {
    is_canvas(path) || extension(path, "excalidraw") || is_excalidraw_md(path)
}

pub fn is_pdf(path: &Path) -> bool {
    extension(path, "pdf")
}

pub fn is_base(path: &Path) -> bool {
    extension(path, "base")
}

pub fn is_draw_file(path: &Path) -> bool {
    extension(path, "json")
        && path
            .file_stem()
            .is_some_and(|stem| extension(Path::new(stem), "draw"))
}

pub fn display_title(path: &Path) -> String {
    let stem = path.file_stem().unwrap_or_default();
    let title = if is_excalidraw_md(path) {
        Path::new(stem).file_stem().unwrap_or(stem)
    } else {
        stem
    };
    title.to_string_lossy().into_owned()
}

/// 去掉 Windows `canonicalize()` 产生的 `\\?\` 扩展路径前缀，返回可读路径。
/// 仅处理盘符（`\\?\C:`）与网络共享（`\\?\UNC\...`），保留 `\\?\Volume{...}` 等设备路径。
pub fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    strip_verbatim_prefix(&raw)
}

/// 去掉 Windows `\\?\` 扩展前缀，供文件管理器定位、系统打开与文件对话框初始目录使用。
pub fn clean_path(path: &Path) -> PathBuf {
    if let Some(raw) = path.to_str() {
        let cleaned = strip_verbatim_prefix(raw);
        if cleaned != raw {
            return PathBuf::from(cleaned);
        }
    }
    path.to_owned()
}

fn strip_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if let Some(unc) = rest
            .strip_prefix(r"UNC\")
            .or_else(|| rest.strip_prefix(r"unc\"))
        {
            return format!(r"\\{unc}");
        }
        let bytes = rest.as_bytes();
        if bytes.len() >= 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes.len() == 2 || bytes[2] == b'\\' || bytes[2] == b'/')
        {
            return rest.to_owned();
        }
    }
    raw.to_owned()
}

// 绘图文档也以 .md 结束，绝不能当作普通文本附件覆写其 Drawing 数据。
fn editable_note(path: &Path) -> bool {
    extension(path, "md") && !is_excalidraw_md(path)
}

// .base 是 Obsidian 的 YAML 视图定义。此处只读写 UTF-8 原文，不解析或执行公式、链接。
fn editable_text(path: &Path) -> bool {
    editable_note(path) || is_base(path)
}

/// 引用卡片可以加载并编辑的普通笔记（含 Bases），不含 Excalidraw 与笔迹文件。
pub fn is_editable_text_path(path: &Path) -> bool {
    editable_text(path)
}

#[derive(Debug)]
pub struct Attachment {
    pub file: String,
    pub path: PathBuf,
    pub markdown: Option<String>,
    pub drawing: Option<Arc<Drawing>>,
    pub size: Option<(u32, u32)>,
}

#[derive(Debug)]
pub struct Document {
    pub path: Option<PathBuf>,
    pub dir: PathBuf,
    pub asset_root: Option<PathBuf>,
    pub canvas: Canvas,
    pub ink: Ink,
    /// 画布内的相对引用 → 经过检查的本地绝对路径。保留画布的原始写法。
    pub attachments: Links,
    pub markdown: Files,
    pub drawings: HashMap<PathBuf, Arc<Drawing>>,
    pub warnings: Vec<String>,
    temporary_root: Option<PathBuf>,
    // 单次预览没有长期 I/O 线程，临时附件由预览快照保活。
    _preview_files: Option<TempDir>,
}

/// 在预览工作线程中打开一层，不递归构建渲染树。祖先检查使用返回的规范绝对路径。
#[cfg(test)]
pub fn read_embedded_canvas(path: &Path) -> Result<Document, String> {
    read_embedded_canvas_with_root(path, None)
}

pub fn read_embedded_canvas_with_root(
    path: &Path,
    asset_root: Option<&Path>,
) -> Result<Document, String> {
    if !is_canvas(path) {
        return Err("嵌入预览需要 .canvas 文件".into());
    }
    let (session, mut document) =
        Session::load_with_root(path, asset_root.map(Path::to_owned)).map_err(|e| e.to_string())?;
    document._preview_files = session.temporary;
    Ok(document)
}

#[derive(Debug)]
pub struct AttachBatch {
    pub files: Vec<Attachment>,
    pub folder_label: Option<String>,
}

#[derive(Debug)]
pub enum Event {
    Opened(OpenResult),
    Saved(Result<(), String>),
    SavedAs(OpenResult),
    Attached(Result<AttachBatch, String>),
}

struct Snapshot {
    canvas: Canvas,
    markdown: Files,
    strokes: Vec<Stroke>,
}

enum Job {
    Save(Option<PathBuf>, Box<Snapshot>, Files, Links),
    Attach(Vec<PathBuf>),
}

enum State {
    Opening,
    Ready,
    Saving,
    SavingAs,
    Attaching,
    Closed,
}

pub struct Storage {
    jobs: Sender<Job>,
    events: Receiver<Event>,
    state: State,
    temporary_root: Option<PathBuf>,
}

impl Storage {
    #[cfg(test)]
    pub fn open(path: impl Into<PathBuf>) -> Self {
        Self::open_with_root(path, None)
    }

    pub fn open_with_root(path: impl Into<PathBuf>, asset_root: Option<PathBuf>) -> Self {
        Self::start(Some(path.into()), asset_root)
    }

    #[cfg(test)]
    pub fn empty() -> Self {
        Self::empty_with_root(None)
    }

    pub fn empty_with_root(asset_root: Option<PathBuf>) -> Self {
        Self::start(None, asset_root)
    }

    fn start(path: Option<PathBuf>, asset_root: Option<PathBuf>) -> Self {
        let (jobs, inbox) = mpsc::channel();
        let (events_tx, events) = mpsc::channel();
        let tx = events_tx.clone();
        let worker = thread::Builder::new()
            .name("canvas-io".into())
            .spawn(move || {
                let opened = match path.as_deref() {
                    Some(path) => Session::load_with_root(path, asset_root),
                    None => Session::empty_with_root(asset_root),
                };
                let (mut session, document) = match opened {
                    Ok(pair) => pair,
                    Err(err) => {
                        let detail = match path {
                            Some(path) => format!("{} · {err}", display_path(&path)),
                            None => err.to_string(),
                        };
                        let _ = tx.send(Event::Opened(Err(detail)));
                        return;
                    }
                };
                if tx.send(Event::Opened(Ok(Box::new(document)))).is_err() {
                    return;
                }
                for job in inbox {
                    let event = match job {
                        Job::Save(None, snapshot, adopted, links) => Event::Saved(
                            session
                                .commit_with_notes(*snapshot, adopted, links)
                                .map_err(|e| e.to_string()),
                        ),
                        Job::Save(Some(path), snapshot, adopted, links) => Event::SavedAs(
                            session
                                .save_as_with_notes(&path, *snapshot, adopted, links)
                                .map(Box::new)
                                .map_err(|e| e.to_string()),
                        ),
                        Job::Attach(paths) => {
                            Event::Attached(session.attach_batch(paths).map_err(|e| e.to_string()))
                        }
                    };
                    if tx.send(event).is_err() {
                        break;
                    }
                }
            });
        if let Err(err) = worker {
            let _ = events_tx.send(Event::Opened(Err(err.to_string())));
        }
        Self {
            jobs,
            events,
            state: State::Opening,
            temporary_root: None,
        }
    }

    pub fn busy(&self) -> bool {
        !matches!(self.state, State::Ready | State::Closed)
    }

    /// path 来自 Document.attachments，已在工作线程规范化。此处不触碰文件系统。
    pub fn is_temporary(&self, path: &Path) -> bool {
        self.temporary_root
            .as_ref()
            .is_some_and(|root| path.starts_with(root))
    }

    pub fn attach(&mut self, paths: Vec<PathBuf>) -> Result<(), String> {
        self.send(Job::Attach(paths), State::Attaching)
    }

    #[cfg(test)]
    pub fn save_with_ink(
        &mut self,
        canvas: Canvas,
        markdown: Files,
        strokes: Vec<Stroke>,
    ) -> Result<(), String> {
        self.save_with_notes(canvas, markdown, Files::new(), Links::new(), strokes)
    }

    /// 带引用笔记与新增附件的保存；`adopted` 是本次新加入、尚未登记原文的笔记。
    pub fn save_with_notes(
        &mut self,
        canvas: Canvas,
        markdown: Files,
        adopted: Files,
        links: Links,
        strokes: Vec<Stroke>,
    ) -> Result<(), String> {
        self.send(
            Job::Save(
                None,
                Box::new(Snapshot {
                    canvas,
                    markdown,
                    strokes,
                }),
                adopted,
                links,
            ),
            State::Saving,
        )
    }

    #[cfg(test)]
    pub fn save_as(
        &mut self,
        path: PathBuf,
        canvas: Canvas,
        markdown: Files,
        strokes: Vec<Stroke>,
    ) -> Result<(), String> {
        self.save_as_with_notes(path, canvas, markdown, Files::new(), Links::new(), strokes)
    }

    pub fn save_as_with_notes(
        &mut self,
        path: PathBuf,
        canvas: Canvas,
        markdown: Files,
        adopted: Files,
        links: Links,
        strokes: Vec<Stroke>,
    ) -> Result<(), String> {
        self.send(
            Job::Save(
                Some(path),
                Box::new(Snapshot {
                    canvas,
                    markdown,
                    strokes,
                }),
                adopted,
                links,
            ),
            State::SavingAs,
        )
    }

    /// 至多保留一份待处理快照，不阻塞 UI，也不合并掉用户明确请求的保存。
    fn send(&mut self, job: Job, state: State) -> Result<(), String> {
        if !matches!(self.state, State::Ready) {
            return Err("文档尚未就绪或正在保存".into());
        }
        self.jobs.send(job).map_err(|_| "文件线程已退出")?;
        self.state = state;
        Ok(())
    }

    pub fn try_recv(&mut self) -> Option<Event> {
        if !self.busy() {
            return None;
        }
        match self.events.try_recv() {
            Ok(event) => {
                if let Event::Opened(Ok(doc)) | Event::SavedAs(Ok(doc)) = &event {
                    self.temporary_root.clone_from(&doc.temporary_root);
                }
                self.state = match event {
                    Event::Opened(Err(_)) => State::Closed,
                    _ => State::Ready,
                };
                Some(event)
            }
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => {
                let error = "文件线程意外退出".into();
                Some(match std::mem::replace(&mut self.state, State::Closed) {
                    State::Opening => Event::Opened(Err(error)),
                    State::SavingAs => Event::SavedAs(Err(error)),
                    State::Attaching => Event::Attached(Err(error)),
                    _ => Event::Saved(Err(error)),
                })
            }
        }
    }
}

fn content(raw: &str) -> &str {
    raw.strip_prefix('\u{feff}').unwrap_or(raw)
}

fn preserve_bom(original: &str, mut text: String) -> String {
    if original.starts_with('\u{feff}') {
        text.insert(0, '\u{feff}');
    }
    text
}

struct Session {
    path: Option<PathBuf>,
    dir: PathBuf,
    asset_root: Option<PathBuf>,
    canvas: Canvas,
    originals: Files,
    attachments: Links,
    imported: HashMap<PathBuf, String>,
    opaque_ink: bool,
    browser: Option<browser::Bundle>,
    // 新建文档和内嵌图的工作目录只在本会话内存在。
    temporary: Option<TempDir>,
}

impl Session {
    #[cfg(test)]
    fn empty() -> io::Result<(Self, Document)> {
        Self::empty_with_root(None)
    }

    fn empty_with_root(asset_root: Option<PathBuf>) -> io::Result<(Self, Document)> {
        let asset_root = asset_root.as_deref().map(checked_dir).transpose()?;
        let work = tempfile::tempdir()?;
        let dir = work.path().canonicalize()?;
        Ok(Self {
            path: None,
            dir,
            asset_root,
            canvas: Canvas::default(),
            originals: Files::new(),
            attachments: Links::new(),
            imported: HashMap::new(),
            opaque_ink: false,
            browser: None,
            temporary: Some(work),
        }
        .document())
    }

    #[cfg(test)]
    fn load(path: &Path) -> io::Result<(Self, Document)> {
        Self::load_with_root(path, None)
    }

    fn load_with_root(path: &Path, asset_root: Option<PathBuf>) -> io::Result<(Self, Document)> {
        let asset_root = asset_root.as_deref().map(checked_dir).transpose()?;
        check_local(path)?;
        if !is_board(path) || !checked_metadata(path)?.is_file() {
            return Err(io::Error::other(
                "请打开已有的 .canvas、.excalidraw 或 .excalidraw.md 文件",
            ));
        }
        let path = path.canonicalize()?;
        check_local(&path)?;
        let dir = path
            .parent()
            .ok_or_else(|| io::Error::other("无法定位画布目录"))?
            .to_owned();
        let original = fs::read_to_string(&path)?;
        let markdown = is_excalidraw_md(&path);
        let excalidraw = markdown || extension(&path, "excalidraw");
        let canvas = if markdown {
            exchange::from_excalidraw_md(content(&original)).map_err(io::Error::other)?
        } else if excalidraw {
            exchange::from_excalidraw(content(&original)).map_err(io::Error::other)?
        } else if content(&original).trim().is_empty() {
            // 新建的 .canvas 可以暂时为空。只在用户主动保存时写入 JSON。
            Canvas::default()
        } else {
            Canvas::from_json(content(&original)).map_err(io::Error::other)?
        };
        let mut session = Self {
            path: Some(path.clone()),
            dir,
            asset_root,
            canvas,
            originals: Files::from([(path, original)]),
            attachments: Links::new(),
            imported: HashMap::new(),
            opaque_ink: false,
            browser: None,
            temporary: None,
        };
        if excalidraw {
            session.extract_images()?;
        }
        session.extract_browser(excalidraw)?;
        Ok(session.document())
    }

    fn document(mut self) -> (Self, Document) {
        let mut markdown = Files::new();
        let mut drawings = HashMap::new();
        let mut warnings = Vec::new();
        let ink = match Ink::from_canvas(&self.canvas) {
            Ok(ink) => {
                ink::remove_svg_proxy(&mut self.canvas);
                // 首次求边界会生成并缓存笔迹轮廓，交给后台完成以免阻塞首帧。
                for stroke in ink.strokes() {
                    let _ = stroke.bounds();
                }
                ink
            }
            Err(err) => {
                // 同名第三方扩展或更新版本的笔迹仍随 .canvas 原样保存。
                self.opaque_ink = true;
                warnings.push(format!("无法解析 runeInk，已保留原数据 · {err}"));
                Ink::default()
            }
        };
        let embedded: HashSet<_> = exchange::excalidraw_md_references(&self.canvas)
            .into_iter()
            .map(|(_, reference)| reference)
            .collect();
        let mut tried = HashSet::new();
        let mut read = HashSet::new();
        for node in self.canvas.nodes() {
            let (reference, editable) = match &node.kind {
                NodeKind::File { file, .. } => (file, true),
                NodeKind::Group {
                    background: Some(file),
                    ..
                } => (file, false),
                _ => continue,
            };
            if tried.insert(reference) && !self.attachments.contains_key(reference) {
                let media_path = Path::new(reference);
                let drawing_media = self.canvas.extra.contains_key("runeExcalidrawMd")
                    && (media_engine::MediaKind::of(media_path).is_some()
                        || recorder::is_audio(media_path)
                        || is_pdf(media_path)
                        || is_base(media_path)
                        || is_canvas(media_path)
                        || is_draw_file(media_path));
                let file = resolve_attachment(
                    &self.dir,
                    self.asset_root.as_deref(),
                    reference,
                    embedded.contains(reference) || drawing_media,
                );
                match file.and_then(assets::validate_attachment) {
                    Ok(file) => {
                        self.attachments.insert(reference.clone(), file);
                    }
                    Err(err) => warnings.push(format!("{reference} · {err}")),
                }
            }
            let Some(file) = self.attachments.get(reference) else {
                continue;
            };
            if editable && (editable_text(file) || is_draw_file(file)) && read.insert(file.clone())
            {
                match fs::read_to_string(file) {
                    Ok(raw) => {
                        if is_draw_file(file) {
                            match Drawing::parse(content(&raw)) {
                                Ok(drawing) => {
                                    drawings.insert(file.clone(), Arc::new(drawing));
                                }
                                Err(err) => {
                                    warnings.push(format!("{reference} · {err}"));
                                    continue;
                                }
                            }
                        }
                        markdown.insert(file.clone(), content(&raw).to_owned());
                        self.originals.insert(file.clone(), raw);
                    }
                    Err(err) => warnings.push(format!("{reference} · {err}")),
                }
            }
        }
        let document = Document {
            path: self.path.clone(),
            dir: self.dir.clone(),
            asset_root: self.asset_root.clone(),
            ink,
            canvas: self.canvas.clone(),
            attachments: self.attachments.clone(),
            markdown,
            drawings,
            warnings,
            temporary_root: self
                .temporary
                .as_ref()
                .and_then(|dir| dir.path().canonicalize().ok()),
            _preview_files: None,
        };
        (self, document)
    }

    fn write_ink(&self, canvas: &mut Canvas, strokes: &[Stroke]) -> io::Result<()> {
        if self.opaque_ink && !strokes.is_empty() {
            return Err(io::Error::other(
                "文件中已有无法解析的 runeInk，不能用新笔迹覆盖",
            ));
        }
        if self.opaque_ink
            || (strokes.is_empty()
                && canvas
                    .extra
                    .get(ink::KEY)
                    .and_then(|value| value.as_array())
                    .is_some_and(Vec::is_empty))
        {
            return Ok(());
        }
        ink::write(canvas, strokes).map_err(io::Error::other)
    }

    fn verify(&self, path: &Path) -> io::Result<fs::Permissions> {
        let info = checked_metadata(path)?;
        if !info.is_file()
            || info.permissions().readonly()
            || !assets::matches_disk(path, self.originals[path].as_bytes())?
        {
            return Err(io::Error::other(format!(
                "文件只读或已被外部修改，未覆盖 {}",
                display_path(path)
            )));
        }
        Ok(info.permissions())
    }

    fn changed_notes(&self, notes: Files) -> io::Result<Files> {
        let mut edits = Files::new();
        for (path, text) in notes {
            let Some((key, original)) = self.originals.get_key_value(&path) else {
                return Err(io::Error::other("不能写入未加载的附件"));
            };
            if is_draw_file(key) {
                if text != content(original) {
                    return Err(io::Error::other("笔迹附件为只读，不能作为笔记保存"));
                }
                continue;
            }
            if !editable_text(key) {
                return Err(io::Error::other(
                    "只能编辑已加载的 Markdown 或 Obsidian Bases 文件",
                ));
            }
            if text != content(original) {
                edits.insert(key.clone(), preserve_bom(original, text));
            }
        }
        Ok(edits)
    }

    /// 引用卡片和共享笔记在 UI 线程已落盘；登记原文后，后续编辑才能按普通笔记保存。
    fn adopt(&mut self, markdown: &Files, adopted: &Files, links: &Links) -> io::Result<()> {
        for (file, path) in links {
            if !self.attachments.contains_key(file) {
                self.attachments.insert(file.clone(), path.clone());
            }
        }
        for (path, original) in adopted {
            if self.originals.contains_key(path) {
                continue;
            }
            let disk = fs::read_to_string(path).map_err(|err| {
                io::Error::other(format!("无法读取引用笔记 {} · {err}", display_path(path)))
            })?;
            let snapshot = markdown.get(path).map(String::as_str);
            if content(&disk) != original && Some(content(&disk)) != snapshot {
                return Err(io::Error::other(format!(
                    "引用笔记已被外部修改，未覆盖 {}",
                    display_path(path)
                )));
            }
            self.originals.insert(path.clone(), disk);
        }
        Ok(())
    }

    #[cfg(test)]
    fn commit(&mut self, snapshot: Snapshot) -> io::Result<()> {
        self.commit_with_notes(snapshot, Files::new(), Links::new())
    }

    fn commit_with_notes(
        &mut self,
        snapshot: Snapshot,
        adopted: Files,
        links: Links,
    ) -> io::Result<()> {
        let Snapshot {
            mut canvas,
            markdown,
            strokes,
        } = snapshot;
        let path = self
            .path
            .clone()
            .ok_or_else(|| io::Error::other("新建画布请先另存为文件"))?;
        self.write_ink(&mut canvas, &strokes)?;
        self.adopt(&markdown, &adopted, &links)?;
        let notes = self.changed_notes(markdown)?;
        let bundle = self.browser.as_ref();
        let write_document = canvas != self.canvas || bundle.is_some_and(|b| b.changed(&notes));
        let mut edits = Vec::new();
        for (path, text) in notes {
            let permissions = self.verify(&path)?;
            edits.push((path, text, permissions));
        }
        if write_document {
            let permissions = self.verify(&path)?;
            let mut bundled;
            let output = if let Some(bundle) = bundle {
                bundled = canvas.clone();
                bundle.restore(&mut bundled, &self.originals[&path], &edits)?;
                &bundled
            } else {
                &canvas
            };
            let text = export::encode_with_root(
                &path,
                output,
                &strokes,
                &self.attachments,
                self.asset_root.as_deref(),
            )?;
            edits.push((
                path.clone(),
                preserve_bom(&self.originals[&path], text),
                permissions,
            ));
        }

        // 所有改动先通过冲突检查并落入同目录临时文件，再逐个原子替换，画布最后提交。
        let mut staged = Vec::with_capacity(edits.len());
        for (path, text, permissions) in edits {
            let parent = path
                .parent()
                .ok_or_else(|| io::Error::other("无法定位文件目录"))?;
            let mut file = NamedTempFile::new_in(parent)?;
            file.write_all(text.as_bytes())?;
            file.as_file().set_permissions(permissions)?;
            file.as_file().sync_all()?;
            staged.push((path, text, file.into_temp_path()));
        }
        for (path, text, file) in staged {
            self.verify(&path)?;
            file.persist(&path).map_err(|err| err.error)?;
            self.originals.insert(path, text);
        }
        self.canvas = canvas;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
