#![forbid(unsafe_code)]
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
mod actions;
mod arrangement;
mod card_ops;
mod cards;
mod context_menu;
mod controls;
mod diagrams;
mod draw_file;
mod drawing;
mod embed_editor;
mod embeds;
mod files;
mod history;
mod icons;
mod input;
mod media;
mod mindmap;
mod nested;
mod nested_bar;
mod nested_preview;
mod notes;
mod offscreen;
mod pages;
mod paint;
mod palette;
mod pin;
mod preferences;
mod shapes;
mod sound;
mod state;
mod storage;
mod tabs;
mod themes;
#[cfg(test)]
mod tests;

use rune::{App, AppSpec, Cx, El, QuitResponse, Titlebar, el};
use state::{SIZE, State};

fn view(s: &State, cx: &mut Cx<State>) -> El {
    let (w, h) = cx.window_size();
    let insets = cx.chrome_insets();
    let mut root = el()
        .key("root")
        .w_full()
        .h_full()
        .on_drop_files(|s: &mut State, paths, tx| {
            let p = tx
                .drop_point()
                .map(|e| {
                    s.camera
                        .screen_to_world(animation::Point::new(e.x.into(), e.y.into()))
                })
                .unwrap_or_else(|| s.center());
            s.drop_files(paths, p);
        })
        .child(paint::viewport(s, true));
    if s.palette_open && !s.ui_hidden {
        root = root.child(palette::view(s, w, h));
    }
    if s.audio.active() {
        root = root.child(sound::recorder_bar(s, w, h));
    }
    root = root.child(tabs::tab_bar(s, w, insets));
    root = controls::mount(root, s, (w, h));
    if let Some(bar) = nested_bar::view(s, w, h) {
        root = root.child(bar);
    }
    if let Some(menu) = context_menu::view(s, w, h) {
        root = root.child(menu);
    }
    if let Some(dialog) = actions::prompt_view(s, w, h) {
        root = root.child(dialog);
    }
    if let Some(dialog) = tabs::confirm_close_tab_view(s, w, h) {
        root = root.child(dialog);
    }
    if let Some(editor) = actions::edge_label_view(s, w, h) {
        root = root.child(editor);
    }
    if let Some(editor) = actions::shape_text_view(s, w, h) {
        root = root.child(editor);
    }
    if let Some(panel) = embed_editor::view(s, w, h) {
        root = root.child(panel);
    }
    if s.exporting {
        root = root.child(
            el().key("exporting")
                .absolute(0., 0.)
                .w_full()
                .h_full()
                .center()
                .fill(paint::ink().alpha(0.2))
                .modal_trap()
                .child(
                    el().padding(24.)
                        .radius(14.)
                        .fill(rune::Color::WHITE)
                        .child(rune::text("正在保存画布和附件…").color(paint::ink())),
                ),
        );
    }
    root
}

fn can_close(s: &mut State) -> bool {
    if s.nesting.dirty_ancestor() {
        s.message = Some("上层画布尚未保存，请逐层返回并保存更改".into());
        return false;
    }
    if s.embed_editor.is_some() {
        return false;
    }
    if s.audio.active() {
        s.audio.stop();
        s.message = Some("正在完成录音，请等音频卡片出现后再退出".into());
        return false;
    }
    if s.saving || !s.imports.is_empty() || s.landing.is_some() {
        return false;
    }
    if let Some(dirty_idx) = s.any_dirty_tab() {
        if dirty_idx != s.active_tab_index() {
            s.switch_tab(dirty_idx);
        }
        if s.nesting.dirty_ancestor() {
            s.message = Some("上层画布尚未保存，请逐层返回并保存更改".into());
            return false;
        }
        if s.save_on_close && s.path.is_some() {
            s.save(true);
            return false;
        }
        s.confirm_close = true;
        return false;
    }
    true
}
fn main() {
    let app = App::new(AppSpec {
        setup: Some(State::setup),
        poll: Some(State::poll),
        on_key: Some(State::key),
        min_size: Some((720., 500.)),
        ..AppSpec::new("Rune Canvas", SIZE, State::init, view)
    })
    .titlebar(Titlebar::new(tabs::TAB_BAR_H).own_frame(true))
    .on_quit_request(|s, _| {
        if can_close(s) {
            QuitResponse::Quit
        } else {
            QuitResponse::Defer
        }
    });
    pin::run(app);
}
