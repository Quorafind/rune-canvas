//! 桌面端卡片引用、共享笔记、复制图片与反向链接操作。

use std::{fs, path::{Path, PathBuf}};

use animation::Point;
use canvas_schema::{Edge, Node, NodeKind};
use rune::{TextStyle, Tx, col, text};

use crate::{
    cards,
    paint::{accent, muted, outline},
    state::State,
};

impl State {
    fn single_card(&self) -> Option<usize> {
        let mut selected = self.scene.selected_indices();
        let first = selected.next()?;
        selected.next().is_none().then_some(first)
    }

    /// 复制选中卡片的双链；多选时每行一条，粘贴回画布即为多张引用卡片。
    pub fn copy_card_reference(&mut self, tx: &mut Tx) {
        let selected: Vec<usize> = self.scene.selected_indices().collect();
        if selected.is_empty() {
            self.message = Some("请选择要复制的卡片".into());
            return;
        }
        let mut parts = Vec::new();
        let mut errors = Vec::new();
        for index in selected {
            match cards::reference_text(&self.scene.canvas.nodes()[index]) {
                Ok(text) => parts.push(text),
                Err(err) => errors.push(err),
            }
        }
        if parts.is_empty() {
            self.message = Some(errors.join("；"));
            return;
        }
        let text = parts.join("\n");
        self.copied_reference = Some(text.clone());
        tx.copy_then(text, |s: &mut State, result, _| {
            s.message = Some(match result {
                Ok(()) => "已复制卡片引用".into(),
                Err(err) => format!("复制卡片引用失败：{err}"),
            });
        });
    }

    /// 把卡片按全文展开后离屏渲染，再写入系统剪贴板。
    pub fn copy_card_image(&mut self, tx: &mut Tx) {
        let Some(index) = self.single_card() else {
            self.message = Some("请选择一张卡片再复制图片".into());
            return;
        };
        let Some(cache) = self.images.clone() else {
            self.message = Some("图片缓存尚未就绪".into());
            return;
        };
        // 图片附件直接复制原图，避免先缩放再截图。
        if let Some(path) = self.attachment(index).map(Path::to_owned)
            && media_engine::MediaKind::of(&path) == Some(media_engine::MediaKind::Image)
        {
            match fs::read(&path) {
                Ok(bytes) => {
                    let image = cache.load(bytes);
                    image.warm();
                    tx.copy_image_then(&image, |s: &mut State, result, _| {
                        s.message = Some(match result {
                            Ok(()) => "已复制卡片图片".into(),
                            Err(err) => format!("复制卡片图片失败：{err}"),
                        });
                    });
                }
                Err(err) => self.message = Some(format!("读取图片失败：{err}")),
            }
            return;
        }
        let bitmap = match self.card_bitmap(index) {
            Ok(bitmap) => bitmap,
            Err(err) => {
                self.message = Some(err);
                return;
            }
        };
        let image = cache.rgba(bitmap.width, bitmap.height, bitmap.rgba);
        image.warm();
        tx.copy_image_then(&image, |s: &mut State, result, _| {
            s.message = Some(match result {
                Ok(()) => "已复制卡片图片".into(),
                Err(err) => format!("复制卡片图片失败：{err}"),
            });
        });
    }

    pub(crate) fn card_bitmap(&self, index: usize) -> Result<crate::offscreen::Bitmap, String> {
        let node = self
            .scene
            .canvas
            .nodes()
            .get(index)
            .ok_or_else(|| "卡片不存在".to_owned())?;
        if self.scene.hidden(index) {
            return Err("卡片已隐藏".into());
        }
        let width = node.width.max(1) as f32;
        let height = self
            .card_content_height(index)
            .unwrap_or(node.height.max(1) as f32);
        let root = self.card_el(index, width, height)?;
        let scale = (2.0_f32).min(4096. / width.max(height)).max(0.5);
        crate::offscreen::render(root, width, height, scale)
    }

