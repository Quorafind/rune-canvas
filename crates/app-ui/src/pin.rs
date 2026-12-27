//! 原生置顶窗口与主画布共享文档、播放器和纹理池，不复制视频流。

use std::{collections::HashMap, path::Path, time::Duration};

use canvas_schema::{Node, NodeKind};
use media_engine::{Demand, MediaKind};
use rune::{
    App, CloseResponse, Color, Cursor, Cx, El, Key, ScrollSpec, SharedWindowSpec, TextStyle,
    Titlebar, Tx, WindowHandle, WindowOptions, col, el, icon, row, text,
};

use crate::{
    icons, notes,
    paint::{accent, ink, muted, paper},
    state::State,
};

const HEADER: f32 = 36.;

struct Pin {
    node_id: String,
    handle: WindowHandle,
    media: Option<Demand>,
}

#[derive(Default)]
pub struct Pins {
    // 窗口键与文档 ID 分离，避免不同文档复用 ID 时，旧窗口的迟到回调关闭新窗口。
    windows: HashMap<String, Pin>,
    serial: u64,
    dirty: bool,
}

impl Pins {
    pub fn contains(&self, node: &Node) -> bool {
        self.windows
            .values()
            .any(|p| p.node_id == node.id && !p.handle.is_closed())
    }
    pub fn demands(&self) -> impl Iterator<Item = &Demand> {
        self.windows.values().filter_map(|p| p.media.as_ref())
    }

    pub fn take_dirty(&mut self) -> bool {
        let before = self.windows.len();
        self.windows.retain(|_, pin| !pin.handle.is_closed());
        std::mem::take(&mut self.dirty) || before != self.windows.len()
    }

    pub fn close_all(&mut self) {
        for (_, pin) in self.windows.drain() {
            pin.handle.close();
            self.dirty = true;
        }
    }

    fn resize(&mut self, key: &str, size: (f32, f32), scale: f32) {
        let Some(d) = self.windows.get_mut(key).and_then(|p| p.media.as_mut()) else {
            return;
        };
        let pixels = physical_size(size, scale);
        if (d.width, d.height) != pixels {
            (d.width, d.height) = pixels;
            self.dirty = true;
        }
    }
}

pub fn run(app: App<State>) {
    let handle = app.handle();
    app.on_ready(move |window| {
        let window = window.clone();
        handle.update(move |s, _| {
            if s.pinned {
                window.set_always_on_top(true);
            }
            s.main_window = Some(window);
        });
    })
    .on_focus(|s, focused, _| {
        s.on_window_focus(focused);
    })
    .on_close_request(|s, _| {
        if crate::can_close(s) {
            CloseResponse::Close
        } else {
            CloseResponse::Defer
        }
    })
    .run();
}

pub fn toggle(s: &mut State, _: &mut Tx) {
    s.pinned = !s.pinned;
    if let Some(handle) = &s.main_window {
        handle.set_always_on_top(s.pinned);
    }
}

fn physical_size((w, h): (f32, f32), scale: f32) -> (u32, u32) {
    let px = |n: f32| (n * scale).ceil().max(1.) as u32;
    (px(w), px(h - HEADER))
}

fn initial_size(node: &Node) -> (f32, f32) {
    let w = (node.width as f32).max(1.);
    let h = (node.height as f32).max(1.);
    let scale = (640. / w).min(480. / h).min(1.);
    ((w * scale).max(260.), (h * scale).max(142.) + HEADER)
}

fn caption(node: &Node) -> String {
    match &node.kind {
        NodeKind::File { file, .. } => Path::new(file).file_name().map_or_else(
            || "附件".to_owned(),
            |name| name.to_string_lossy().into_owned(),
        ),
        NodeKind::Link { url } => url.chars().take(64).collect(),
        NodeKind::Group { label, .. } => label.clone().unwrap_or_else(|| "分组背景".to_owned()),
        NodeKind::Text { text } => {
            let title = text
                .lines()
                .next()
                .unwrap_or_default()
                .trim_start_matches('#')
                .trim();
            if title.is_empty() {
                "画布笔记".into()
            } else {
                title.chars().take(64).collect()
            }
        }
    }
}

