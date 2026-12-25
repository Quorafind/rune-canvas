use crate::{
    state::{State, Tool},
    storage::{Attachment, Storage, is_board, is_canvas, is_excalidraw_md, is_pdf},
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
        if !self.can_switch() {
            self.message = Some("请先结束录音、保存当前更改后再新建".into());
            return;
        }
        self.opening = Some(("未命名".to_owned(), Storage::empty_with_root(self.asset_root.clone())));
    }

    pub fn asset_root_dialog(&mut self, tx: &mut Tx) {
        let directory = self
            .asset_root
            .clone()
            .or_else(|| self.dir.parent().map(std::path::Path::to_owned))
            .or_else(|| (!self.dir.as_os_str().is_empty()).then(|| self.dir.clone()));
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
        if !self.can_switch() {
            self.message = Some("请先结束录音并保存当前更改".into());
            return;
        }
        let options = FileDialogOptions {
            title: "打开画布".into(),
            ..Default::default()
        }
        .filter("画布", &["canvas", "excalidraw", "excalidraw.md"]);
        tx.open_file(options, |s: &mut State, result, _| match result {
            Ok(Some(p)) => s.open_next(&p),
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

    pub fn insert_files(&mut self, at: Point, files: Vec<Attachment>) {
        self.change_tool(Tool::Select);
        self.ink.clear_selection();
        let cols = (files.len() as f64).sqrt().ceil();
        let spacing = if files.iter().any(|f| is_pdf(&f.path) || is_canvas(&f.path)) {
            Point::new(480., 360.)
        } else {
            Point::new(380., 284.)
        };
        for (idx, file) in files.into_iter().enumerate() {
            let p = at
                + Point::new(
                    (idx as f64 % cols) * spacing.x,
                    (idx as f64 / cols).floor() * spacing.y,
                );
            let node = match attachment_node(self.next_id(), p, &file) {
                Ok(node) => node,
                Err(err) => {
                    self.message = Some(err);
                    continue;
                }
            };
            self.links.insert(file.file, file.path.clone());
            if let Some(drawing) = file.drawing {
                self.drawings.insert(file.path.clone(), drawing);
            }
            if let Some(content) = file.markdown {
                self.markdown.entry(file.path).or_insert(content);
            }
            let i = self.add_node_maybe_wired(node, false);
            self.parse(i);
            self.commit(true, false);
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