    /// 文本与笔记卡片按完整 Markdown 行计算高度，避免长文被卡片视口截断。
    fn card_content_height(&self, index: usize) -> Option<f32> {
        let node = self.scene.canvas.nodes().get(index)?;
        if !matches!(node.kind, NodeKind::Text { .. } | NodeKind::File { .. }) {
            return None;
        }
        let source = self.source(index)?;
        let mut top = 19.;
        if matches!(node.kind, NodeKind::File { .. }) {
            top += 30.;
        }
        let preview = self
            .previews
            .get(&node.id)
            .filter(|preview| preview.source.as_ref() == source);
        let body = if let Some(preview) = preview {
            preview
                .lines
                .iter()
                .map(|line| crate::notes::line_height(line.kind, line.range.is_empty()))
                .sum::<f32>()
        } else {
            let width = (node.width as f32 - 38.).max(1.);
            let per_line = (width / 8.2).max(8.) as usize;
            source
                .lines()
                .map(|line| {
                    let chars = line.chars().count().max(1);
                    chars.div_ceil(per_line) as f32 * 25.
                })
                .sum::<f32>()
                .max(25.)
        };
        Some((top + 9. + body + 6.).max(node.height as f32))
    }

    fn card_el(&self, index: usize, width: f32, height: f32) -> Result<rune::El, String> {
        let node = &self.scene.canvas.nodes()[index];
        let body = match &node.kind {
            NodeKind::Text { .. } => crate::notes::note(self, index, width, height, 1.0),
            NodeKind::File { .. } if self.source(index).is_some() => {
                crate::notes::note(self, index, width, height, 1.0)
            }
            NodeKind::Link { url } => col()
                .w_full()
                .padding(18.)
                .gap(8.)
                .child(
                    text("链接")
                        .font(TextStyle::new(12., 500.))
                        .color(muted()),
                )
                .child(
                    text(url.clone())
                        .font(TextStyle::new(15., 480.))
                        .wrap()
                        .color(accent()),
                ),
            _ => crate::shapes::draw(node, width, height, 1.0)
                .ok_or_else(|| "该卡片类型暂不支持复制为图片".to_owned())?,
        };
        Ok(col()
            .size(width, height)
            .radius(12.)
            .border(1., outline())
            .fill(self.theme().card())
            .clip_soft(0.)
            .child(body))
    }

    /// 文件卡片再加一张同文件引用；笔记内容仍由同一文件驱动。
    pub fn add_card_reference(&mut self) {
        let Some(index) = self.single_card() else {
            self.message = Some("请选择一张文件卡片".into());
            return;
        };
        let node = self.scene.canvas.nodes()[index].clone();
        let NodeKind::File { file, subpath } = node.kind.clone() else {
            self.message = Some("只有文件卡片可以添加引用卡片".into());
            return;
        };
        let id = self.next_id();
        let mut copy = Node::new(
            id,
            node.x + 44,
            node.y + 44,
            node.width,
            node.height,
            NodeKind::File { file, subpath },
        );
        copy.color = node.color;
        copy.extra = node.extra;
        let new_index = self.scene.add(copy);
        self.scene.select(new_index);
        self.parse(new_index);
        self.commit(true, false);
        self.message = Some("已添加卡片引用".into());
    }

    /// 文本卡片转为共享笔记；`mirror` 为 true 时再插入一张引用卡片并复制双链。
    pub fn share_card(&mut self, mirror: bool, tx: &mut Tx) {
        let Some(index) = self.single_card() else {
            self.message = Some("请选择一张文本卡片".into());
            return;
        };
        let Some(text) = cards::plain_text(&self.scene.canvas.nodes()[index]).map(str::to_owned)
        else {
            self.message = Some("只有普通文本卡片可以转为共享笔记".into());
            return;
        };
        let target_dir = match crate::preferences::resolve_note_dir(
            &self.dir,
            &self.title,
            self.asset_root.as_deref(),
            &self.prefs,
        ) {
            Ok(dir) => dir,
            Err(err) => {
                self.message = Some(err);
                return;
            }
        };
        let note = match cards::create_note_in_dir(
            &self.dir,
            &target_dir,
            self.asset_root.as_deref(),
            None,
            &text,
        ) {
            Ok(note) => note,
            Err(err) => {
                self.message = Some(err);
                return;
            }
        };
        let node = self.scene.canvas.nodes()[index].clone();
        let mut next = self.scene.canvas.clone();
        next.nodes_mut()[index].kind = NodeKind::File {
            file: note.file.clone(),
            subpath: None,
        };
        let mut new_id = None;
        if mirror {
            let id = self.next_id();
            let mut copy = Node::new(
                id.clone(),
                node.x + 44,
                node.y + 44,
                node.width,
                node.height,
                NodeKind::File {
                    file: note.file.clone(),
                    subpath: None,
                },
            );
            copy.color = node.color;
            copy.extra = node.extra;
            next.nodes_mut().push(copy);
            new_id = Some(id);
        }
        self.links.insert(note.file.clone(), note.path.clone());
        self.markdown.insert(note.path.clone(), note.text.clone());
        self.adopted_notes.insert(note.path.clone(), note.text.clone());
        let selected: Vec<String> = new_id.iter().cloned().collect();
        self.scene.replace_canvas_with_selection(next, &selected);
        self.parse(index);
        if let Some(id) = &new_id
            && let Some(new_index) = self.scene.index_of(id)
        {
            self.parse(new_index);
            self.scene.select(new_index);
        }
        self.commit(true, false);
        let reference = format!("![[{}]]", note.file);
        self.copied_reference = Some(reference.clone());
        tx.copy(reference);
        self.message = Some(if mirror {
            format!("已转为共享笔记 {} 并添加引用卡片", note.file)
        } else {
            format!("已转为共享笔记 {}，引用已复制", note.file)
        });
    }

