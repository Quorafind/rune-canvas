//! 本地音频卡与录音浮窗。播放状态只查询 Rune 句柄，视图不打开文件。

use recorder::Phase;
use rune::{Color, Cursor, El, Icon, LineCap, Shape, TextStyle, canvas, col, el, icon, row, text};
use std::path::Path;

use crate::{
    paint::{accent, ink, muted, outline},
    state::State,
};

static PLAY: Icon = Icon {
    name: "canvas-audio-play",
    view: 24.,
    body: r#"<path fill="currentColor" d="M6 4Q6 2 8 3L21 11Q22 12 21 13L8 21Q6 22 6 20Z"/>"#,
};
static PAUSE: Icon = Icon {
    name: "canvas-audio-pause",
    view: 24.,
    body: r#"<path fill="currentColor" d="M5 4H10V20H5Z M14 4H19V20H14Z"/>"#,
};
static STOP: Icon = Icon {
    name: "canvas-audio-stop",
    view: 24.,
    body: r#"<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/>"#,
};

fn clock(sec: f64) -> String {
    let t = sec.max(0.) as u64;
    if t >= 3600 {
        format!("{}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60)
    } else {
        format!("{:02}:{:02}", t / 60, t % 60)
    }
}

fn control(glyph: &'static Icon, title: &'static str, size: f32, fg: Color, bg: Color) -> El {
    el().size(size, size)
        .center()
        .radius(size * 0.5)
        .fill(bg)
        .role("button")
        .focusable(true)
        .label(title)
        .help(title)
        .hover(bg.mix(fg, 0.14))
        .cursor(Cursor::Pointer)
        .child(icon(glyph, size * 0.54).color(fg))
}

pub fn card(s: &State, path: &Path, w: f32, h: f32, z: f32) -> El {
    let z = z.min(h / 88.).min(w / 206.).max(0.02);
    let playback = s.audio.playback(path);
    let show_stop = playback.is_some();
    let (pos, total) = playback.unwrap_or((0., None));
    let ratio = total
        .filter(|&d| d > 0.)
        .map_or(0., |d| (pos / d).clamp(0., 1.) as f32);
    let playing = s.audio.is_playing(path);
    let filename = path.file_name().unwrap_or_default().to_string_lossy();
    let label = if playing {
        "暂停播放"
    } else {
        "播放音频"
    };
    let src = path.to_owned();
    let play = control(
        if playing { &PAUSE } else { &PLAY },
        label,
        41. * z,
        Color::WHITE,
        accent(),
    )
    .on_press(move |s: &mut State| s.audio.toggle_playback(&src));
    // 首次按进度条也能直接开始播放，停止按钮出现时不能改变拖动中的坐标映射。
    let width = (w - 122. * z).max(1.);
    let length = width * ratio;
    let timeline = if length > 0. {
        el().size(width, 4. * z)
            .radius(2. * z)
            .fill(outline())
            .child(el().size(length, 4. * z).radius(2. * z).fill(accent()))
            .child(
                el().size(9. * z, 9. * z)
                    .radius(4.5 * z)
                    .absolute(length - 4.5 * z, -2.5 * z)
                    .fill(accent()),
            )
    } else {
        el().size(width, 4. * z).radius(2. * z).fill(outline())
    };
    let src = path.to_owned();
    let seek = el()
        .size(width, 19. * z)
        .center()
        .role("slider")
        .label("播放进度")
        .cursor(Cursor::Pointer)
        .help("拖动跳转")
        .on_drag(move |s: &mut State, d, _| {
            if !d.cancelled() && d.w > 0. {
                s.audio.seek_fraction(&src, f64::from(d.x / d.w));
            }
        })
        .child(timeline);
    let duration = total.map_or_else(
        || {
            if playing {
                "加载中".into()
            } else {
                "点击播放".into()
            }
        },
        |d| format!("{} / {}", clock(pos), clock(d)),
    );
    let detail = col()
        .w(width)
        .child(
            text(filename.into_owned())
                .font(TextStyle::new(14.5 * z, 600.))
                .color(ink())
                .truncate_middle(),
        )
        .child(seek)
        .child(
            text(duration)
                .font(TextStyle::new(11.5 * z, 450.).mono())
                .color(muted())
                .truncate(),
        );
    let mut body = row()
        .size(w, h)
        .items_center()
        .px(16. * z)
        .gap(12. * z)
        .child(play)
        .child(detail);
    if show_stop {
        body = body.child(
            control(&STOP, "停止播放", 24. * z, accent(), Color::srgb(0xe5efec))
                .on_press(|s: &mut State| s.audio.stop_playback()),
        );
    } else {
        let format = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_uppercase();
        body = body.child(
            el().size(24. * z, 18. * z)
                .center()
                .radius(4. * z)
                .fill(Color::srgb(0xe5efec))
                .child(
                    text(format)
                        .font(TextStyle::new(9. * z, 550.).mono())
                        .color(accent()),
                ),
        );
    }
    body
}

pub fn recorder_bar(s: &State, w: f32, _h: f32) -> El {
    let phase = s.audio.phase();
    let red = Color::srgb(0xce513d);
    let tint = if phase == Phase::Recording {
        red
    } else {
        muted()
    };
    let status = match phase {
        Phase::Starting => "启动中",
        Phase::Recording => "录音中",
        Phase::Paused => "已暂停",
        Phase::Stopping => "保存中",
        Phase::Idle => return el(),
    };
    let time = col()
        .w(68.)
        .gap(3.)
        .child(
            row()
                .items_center()
                .gap(5.)
                .child(el().size(7., 7.).radius(3.5).fill(tint))
                .child(text(status).font(TextStyle::new(12., 550.)).color(tint)),
        )
        .child(
            text(clock(s.audio.elapsed()))
                .font(TextStyle::new(13., 600.).mono())
                .color(ink()),
        );
    let mut waveform = Shape::new();
    for (i, &level) in s.audio.waveform().iter().enumerate() {
        let x = 1.5 + 3. * i as f32;
        let half = 0.3 + 14. * level;
        waveform = waveform.line(
            [x, 16. - half],
            [x, 16. + half],
            1.8,
            LineCap::Round,
            if level > 0. { tint } else { outline() },
        );
    }
    let mut bar = row()
        .key("recorder-bar")
        .absolute(w - 344., crate::tabs::TAB_BAR_H + 62.)
        .size(322., 64.)
        .items_center()
        .px(14.)
        .gap(12.)
        .radius(15.)
        .fill(Color::WHITE)
        .border(1., outline())
        .shadow(4., 14., ink().alpha(0.12))
        .hit()
        .child(time)
        .child(canvas(waveform).size(120., 32.));
    if matches!(phase, Phase::Paused | Phase::Recording) {
        let (glyph, label) = if phase == Phase::Paused {
            (&PLAY, "继续录音")
        } else {
            (&PAUSE, "暂停录音")
        };
        bar = bar.child(
            control(glyph, label, 34., accent(), Color::srgb(0xe5efec))
                .key("record-pause")
                .on_press(|s: &mut State| s.audio.toggle_pause()),
        );
    } else {
        bar = bar.child(el().size(34., 34.));
    }
    if phase != Phase::Stopping {
        bar = bar.child(
            control(&STOP, "停止并保存", 34., Color::WHITE, red)
                .key("record-stop")
                .on_press(|s: &mut State| s.audio.stop()),
        );
    }
    bar
}
