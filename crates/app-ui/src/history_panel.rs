//! 桌面端画布历史记录浮层：展示最近版本，支持手动快照、回档、删除与清空。

use super::{Layout, State};
use crate::{
    history::{HistoryEntry, HistorySource, format_relative_time},
    icons,
    paint::{accent, ink, muted, outline, paper},
};
use rune::{Color, Cursor, El, ScrollSpec, TextStyle, col, el, icon, row, text};

const WIDTH: f32 = 340.;

pub(super) fn button(s: &State, ui: Layout) -> El {
    ui.cell("history", "历史记录", Some(s.history_open))
        .expanded(s.history_open)
        .on_press(|s: &mut State| s.toggle_history())
        .child(icon(&icons::HISTORY, 19.).color(if s.history_open {
            Color::WHITE
        } else {
            ink()
        }))
}

fn badge_colors(source: HistorySource) -> (Color, Color) {
    match source {
        HistorySource::Auto => (Color::srgb(0xe6eef4), Color::srgb(0x2b6384)),
        HistorySource::Backup => (Color::srgb(0xf5ece1), Color::srgb(0x9c5d23)),
        HistorySource::Manual | HistorySource::Checkpoint => (Color::srgb(0xe1efe9), accent()),
    }
}

fn header() -> El {
    row()
        .w_full()
        .h(30.)
        .items_center()
        .gap(8.)
        .child(icon(&icons::HISTORY, 17.).color(accent()))
        .child(
            text("历史记录")
                .font(TextStyle::new(14., 620.))
                .color(ink())
                .grow(1.),
        )
        .child(
            row()
                .key("history-checkpoint")
                .role("button")
                .label("保存当前快照")
                .help("手动保存一个历史快照")
                .focusable(true)
                .h(26.)
                .px(8.)
                .gap(4.)
                .items_center()
                .radius(7.)
                .fill(Color::srgb(0xedf4f1))
                .hover(Color::srgb(0xdfece7))
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| {
                    let added = s.record_history(HistorySource::Checkpoint);
                    s.message = Some(
                        if added {
                            "已保存当前版本快照"
                        } else {
                            "当前内容与最近快照一致，无需重复保存"
                        }
                        .into(),
                    );
                })
                .child(icon(&icons::PLUS, 13.).color(accent()))
                .child(text("快照").font(TextStyle::new(12., 540.)).color(accent())),
        )
        .child(
            el().key("history-close")
                .role("button")
                .label("关闭历史记录")
                .help("关闭历史记录  Esc")
                .focusable(true)
                .size(26., 26.)
                .center()
                .radius(7.)
                .hover(paper())
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| s.history_open = false)
                .child(icon(&icons::CLOSE, 16.).color(muted())),
        )
}

fn item_row(entry: &HistoryEntry) -> El {
    let (bg, fg) = badge_colors(entry.source);
    let restore_id = entry.id.clone();
    let delete_id = entry.id.clone();
    row()
        .key(format!("history-item-{}", entry.id))
        .w_full()
        .padding(8.)
        .gap(8.)
        .items_center()
        .radius(10.)
        .fill(paper())
        .border(1., outline())
        .child(
            col()
                .grow(1.)
                .gap(3.)
                .child(
                    row()
                        .items_center()
                        .gap(6.)
                        .child(
                            el().h(18.)
                                .px(6.)
                                .center()
                                .radius(5.)
                                .fill(bg)
                                .child(
                                    text(entry.source.label())
                                        .font(TextStyle::new(10.5, 600.))
                                        .color(fg),
                                ),
                        )
                        .child(
                            text(format_relative_time(entry.saved_at))
                                .font(TextStyle::new(11.5, 450.))
                                .color(muted()),
                        ),
                )
                .child(
                    text(entry.summary.format())
                        .font(TextStyle::new(12., 480.))
                        .color(ink()),
                ),
        )
        .child(
            el().key(format!("history-restore-{}", entry.id))
                .role("button")
                .label("回档到此版本")
                .help("先自动备份当前画布，再恢复到此版本（可 Ctrl+Z 撤销）")
                .focusable(true)
                .h(26.)
                .px(9.)
                .center()
                .radius(7.)
                .fill(Color::WHITE)
                .border(1., outline())
                .hover(Color::srgb(0xe6f1ed))
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State| {
                    s.restore_history(&restore_id);
                })
                .child(text("回档").font(TextStyle::new(12., 550.)).color(accent())),
        )
        .child(
            el().key(format!("history-delete-{}", entry.id))
                .role("button")
                .label("删除此历史版本")
                .help("删除此历史版本")
                .focusable(true)
                .size(26., 26.)
                .center()
                .radius(7.)
                .hover(Color::srgb(0xfbeceb))
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State| {
                    s.delete_history(&delete_id);
                })
                .child(icon(&icons::DELETE, 14.).color(muted())),
        )
}

pub(super) fn view(s: &State, (w, h): (f32, f32), ui: Layout) -> El {
    let top = if s.audio.active() {
        crate::tabs::TAB_BAR_H + 132.
    } else {
        crate::tabs::TAB_BAR_H + 18. + ui.height()
    };
    let max_body = (h - top - ui.margin - ui.height() - 122.).clamp(120., 360.);
    let mut list = col().w_full().gap(6.);
    if s.history_entries.is_empty() {
        list = list.child(
            el().w_full()
                .py(18.)
                .px(8.)
                .center()
                .child(
                    text("暂无历史记录。保存画布、自动保存或点击“快照”都会记录版本。")
                        .font(TextStyle::new(12., 450.))
                        .color(muted()),
                ),
        );
    } else {
        for entry in &s.history_entries {
            list = list.child(item_row(entry));
        }
    }
    let count_text = if s.history_entries.is_empty() {
        "暂无版本".to_owned()
    } else {
        format!("共 {} 个版本（最多 30 个）", s.history_entries.len())
    };
    let mut footer = row().w_full().h(26.).items_center().child(
        text(count_text)
            .font(TextStyle::new(11.5, 450.))
            .color(muted())
            .grow(1.),
    );
    if !s.history_entries.is_empty() {
        footer = footer.child(
            el().key("history-clear")
                .role("button")
                .label("清空历史记录")
                .help("清空当前画布的所有历史记录")
                .focusable(true)
                .h(24.)
                .px(8.)
                .center()
                .radius(7.)
                .hover(Color::srgb(0xfbeceb))
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| s.clear_history())
                .child(
                    text("清空历史")
                        .font(TextStyle::new(12., 500.))
                        .color(Color::srgb(0xb4493d)),
                ),
        );
    }

    col()
        .key("history-panel")
        .role("dialog")
        .label("历史记录")
        .absolute((w - ui.margin - WIDTH).max(ui.margin), top)
        .w(WIDTH)
        .padding(12.)
        .gap(8.)
        .radius(16.)
        .fill(Color::WHITE)
        .border(1., outline())
        .shadow(8., 26., ink().alpha(0.16))
        .modal(true, |s: &mut State| s.history_open = false)
        .child(header())
        .child(
            text("回档前自动备份当前状态，仅恢复画布内容，不覆盖外部笔记")
                .font(TextStyle::new(11., 450.))
                .color(muted()),
        )
        .child(el().w_full().h(1.).fill(outline()))
        .child(
            el().key("history-scroll")
                .w_full()
                .h(max_body)
                .scroll(ScrollSpec::default())
                .child(list),
        )
        .child(el().w_full().h(1.).fill(outline()))
        .child(footer)
}
