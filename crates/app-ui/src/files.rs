use crate::{
    preferences::DropGroupMode,
    state::{State, Tool},
    storage::{AttachBatch, Attachment, Storage, is_board, is_canvas, is_excalidraw_md, is_pdf},
};
use animation::Point;
use canvas_schema::{Node, NodeKind};
use media_engine::MediaKind;
use rune::{FileDialogOptions, Tx};
use std::path::PathBuf;

impl State {
    pub fn can_switch(&self) -> bool {
        !self.dirty
            && !self.nesting.dirty_ancestor()
            && !self.nesting.entering()
            && !self.saving
            && !self.dragging()
            && !self.audio.active()
            && self.imports.is_empty()
            && self.landing.is_none()
    }

    pub fn new_file(&mut self) {
        if self.can_switch() {
            self.opening = Some((
                "未命名".to_owned(),
                Storage::empty_with_root(self.asset_root.clone()),
            ));
            return;
        }
        self.new_tab();
    }

    pub fn asset_root_dialog(&mut self, tx: &mut Tx) {
        let directory = self
            .asset_root
            .clone()
            .or_else(|| self.dir.parent().map(std::path::Path::to_owned))
            .or_else(|| (!self.dir.as_os_str().is_empty()).then(|| self.dir.clone()))
            .map(|p| crate::storage::clean_path(&p));
        let options = FileDialogOptions {
            title: "选择附件查找目录（如 Obsidian 库根目录）".into(),
            directory,
            ..Default::default()
        };
        tx.open_folder(options, |s: &mut State, result, _| match result {
            Ok(Some(folder)) => s.set_asset_root(Some(folder)),
            Ok(None) => {}
            Err(e) => s.message = Some(e.to_string()),
        });
    }

    pub fn open_dialog(&mut self, tx: &mut Tx) {
        let options = FileDialogOptions {
            title: "打开画布".into(),
            ..Default::default()
        }
        .filter("画布", &["canvas", "excalidraw", "excalidraw.md"]);
        tx.open_file(options, |s: &mut State, result, _| match result {
            Ok(Some(p)) => s.open_in_tab(&p),
            Ok(None) => {}
            Err(e) => s.message = Some(e.to_string()),
        });
    }

    pub fn import_dialog(&mut self, at: Option<Point>, tx: &mut Tx) {
        let options = FileDialogOptions {
            title: "添加子画布、图片、音视频、PDF、Bases 或笔记".into(),
            ..Default::default()
        };
        tx.open_files(options, move |s: &mut State, result, _| match result {
            Ok(Some(files)) => s.drop_files(&files, at.unwrap_or_else(|| s.center())),
            Ok(None) => {}
            Err(e) => s.message = Some(e.to_string()),
        });
    }

    pub fn pdf_dialog(&mut self, at: Option<Point>, tx: &mut Tx) {
        let options = FileDialogOptions {
            title: "插入 PDF 页面".into(),
            ..Default::default()
        }
        .filter("PDF 文档", &["pdf"]);
        tx.open_file(options, move |s: &mut State, result, _| match result {
            Ok(Some(path)) if is_pdf(&path) => {
                s.drop_files(&[path], at.unwrap_or_else(|| s.center()))
            }
            Ok(Some(_)) => s.message = Some("请选择 .pdf 文件".into()),
            Ok(None) => {}
            Err(err) => s.message = Some(err.to_string()),
        });
    }

    pub fn save_dialog(&mut self, extension: &'static str, quit: bool, tx: &mut Tx) {
        if self.saving || self.audio.active() || self.landing.is_some() || !self.imports.is_empty()
        {
            self.message = Some("请等待保存、附件或录音完成".into());
            return;
        }
        let options = FileDialogOptions {
            title: "另存为新画布".into(),
            file_name: Some(format!("{}.{}", self.title, extension)),
            ..Default::default()
        }
        .filter(
            match extension {
                "canvas" => "JSON Canvas",
                "excalidraw.md" => "Obsidian Excalidraw",
                _ => "Excalidraw",
            },
            &[extension],
        );
        tx.save_file(options, move |s: &mut State, result, _| match result {
            Ok(Some(path)) => s.save_to(save_path(path, extension), quit),
            Ok(None) => {}
            Err(e) => s.message = Some(e.to_string()),
        });
    }
    pub fn save_to(&mut self, path: PathBuf, quit: bool) {
        if self.saving
            || self.audio.active()
            || self.dragging()
            || !self.imports.is_empty()
            || self.landing.is_some()
        {
            return;
        }
        self.finish_edit();
        self.message = None;
        match self.storage.save_as_with_notes(
            path,
            self.scene.canvas.clone(),
            self.markdown.clone(),
            self.adopted_notes.clone(),
            self.links.clone(),
            self.ink.strokes().to_vec(),
        ) {
            Ok(()) => {
                self.exporting = true;
                self.saving = true;
                self.confirm_close = false;
                self.save_then_quit = quit;
            }
            Err(e) => self.message = Some(e),
        }
    }