pub fn selected(s: &mut State, tx: &mut Tx) {
    let mut selection = s.scene.selected_indices();
    let (Some(i), None) = (selection.next(), selection.next()) else {
        s.message = Some("请先选中一个要置顶的节点".into());
        return;
    };
    let node = &s.scene.canvas.nodes()[i];
    if let Some(pin) = s
        .pins
        .windows
        .values()
        .find(|p| p.node_id == node.id && !p.handle.is_closed())
    {
        pin.handle.focus();
        return;
    }
    let size = initial_size(node);
    let media = s
        .attachment(i)
        .filter(|p| MediaKind::of(p).is_some())
        .map(|path| {
            let (w, h) = physical_size(size, tx.scale());
            Demand::new(path, w, h)
        });
    if media.is_none()
        && !crate::embeds::special(node)
        && s.source(i).is_none()
        && !matches!(node.kind, NodeKind::Link { .. })
        && !s.attachment(i).is_some_and(recorder::is_audio)
    {
        s.message = Some("该节点没有可独立置顶的内容".into());
        return;
    }
    s.pins.serial += 1;
    let key = format!("pin-{}", s.pins.serial);
    let spec = SharedWindowSpec::new(key.clone(), caption(node), size, view)
        .options(WindowOptions::default().always_on_top(true).resizable(true))
        .titlebar(Titlebar::new(HEADER).controls(false))
        .min_size((176., 106.))
        .poll(poll)
        .on_key(|_, ev, tx| match ev.key {
            Key::Escape | Key::Command('w') => {
                tx.close_window();
                true
            }
            _ => false,
        })
        .on_open_failed(|s, reason, _| s.message = Some(format!("置顶窗口打开失败 · {reason}")))
        .on_close(|s, tx| {
            if let Some(key) = tx.window_key()
                && s.pins.windows.remove(key).is_some()
            {
                s.pins.dirty = true;
            }
        });
    let handle = tx.open_shared_window(spec);
    s.pins.windows.insert(
        key,
        Pin {
            node_id: node.id.clone(),
            handle,
            media,
        },
    );
    s.pins.dirty = true;
}

fn locate(s: &State, key: Option<&str>) -> Option<usize> {
    s.scene.index_of(&s.pins.windows.get(key?)?.node_id)
}

fn poll(s: &mut State, _: f64, tx: &mut Tx) -> bool {
    let Some(i) = locate(s, tx.window_key()) else {
        tx.close_window();
        return false;
    };
    let Some(pin) = tx.window_key().and_then(|key| s.pins.windows.get(key)) else {
        return false;
    };
    if pin.media.is_none() {
        if s.attachment(i).is_some_and(|path| s.audio.is_playing(path)) {
            tx.wake_after(Duration::from_millis(33));
            return true;
        }
        return false;
    }
    // 主窗口最小化后不一定继续触发 poll。只推进媒体，不能用子窗口时钟积分主相机。
    if s.media.busy() {
        tx.wake_after(Duration::from_millis(25));
    }
    let forced = s.media.needs_plan();
    if s.pins.dirty || forced {
        s.pins.dirty = false;
        // 两个窗口可以在 DPI 不同的屏幕上。置顶纹理的尺寸已在自身布局时换算。
        let scale = s
            .main_window
            .as_ref()
            .and_then(WindowHandle::scale)
            .map_or(tx.scale(), |scale| scale as f32);
        return s.update_media(scale, forced);
    }
    s.media.receive()
}

fn content(s: &State, i: usize, w: f32, h: f32) -> El {
    let node = &s.scene.canvas.nodes()[i];
    if crate::embeds::special(node) {
        return crate::embeds::view(s, i, w, h, 1.);
    }
    if let Some(path) = s.attachment(i) {
        if MediaKind::of(path).is_some() {
            return el()
                .size(w, h)
                .fill(ink())
                .child(s.media.view(path, w, h, None));
        }
        if recorder::is_audio(path) {
            return crate::sound::card(s, path, w, h, 1.);
        }
    }
    if let Some(shape) = crate::shapes::draw(node, w, h, 1.) {
        return shape;
    }
    let source = match &node.kind {
        NodeKind::Link { url } => url.as_str(),
        _ => s.source(i).unwrap_or_default(),
    };
    let mut body = text(source.to_owned())
        .w_full()
        .wrap()
        .font(TextStyle::new(15.5, 400.).lh(26.))
        .color(ink());
    if let Some(p) = s
        .previews
        .get(&node.id)
        .filter(|p| p.source.as_ref() == source)
    {
        body = notes::apply_decorations(body, p.decorations(), 1.);
    } else if let NodeKind::Link { url } = &node.kind {
        let url = url.clone();
        body = body.color(accent()).cursor(Cursor::Pointer).on_press(
            move |s: &mut State, tx: &mut Tx| {
                if let Err(error) = tx.open_url_redacted(&url) {
                    s.message = Some(error.to_string());
                }
            },
        );
    }
    col()
        .key("pinned-content")
        .size(w, h)
        .padding(16.)
        .scroll(ScrollSpec::default())
        .child(body)
}

