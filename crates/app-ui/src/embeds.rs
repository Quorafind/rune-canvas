//! 公式、图表和 PDF 页面。纹理驻留与文档数据分开，视口变换不修改源文件。
use std::path::Path;

use animation::{Point, Rect};
use canvas_schema::{Node, NodeKind};
use exchange::Embed;
use rune::{El, TextStyle, el, text};

use crate::{embed_editor, pages::Request, paint, state::State};

pub fn special(node: &Node) -> bool {
    match &node.kind {
        NodeKind::File { file, .. } => Path::new(file)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf")),
        NodeKind::Text { .. } => node
            .extra
            .get(exchange::EMBED_KEY)
            .is_some_and(|e| matches!(e["type"].as_str(), Some("latex" | "mermaid"))),
        _ => false,
    }
}

fn key(id: &str) -> String {
    format!("embed/{id}")
}

impl State {
    pub fn update_embeds(&mut self, scale: f32) -> bool {
        let mut diagrams = Vec::new();
        let mut pages = Vec::new();
        let mut submit = |id: String, spec: Embed, side: u32| {
            if let Embed::Pdf { file, page, rect } = spec {
                if let Some(path) = self.links.get(&file) {
                    pages.push(Request {
                        id,
                        path: path.clone(),
                        page,
                        rect,
                        side,
                    });
                }
            } else {
                diagrams.push((id, spec));
            }
        };
        for (i, node) in self.scene.canvas.nodes().iter().enumerate() {
            if !special(node) {
                continue;
            }
            let pinned = self.pins.contains(node);
            if !pinned && !self.visible(i) {
                continue;
            }
            if let Some(spec) = exchange::embed(node) {
                let r = self.screen_rect(i);
                let zoom_ratio =
                    (self.camera.target_zoom() / self.camera.zoom().max(1e-6)).max(1.0);
                let target = (r.width.max(r.height) * zoom_ratio * scale as f64).ceil() as u32;
                submit(
                    key(&node.id),
                    spec,
                    target.max(if pinned { 1024 } else { 1 }),
                );
            }
        }
        self.previewing = self.embed_editor.is_some();
        if let Some(spec) = embed_editor::preview(self) {
            submit(embed_editor::PREVIEW.into(), spec, 1600);
        }
        self.diagrams.update(diagrams) | self.pages.update(pages)
    }

    pub fn apply_embed(
        &mut self,
        index: Option<usize>,
        spec: Embed,
        at: Option<animation::Point>,
    ) -> Result<(), String> {
        spec.validate()?;
        let i = if let Some(i) = index {
            let mut next = self
                .scene
                .canvas
                .nodes()
                .get(i)
                .ok_or("节点已移除")?
                .clone();
            if exchange::embed(&next).as_ref() == Some(&spec) {
                return Ok(());
            }
            exchange::set_embed(&mut next, spec)?;
            if !self.scene.replace_node(i, next) {
                return Err("未能更新所选节点".into());
            }
            i
        } else {
            let (w, h) = match spec {
                Embed::Latex { .. } => (346, 134),
                Embed::Mermaid { .. } => (454, 254),
                Embed::Pdf { .. } => (460, 340),
            };
            let center = at.unwrap_or_else(|| self.center());
            let n = exchange::make_embed(
                self.next_id(),
                (center.x - w as f64 * 0.5).round() as i64,
                (center.y - h as f64 * 0.5).round() as i64,
                w,
                h,
                spec,
            )?;
            self.add_node_maybe_wired(n, false)
        };
        self.ink.clear_selection();
        self.scene.select(i);
        self.commit(true, false);
        Ok(())
    }
}

const BADGE_HEIGHT: f64 = 20.;
const BADGE_GAP: f64 = 4.;

/// 使用屏幕点在页面上方留出独立区域，不改变页面的缩放、裁切或点击坐标。
fn badge_rect(card: Rect, viewport: Point, width: f64, selected: bool) -> Option<Rect> {
    let badge = Rect::new(
        card.x + 8.,
        card.y - BADGE_GAP - BADGE_HEIGHT,
        width,
        BADGE_HEIGHT,
    );
    // 选中时为居中的浮动工具栏预留半宽，悬停时只需避让端口与选框。
    let keep_clear = if selected { 136. } else { 17. };
    (card.height >= 24.
        && badge.x >= 8.
        && badge.y >= 76.
        && badge.x + width <= viewport.x - 8.
        && badge.y + badge.height <= viewport.y - 80.
        && badge.x + width + keep_clear <= card.center().x)
        .then_some(badge)
}

