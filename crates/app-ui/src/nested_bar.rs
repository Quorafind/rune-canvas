//! 仅当进入子画布时显示，坐标均为 Rune 窗口逻辑点。
use crate::{
    icons,
    paint::{accent, ink, muted, outline},
    state::State,
};
use rune::{Color, Cursor, El, TextStyle, el, icon, memo, row, text};

type Bounds = [f32; 4];
const HEIGHT: f32 = 36.;

fn placement(
    w: f32,
    h: f32,
    doc: Bounds,
    actions: Bounds,
    obstacles: &[Option<Bounds>],
    selected: bool,
) -> Option<Bounds> {
    let left = doc[0] + doc[2] + 10.;
    let right = actions[0] - 10.;
    let width = (right - left).clamp(0., 448.);
    let center = [
        (0.5 * (w - width)).max(left).min(right - width),
        doc[1] + (doc[3] - HEIGHT) * 0.5,
        width,
        HEIGHT,
    ];
    let second = doc[1] + doc[3] + 9.;
    let compact = w.min(292.);
    let under_doc = [doc[0], second, compact, HEIGHT];
    let under_actions = [w - doc[0] - compact, second, compact, HEIGHT];
    let lower = [0.5 * (w - compact), second + HEIGHT + 10., compact, HEIGHT];
    let candidates = if selected && w < 940. {
        [under_doc, center, under_actions, lower]
    } else {
        [center, under_doc, under_actions, lower]
    };
    candidates.into_iter().find(|&[x, y, width, height]| {
        width >= 144.
            && x >= 0.
            && x + width <= w
            && y + height < h - 80.
            && obstacles.iter().flatten().all(|&[a, b, d, e]| {
                x + width + 5. <= a || a + d + 5. <= x || y + height + 5. <= b || b + e + 5. <= y
            })
    })
}

pub fn view(s: &State, w: f32, h: f32) -> Option<El> {
    if s.nesting.depth() == 0
        || !s.ready
        || s.menu_open
        || s.help
        || s.confirm_close
        || s.exporting
        || s.settings_open
        || s.history_open
        || s.arrange_open
        || s.context_menu.is_some()
        || s.prompt.is_some()
        || s.embed_editor.is_some()
    {
        return None;
    }
    let mut trail = s.nesting.ancestors();
    let parent = *trail.last()?;
    trail.push(s.title.as_str());
    let path = trail.join("  ›  ");
    // 用 Rune 观测到的真实工具栏宽度，首帧尚无测量时预留两侧按钮空间。
    let doc = memo::window_layout("document").unwrap_or([
        14.,
        20.,
        if w < 900. { 216. } else { 356. },
        40.,
    ]);
    let actions = memo::window_layout("actions").unwrap_or([
        w - if w < 900. { 248. } else { 288. },
        20.,
        0.,
        40.,
    ]);
    let selected = s.scene.selected_indices().next().is_some()
        || s.scene.selected_edge().is_some()
        || s.ink.has_selection();
    let obstacles = [
        memo::window_layout("selection-tools"),
        memo::window_layout("ink-panel"),
        memo::window_layout("recorder-bar"),
        s.message.as_ref().map(|_| {
            [
                w * 0.5 - 230.,
                if s.audio.active() { 151. } else { 77. },
                460.,
                82.,
            ]
        }),
    ];
    let [x, y, width, height] = placement(w, h, doc, actions, &obstacles, selected)?;
    let back_text = if width >= 275. {
        "返回父画布"
    } else if width >= 195. {
        "返回"
    } else {
        ""
    };
    let back_width = match back_text {
        "" => 28.,
        "返回" => 62.,
        _ => 98.,
    };
    let mut back = row()
        .key("nested-back")
        .role("button")
        .label("返回父画布")
        .help(format!("返回父画布 · {parent}"))
        .focusable(true)
        .cursor(Cursor::Pointer)
        .center()
        .gap(4.)
        .size(back_width, 28.)
        .radius(9.)
        .fill(Color::srgb(0xe5f0ed))
        .hover(Color::srgb(0xd7ebe6))
        .press_scale(0.94)
        .on_press(|s: &mut State| {
            s.leave_nested();
        })
        .child(icon(&icons::ARROW_START, 16.).color(accent()));
    if !back_text.is_empty() {
        back = back.child(
            text(back_text)
                .font(TextStyle::new(12., 550.))
                .color(accent()),
        );
    }
    let mut line = row()
        .key("nested-breadcrumbs")
        .role("navigation")
        .label(path.clone())
        .help(path)
        .hit()
        .h(height)
        .padding(4.)
        .items_center()
        .gap(6.)
        .radius(13.)
        .fill(Color::WHITE)
        .border(1., outline())
        .shadow(3., 10., ink().alpha(0.09))
        .child(back);
    let room = width - back_width - 20.;
    let count = trail.len().min(if room > 300. {
        4
    } else if room > 205. {
        3
    } else {
        2
    });
    let label_width = (room - (count - 1) as f32 * 24.) / count as f32;
    for i in 0..count {
        if i > 0 {
            line = line.child(icon(&icons::RIGHT, 12.).color(muted()));
        }
        let current = i + 1 == count;
        let name = if trail.len() > count && count >= 3 && i == count - 3 {
            "…"
        } else if i == 0 && count == 4 {
            trail[0]
        } else {
            trail[trail.len() - count + i]
        };
        line = line.child(
            text(name.to_owned())
                .key(if current {
                    "nested-current".into()
                } else {
                    format!("nested-ancestor-{i}")
                })
                .font(TextStyle::new(12.5, if current { 580. } else { 440. }))
                .color(if current { ink() } else { muted() })
                .max_w(label_width)
                .truncate_middle(),
        );
    }
    Some(el().absolute(x, y).size(width, height).center().child(line))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn narrow_selection_moves_under_document_and_avoids_palette() {
        let doc = [14., 20., 205., 40.];
        let actions = [520., 20., 136., 40.];
        let selection = Some([270., 24., 150., 40.]);
        let under = placement(720., 500., doc, actions, &[selection], true).unwrap();
        assert!(under[1] > 60. && under[0] + under[2] <= 720.);
        let alternate = placement(
            720.,
            500.,
            doc,
            actions,
            &[selection, Some([22., 80., 244., 305.])],
            true,
        )
        .unwrap();
        assert!(alternate[0] > 266. && alternate[1] + HEIGHT < 420.);
    }
}
