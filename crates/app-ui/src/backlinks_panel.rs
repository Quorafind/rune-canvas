//! 桌面端反向链接浮层：列出库内引用当前卡片的笔记与画布，可插入或连线。

use super::{Layout, State};
use crate::{
    cards::Backlink,
    icons,
    paint::{accent, ink, muted, outline, paper},
};
use rune::{Color, Cursor, El, ScrollSpec, TextStyle, col, el, icon, row, text};

const WIDTH: f32 = 336.;

fn header() -> El {
    let mut head = row()
        .w_full()
        .h(28.)
        .items_center()
        .gap(6.)
        .child(icon(&icons::LINK, 16.).color(accent()))
        .child(
            text("反向链接")
                .font(TextStyle::new(13., 620.))
                .color(ink())
                .grow(1.),
        );
    head = head
        .child(
            el().key("backlinks-refresh")
                .role("button")
                .label("重新扫描反向链接")
                .help("重新扫描当前库中的引用")
                .focusable(true)
                .size(24., 24.)
                .radius(6.)
                .center()
                .hover(paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| s.refresh_backlinks())
                .child(icon(&icons::SEARCH, 14.).color(muted())),
        )
        .child(
            el().key("backlinks-close")
                .role("button")
                .label("关闭反向链接")
                .help("关闭反向链接  Alt+B")
                .focusable(true)
                .size(24., 24.)
                .radius(6.)
                .center()
                .hover(paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| s.backlinks.close())
                .child(icon(&icons::CLOSE, 15.).color(muted())),
        );
    head
}

fn target_line(s: &State) -> El {
    let (title, relative) = s.backlinks.target.as_ref().map_or_else(
        || ("未选择卡片".to_owned(), String::new()),
        |target| (target.title.clone(), target.relative.clone()),
    );
    col()
        .w_full()
        .gap(2.)
        .child(
            text(title)
                .font(TextStyle::new(12.5, 560.))
                .color(ink())
                .truncate(),
        )
        .child(
            text(relative)
                .font(TextStyle::new(11., 440.))
                .color(muted())
                .truncate(),
        )
}

fn badge(canvas: bool) -> El {
    let (label, bg, fg) = if canvas {
        ("画布", Color::srgb(0xe6eef4), Color::srgb(0x2b6384))
    } else {
        ("笔记", Color::srgb(0xe1efe9), accent())
    };
    el().h(17.)
        .px(5.)
        .center()
        .radius(5.)
        .fill(bg)
        .child(text(label).font(TextStyle::new(10., 600.)).color(fg))
}

fn entry_row(entry: &Backlink) -> El {
    let path = entry.path.clone();
    let open_path = entry.path.clone();
    let canvas = entry.canvas;
    let mut actions = row().w_full().items_center().gap(4.).child(badge(canvas));
    if canvas {
        actions = actions.child(
            el().key(format!("backlinks-open-{}", entry.relative))
                .role("button")
                .label("打开画布")
                .help("在新画布视图中打开此文件")
                .focusable(true)
                .h(22.)
                .px(6.)
                .radius(5.)
                .center()
                .hover(Color::srgb(0xe9f0ed))
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State| s.open_next(&open_path))
                .child(text("打开").font(TextStyle::new(11., 520.)).color(ink())),
        );
    }
    actions = actions
        .child(
            el().key(format!("backlinks-insert-{}", entry.relative))
                .role("button")
                .label("插入为卡片")
                .help("把来源文件插入到当前画布")
                .focusable(true)
                .h(22.)
                .px(6.)
                .radius(5.)
                .center()
                .hover(Color::srgb(0xe9f0ed))
                .cursor(Cursor::Pointer)
                .on_press({
                    let path = path.clone();
                    move |s: &mut State| s.insert_backlink(&path, false)
                })
                .child(text("插入").font(TextStyle::new(11., 520.)).color(ink())),
        )
        .child(
            el().key(format!("backlinks-link-{}", entry.relative))
                .role("button")
                .label("关联到当前卡片")
                .help("插入来源文件并连接到当前卡片")
                .focusable(true)
                .h(22.)
                .px(6.)
                .radius(5.)
                .center()
                .fill(Color::srgb(0xedf4f1))
                .hover(Color::srgb(0xdfece7))
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State| s.insert_backlink(&path, true))
                .child(text("关联").font(TextStyle::new(11., 560.)).color(accent())),
        )
        .child(el().grow(1.));
    col()
        .w_full()
        .padding(9.)
        .gap(4.)
        .radius(10.)
        .fill(paper())
        .border(1., outline())
        .child(
            text(entry.title.clone())
                .font(TextStyle::new(12.5, 580.))
                .color(ink())
                .truncate(),
        )
        .child(
            text(entry.relative.clone())
                .font(TextStyle::new(10.5, 440.))
                .color(muted())
                .truncate(),
        )
        .child(
            text(entry.excerpt.clone())
                .font(TextStyle::new(11.5, 450.))
                .color(ink())
                .wrap(),
        )
        .child(actions)
}

pub(super) fn view(s: &State, (w, h): (f32, f32), ui: Layout) -> El {
    let top = if s.audio.active() {
        crate::tabs::TAB_BAR_H + 132.
    } else {
        crate::tabs::TAB_BAR_H + 18. + ui.height()
    };
    let max_body = (h - top - ui.margin - ui.height() - 150.).clamp(140., 420.);
    let mut list = col().w_full().gap(6.);
    if s.backlinks.loading {
        list = list.child(
            el().w_full().py(18.).center().child(
                text("正在扫描库内引用…")
                    .font(TextStyle::new(12., 450.))
                    .color(muted()),
            ),
        );
    } else if let Some(error) = &s.backlinks.error {
        list = list.child(
            el().w_full().py(18.).px(8.).center().child(
                text(error.clone())
                    .font(TextStyle::new(12., 450.))
                    .color(Color::srgb(0xb4493d)),
            ),
        );
    } else if s.backlinks.entries.is_empty() {
        list = list.child(
            el().w_full().py(18.).px(8.).center().child(
                text("暂无反向链接。把笔记拖入画布或在笔记中写入 [[双链]] 后刷新。")
                    .font(TextStyle::new(12., 450.))
                    .color(muted()),
            ),
        );
    } else {
        for entry in &s.backlinks.entries {
            list = list.child(entry_row(entry));
        }
    }
    let count = if s.backlinks.loading {
        "扫描中".to_owned()
    } else {
        format!("共 {} 处引用", s.backlinks.entries.len())
    };
    col()
        .key("backlinks-panel")
        .role("dialog")
        .label("反向链接")
        .absolute((w - ui.margin - WIDTH).max(ui.margin), top)
        .w(WIDTH)
        .padding(12.)
        .gap(8.)
        .radius(16.)
        .fill(Color::WHITE)
        .border(1., outline())
        .shadow(8., 26., ink().alpha(0.16))
        .modal(true, |s: &mut State| s.backlinks.close())
        .child(header())
        .child(target_line(s))
        .child(el().w_full().h(1.).fill(outline()))
        .child(
            el()
                .key("backlinks-scroll")
                .w_full()
                .h(max_body)
                .scroll(ScrollSpec::default())
                .child(list),
        )
        .child(el().w_full().h(1.).fill(outline()))
        .child(
            text(count)
                .font(TextStyle::new(11.5, 450.))
                .color(muted()),
        )
}