fn view(s: &State, cx: &mut Cx<State>) -> El {
    let Some(i) = locate(s, cx.window_key()) else {
        return el();
    };
    let (w, h) = cx.window_size();
    let title = row()
        .w_full()
        .h(HEADER)
        .px(8.)
        .gap(6.)
        .items_center()
        .fill(paper())
        .child(
            row()
                .key("pin-heading")
                .grow(1.)
                .min_w(0.)
                .h_full()
                .gap(7.)
                .items_center()
                .window_drag()
                .child(el().size(6., 6.).radius(3.).fill(accent()))
                .child(
                    text(caption(&s.scene.canvas.nodes()[i]))
                        .font(TextStyle::new(12.5, 550.))
                        .truncate()
                        .color(ink()),
                ),
        )
        .child(
            el().key("pin-canvas")
                .size(26., 26.)
                .radius(6.)
                .center()
                .label("返回画布")
                .help("返回画布")
                .role("button")
                .cursor(Cursor::Pointer)
                .hover(accent().alpha(0.1))
                .on_press(|_: &mut State, tx: &mut Tx| tx.focus_window("main"))
                .child(icon(&icons::BRAND, 16.).color(accent())),
        )
        .child(
            el().key("pin-close")
                .size(26., 26.)
                .radius(6.)
                .center()
                .label("关闭置顶窗口")
                .help("关闭置顶窗口  Esc")
                .role("button")
                .cursor(Cursor::Pointer)
                .hover(ink().alpha(0.09))
                .on_press(|_: &mut State, tx: &mut Tx| tx.close_window())
                .child(icon(&icons::CLOSE, 15.).color(muted())),
        );
    col()
        .key("pinned")
        .w_full()
        .h_full()
        .fill(Color::WHITE)
        .clip_soft(0.)
        .on_layout_tx(|s: &mut State, [_, _, w, h], tx| {
            if let Some(key) = tx.window_key() {
                s.pins.resize(key, (w, h), tx.scale());
            }
            tx.request_poll();
        })
        .child(title)
        .child(content(s, i, w, (h - HEADER).max(1.)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_initial_window_without_allocating_source_resolution() {
        let node = Node::new(
            "v",
            0,
            0,
            3840,
            2160,
            NodeKind::File {
                file: "clips/sun.mp4".into(),
                subpath: None,
            },
        );
        assert_eq!(caption(&node), "sun.mp4");
        let size = initial_size(&node);
        assert_eq!(size, (640., 360. + HEADER));
        assert_eq!(physical_size(size, 2.), (1280, 720));
        assert_eq!(physical_size((0., 0.), 1.), (1, 1));
    }

    #[test]
    fn pin_tracks_its_own_physical_size_and_release() {
        // 只排队共享窗口请求，不启动事件循环或创建原生窗口。
        let mut tx = Tx::default();
        let handle = tx.open_shared_window(SharedWindowSpec::new(
            "pin-1",
            "test",
            (240., 120.),
            |_: &(), _| el(),
        ));
        let mut pins = Pins::default();
        pins.windows.insert(
            "pin-1".into(),
            Pin {
                node_id: "a".into(),
                handle,
                media: Some(Demand::new("a.mp4", 240, 84)),
            },
        );
        pins.resize("pin-1", (240., 120.), 2.);
        assert!(pins.take_dirty());
        assert!(!pins.take_dirty());
        let d = pins.demands().next().unwrap();
        assert!(std::ptr::eq(
            d,
            pins.windows["pin-1"].media.as_ref().unwrap()
        ));
        assert_eq!((d.width, d.height), (480, 168));
        pins.close_all();
        assert!(pins.take_dirty());
        assert_eq!(pins.demands().count(), 0);
    }
}