    pub fn drop_files(&mut self, paths: &[PathBuf], world: Point) {
        if paths.is_empty() || self.exporting {
            return;
        }
        if paths
            .iter()
            .any(|p| is_board(p) && (!is_canvas(p) || !self.ready))
        {
            if let [path] = paths {
                self.open_next(path);
            } else {
                self.message = Some("一次请只打开一张画布，附件可以同时拖入多个".into());
            }
        } else if self.ready {
            self.imports.push_back((world, paths.to_vec()));
        }
    }

    pub fn reveal_current_file(&mut self, tx: &mut Tx) {
        let Some(path) = self.path.clone() else {
            self.message = Some("当前画布尚未保存到磁盘，请先保存（Ctrl+S）".into());
            return;
        };
        if let Err(err) = tx.reveal_path(crate::storage::clean_path(&path)) {
            self.message = Some(format!("打开文件位置失败：{err}"));
        }
    }

    pub fn copy_current_path(&mut self, tx: &mut Tx) {
        let Some(path) = self.path.clone() else {
            self.message = Some("当前画布尚未保存到磁盘".into());
            return;
        };
        let text = crate::storage::display_path(&path);
        tx.copy_then(text, |s: &mut State, res, _| {
            s.message = Some(match res {
                Ok(()) => "已复制当前画布路径".into(),
                Err(err) => format!("复制路径失败：{err}"),
            });
        });
    }

    pub fn reveal_selected_file(&mut self, tx: &mut Tx) {
        let Some(idx) = self.single_selected_index() else {
            self.message = Some("请先选中一张文件卡片".into());
            return;
        };
        let Some(path) = self.attachment(idx).map(std::path::Path::to_owned) else {
            self.message = Some("所选卡片没有对应的本地文件".into());
            return;
        };
        if let Err(err) = tx.reveal_path(crate::storage::clean_path(&path)) {
            self.message = Some(format!("在文件管理器中显示失败：{err}"));
        }
    }

    pub fn open_selected_file(&mut self, tx: &mut Tx) {
        let Some(idx) = self.single_selected_index() else {
            self.message = Some("请先选中一张文件卡片".into());
            return;
        };
        let Some(path) = self.attachment(idx).map(std::path::Path::to_owned) else {
            self.message = Some("所选卡片没有对应的本地文件".into());
            return;
        };
        if let Err(err) = tx.open_path(crate::storage::clean_path(&path)) {
            self.message = Some(format!("使用系统默认应用打开失败：{err}"));
        }
    }

    pub fn insert_batch(&mut self, at: Point, batch: AttachBatch) {
        let files = batch.files;
        if files.is_empty() {
            return;
        }
        self.change_tool(Tool::Select);
        self.ink.clear_selection();
        let use_smart = files.len() > 1 || batch.folder_label.is_some();
        if !use_smart {
            let file = &files[0];
            let node = match attachment_node(self.next_id(), at, file) {
                Ok(node) => node,
                Err(err) => {
                    self.message = Some(err);
                    return;
                }
            };
            self.links.insert(file.file.clone(), file.path.clone());
            if let Some(drawing) = &file.drawing {
                self.drawings.insert(file.path.clone(), drawing.clone());
            }
            if let Some(content) = &file.markdown {
                self.markdown
                    .entry(file.path.clone())
                    .or_insert_with(|| content.clone());
            }
            let i = self.add_node_maybe_wired(node, false);
            self.parse(i);
            self.commit(true, false);
            return;
        }

        // 批量文件或拖入文件夹：单步原子插入并交由共享 `canvas_kit::smart_drop` 排版/分组/双链连线。
        let mut next = self.scene.canvas.clone();
        let mut existing_ids: std::collections::HashSet<String> =
            next.nodes().iter().map(|n| n.id.clone()).collect();
        let mut seq = next.nodes().len() + 1;
        let mut inserted_ids = Vec::with_capacity(files.len());
        let mut inserted_files = Vec::with_capacity(files.len());
        for file in files {
            let id = loop {
                let candidate = format!("rune-{seq}");
                seq += 1;
                if existing_ids.insert(candidate.clone()) {
                    break candidate;
                }
            };
            let node = match attachment_node(id.clone(), at, &file) {
                Ok(node) => node,
                Err(err) => {
                    self.message = Some(err);
                    continue;
                }
            };
            self.links.insert(file.file.clone(), file.path.clone());
            if let Some(drawing) = file.drawing {
                self.drawings.insert(file.path.clone(), drawing);
            }
            if let Some(content) = file.markdown {
                self.markdown.entry(file.path).or_insert(content);
            }
            next.nodes_mut().push(node);
            inserted_ids.push(id);
            inserted_files.push(file.file);
        }
        if inserted_ids.is_empty() {
            return;
        }
        let group_label = match self.drop_group_mode {
            DropGroupMode::None => None,
            DropGroupMode::Folder => batch.folder_label.clone(),
            DropGroupMode::Always => Some(
                batch
                    .folder_label
                    .clone()
                    .unwrap_or_else(|| format!("批量导入 ({})", inserted_ids.len())),
            ),
        };
        let mut note_texts = self.note_text_map();
        for (id, file_ref) in inserted_ids.iter().zip(&inserted_files) {
            if let Some(path) = self.links.get(file_ref)
                && let Some(raw) = self.markdown.get(path)
            {
                note_texts.insert(id.clone(), raw.clone());
                note_texts.insert(file_ref.clone(), raw.clone());
            }
        }
        let opts = canvas_kit::smart_drop::SmartDropOptions {
            arrange_mode: self.drop_arrange_mode.code().to_owned(),
            auto_link: self.drop_auto_link,
            gap: self.arrange_options.gap,
            columns: self.arrange_options.columns,
            padding: self.arrange_options.padding,
            group_label,
            anchor_x: at.x.round() as i64,
            anchor_y: at.y.round() as i64,
        };
        let (final_canvas, summary) = canvas_kit::smart_drop::smart_drop_layout(
            &next,
            &inserted_ids,
            &note_texts,
            &std::collections::HashMap::new(),
            &opts,
        )
        .unwrap_or_else(|| (next, canvas_kit::smart_drop::SmartDropSummary::default()));
        let mut selected = inserted_ids.clone();
        if let Some(gid) = &summary.group_id {
            selected = vec![gid.clone()];
        }
        if self
            .scene
            .replace_canvas_with_selection(final_canvas, &selected)
        {
            self.reset_indices();
            self.commit(true, false);
            if summary.added_edges > 0 {
                self.message = Some(format!(
                    "已插入 {} 项并自动建立 {} 条双链连线",
                    inserted_ids.len(),
                    summary.added_edges
                ));
            }
        }
    }
}