    /// 粘贴系统剪贴板：整块双链生成引用卡片，普通文本生成一张文本卡片。
    pub fn paste_card_text(&mut self, text: String) {
        let at = self
            .paste_at
            .take()
            .unwrap_or_else(|| self.input.pointer.map_or_else(|| self.center(), |p| self.camera.screen_to_world(p)));
        if text.trim().is_empty() {
            self.message = Some("剪贴板没有可粘贴的文本".into());
            return;
        }
        if let Some(references) = cards::parse_references(&text) {
            let cols = (references.len() as f64).sqrt().ceil().max(1.) as usize;
            let mut missing = 0usize;
            let mut count = 0usize;
            for (index, (reference, subpath)) in references.into_iter().enumerate() {
                let point = at
                    + Point::new(
                        (index % cols) as f64 * 370.,
                        (index / cols) as f64 * 280.,
                    );
                if !self.insert_reference_card(&reference, subpath.as_deref(), point) {
                    missing += 1;
                }
                count += 1;
            }
            self.message = Some(if missing == 0 {
                format!("已粘贴 {count} 张引用卡片")
            } else {
                format!("已粘贴 {count} 张引用卡片，其中 {missing} 个目标不在库内")
            });
            return;
        }
        let lines = text.lines().count().max(1) as f64;
        let width = 320.0_f64;
        let height = (lines * 22. + 28.).clamp(96., 640.);
        let node = Node::new(
            self.next_id(),
            (at.x - width / 2.).round() as i64,
            (at.y - height / 2.).round() as i64,
            width.round() as i64,
            height.round() as i64,
            NodeKind::Text { text },
        );
        let index = self.add_node_maybe_wired(node, false);
        self.parse(index);
        self.commit(true, false);
        self.message = Some("已粘贴文本卡片".into());
    }

    fn insert_reference_card(
        &mut self,
        reference: &str,
        subpath: Option<&str>,
        at: Point,
    ) -> bool {
        if let Some(path) = cards::resolve_reference(&self.dir, self.asset_root.as_deref(), reference)
        {
            return self
                .insert_file_card(&path, at, None, subpath)
                .is_some();
        }
        // 保留原始双链路径；Obsidian 仍可解析，桌面端只显示为缺失附件。
        let node = Node::new(
            self.next_id(),
            (at.x - 156.).round() as i64,
            (at.y - 114.).round() as i64,
            312,
            228,
            NodeKind::File {
                file: reference.to_owned(),
                subpath: subpath.map(str::to_owned),
            },
        );
        let index = self.add_node_maybe_wired(node, false);
        self.scene.select(index);
        self.commit(true, false);
        false
    }