pub(crate) fn page_badge(s: &State, i: usize, card: Rect) -> Option<El> {
    let node = &s.scene.canvas.nodes()[i];
    let selected = s.scene.selected(i);
    if !matches!(node.kind, NodeKind::File { .. })
        || s.nesting.animating()
        || (s.input.hovered != Some(i)
            && (!selected || s.scene.selected_indices().nth(1).is_some()))
    {
        return None;
    }
    let id = key(&node.id);
    // 只显示当前实际纹理对应的页码，切换页面和首次解码期间不抢先显示新页码。
    let page = s.pages.current_page(&id)?;
    let (total, _) = s.pages.info(&id)?;
    let label = format!("PDF  {page} / {total}");
    let badge = badge_rect(card, s.viewport, label.len() as f64 * 7. + 14., selected)?;
    // 避免把上一页标题、相邻笔记或其他选区工具栏遮住。无空位时省略徽标。
    let origin = s.camera.screen_to_world(Point::new(badge.x, badge.y));
    let world = Rect::new(
        origin.x,
        origin.y,
        badge.width / s.camera.zoom(),
        badge.height / s.camera.zoom(),
    );
    if s.scene
        .canvas
        .nodes()
        .iter()
        .enumerate()
        .any(|(j, _)| j != i && !s.scene.hidden(j) && s.scene.visual_bounds(j).intersects(world))
        || [
            "selection-tools",
            "ink-panel",
            "nested-breadcrumbs",
            "recorder-bar",
        ]
        .into_iter()
        .filter_map(rune::memo::window_layout)
        .any(|[x, y, w, h]| badge.intersects(Rect::new(x.into(), y.into(), w.into(), h.into())))
    {
        return None;
    }
    Some(
        el().key(format!("page-badge-{}", node.id))
            .inert()
            .absolute((badge.x - card.x) as f32, (badge.y - card.y) as f32)
            .size(badge.width as f32, badge.height as f32)
            .radius(6.)
            .fill(paint::ink().alpha(0.86))
            .center()
            .child(
                text(label)
                    .font(TextStyle::new(11., 500.))
                    .color(rune::Color::WHITE),
            ),
    )
}

pub fn view(s: &State, i: usize, w: f32, h: f32, z: f32) -> El {
    let node = &s.scene.canvas.nodes()[i];
    let key = key(&node.id);
    let missing = |reason: &str| {
        el().size(w, h).center().child(
            text(reason.to_owned())
                .font(TextStyle::new((14. * z).clamp(7., 32.), 500.))
                .color(paint::muted())
                .wrap()
                .w_full(),
        )
    };
    let Some(spec) = exchange::embed(node) else {
        return missing("无效的嵌入参数");
    };
    let mut body = el().size(w, h).center().fill(rune::Color::WHITE);
    if let Embed::Pdf { file, .. } = spec {
        if !s.links.contains_key(&file) {
            return missing(&format!("未找到 PDF 附件 · {file}"));
        }
        body = body.child(s.pages.view(&key, w, h));
    } else {
        let pad = (12. * z).min(w.min(h) * 0.1);
        body = body.child(
            s.diagrams
                .view(&key, (w - 2. * pad).max(1.), (h - 2. * pad).max(1.)),
        );
        if s.diagrams.error(&key).is_some() {
            body = body.child(
                text("校对源码")
                    .font(TextStyle::new(11., 500.))
                    .color(rune::Color::srgb(0xaa4628))
                    .absolute(8., 6.),
            );
        }
    }
    body
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pdf_badge_stays_outside_page_crop_and_handles() {
        let viewport = Point::new(1320., 840.);
        for page in [
            Rect::new(606., 152., 594., 396.),
            Rect::new(606., 576., 594., 113.),
            Rect::new(533., 562., 742., 141.),
        ] {
            let badge = badge_rect(page, viewport, 84., true).unwrap();
            assert!(!badge.intersects(page));
            assert!(badge.y + badge.height <= page.y - 4.);
            assert!(badge.x + badge.width + 125. < page.center().x);
        }
    }

    #[test]
    fn no_badge_if_the_card_or_viewport_has_no_space() {
        let viewport = Point::new(720., 500.);
        for card in [
            Rect::new(100., 100., 32., 32.),
            Rect::new(100., 100., 500., 15.),
            Rect::new(45., 70., 500., 100.),
            Rect::new(-100., 200., 560., 100.),
        ] {
            assert!(badge_rect(card, viewport, 84., false).is_none());
        }
        let small = Rect::new(24., 220., 260., 130.);
        assert!(badge_rect(small, viewport, 84., false).is_some());
        assert!(badge_rect(small, viewport, 84., true).is_none());
    }
}