fn attachment_node(id: String, center: Point, file: &Attachment) -> Result<Node, String> {
    let pdf = is_pdf(&file.path);
    let (w, h) = if pdf || is_canvas(&file.path) {
        (460, 340)
    } else if recorder::is_audio(&file.path) {
        (320, 116)
    } else if let Some((w, h)) = file.size.filter(|(w, h)| *w > 0 && *h > 0) {
        let z = (360. / f64::from(w)).min(264. / f64::from(h)).min(1.);
        (
            ((f64::from(w) * z).round() as i64).max(32),
            ((f64::from(h) * z).round() as i64).max(32),
        )
    } else if MediaKind::of(&file.path) == Some(MediaKind::Video) {
        (352, 198)
    } else {
        (312, 228)
    };
    let x = (center.x - w as f64 / 2.).round() as i64;
    let y = (center.y - h as f64 / 2.).round() as i64;
    if pdf {
        return exchange::make_embed(
            id,
            x,
            y,
            w,
            h,
            exchange::Embed::Pdf {
                file: file.file.clone(),
                page: 1,
                rect: None,
            },
        );
    }
    Ok(Node::new(
        id,
        x,
        y,
        w,
        h,
        NodeKind::File {
            file: file.file.clone(),
            subpath: None,
        },
    ))
}

fn save_path(mut path: PathBuf, extension: &str) -> PathBuf {
    if is_excalidraw_md(&path) {
        if extension == "excalidraw.md" {
            return path;
        }
        path.set_extension("");
    }
    if is_board(&path)
        || path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("md"))
    {
        path.set_extension(extension);
    } else {
        // 方案.v2 这类名称中的点属于标题。
        path.add_extension(extension);
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::display_title;

    #[test]
    fn pdf_import_uses_page_one_and_centers_on_the_drop_point() {
        let asset = Attachment {
            file: "assets/春季.PDF".into(),
            path: "mock/春季.PDF".into(),
            markdown: None,
            drawing: None,
            size: None,
        };
        let node = attachment_node("pdf-page".into(), Point::new(300., 200.), &asset).unwrap();
        assert_eq!(
            (node.x, node.y, node.width, node.height),
            (70, 30, 460, 340)
        );
        assert!(
            matches!(&node.kind,NodeKind::File{file,subpath} if file == &asset.file && subpath.as_deref() == Some("#page=1"))
        );
        assert_eq!(
            exchange::embed(&node),
            Some(exchange::Embed::Pdf {
                file: asset.file,
                page: 1,
                rect: None
            })
        );
    }

    #[test]
    fn double_extension_is_one_format_not_an_ordinary_note() {
        let board = PathBuf::from("起稿.v2.Excalidraw.MD");
        assert!(is_board(&board));
        assert_eq!(display_title(&board), "起稿.v2");
        assert_eq!(save_path(board.clone(), "excalidraw.md"), board);
        assert_eq!(
            save_path(board.clone(), "canvas"),
            PathBuf::from("起稿.v2.canvas")
        );
        assert_eq!(
            save_path(board, "excalidraw"),
            PathBuf::from("起稿.v2.excalidraw")
        );
        for name in [
            "草稿.v2",
            "草稿.v2.md",
            "草稿.v2.excalidraw",
            "草稿.v2.canvas",
        ] {
            assert_eq!(
                save_path(name.into(), "excalidraw.md"),
                PathBuf::from("草稿.v2.excalidraw.md")
            );
        }
        for name in ["普通.md", "excalidraw.md", "草稿.excalidraw.md.bak"] {
            assert!(!is_board(&PathBuf::from(name)));
        }
    }
}