    /// 把真实文件插入为卡片：笔记加载全文，画布成为嵌套卡片，图片按尺寸缩放。
    pub fn insert_file_card(
        &mut self,
        path: &Path,
        at: Point,
        wire_from: Option<&str>,
        subpath: Option<&str>,
    ) -> Option<String> {
        let file = cards::relative_reference(&self.dir, self.asset_root.as_deref(), path)?;
        let pdf = crate::storage::is_pdf(path);
        let board = crate::storage::is_board(path);
        let note = crate::storage::is_editable_text_path(path);
        let (width, height) = if pdf || board {
            (460, 340)
        } else if let Some((w, h)) = image::image_dimensions(path).ok().filter(|(w, h)| *w > 0 && *h > 0) {
            let z = (360. / f64::from(w)).min(264. / f64::from(h)).min(1.);
            (
                ((f64::from(w) * z).round() as i64).max(32),
                ((f64::from(h) * z).round() as i64).max(32),
            )
        } else if note {
            (312, 228)
        } else {
            (320, 180)
        };
        let id = self.next_id();
        let (x, y) = (
            (at.x - width as f64 / 2.).round() as i64,
            (at.y - height as f64 / 2.).round() as i64,
        );
        let node = if pdf {
            let embed = exchange::Embed::from_pdf(&file, subpath).unwrap_or(exchange::Embed::Pdf {
                file: file.clone(),
                page: 1,
                rect: None,
            });
            exchange::make_embed(id.clone(), x, y, width, height, embed).ok()?
        } else {
            Node::new(
                id.clone(),
                x,
                y,
                width,
                height,
                NodeKind::File {
                    file: file.clone(),
                    subpath: subpath.map(str::to_owned),
                },
            )
        };
        if note && let Ok(raw) = fs::read_to_string(path) {
            self.markdown.entry(path.to_owned()).or_insert_with(|| raw.clone());
            self.adopted_notes.entry(path.to_owned()).or_insert(raw);
        }
        self.links.insert(file, path.to_owned());
        if let Some(from) = wire_from
            && let Some(from_index) = self.scene.index_of(from)
        {
            let mut next = self.scene.canvas.clone();
            next.nodes_mut().push(node);
            let mut edge = Edge::new(self.scene.fresh_edge_id(), from, id.clone());
            if let (Some(from_node), Some(to_node)) = (
                next.nodes().get(from_index),
                next.nodes().last(),
            ) {
                let (from_side, to_side) = canvas_kit::links::best_sides(from_node, to_node);
                edge.from_side = Some(from_side);
                edge.to_side = Some(to_side);
            }
            next.edges_mut().push(edge);
            self.scene
                .replace_canvas_with_selection(next, std::slice::from_ref(&id));
            if let Some(index) = self.scene.index_of(&id) {
                self.parse(index);
            }
            self.commit(true, false);
            return Some(id);
        }
        let index = self.add_node_maybe_wired(node, false);
        self.scene.select(index);
        self.parse(index);
        self.commit(true, false);
        Some(id)
    }

    /// 跨画布粘贴时按目标目录改写文件引用；无法相对化的引用保持原样并由加载警告提示。
    pub(crate) fn remap_copied_files(&mut self, clip: &mut scene::Clipboard) {
        let mut map = std::collections::HashMap::new();
        for (file, path) in &self.copied_files {
            if let Some(next) =
                cards::relative_reference(&self.dir, self.asset_root.as_deref(), path)
                && next != *file
            {
                self.links.insert(next.clone(), path.clone());
                map.insert(file.clone(), next);
            }
        }
        if !map.is_empty() {
            clip.remap_files(&map);
        }
    }

    pub fn open_backlinks(&mut self) {
        let Some(index) = self.single_card() else {
            self.message = Some("请选择一张文件卡片再查看反向链接".into());
            return;
        };
        let Some(path) = self.attachment(index).map(Path::to_owned) else {
            self.message = Some("反向链接只适用于已加载的文件卡片".into());
            return;
        };
        let root = self.backlink_root();
        if !path.starts_with(&root) {
            self.message = Some("该文件不在附件根目录或画布目录内".into());
            return;
        }
        let Some(node) = self.scene.canvas.nodes().get(index) else {
            return;
        };
        let relative = path
            .strip_prefix(&root)
            .map(|relative| relative.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        let target = cards::BacklinkTarget {
            node_id: node.id.clone(),
            path: path.clone(),
            title: crate::storage::display_title(&path),
            relative,
        };
        self.layers_open = false;
        self.close_popovers();
        self.backlinks.start(&root, target);
    }

    pub fn backlink_root(&self) -> PathBuf {
        self.asset_root.clone().unwrap_or_else(|| self.dir.clone())
    }

    pub fn refresh_backlinks(&mut self) {
        let root = self.backlink_root();
        self.backlinks.refresh(&root);
    }

    pub fn toggle_backlinks(&mut self) {
        if self.backlinks.open {
            self.backlinks.close();
        } else {
            self.open_backlinks();
        }
    }

    /// 反链来源插入到目标卡片右侧；`wire` 为 true 时同时连接两张卡片。
    /// 画布已有同一文件卡片时复用并只补连线，重复关联不叠加新卡。
    pub fn insert_backlink(&mut self, path: &Path, wire: bool) {
        let target = self.backlinks.target.clone();
        let relative = cards::relative_reference(&self.dir, self.asset_root.as_deref(), path);
        let existing = self
            .scene
            .canvas
            .nodes()
            .iter()
            .position(|node| match &node.kind {
                NodeKind::File { file, .. } => {
                    self.links
                        .get(file)
                        .is_some_and(|known| known == path)
                        || relative.as_ref().is_some_and(|relative| relative == file)
                }
                _ => false,
            });
        let wire_from = wire
            .then(|| target.as_ref().map(|target| target.node_id.clone()))
            .flatten();
        if let Some(index) = existing {
            self.scene.select(index);
            if let Some(from) = wire_from.as_deref()
                && let Some(from_index) = self.scene.index_of(from)
            {
                let node_id = self.scene.canvas.nodes()[index].id.clone();
                let already = self.scene.canvas.edges().iter().any(|edge| {
                    (edge.from_node == from && edge.to_node == node_id)
                        || (edge.to_node == from && edge.from_node == node_id)
                });
                if !already {
                    let mut edge = Edge::new(self.scene.fresh_edge_id(), from, node_id.clone());
                    if let (Some(from_node), Some(to_node)) = (
                        self.scene.canvas.nodes().get(from_index),
                        self.scene.canvas.nodes().get(index),
                    ) {
                        let (from_side, to_side) = canvas_kit::links::best_sides(from_node, to_node);
                        edge.from_side = Some(from_side);
                        edge.to_side = Some(to_side);
                    }
                    self.scene.canvas.edges_mut().push(edge);                    self.commit(true, false);
                }
                self.message = Some("已关联已有卡片".into());
            }
            return;
        }
        let at = target
            .as_ref()
            .and_then(|target| self.scene.index_of(&target.node_id))
            .and_then(|index| self.scene.canvas.nodes().get(index))
            .map_or_else(
                || self.center(),
                |node| {
                    Point::new(
                        node.x as f64 + node.width as f64 + 220.,
                        node.y as f64 + node.height as f64 * 0.5,
                    )
                },
            );
        self.insert_file_card(path, at, wire_from.as_deref(), None);
        if self.scene.canvas.nodes().iter().all(|node| {
            !matches!(&node.kind, NodeKind::File { file, .. }
                if self.links.get(file).is_some_and(|known| known == path))
        }) {
            self.message = Some("文件不在当前画布目录或附件根目录内，无法插入卡片".into());
        }
    }

    /// 反链面板是异步扫描，轮询到结果时返回 true 触发重绘。
    pub fn poll_backlinks(&mut self) -> bool {
        self.backlinks.poll()
    }

    /// 在偏好设置的目录新建 Markdown 笔记并作为文件卡片插入画布。
    pub fn create_markdown_note_at(&mut self, name: &str, at: Point, tx: &mut Tx) {
        let title = name.trim();
        if title.is_empty() {
            return;
        }
        let target_dir = match crate::preferences::resolve_note_dir(
            &self.dir,
            &self.title,
            self.asset_root.as_deref(),
            &self.prefs,
        ) {
            Ok(dir) => dir,
            Err(err) => {
                self.message = Some(err);
                return;
            }
        };
        let initial = format!("# {title}\n\n");
        let note = match cards::create_note_in_dir(
            &self.dir,
            &target_dir,
            self.asset_root.as_deref(),
            Some(title),
            &initial,
        ) {
            Ok(note) => note,
            Err(err) => {
                self.message = Some(err);
                return;
            }
        };
        let width = 320;
        let height = 220;
        let node = Node::new(
            self.next_id(),
            (at.x - width as f64 / 2.).round() as i64,
            (at.y - height as f64 / 2.).round() as i64,
            width,
            height,
            NodeKind::File {
                file: note.file.clone(),
                subpath: None,
            },
        );
        self.links.insert(note.file.clone(), note.path.clone());
        self.markdown.insert(note.path.clone(), note.text.clone());
        self.adopted_notes.insert(note.path.clone(), note.text);
        let idx = self.add_node_maybe_wired(node, false);
        self.parse(idx);
        self.commit(true, false);
        self.begin_edit(idx, 2, tx);
        self.message = Some(format!("已新建笔记 {}", note.file));
    }
}
