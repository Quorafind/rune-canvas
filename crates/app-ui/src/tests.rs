use std::{
    fs, thread,
    time::{Duration, Instant},
};

use animation::Point;
use editor::LineKind;
use rune::{Env, Key, KeyEvent, MagnifyEvent, Mods, PointerButton, Runtime};
use tempfile::TempDir;

use super::*;

const FIXTURE: &str = r##"{
  "nodes": [
    {"type":"text","id":"left","x":0,"y":0,"width":260,"height":200,"text":"# 日出\n**林海**"},
    {"type":"file","id":"right","x":400,"y":0,"width":260,"height":200,"file":"手记.md"}
  ],
  "edges":[{"id":"path","fromNode":"left","toNode":"right","label":"记录"}],
  "extension":{"enabled":true}
}"##;

fn ready() -> (TempDir, Runtime<State>) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("测试.canvas");
    fs::write(&path, FIXTURE).unwrap();
    fs::write(dir.path().join("手记.md"), "- [ ] 拍摄\n第二行").unwrap();
    let mut rt = Runtime::new(State::open(path), view, SIZE, Env::new(false, 1.0));
    rt.poll = Some(State::poll);
    rt.on_key = Some(State::key);
    wait_for(&mut rt, |s| s.ready && s.previews.len() == 2);
    (dir, rt)
}

#[track_caller]
fn wait_for(rt: &mut Runtime<State>, check: impl Fn(&State) -> bool) {
    let limit = Instant::now() + Duration::from_secs(5);
    loop {
        rt.frame(1. / 60.);
        if check(&rt.state) {
            break;
        }
        assert!(
            Instant::now() < limit,
            "等待画布响应超时 {:?}",
            rt.state.message
        );
        thread::sleep(Duration::from_millis(2));
    }
}

fn click(rt: &mut Runtime<State>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("找不到 {key}"));
    tap_at(rt, x, y);
}

fn tap_at(rt: &mut Runtime<State>, x: f32, y: f32) {
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(1. / 60.);
}

fn context_at(rt: &mut Runtime<State>, x: f32, y: f32) {
    rt.secondary_down(x, y);
    rt.secondary_up(x, y);
    rt.frame(1. / 60.);
}

fn nested_runtime(path: std::path::PathBuf) -> Runtime<State> {
    let mut rt = Runtime::new(State::open(path), view, SIZE, Env::new(false, 1.));
    rt.poll = Some(State::poll);
    rt.on_key = Some(State::key);
    wait_for(&mut rt, |s| s.ready);
    rt
}

#[test]
fn draw_file_is_rendered_read_only_on_parent_and_child_boards() {
    let dir = tempfile::tempdir().unwrap();
    let source = r##"{"type":"draw","version":1,"width":100.5,"height":80.2,"elements":[{"id":"a","type":"pen","points":[[3,5],[22,34]],"stroke":"#225588","strokeWidth":2.5}]}"##;
    let asset = dir.path().join("手绘.draw.json");
    fs::write(&asset, source).unwrap();
    let node = serde_json::json!({"type":"draw","id":"drawing","file":"手绘.draw.json","x":-250.5,"y":0.75,"width":200.25,"height":160.5});
    let child = dir.path().join("图.canvas");
    fs::write(&child, serde_json::json!({"nodes":[node]}).to_string()).unwrap();
    let path = dir.path().join("主.canvas");
    fs::write(&path,serde_json::json!({"nodes":[node,{"id":"inner","type":"file","file":"图.canvas","x":80,"y":0,"width":360,"height":250}]}).to_string()).unwrap();
    let mut rt = nested_runtime(path);
    wait_for(&mut rt, |s| {
        s.nesting.preview(s.attachment(1).unwrap()).is_some()
    });
    let s = &rt.state;
    let layer = s.nesting.preview(s.attachment(1).unwrap()).unwrap();
    assert!(layer.notes.is_empty());
    assert_eq!(layer.document.drawings.len(), 1);
    let path = s.attachment(0).unwrap();
    assert!(s.drawings.contains_key(path));
    assert!(s.source(0).is_none() && !s.previews.contains_key("drawing"));
    click(&mut rt, "node-drawing");
    click(&mut rt, "node-drawing");
    assert!(rt.state.editing.index.is_none());
    rt.state.write_source(0, "不能覆盖".into());
    assert!(!rt.state.dirty);
    assert_eq!(rt.state.markdown[rt.state.attachment(0).unwrap()], source);
    assert_eq!(fs::read_to_string(asset).unwrap(), source);
}

#[test]
fn nested_canvas_keeps_parent_shared_note_registration() {
    use crate::state::Action;
    let (dir, mut rt) = ready();
    rt.state.auto_save = false;
    let child = dir.path().join("子.canvas");
    fs::write(&child, r#"{"nodes":[]}"#).unwrap();
    let child_index = rt.state.scene.add(canvas_schema::Node::new(
        "child-card",
        700,
        0,
        460,
        340,
        canvas_schema::NodeKind::File {
            file: "子.canvas".into(),
            subpath: None,
        },
    ));
    rt.state
        .links
        .insert("子.canvas".into(), child.canonicalize().unwrap());
    let left = rt.state.scene.index_of("left").unwrap();
    rt.state.scene.select(left);
    let mut tx = rune::Tx::default();
    rt.state.act(Action::CardShareCopy, &mut tx);
    let note = dir.path().join("日出.md").canonicalize().unwrap();
    assert!(rt.state.adopted_notes.contains_key(&note));
    rt.state.scene.select(child_index);
    rt.state.enter_nested(child_index);
    wait_for(&mut rt, |s| s.nesting.depth() == 1);
    assert!(
        rt.state.adopted_notes.is_empty(),
        "子画布不应继承父级待登记笔记"
    );
    rt.state.leave_nested();
    assert_eq!(rt.state.nesting.depth(), 0);
    assert!(rt.state.adopted_notes.contains_key(&note));
    rt.state.act(Action::Save, &mut tx);
    wait_for(&mut rt, |s| !s.saving && s.message.is_none());
    let saved = canvas_schema::Canvas::from_json(
        &fs::read_to_string(dir.path().join("测试.canvas")).unwrap(),
    )
    .unwrap();
    assert!(saved.nodes().iter().any(|node| {
        matches!(&node.kind, canvas_schema::NodeKind::File { file, .. } if file == "日出.md")
    }));
}

fn child_document(file: &str) -> String {
    serde_json::json!({"nodes":[
        {"id":"ref","type":"file","file":file,"x":0,"y":0,"width":460,"height":340},
        {"id":"caption","type":"text","text":"草稿","x":600,"y":100,"width":260,"height":160}
    ]})
    .to_string()
}

fn zoom_over(rt: &mut Runtime<State>, key: &str, dy: f32) {
    let (x, y) = rt.find(key).unwrap();
    let mut ev = rune::WheelEvent::new(0., dy)
        .at(x, y)
        .precise(false)
        .notch(true);
    ev.mods = Mods::CTRL;
    rt.wheel_event(ev);
    rt.frame(1. / 60.);
}

#[test]
fn nested_transition_keeps_live_layers_and_reverses_from_the_card() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("holder.canvas");
    fs::write(&path, child_document("sub.canvas")).unwrap();
    fs::write(dir.path().join("sub.canvas"), FIXTURE).unwrap();
    fs::write(dir.path().join("手记.md"), "第二页").unwrap();
    let mut rt = nested_runtime(path);
    wait_for(&mut rt, |s| {
        s.nesting.preview(s.attachment(0).unwrap()).is_some()
    });
    let card = rt.state.screen_rect(0);
    rt.state.enter_nested(0);
    wait_for(&mut rt, |s| s.nesting.depth() == 1);
    assert!(rt.state.nesting.expanding());
    let first = rt.presented("active-board").unwrap().0;
    assert!((f64::from(first[0]) - card.x).abs() < 20.);
    assert!(rt.find("leaving-board").is_some() && rt.find("node-left").is_some());
    for _ in 0..10 {
        rt.frame(1. / 60.);
        let (outer, opacity) = rt.presented("active-board").unwrap();
        let (surface, backing) = rt.presented("nested-page-surface").unwrap();
        assert_eq!(opacity, 1.);
        assert_eq!(backing, 1.);
        assert!((surface[2] - outer[2]).abs() < 1. && (surface[3] - outer[3]).abs() < 1.);
    }
    let mid = rt.presented("active-board").unwrap().0;
    assert!(mid[2] > first[2] && mid[2] < SIZE.0);
    key(&mut rt, Key::Escape);
    assert_eq!(rt.state.nesting.depth(), 0);
    assert!(rt.state.nesting.animating() && !rt.state.nesting.expanding());
    assert!(rt.find("node-left").is_some() && rt.find("node-ref").is_some());
    for _ in 0..36 {
        if !rt.state.nesting.animating() {
            break;
        }
        assert_eq!(rt.presented("leaving-board").unwrap().1, 1.);
        assert_eq!(rt.presented("nested-page-surface").unwrap().1, 1.);
        rt.frame(1. / 60.);
    }
    assert!(!rt.state.nesting.animating());
    assert!(rt.find("leaving-board").is_none());
}

#[test]
fn nested_wheel_navigation_preserves_unsaved_parent_and_refreshes_child_after_save() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("起点.canvas");
    let child = dir.path().join("第二页.canvas");
    fs::write(&root, child_document("第二页.canvas")).unwrap();
    fs::write(&child, FIXTURE).unwrap();
    fs::write(dir.path().join("手记.md"), "## 子画布笔记").unwrap();
    let before = fs::read(&root).unwrap();
    let mut rt = nested_runtime(root.clone());
    wait_for(&mut rt, |s| {
        s.nesting
            .preview(s.attachment(0).unwrap())
            .is_some_and(|b| b.notes.len() == 2)
    });
    rt.state.write_source(1, "父级尚未保存".into());
    let offset = rt.state.camera.offset();
    let zoom = rt.state.camera.zoom();
    zoom_over(&mut rt, "node-ref", 400.);
    wait_for(&mut rt, |s| s.nesting.depth() == 1);
    assert_eq!(rt.state.title, "第二页");
    assert_eq!(rt.state.nesting.ancestors(), ["起点"]);
    assert!(!rt.state.can_switch() && !crate::can_close(&mut rt.state));
    assert!(rt.find("nested-back").is_some());
    zoom_over(&mut rt, "node-left", -300.);
    assert_eq!(rt.state.nesting.depth(), 1, "切换冷却期不应立即退出");
    rt.state.write_source(0, "## 新子标题".into());
    click(&mut rt, "nested-back");
    assert_eq!(rt.state.nesting.depth(), 1);
    assert!(rt.state.message.as_deref().unwrap().contains("保存"));
    key(&mut rt, Key::Command('s'));
    wait_for(&mut rt, |s| !s.dirty && !s.saving);
    for _ in 0..22 {
        rt.frame(1. / 60.);
    }
    zoom_over(&mut rt, "node-left", -300.);
    wait_for(&mut rt, |s| s.nesting.depth() == 0);
    assert_eq!(rt.state.camera.offset(), offset);
    assert_eq!(rt.state.camera.zoom(), zoom);
    assert_eq!(rt.state.source(1), Some("父级尚未保存"));
    assert!(rt.state.dirty);
    assert_eq!(fs::read(&root).unwrap(), before);
    wait_for(&mut rt, |s| {
        s.nesting
            .preview(s.attachment(0).unwrap())
            .is_some_and(|b| {
                b.notes
                    .get(&0)
                    .is_some_and(|p| p.source.as_ref() == "## 新子标题")
            })
    });
    key(&mut rt, Key::Command('z'));
    assert_eq!(rt.state.source(1), Some("草稿"));
}

#[test]
fn nested_double_click_allows_five_levels_and_prevents_sixth() {
    let dir = tempfile::tempdir().unwrap();
    for i in 0..=6 {
        let path = dir.path().join(format!("{i}.canvas"));
        fs::write(path, child_document(&format!("{}.canvas", i + 1))).unwrap();
    }
    let mut rt = nested_runtime(dir.path().join("0.canvas"));
    for depth in 1..=5 {
        click(&mut rt, "node-ref");
        click(&mut rt, "node-ref");
        wait_for(&mut rt, |s| s.nesting.depth() == depth);
        assert_eq!(rt.state.title, depth.to_string());
    }
    click(&mut rt, "node-ref");
    click(&mut rt, "node-ref");
    assert_eq!(rt.state.nesting.depth(), 5);
    assert!(!rt.state.nesting.entering());
    assert!(rt.state.message.as_deref().unwrap().contains("5 层"));
    click(&mut rt, "nested-back");
    assert_eq!(rt.state.nesting.depth(), 4);
    assert_eq!(rt.state.title, "4");
}

#[test]
fn nested_drop_attaches_a_canvas_and_open_command_still_switches_documents() {
    let (dir, mut rt) = ready();
    let child = dir.path().join("子图.canvas");
    fs::write(&child, child_document("测试.canvas")).unwrap();
    let p = Point::new(120., 25.);
    rt.state.drop_files(std::slice::from_ref(&child), p);
    wait_for(&mut rt, |s| s.scene.canvas.nodes().len() == 3);
    assert_eq!(rt.state.title, "测试");
    assert_eq!(rt.state.scene.rect(2).center(), p);
    assert_eq!(rt.state.nested_file(2), Some("子图.canvas"));
    rt.state.save(false);
    wait_for(&mut rt, |s| !s.dirty);
    click(&mut rt, "nested-enter-2");
    wait_for(&mut rt, |s| s.nesting.depth() == 1);
    rt.state.enter_nested(0);
    assert!(rt.state.message.as_deref().unwrap().contains("循环引用"));
    assert!(!rt.state.nesting.entering());
    rt.state.leave_nested();
    rt.state.open_next(&child);
    wait_for(&mut rt, |s| s.title == "子图");
    assert_eq!(rt.state.nesting.depth(), 0);
}

#[test]
fn nested_missing_and_invalid_references_leave_active_document_intact() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path().join("parent.canvas");
    fs::write(&parent, child_document("missing.canvas")).unwrap();
    let mut rt = nested_runtime(parent.clone());
    rt.state.enter_nested(0);
    assert!(rt.state.message.as_deref().unwrap().contains("未找到"));
    fs::write(dir.path().join("missing.canvas"), "{broken").unwrap();
    rt.state.open_next(&parent);
    wait_for(&mut rt, |s| s.attachment(0).is_some());
    rt.state.enter_nested(0);
    wait_for(&mut rt, |s| !s.nesting.entering());
    assert!(rt.state.message.is_some());
    assert_eq!(rt.state.nesting.depth(), 0);
    assert_eq!(rt.state.title, "parent");
    assert!(!rt.state.dirty);
}

fn key(rt: &mut Runtime<State>, key: Key) {
    let mods = if matches!(key, Key::Command(_)) {
        Mods::CMD
    } else {
        Mods::NONE
    };
    rt.key(KeyEvent { key, mods });
    rt.frame(1. / 60.);
}

#[test]
#[cfg(windows)]
fn edit_embeds_and_keep_all_four_visible_while_navigating() {
    use crate::embed_editor::{self, PREVIEW};
    let dir = tempfile::tempdir().unwrap();
    let examples = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples");
    let name = "Embeds.excalidraw.md";
    let path = dir.path().join(name);
    fs::copy(examples.join(name), &path).unwrap();
    let media = dir.path().join("media");
    fs::create_dir(&media).unwrap();
    let pdf = media.join("pages.pdf");
    fs::copy(examples.join("media/pages.pdf"), &pdf).unwrap();
    let bytes = fs::read(&pdf).unwrap();
    let mut rt = Runtime::new(State::open(path.clone()), view, SIZE, Env::new(false, 1.0));
    rt.state.setup(std::sync::Arc::new(|| {}));
    rt.poll = Some(State::poll);
    rt.on_key = Some(State::key);
    let ready = |s: &State| {
        s.ready
            && s.pages.current_page("embed/pdfpage2") == Some(2)
            && s.pages.current_page("embed/pdfcrop3") == Some(3)
            && ["latex001", "chart001"].iter().all(|&id| {
                s.scene
                    .index_of(id)
                    .and_then(|i| exchange::embed(&s.scene.canvas.nodes()[i]))
                    .is_some_and(|spec| s.diagrams.ready_for(&format!("embed/{id}"), &spec))
            })
    };
    wait_for(&mut rt, ready);
    for delta in [-0.36, 0.5625] {
        rt.magnify_event(MagnifyEvent::new(delta).at(660., 420.));
        for _ in 0..60 {
            rt.frame(1. / 60.);
            assert!(ready(&rt.state), "相机运动中不能释放嵌入内容");
        }
    }
    click(&mut rt, "node-pdfpage2");
    click(&mut rt, "selection-edit");
    wait_for(&mut rt, |s| s.pages.current_page(PREVIEW) == Some(2));
    click(&mut rt, "embed-prev");
    wait_for(&mut rt, |s| s.pages.current_page(PREVIEW) == Some(1));
    click(&mut rt, "embed-apply");
    wait_for(&mut rt, |s| {
        s.pages.current_page("embed/pdfpage2") == Some(1)
    });
    assert_eq!(rt.state.pages.current_page("embed/pdfcrop3"), Some(3));
    click(&mut rt, "undo");
    wait_for(&mut rt, ready);
    for (id, source) in [
        ("latex001", r"E=mc^2"),
        ("chart001", "flowchart LR\n  A --> B"),
    ] {
        click(&mut rt, &format!("node-{id}"));
        click(&mut rt, "selection-edit");
        key(&mut rt, Key::Command('a'));
        key(&mut rt, Key::Text(source.into()));
        wait_for(&mut rt, |s| {
            embed_editor::preview(s).is_some_and(|v| s.diagrams.ready_for(PREVIEW, &v))
        });
        click(&mut rt, "embed-apply");
        wait_for(&mut rt, ready);
        let i = rt.state.scene.index_of(id).unwrap();
        assert_eq!(
            rt.state.scene.canvas.nodes()[i].extra["runeEmbed"]["source"],
            source
        );
    }
    rt.state.save(false);
    wait_for(&mut rt, |s| !s.saving);
    assert!(!rt.state.dirty);
    let c = exchange::from_excalidraw_md(&fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(c.edges().len(), 3);
    assert_eq!(c.nodes().len(), 5);
    assert_eq!(fs::read(pdf).unwrap(), bytes);
}

#[test]
fn pointer_drag_undo_zoom_and_pan_go_through_rune() {
    let (_dir, mut rt) = ready();
    let (x, y) = rt.find("node-left").unwrap();
    rt.pointer_down(x, y);
    rt.pointer_move(x + 40., y + 60.);
    rt.pointer_up(x + 40., y + 60.);
    rt.frame(1. / 60.);
    let n = &rt.state.scene.canvas.nodes()[0];
    assert_eq!((n.x, n.y), (40, 60));
    click(&mut rt, "undo");
    assert_eq!(rt.state.scene.canvas.nodes()[0].x, 0);
    let anchor = Point::new(x.into(), y.into());
    let world = rt.state.camera.screen_to_world(anchor);
    rt.magnify_event(MagnifyEvent::new(1.).at(x, y));
    for _ in 0..100 {
        rt.frame(1. / 120.);
        assert!(rt.state.camera.world_to_screen(world).distance(anchor) < 1e-6);
    }
    assert!((rt.state.camera.zoom() - 2.).abs() < 0.001);
    let old = rt.state.camera.offset();
    rt.button_down(x, y, PointerButton::Middle);
    rt.pointer_move(x + 20., y + 10.);
    rt.button_up(x + 20., y + 10., PointerButton::Middle);
    rt.frame(1. / 60.);
    assert!(rt.state.camera.offset().distance(old) > 18.);
}

#[test]
fn double_click_on_paper_creates_one_focused_note_at_the_zoomed_pointer() {
    let (_dir, mut rt) = ready();
    rt.magnify_event(MagnifyEvent::new(0.5).at(660., 420.));
    for _ in 0..90 {
        rt.frame(1. / 60.);
    }
    rt.state.scene.select_all();
    let at = Point::new(911., 183.);
    let world = rt.state.camera.screen_to_world(at);
    tap_at(&mut rt, 909., 182.);
    assert_eq!(rt.state.scene.canvas.nodes().len(), 2);
    assert!(rt.state.scene.selected_indices().next().is_none());
    tap_at(&mut rt, at.x as f32, at.y as f32);
    assert_eq!(rt.state.scene.canvas.nodes().len(), 3);
    assert!(rt.state.scene.rect(2).center().distance(world) < 0.71);
    assert_eq!(rt.state.editing.index, Some(2));
    assert!(rt.find("editor").is_some() && rt.state.dirty);
    key(&mut rt, Key::Text("空白处的新卡片".into()));
    assert_eq!(rt.state.source(2), Some("空白处的新卡片"));
}

#[test]
fn drags_modifiers_and_secondary_buttons_never_count_as_blank_clicks() {
    let (_dir, mut rt) = ready();
    let (x, y) = (880., 165.);
    tap_at(&mut rt, x, y);
    rt.pointer_down(x, y);
    rt.pointer_move(x + 50., y + 24.);
    rt.frame(1. / 60.);
    rt.pointer_move(x, y);
    rt.pointer_up(x, y);
    rt.frame(1. / 60.);
    tap_at(&mut rt, x, y);
    rt.physical_input(rune::PhysicalInput::Modifiers(Mods::SHIFT));
    tap_at(&mut rt, x, y);
    tap_at(&mut rt, x, y);
    rt.physical_input(rune::PhysicalInput::Modifiers(Mods::NONE));
    for button in [PointerButton::Secondary, PointerButton::Middle] {
        for _ in 0..2 {
            rt.button_down(x, y, button);
            rt.button_up(x, y, button);
            rt.frame(1. / 60.);
            if rt.state.context_menu.is_some() {
                key(&mut rt, Key::Escape);
            }
        }
    }
    key(&mut rt, Key::Text("h".into()));
    tap_at(&mut rt, x, y);
    tap_at(&mut rt, x, y);
    key(&mut rt, Key::Text("p".into()));
    tap_at(&mut rt, x, y);
    tap_at(&mut rt, x, y);
    assert_eq!(rt.state.scene.canvas.nodes().len(), 2);
    assert!(rt.state.editing.index.is_none());
}

#[test]
fn context_menu_inserts_at_requested_world_point_after_edge_avoidance() {
    let (_dir, mut rt) = ready();
    rt.magnify_event(MagnifyEvent::new(0.5).at(660., 420.));
    for _ in 0..90 {
        rt.frame(1. / 60.);
    }
    rt.state.scene.select_all();
    // 避开右下角常驻小地图（y: 638..762），仍在靠右靠下会触发边缘避让的空白区域右击。
    let p = Point::new(1272., 590.);
    let at = rt.state.camera.screen_to_world(p);
    context_at(&mut rt, p.x as f32, p.y as f32);
    assert_eq!(rt.state.context_menu, Some(p));
    assert_eq!(rt.state.menu_world(), Some(at));
    assert!(rt.state.scene.selected_indices().next().is_none());
    assert!(rt.find("context-menu").is_some());
    click(&mut rt, "context-note");
    assert!(rt.state.context_menu.is_none());
    assert_eq!(rt.state.editing.index, Some(2));
    assert!(rt.state.scene.rect(2).center().distance(at) < 0.71);
    key(&mut rt, Key::Text("右键新建".into()));
    assert_eq!(rt.state.source(2), Some("右键新建"));
}

#[test]
fn right_click_keeps_existing_multi_selection_then_targets_wire_or_single_node() {
    let (_dir, mut rt) = ready();
    rt.state.scene.select_all();
    let (x, y) = rt.find("node-left").unwrap();
    context_at(&mut rt, x, y);
    assert!(rt.state.context_menu.is_some());
    assert_eq!(rt.state.scene.selected_indices().count(), 2);
    key(&mut rt, Key::Escape);
    assert!(rt.state.context_menu.is_none());
    assert_eq!(rt.state.scene.selected_indices().count(), 2);
    let wire = rt
        .state
        .camera
        .world_to_screen(rt.state.scene.edge(0).unwrap().sample(0.5));
    context_at(&mut rt, wire.x as f32, wire.y as f32);
    assert_eq!(rt.state.scene.selected_edge(), Some(0));
    assert!(rt.find("context-sub-edge-arrows").is_some());
    click(&mut rt, "context-sub-edge-arrows");
    assert!(rt.find("context-arrow-start").is_some());
    // 第一次 Esc 收起二级子菜单，第二次 Esc 关闭整个右键菜单
    key(&mut rt, Key::Escape);
    assert!(rt.state.open_context_submenu.is_none());
    assert!(rt.state.context_menu.is_some());
    key(&mut rt, Key::Escape);
    assert!(rt.state.context_menu.is_none());
    context_at(&mut rt, x, y);
    assert!(rt.state.scene.selected(0));
    assert_eq!(rt.state.scene.selected_edge(), None);
    assert!(rt.find("context-edit").is_some());
    let menu_rect = rt.presented("context-menu").unwrap().0;
    let outside_x = if menu_rect[0] > 40. {
        menu_rect[0] - 20.
    } else {
        menu_rect[0] + menu_rect[2] + 20.
    };
    tap_at(&mut rt, outside_x, menu_rect[1] + 20.);
    assert!(rt.state.context_menu.is_none());
    assert!(!rt.state.dirty);
}

#[test]
fn right_drag_pans_without_a_menu_and_click_jitter_never_starts_inertia() {
    let (_dir, mut rt) = ready();
    let start = rt.state.camera.offset();
    rt.secondary_down(860., 170.);
    rt.pointer_move(862., 169.);
    rt.secondary_up(862., 169.);
    rt.frame(1. / 60.);
    assert!(rt.state.context_menu.is_some());
    assert_eq!(rt.state.camera.offset(), start);
    assert!(!rt.state.camera.is_animating());
    key(&mut rt, Key::Escape);
    rt.secondary_down(860., 170.);
    rt.pointer_move(912., 155.);
    rt.secondary_up(912., 155.);
    rt.frame(1. / 60.);
    assert!(rt.state.context_menu.is_none());
    assert!(rt.state.camera.offset().distance(start) > 40.);
    rt.secondary_down(860., 170.);
    rt.pointer_move(830., 155.);
    rt.frame(1. / 60.);
    rt.pointer_move(860., 170.);
    rt.secondary_up(860., 170.);
    rt.frame(1. / 60.);
    assert!(rt.state.context_menu.is_none());
}

#[test]
fn right_click_inside_text_input_does_not_replace_the_field_menu() {
    let (_dir, mut rt) = ready();
    click(&mut rt, "node-left");
    click(&mut rt, "node-left");
    let (x, y) = rt.find("editor").unwrap();
    context_at(&mut rt, x, y);
    assert!(rt.state.context_menu.is_none());
    assert_eq!(rt.state.editing.index, Some(0));
    assert!(rt.find("editor").is_some());
    assert!(!rt.state.dirty);
}

#[test]
fn double_click_on_a_wire_or_selected_handle_does_not_create_a_card() {
    let (_dir, mut rt) = ready();
    let center = rt
        .state
        .camera
        .world_to_screen(rt.state.scene.edge(0).unwrap().sample(0.5));
    for _ in 0..2 {
        tap_at(&mut rt, center.x as f32, center.y as f32);
    }
    assert_eq!(rt.state.scene.selected_edge(), Some(0));
    click(&mut rt, "node-left");
    let rect = rt.state.screen_rect(0);
    for (x, y) in [
        (rect.center().x, rect.y - 4.),
        (rect.x + rect.width + 3., rect.y + rect.height + 3.),
    ] {
        for _ in 0..2 {
            tap_at(&mut rt, x as f32, y as f32);
        }
    }
    assert_eq!(rt.state.scene.canvas.nodes().len(), 2);
    assert_eq!(rt.state.scene.canvas.edges().len(), 1);
    assert!(rt.state.editing.index.is_none());
}

#[test]
fn text_edit_selection_expands_syntax_then_saves_and_reopens() {
    let (dir, mut rt) = ready();
    click(&mut rt, "node-left");
    click(&mut rt, "node-left");
    assert_eq!(rt.state.editing.index, Some(0));
    assert!(rt.find("editor").is_some());
    key(&mut rt, Key::Text("山".into()));
    wait_for(&mut rt, |s| s.previews["left"].source.contains('山'));
    assert!(rt.state.dirty);
    assert_eq!(rt.state.editing.line, Some(1));
    assert_eq!(rt.state.previews["left"].lines[1].kind, LineKind::Source);
    key(&mut rt, Key::Up);
    wait_for(&mut rt, |s| {
        s.previews["left"].lines[0].kind == LineKind::Source
    });
    assert!(
        rt.state.previews["left"].lines[1]
            .spans
            .iter()
            .any(|t| t.style.bold)
    );
    key(&mut rt, Key::Escape);
    wait_for(&mut rt, |s| {
        s.editing.index.is_none() && s.previews["left"].lines[0].kind == LineKind::Heading(1)
    });
    click(&mut rt, "task-1-0");
    assert_eq!(rt.state.source(1), Some("- [x] 拍摄\n第二行"));
    key(&mut rt, Key::Command('s'));
    wait_for(&mut rt, |s| !s.saving && !s.dirty);
    let saved = fs::read_to_string(dir.path().join("测试.canvas")).unwrap();
    let parsed = canvas_schema::Canvas::from_json(&saved).unwrap();
    assert_eq!(parsed, rt.state.scene.canvas);
    assert!(parsed.extra["extension"]["enabled"].as_bool().unwrap());
    assert_eq!(
        fs::read_to_string(dir.path().join("手记.md")).unwrap(),
        "- [x] 拍摄\n第二行"
    );
}

#[test]
fn edits_after_save_request_stay_dirty() {
    let (_dir, mut rt) = ready();
    rt.state.write_source(1, "# first".into());
    rt.state.save(false);
    rt.state.write_source(1, "# latest".into());
    wait_for(&mut rt, |s| !s.saving);
    assert!(rt.state.dirty);
    assert_eq!(rt.state.source(1), Some("# latest"));
    click(&mut rt, "node-right");
    // 自由画布模式下即使节点有父边，Enter 也直接进入编辑态。
    key(&mut rt, Key::Enter);
    key(&mut rt, Key::Text("!".into()));
    assert_eq!(rt.state.source(1), Some("# latest!"));
    key(&mut rt, Key::Command('s'));
    wait_for(&mut rt, |s| !s.saving && !s.dirty);
}

#[test]
fn toolbar_creates_native_editor_and_group_under_existing_nodes() {
    let (_dir, mut rt) = ready();
    click(&mut rt, "note");
    key(&mut rt, Key::Text("新笔记".into()));
    assert_eq!(rt.state.source(2), Some("新笔记"));
    key(&mut rt, Key::Escape);
    click(&mut rt, "group");
    assert!(matches!(
        rt.state.scene.canvas.nodes()[0].kind,
        canvas_schema::NodeKind::Group { .. }
    ));
    assert_eq!(rt.state.source(3), Some("新笔记"));
    click(&mut rt, "undo");
    assert_eq!(rt.state.source(2), Some("新笔记"));
}

#[test]
fn switching_files_is_transactional_even_when_editing_during_load() {
    let (dir, mut rt) = ready();
    let next = dir.path().join("第二张.canvas");
    fs::write(&next, "not-json").unwrap();
    rt.state.open_next(&next);
    wait_for(&mut rt, |s| s.message.is_some());
    assert_eq!(rt.state.title, "测试");
    assert_eq!(rt.state.scene.canvas.nodes().len(), 2);

    fs::write(&next, "{}").unwrap();
    rt.state.message = None;
    rt.state.open_next(&next);
    rt.state.write_source(0, "# 仍在编辑".into());
    wait_for(&mut rt, |s| s.message.is_some());
    assert_eq!(rt.state.source(0), Some("# 仍在编辑"));
    rt.state.save(false);
    wait_for(&mut rt, |s| !s.dirty);
    rt.state.open_next(&next);
    wait_for(&mut rt, |s| s.title == "第二张");
    assert!(rt.state.previews.is_empty());
    assert!(rt.state.scene.canvas.nodes().is_empty());
    assert!(rt.state.message.is_none());
}

#[test]
fn freehand_shape_and_two_formats_share_one_canvas() {
    let (dir, mut rt) = ready();
    click(&mut rt, "pen");
    click(&mut rt, "ink-color-1");
    rt.pointer_down(355., 115.);
    rt.pointer_move(412., 132.);
    rt.pointer_move(482., 99.);
    rt.pointer_up(490., 98.);
    rt.frame(1. / 60.);
    assert_eq!(rt.state.ink.strokes().len(), 1);
    assert_eq!(rt.state.ink.strokes()[0].color, "#d45151");
    click(&mut rt, "rectangle");
    rt.pointer_down(655., 110.);
    rt.pointer_move(815., 245.);
    rt.pointer_up(815., 245.);
    rt.frame(1. / 60.);
    assert_eq!(rt.state.scene.canvas.nodes().len(), 3);
    click(&mut rt, "undo");
    assert_eq!(rt.state.scene.canvas.nodes().len(), 2);
    click(&mut rt, "undo");
    assert!(rt.state.ink.strokes().is_empty());
    click(&mut rt, "redo");
    click(&mut rt, "redo");
    let native = dir.path().join("手绘.excalidraw");
    rt.state.save_to(native.clone(), false);
    wait_for(&mut rt, |s| !s.saving);
    assert!(rt.state.message.is_none(), "{:?}", rt.state.message);
    let raw: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(native).unwrap()).unwrap();
    assert!(
        raw["elements"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["type"] == "freedraw")
    );
    assert_eq!(rt.state.ink.strokes().len(), 1);
    let other = dir.path().join("手绘.canvas");
    rt.state.save_to(other.clone(), false);
    wait_for(&mut rt, |s| !s.saving);
    assert!(rt.state.message.is_none(), "{:?}", rt.state.message);
    let reopened = canvas_schema::Canvas::from_json(&fs::read_to_string(other).unwrap()).unwrap();
    assert_eq!(ink::read(&reopened).unwrap(), rt.state.ink.strokes());
    assert_eq!(rt.state.scene.canvas.nodes().len(), 3);
    assert_eq!(rt.state.scene.canvas.edges().len(), 1);
}

#[test]
fn importing_external_notes_copies_and_protects_the_original() {
    let (_dir, mut rt) = ready();
    let other = tempfile::tempdir().unwrap();
    let path = other.path().join("测试导入.md");
    fs::write(&path, "## 采景").unwrap();
    rt.state
        .drop_files(std::slice::from_ref(&path), Point::new(120., 425.));
    wait_for(&mut rt, |s| s.scene.canvas.nodes().len() == 3);
    assert_eq!(rt.state.source(2), Some("## 采景"));
    assert_eq!(rt.state.scene.rect(2).center(), Point::new(120., 425.));
    rt.state.write_source(2, "## 新稿".into());
    rt.state.save(false);
    wait_for(&mut rt, |s| !s.saving);
    assert!(!rt.state.dirty);
    assert_eq!(fs::read_to_string(path).unwrap(), "## 采景");
    assert_eq!(
        fs::read_to_string(rt.state.attachment(2).unwrap()).unwrap(),
        "## 新稿"
    );
}

#[test]
fn auto_save_writes_canvas_and_notes_after_idle_delay_without_retroactively_saving_old_edits() {
    let (dir, mut rt) = ready();
    let canvas_path = dir.path().join("测试.canvas");
    let note_path = dir.path().join("手记.md");
    let original_note = fs::read_to_string(&note_path).unwrap();

    // 默认开启 2 秒自动保存：新编辑在未满等待间隔时不写盘，满间隔后自动原子保存画布与笔记。
    assert!(rt.state.auto_save && rt.state.auto_save_delay == 2);
    rt.state.write_source(0, "# 自动保存标题".into());
    rt.state.write_source(1, "- [x] 已自动保存".into());
    rt.frame(1.5);
    assert!(rt.state.dirty && !rt.state.saving);
    assert_eq!(fs::read_to_string(&note_path).unwrap(), original_note);
    rt.frame(0.6);
    wait_for(&mut rt, |s| !s.saving && !s.dirty);
    assert!(rt.state.message.is_none(), "{:?}", rt.state.message);
    assert!(
        fs::read_to_string(&canvas_path)
            .unwrap()
            .contains("自动保存标题")
    );
    assert_eq!(fs::read_to_string(&note_path).unwrap(), "- [x] 已自动保存");

    // 关闭自动保存后，旧编辑经过超时仍不会自动写盘；重新开启也不追溯关闭期间的旧编辑。
    rt.state.toggle_auto_save();
    assert!(!rt.state.auto_save);
    rt.state.write_source(0, "# 旧改".into());
    rt.state.write_source(1, "旧笔记".into());
    rt.frame(6.0);
    assert!(rt.state.dirty && !rt.state.saving);
    assert_eq!(fs::read_to_string(&note_path).unwrap(), "- [x] 已自动保存");

    rt.state.toggle_auto_save();
    assert!(rt.state.auto_save);
    rt.frame(5.0);
    assert!(rt.state.dirty && !rt.state.saving);
    assert_eq!(fs::read_to_string(&note_path).unwrap(), "- [x] 已自动保存");

    // 清理未保存状态后再验证未命名画布不会触发自动保存。
    rt.state.save(false);
    wait_for(&mut rt, |s| !s.saving && !s.dirty);
    rt.state.new_file();
    wait_for(&mut rt, |s| s.path.is_none() && !s.dirty);
    rt.state.scene.add(canvas_schema::Node::new(
        "unnamed",
        0,
        0,
        200,
        120,
        canvas_schema::NodeKind::Text {
            text: "未命名草稿".into(),
        },
    ));
    rt.state.commit(true, false);
    rt.frame(5.0);
    assert!(rt.state.dirty && !rt.state.saving && rt.state.message.is_none());
}

#[test]
fn history_records_saves_restores_with_backup_and_preserves_markdown_notes() {
    let (_dir, mut rt) = ready();
    let history_dir = tempfile::tempdir().unwrap();
    rt.state.set_history_dir(history_dir.path().to_path_buf());

    // 1. 手动保存记录 Manual 版本。
    rt.state.write_source(0, "# 第一版".into());
    rt.state.save(false);
    wait_for(&mut rt, |s| !s.saving && !s.dirty);
    assert_eq!(rt.state.history_entries.len(), 1);
    assert_eq!(
        rt.state.history_entries[0].source,
        crate::history::HistorySource::Manual
    );
    let first_id = rt.state.history_entries[0].id.clone();

    // 2. 自动保存记录 Auto 版本。
    rt.state.auto_save = true;
    rt.state.auto_save_delay = 2;
    rt.state.write_source(0, "# 第二版".into());
    rt.state.write_source(1, "笔记第二版".into());
    rt.frame(2.2);
    wait_for(&mut rt, |s| !s.saving && !s.dirty);
    assert_eq!(rt.state.history_entries.len(), 2);
    assert_eq!(
        rt.state.history_entries[0].source,
        crate::history::HistorySource::Auto
    );

    // 3. 产生未保存修改，打开历史面板点击回档到第一版。
    rt.state.write_source(0, "# 未保存草稿".into());
    rt.state.write_source(1, "外部笔记未保存草稿".into());
    click(&mut rt, "history");
    assert!(rt.state.history_open && !rt.state.settings_open);
    click(&mut rt, &format!("history-restore-{first_id}"));

    // 验证：回档前自动备份、画布恢复第一版、外部 .md 草稿不被覆盖、支持 Ctrl+Z 撤销。
    assert_eq!(rt.state.source(0), Some("# 第一版"));
    assert_eq!(rt.state.source(1), Some("外部笔记未保存草稿"));
    assert!(rt.state.dirty);
    assert_eq!(rt.state.history_entries.len(), 3);
    assert_eq!(
        rt.state.history_entries[0].source,
        crate::history::HistorySource::Backup
    );

    key(&mut rt, Key::Command('z'));
    assert_eq!(rt.state.source(0), Some("# 未保存草稿"));
    assert_eq!(rt.state.source(1), Some("外部笔记未保存草稿"));

    // 4. 重新打开历史面板，验证手动快照、单条删除与清空历史按钮。
    click(&mut rt, "history");
    assert!(rt.state.history_open);
    click(&mut rt, "history-checkpoint");
    let before_del = rt.state.history_entries.len();
    let del_id = rt.state.history_entries[0].id.clone();
    click(&mut rt, &format!("history-delete-{del_id}"));
    assert_eq!(rt.state.history_entries.len(), before_del - 1);
    click(&mut rt, "history-clear");
    assert!(rt.state.history_entries.is_empty());
}

#[test]
fn palette_closes_on_blank_press_and_edit_enter_mode_cycles_cleanly() {
    let (_dir, mut rt) = ready();
    // 1. 展开颜色与笔触面板后点击画布空白处自动关闭
    click(&mut rt, "palette");
    assert!(rt.state.palette_open);
    tap_at(&mut rt, 12., 12.);
    assert!(!rt.state.palette_open, "点击画布空白处应自动关闭颜色与笔触面板");

    // 2. 编辑 Enter 键位模式切换：默认换行 -> 脑图模式结束 -> 始终结束 -> 恢复换行
    assert_eq!(rt.state.edit_enter_mode, crate::state::EditEnterMode::Newline);
    assert!(!rt.state.should_enter_finish());
    rt.state.cycle_edit_enter_mode();
    assert_eq!(
        rt.state.edit_enter_mode,
        crate::state::EditEnterMode::MindmapFinish
    );
    assert!(!rt.state.should_enter_finish());
    rt.state.mindmap_set_mode(true);
    assert!(rt.state.should_enter_finish());
    rt.state.mindmap_set_mode(false);
    assert!(!rt.state.should_enter_finish());
    rt.state.cycle_edit_enter_mode();
    assert_eq!(rt.state.edit_enter_mode, crate::state::EditEnterMode::Finish);
    assert!(rt.state.should_enter_finish());

    // 3. 脑图模式默认拖拽携带子树、Ctrl+Alt 单移父节点、Ctrl+Shift 断父边带子树 & Ctrl/Cmd 自动连线
    let mut canvas = canvas_schema::Canvas::default();
    canvas.nodes_mut().extend([
        canvas_schema::Node::new(
            "root",
            0,
            0,
            100,
            60,
            canvas_schema::NodeKind::Text { text: "根".into() },
        ),
        canvas_schema::Node::new(
            "branch",
            180,
            0,
            100,
            60,
            canvas_schema::NodeKind::Text {
                text: "分支".into(),
            },
        ),
        canvas_schema::Node::new(
            "leaf",
            360,
            0,
            100,
            60,
            canvas_schema::NodeKind::Text {
                text: "叶子".into(),
            },
        ),
        canvas_schema::Node::new(
            "other",
            0,
            220,
            100,
            60,
            canvas_schema::NodeKind::Text {
                text: "新目标".into(),
            },
        ),
    ]);
    canvas.edges_mut().extend([
        canvas_schema::Edge::new("e1", "root", "branch"),
        canvas_schema::Edge::new("e2", "branch", "leaf"),
    ]);
    rt.state.scene = scene::Scene::new(canvas);
    rt.state.scene.snap.grid_snap = false;
    rt.state.mindmap_set_mode(true);
    rt.state.camera = animation::Camera::default();
    rt.state.scene.select(1);
    rt.state.scene.down(Point::new(220., 30.), 1., false);
    rt.state.scene.move_to(Point::new(220., 130.), 1.);
    // 默认无修饰键：脑图模式下携带下游子树移动，且不触发断连
    rt.state.update_drag_link(false, false, false, true);
    assert!(rt.state.drag_link.detach_edges.is_empty());
    assert_eq!(rt.state.scene.canvas.nodes()[2].y, 100);
    // Ctrl+Alt：仅单移父节点，下游子树无损复位回原位
    rt.state.update_drag_link(false, true, true, true);
    assert!(rt.state.drag_link.detach_edges.is_empty());
    assert_eq!(rt.state.scene.canvas.nodes()[2].y, 0);
    // Ctrl+Shift：携带子树并触发脱离父节点断连
    rt.state.update_drag_link(true, true, false, true);
    assert_eq!(rt.state.drag_link.detach_edges, vec![0]);
    assert!(rt.state.drag_link.detach_mindmap);
    assert_eq!(rt.state.scene.canvas.nodes()[2].y, 100);

    // 切换到 Ctrl/Cmd 拖动靠近 other，自动改接父节点并继续带走子树
    rt.state.scene.move_to(Point::new(190., 250.), 1.);
    rt.state.update_drag_link(false, true, false, true);
    let al = rt.state.drag_link.auto_link.as_ref().unwrap();
    assert_eq!(al.target_idx, 3);
    assert_eq!(al.replace_edges, vec![0]);
    let (rem, add) = rt.state.drag_link_edge_edits();
    assert!(rt.state.scene.up_with_edges(Point::new(190., 250.), 1., rem, add));
    assert_eq!(rt.state.scene.canvas.edges().len(), 2);
    assert!(
        rt.state
            .scene
            .canvas
            .edges()
            .iter()
            .any(|e| e.from_node == "other" && e.to_node == "branch")
    );
    assert!(
        rt.state
            .scene
            .canvas
            .edges()
            .iter()
            .any(|e| e.from_node == "branch" && e.to_node == "leaf")
    );
}

#[test]
fn board_color_theme_persists_undoes_and_recolors_presets() {
    use crate::state::Action;
    use crate::themes::{BOARD_THEME_KEY, ThemeId};

    let (_dir, mut rt) = ready();
    assert_eq!(rt.state.board_theme(), None);
    assert_eq!(rt.state.active_theme_id(), ThemeId::Default);

    // 添加带预设色 "1" 的节点，确认换肤不篡改源文件中的 "1" 色号，只改变渲染色板
    let mut canvas = canvas_schema::Canvas::default();
    let mut card = canvas_schema::Node::new(
        "n1",
        0,
        0,
        200,
        120,
        canvas_schema::NodeKind::Text {
            text: "主题测试".into(),
        },
    );
    card.color = Some("1".parse().unwrap());
    canvas.nodes_mut().push(card);
    rt.state.scene = scene::Scene::new(canvas);

    // 切换为画布专属「工程蓝图」主题
    rt.state.set_board_theme(Some(ThemeId::Blueprint));
    assert_eq!(rt.state.board_theme(), Some(ThemeId::Blueprint));
    assert_eq!(rt.state.active_theme_id(), ThemeId::Blueprint);
    assert_eq!(
        rt.state.scene.canvas.extra.get(BOARD_THEME_KEY),
        Some(&serde_json::Value::String("blueprint".into()))
    );
    assert_eq!(
        rt.state.scene.canvas.nodes()[0]
            .color
            .as_ref()
            .map(|c| c.as_str()),
        Some("1")
    );
    let bp_c1 = crate::paint::tint_with(
        rt.state.scene.canvas.nodes()[0].color.as_ref(),
        &rt.state.theme().palette,
        rt.state.theme().ink(),
    );
    assert_eq!(bp_c1, rune::Color::srgb(ThemeId::Blueprint.colors().palette[0]));

    // JSON Canvas 序列化往返完整保留 runeTheme 字段
    let json = serde_json::to_string(&rt.state.scene.canvas).unwrap();
    let roundtrip: canvas_schema::Canvas = serde_json::from_str(&json).unwrap();
    assert_eq!(
        roundtrip.extra.get(BOARD_THEME_KEY),
        Some(&serde_json::Value::String("blueprint".into()))
    );

    // 撤销恢复为跟随默认，重做回到工程蓝图
    let mut tx = rune::Tx::default();
    rt.state.act(Action::Undo, &mut tx);
    assert_eq!(rt.state.board_theme(), None);
    assert_eq!(rt.state.active_theme_id(), ThemeId::Default);
    rt.state.act(Action::Redo, &mut tx);
    assert_eq!(rt.state.board_theme(), Some(ThemeId::Blueprint));

    // 通过分 Tab 偏好设置弹窗（外观与网格 Tab）点击「羊皮暖纸」色卡与「恢复跟随全局」按钮
    rt.state.settings_open = true;
    rt.frame(1. / 60.);
    click(&mut rt, "settings-tab-appearance");
    click(&mut rt, "settings-theme-parchment");
    assert_eq!(rt.state.board_theme(), Some(ThemeId::Parchment));
    assert_eq!(rt.state.active_theme_id(), ThemeId::Parchment);

    // 当默认主题设为 nord，清除画布专属后应自动回落到 nord
    rt.state.default_theme = ThemeId::Nord;
    rt.frame(1. / 60.);
    click(&mut rt, "settings-theme-follow");
    assert_eq!(rt.state.board_theme(), None);
    assert_eq!(rt.state.scene.canvas.extra.get(BOARD_THEME_KEY), None);
    assert_eq!(rt.state.active_theme_id(), ThemeId::Nord);
}

#[test]
fn ink_logical_grouping_and_mixed_canvas_group() {
    use crate::state::Action;
    use ink::{Brush, Ink, Sample, Stroke};

    let (_dir, mut rt) = ready();
    let mut tx = rune::Tx::default();
    let stroke = |id: &str, x: f64, y: f64| {
        Stroke::new(
            id,
            Brush::Pen,
            "#22675e",
            5.,
            1.,
            vec![
                Sample::new(Point::new(x, y), None, 0.),
                Sample::new(Point::new(x + 60., y), None, 0.1),
            ],
        )
    };
    rt.state.ink = Ink::new(vec![
        stroke("s1", 20., 40.),
        stroke("s2", 20., 90.),
        stroke("s3", 180., 40.),
    ]);
    rt.state.scene.clear_selection();

    // 1. 选中 s1 + s2 后 Ctrl+G -> 逻辑笔迹组合（不生成多余画布 Group 节点）
    rt.state.ink.select(0, false);
    rt.state.ink.select(1, true);
    let before_nodes = rt.state.scene.canvas.nodes().len();
    rt.state.act(Action::GroupSelection, &mut tx);
    assert_eq!(rt.state.scene.canvas.nodes().len(), before_nodes);
    let g1 = rt.state.ink.strokes()[0].group_id.clone().unwrap();
    assert_eq!(rt.state.ink.strokes()[1].group_id.as_deref(), Some(g1.as_str()));
    assert_eq!(rt.state.ink.strokes()[2].group_id, None);

    // 2. 清空选区后仅点击 s1 -> 自动选中整幅图（s1 + s2）
    rt.state.ink.clear_selection();
    rt.state.ink.select(0, false);
    assert!(rt.state.ink.selected(0) && rt.state.ink.selected(1) && !rt.state.ink.selected(2));

    // 3. 创建副本 -> 副本应获得独立的新 groupId
    rt.state.act(Action::Duplicate, &mut tx);
    assert_eq!(rt.state.ink.strokes().len(), 5);
    let copy_gid = rt.state.ink.strokes()[3].group_id.clone().unwrap();
    assert_ne!(copy_gid, g1);
    assert_eq!(
        rt.state.ink.strokes()[4].group_id.as_deref(),
        Some(copy_gid.as_str())
    );

    // 撤销副本，回到 3 条笔迹
    rt.state.act(Action::Undo, &mut tx);
    assert_eq!(rt.state.ink.strokes().len(), 3);

    // 4. 拆散组合，再连同 s3 重新组合回一幅 3 笔图
    rt.state.ink.select(0, false);
    rt.state.ungroup_selection();
    assert_eq!(rt.state.ink.strokes()[0].group_id, None);
    assert_eq!(rt.state.ink.strokes()[1].group_id, None);
    rt.state.ink.select(2, true);
    rt.state.act(Action::GroupSelection, &mut tx);
    let g2 = rt.state.ink.strokes()[0].group_id.clone().unwrap();
    assert_eq!(rt.state.ink.strokes()[1].group_id.as_deref(), Some(g2.as_str()));
    assert_eq!(rt.state.ink.strokes()[2].group_id.as_deref(), Some(g2.as_str()));

    // 5. 节点 + 笔迹混合选中 -> 创建画布分组框住两者
    rt.state.scene.select(0);
    rt.state.ink.select(0, false);
    rt.state.act(Action::GroupSelection, &mut tx);
    assert!(
        rt.state
            .scene
            .canvas
            .nodes()
            .iter()
            .any(|n| matches!(n.kind, canvas_schema::NodeKind::Group { .. }))
    );
}

#[test]
fn edge_double_click_inline_edit_and_shape_dash_styles() {
    use crate::state::Action;
    use scene::{EdgeDash, EdgeShape, EdgeStyle};

    let (_dir, mut rt) = ready();
    rt.state.camera = animation::Camera::default();
    let b = rt.state.scene.edge(0).unwrap();
    let mid = rt.state.camera.world_to_screen(b.sample(0.5));
    let (mx, my) = (mid.x as f32, mid.y as f32);

    // 1. 连线上连续双击直接打开原地内联标签编辑
    tap_at(&mut rt, mx, my);
    assert_eq!(rt.state.scene.selected_edge(), Some(0));
    assert!(rt.state.editing_edge.is_none());
    tap_at(&mut rt, mx, my);
    assert!(
        rt.state.editing_edge.is_some(),
        "连线上直接双击应打开原地标签编辑器"
    );
    assert!(rt.find("edge-label-editor").is_some());

    // 修改文字并提交
    let mut tx = rune::Tx::default();
    rt.state.editing_edge.as_mut().unwrap().buffer = rune::TextEdit::new("直接双击标签");
    rt.state.commit_edge_edit(&mut tx);
    assert!(rt.state.editing_edge.is_none());
    assert_eq!(
        rt.state.scene.canvas.edges()[0].label.as_deref(),
        Some("直接双击标签")
    );

    // 2. 通过二次浮动下拉子栏切换折线、波浪线与虚线/加粗，并验证序列化往返与撤销
    rt.state.scene.select_edge(0);
    rt.frame(1. / 60.);
    click(&mut rt, "edge-shape-group");
    click(&mut rt, "edge-shape-elbow");
    assert_eq!(
        EdgeStyle::of(&rt.state.scene.canvas.edges()[0]).shape,
        EdgeShape::Elbow
    );
    let elbow_pts = rt
        .state
        .scene
        .native_route(&rt.state.scene.canvas.edges()[0], b)
        .unwrap();
    assert!(elbow_pts.len() >= 2);

    click(&mut rt, "edge-shape-group");
    click(&mut rt, "edge-shape-wavy");
    assert_eq!(
        EdgeStyle::of(&rt.state.scene.canvas.edges()[0]).shape,
        EdgeShape::Wavy
    );
    let wavy_pts = rt
        .state
        .scene
        .native_route(&rt.state.scene.canvas.edges()[0], b)
        .unwrap();
    assert!(wavy_pts.len() > 20, "波浪线路由应包含充足波峰采样点");

    click(&mut rt, "edge-dash-group");
    click(&mut rt, "edge-dash-dashed");
    assert_eq!(
        EdgeStyle::of(&rt.state.scene.canvas.edges()[0]).dash,
        EdgeDash::Dashed
    );
    click(&mut rt, "edge-thickness-group");
    click(&mut rt, "edge-thick-thick");
    assert_eq!(
        EdgeStyle::of(&rt.state.scene.canvas.edges()[0]).thickness,
        scene::EdgeThickness::Thick
    );

    // JSON Canvas 序列化往返完整保留 Canvas Style Menu 顶层字段
    let json = serde_json::to_string(&rt.state.scene.canvas).unwrap();
    let roundtrip: canvas_schema::Canvas = serde_json::from_str(&json).unwrap();
    assert_eq!(
        EdgeStyle::of(&roundtrip.edges()[0]),
        EdgeStyle {
            shape: EdgeShape::Wavy,
            dash: EdgeDash::Dashed,
            thickness: scene::EdgeThickness::Thick,
        }
    );
    assert_eq!(
        roundtrip.edges()[0].extra.get(scene::CSM_LINE_TYPE_KEY),
        Some(&serde_json::Value::String("cs-line-wavy".into()))
    );
    assert_eq!(
        roundtrip.edges()[0].extra.get(scene::CSM_LINE_STYLE_KEY),
        Some(&serde_json::Value::String("cs-line-dashed".into()))
    );
    assert_eq!(
        roundtrip.edges()[0].extra.get(scene::CSM_LINE_THICKNESS_KEY),
        Some(&serde_json::Value::String("cs-line-thick".into()))
    );

    // 经特粗切回默认曲线 + 实线 + 标准粗细应干净删除扩展键
    click(&mut rt, "edge-shape-group");
    click(&mut rt, "edge-shape-curve");
    click(&mut rt, "edge-dash-group");
    click(&mut rt, "edge-dash-solid");
    click(&mut rt, "edge-thickness-group");
    click(&mut rt, "edge-thick-thicker");
    click(&mut rt, "edge-thickness-group");
    click(&mut rt, "edge-thick-normal");
    assert_eq!(
        rt.state.scene.canvas.edges()[0]
            .extra
            .get(scene::CSM_LINE_TYPE_KEY),
        None
    );
    assert_eq!(
        rt.state.scene.canvas.edges()[0]
            .extra
            .get(scene::CSM_LINE_STYLE_KEY),
        None
    );
    assert_eq!(
        rt.state.scene.canvas.edges()[0]
            .extra
            .get(scene::CSM_LINE_THICKNESS_KEY),
        None
    );

    // 撤销恢复为 thicker
    rt.state.act(Action::Undo, &mut tx);
    assert_eq!(
        EdgeStyle::of(&rt.state.scene.canvas.edges()[0]).thickness,
        scene::EdgeThickness::Thicker
    );
}

#[test]
fn shape_centered_inline_edit_and_region_box_export() {
    use crate::state::Action;

    let (dir, mut rt) = ready();
    rt.state.dir = dir.path().to_path_buf();
    let mut tx = rune::Tx::default();
    let shape = exchange::make_shape("box1", "rectangle", 100, 100, 240, 140, "#22675e");
    let mut canvas = canvas_schema::Canvas::default();
    canvas.nodes_mut().push(shape);
    rt.state.scene = scene::Scene::new(canvas);
    rt.frame(1. / 60.);

    // 1. 闭合图形原地居中编辑（开启时隐藏选中条）
    rt.state.begin_edit_shape(0, &mut tx);
    rt.frame(2. / 60.);
    assert!(rt.state.editing_shape.is_some());
    assert!(rt.find("shape-text-editor").is_some());
    assert!(rt.find("selection-tools").is_none());
    rt.state.editing_shape.as_mut().unwrap().buffer = rune::TextEdit::new("方框居中文字\n第二行");
    rt.state.commit_shape_edit(&mut tx);
    rt.frame(3. / 60.);
    assert!(rt.state.editing_shape.is_none());
    assert_eq!(
        rt.state.scene.canvas.nodes()[0].kind,
        canvas_schema::NodeKind::Text {
            text: "方框居中文字\n第二行".into()
        }
    );

    // Ctrl+Z 撤销恢复为空
    rt.state.act(Action::Undo, &mut tx);
    assert_eq!(
        rt.state.scene.canvas.nodes()[0].kind,
        canvas_schema::NodeKind::Text {
            text: String::new()
        }
    );

    // 2. Ctrl 拉框待处理区域：按拉框尺寸新建卡片
    rt.state.pending_region = Some(animation::Rect::new(40., 60., 320., 180.));
    rt.state.context_menu = Some(Point::new(200., 150.));
    rt.state.act(Action::Note, &mut tx);
    let created = rt.state.scene.canvas.nodes().last().unwrap();
    assert_eq!((created.x, created.y, created.width, created.height), (40, 60, 320, 180));

    // 3. 区域截图导出真实 PNG 文件
    rt.state.pending_region = Some(animation::Rect::new(20., 20., 380., 260.));
    rt.state.act(Action::RegionSavePng, &mut tx);
    let png_files: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("png"))
        .collect();
    assert_eq!(png_files.len(), 1, "应在目录中生成一张 PNG 区域截图");
    let bytes = std::fs::read(png_files[0].path()).unwrap();
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n", "导出文件应具备合法 PNG 文件头");
}

#[test]
fn layers_panel_hide_cards_and_persisted_group_fold() {
    use crate::state::Action;
    use ink::{Brush, Ink, Sample, Stroke};

    let (_dir, mut rt) = ready();
    let mut tx = rune::Tx::default();
    let json = r#"{
        "nodes": [
            {"id":"grp","type":"group","label":"核心分组","x":0,"y":0,"width":420,"height":300},
            {"id":"a","type":"text","text":"组内甲","x":24,"y":60,"width":150,"height":90},
            {"id":"b","type":"text","text":"组内乙","x":220,"y":60,"width":150,"height":90},
            {"id":"ext","type":"text","text":"外部节点","x":560,"y":80,"width":160,"height":90}
        ],
        "edges": [
            {"id":"e-in","fromNode":"a","toNode":"b"},
            {"id":"e-out","fromNode":"ext","toNode":"a"}
        ]
    }"#;
    rt.state.scene = scene::Scene::new(canvas_schema::Canvas::from_json(json).unwrap());
    rt.state.ink = Ink::new(vec![
        Stroke::new(
            "s-in",
            Brush::Pen,
            "#22675e",
            5.,
            1.,
            vec![
                Sample::new(Point::new(40., 200.), None, 0.),
                Sample::new(Point::new(160., 200.), None, 0.1),
            ],
        ),
        Stroke::new(
            "s-out",
            Brush::Pen,
            "#22675e",
            5.,
            1.,
            vec![
                Sample::new(Point::new(580., 220.), None, 0.),
                Sample::new(Point::new(680., 220.), None, 0.1),
            ],
        ),
    ]);
    rt.frame(1. / 60.);

    // 1. 左侧图层面板默认关闭，点击 layers-toggle 展开
    assert!(!rt.state.layers_open);
    click(&mut rt, "layers-toggle");
    assert!(rt.state.layers_open);
    assert!(rt.find("layers-panel").is_some());
    assert!(rt.find("layer-fold-grp").is_some());

    // 2. 点击群组折叠按钮 -> 持久化写入 runeGroupFolded，组内子卡片与组内笔迹一并隐藏
    click(&mut rt, "layer-fold-grp");
    let grp_i = rt.state.scene.index_of("grp").unwrap();
    let a_i = rt.state.scene.index_of("a").unwrap();
    let b_i = rt.state.scene.index_of("b").unwrap();
    assert!(rt.state.scene.group_persisted_folded(grp_i));
    assert!(rt.state.scene.collapsed(grp_i));
    assert!(rt.state.scene.hidden(a_i) && rt.state.scene.hidden(b_i));
    assert!(rt.state.stroke_hidden(0), "组内自由笔迹应随群组折叠一并隐藏");
    assert!(!rt.state.stroke_hidden(1), "组外自由笔迹保持可见");
    assert!(rt.state.scene.edge(0).is_none(), "组内连线应隐藏");
    assert!(rt.state.scene.edge(1).is_some(), "跨组外部连线应代理到折叠群组条保持可见");

    // 序列化往返重新构建 Scene，折叠状态应自动恢复生效
    let serialized = serde_json::to_string(&rt.state.scene.canvas).unwrap();
    let reloaded = scene::Scene::new(canvas_schema::Canvas::from_json(&serialized).unwrap());
    assert!(reloaded.collapsed(0));
    assert!(reloaded.hidden(1) && reloaded.hidden(2));

    // Ctrl+Z 撤销群组折叠 -> 全部恢复可见
    rt.state.act(Action::Undo, &mut tx);
    rt.frame(2. / 60.);
    assert!(!rt.state.scene.group_persisted_folded(0));
    assert!(!rt.state.scene.hidden(1) && !rt.state.stroke_hidden(0));
    assert!(rt.state.scene.edge(0).is_some() && rt.state.scene.edge(1).is_some());

    // 3. 点击单卡片眼睛隐藏 a -> 写入 runeHidden，卡片与关联连线隐藏
    click(&mut rt, "layer-hide-a");
    assert!(rt.state.scene.node_own_hidden(1));
    assert!(rt.state.scene.hidden(1));
    assert_eq!(rt.state.hidden_layer_count(), 1);
    assert!(rt.state.scene.edge(0).is_none());
    assert!(rt.state.scene.edge(1).is_none());

    // 点击「全部显示」恢复，再撤销回到隐藏态
    click(&mut rt, "layers-show-all");
    assert_eq!(rt.state.hidden_layer_count(), 0);
    assert!(!rt.state.scene.hidden(1));
    rt.state.act(Action::Undo, &mut tx);
    assert_eq!(rt.state.hidden_layer_count(), 1);
    rt.state.act(Action::Redo, &mut tx);
    assert_eq!(rt.state.hidden_layer_count(), 0);

    // 4. 隐藏整个群组 -> 群组、子卡片与组内笔迹全部隐藏
    click(&mut rt, "layer-hide-grp");
    assert!(rt.state.scene.hidden(0) && rt.state.scene.hidden(1) && rt.state.scene.hidden(2));
    assert!(rt.state.stroke_hidden(0));
    assert!(rt.state.scene.edge(1).is_none());
    rt.state.act(Action::Undo, &mut tx);
    rt.frame(3. / 60.);
    assert!(!rt.state.scene.hidden(0) && !rt.state.scene.hidden(1));

    // 5. 图层面板调整卡片层级顺序并支持撤销
    assert_eq!(rt.state.scene.canvas.nodes()[1].id, "a");
    assert_eq!(rt.state.scene.canvas.nodes()[2].id, "b");
    click(&mut rt, "layer-up-a");
    assert_eq!(rt.state.scene.canvas.nodes()[1].id, "b");
    assert_eq!(rt.state.scene.canvas.nodes()[2].id, "a");
    rt.state.act(Action::Undo, &mut tx);
    assert_eq!(rt.state.scene.canvas.nodes()[1].id, "a");

    // 6. ToggleLayers 动作开关面板
    rt.state.act(Action::ToggleLayers, &mut tx);
    assert!(!rt.state.layers_open);
}

#[test]
fn desktop_card_reference_copy_and_add_reference() {
    use crate::state::Action;
    let (_dir, mut rt) = ready();
    rt.state.auto_save = false;
    let right = rt.state.scene.index_of("right").unwrap();
    rt.state.scene.select(right);
    rt.update(|s, tx| s.act(Action::CardCopyReference, tx));
    let write = rt.take_copy_request().expect("复制引用应写入系统剪贴板");
    assert_eq!(&*write, "![[手记.md]]");
    assert_eq!(rt.state.copied_reference.as_deref(), Some("![[手记.md]]"));
    rt.update(|s, tx| s.act(Action::CardAddReference, tx));
    rt.frame(1. / 60.);
    let copies = rt
        .state
        .scene
        .canvas
        .nodes()
        .iter()
        .filter(|node| {
            matches!(&node.kind, canvas_schema::NodeKind::File { file, .. } if file == "手记.md")
        })
        .count();
    assert_eq!(copies, 2, "添加卡片引用应再插入一张同文件卡片");
    assert_eq!(rt.state.scene.selected_indices().count(), 1);
}

#[test]
fn desktop_text_card_becomes_shared_note_and_survives_save() {
    use crate::state::Action;
    let (dir, mut rt) = ready();
    rt.state.auto_save = false;
    let left = rt.state.scene.index_of("left").unwrap();
    rt.state.scene.select(left);
    rt.update(|s, tx| s.act(Action::CardShareCopy, tx));
    let write = rt.take_copy_request().expect("转为共享笔记后应复制双链");
    assert_eq!(&*write, "![[日出.md]]");
    let note = dir.path().join("日出.md");
    assert_eq!(fs::read_to_string(&note).unwrap(), "# 日出\n**林海**");
    assert!(matches!(
        &rt.state.scene.canvas.nodes()[left].kind,
        canvas_schema::NodeKind::File { file, subpath } if file == "日出.md" && subpath.is_none()
    ));
    rt.update(|s, tx| s.act(Action::Save, tx));
    wait_for(&mut rt, |s| !s.saving && s.message.is_none());
    let saved = canvas_schema::Canvas::from_json(
        &fs::read_to_string(dir.path().join("测试.canvas")).unwrap(),
    )
    .unwrap();
    assert!(saved.nodes().iter().any(|node| {
        matches!(&node.kind, canvas_schema::NodeKind::File { file, .. } if file == "日出.md")
    }));
    // 共享笔记按普通笔记重新加载，后续编辑走同一文件。
    let mut reopened = Runtime::new(
        State::open(dir.path().join("测试.canvas")),
        view,
        SIZE,
        Env::new(false, 1.0),
    );
    reopened.poll = Some(State::poll);
    wait_for(&mut reopened, |s| s.ready);
    assert!(
        reopened
            .state
            .markdown
            .keys()
            .any(|path| path.ends_with("日出.md"))
    );
}

#[test]
fn desktop_paste_wikilinks_create_reference_cards_and_plain_text_creates_card() {
    let (_dir, mut rt) = ready();
    rt.state.auto_save = false;
    let before = rt.state.scene.canvas.nodes().len();
    rt.state
        .paste_card_text("![[手记.md]]\n[[手记.md#标题]]".into());
    assert_eq!(rt.state.scene.canvas.nodes().len(), before + 2);
    let subpath = rt
        .state
        .scene
        .canvas
        .nodes()
        .iter()
        .any(|node| {
            matches!(&node.kind, canvas_schema::NodeKind::File { file, subpath } if file == "手记.md" && subpath.as_deref() == Some("#标题"))
        });
    assert!(subpath, "整行双链应保留标题片段");
    assert!(
        rt.state
            .markdown
            .keys()
            .any(|path| path.ends_with("手记.md"))
    );
    rt.state
        .paste_card_text("来自剪贴板的文字\n第二行".into());
    let last = rt.state.scene.canvas.nodes().last().unwrap();
    assert!(matches!(
        &last.kind,
        canvas_schema::NodeKind::Text { text } if text == "来自剪贴板的文字\n第二行"
    ));
}

#[test]
fn desktop_backlinks_panel_lists_sources_and_links_them() {
    let (dir, mut rt) = ready();
    rt.state.auto_save = false;
    fs::write(dir.path().join("来源.md"), "引用 [[手记]]\n").unwrap();
    let right = rt.state.scene.index_of("right").unwrap();
    rt.state.scene.select(right);
    rt.update(|s, _| s.open_backlinks());
    wait_for(&mut rt, |s| !s.backlinks.loading);
    let source = rt
        .state
        .backlinks
        .entries
        .iter()
        .find(|entry| entry.relative == "来源.md")
        .map(|entry| entry.path.clone())
        .expect("扫描应发现引用当前笔记的来源文件");
    let nodes = rt.state.scene.canvas.nodes().len();
    let edges = rt.state.scene.canvas.edges().len();
    rt.state.insert_backlink(&source, true);
    rt.frame(1. / 60.);
    assert_eq!(rt.state.scene.canvas.nodes().len(), nodes + 1);
    assert_eq!(rt.state.scene.canvas.edges().len(), edges + 1);
    assert!(rt.state.scene.canvas.nodes().iter().any(|node| {
        matches!(&node.kind, canvas_schema::NodeKind::File { file, .. } if file == "来源.md")
    }));
    // 重复关联复用已有卡片，不叠加节点或连线。
    rt.state.insert_backlink(&source, true);
    assert_eq!(rt.state.scene.canvas.nodes().len(), nodes + 1);
    assert_eq!(rt.state.scene.canvas.edges().len(), edges + 1);
}

#[test]
fn cross_canvas_copy_remaps_file_reference_against_attachment_root() {
    use crate::state::Action;
    let (dir, mut rt) = ready();
    rt.state.auto_save = false;
    let root = dir.path().to_owned();
    let source_dir = root.join("甲");
    fs::create_dir_all(source_dir.join("卡片")).unwrap();
    let note = source_dir.join("卡片/来源.md");
    fs::write(&note, "内容").unwrap();
    let note = note.canonicalize().unwrap();
    rt.state.dir = source_dir;
    rt.state
        .links
        .insert("卡片/来源.md".into(), note.clone());
    let index = rt.state.scene.add(canvas_schema::Node::new(
        "cross-ref",
        0,
        0,
        200,
        120,
        canvas_schema::NodeKind::File {
            file: "卡片/来源.md".into(),
            subpath: None,
        },
    ));
    rt.state.scene.select(index);
    let mut tx = rune::Tx::default();
    rt.state.act(Action::Copy, &mut tx);
    assert_eq!(rt.state.copied_files.len(), 1);
    let mut clip = rt.state.clipboard.clone().unwrap();
    // 打开另一画布：附件根目录仍是 vault，画布位于乙目录。
    rt.state.asset_root = Some(root.clone());
    rt.state.dir = root.join("乙");
    assert_eq!(
        crate::cards::relative_reference(&rt.state.dir, rt.state.asset_root.as_deref(), &note),
        Some("甲/卡片/来源.md".into())
    );
    rt.state.remap_copied_files(&mut clip);
    assert_eq!(clip.node_files().collect::<Vec<_>>(), vec!["甲/卡片/来源.md"]);
    assert_eq!(rt.state.links.get("甲/卡片/来源.md"), Some(&note));
}

#[test]
fn desktop_long_text_card_image_expands_beyond_viewport() {
    use crate::state::Action;
    let (_dir, mut rt) = ready();
    rt.state.auto_save = false;
    let left = rt.state.scene.index_of("left").unwrap();
    rt.state
        .write_source(left, format!("# 长文\n{}", "正文一行\n".repeat(40)));
    wait_for(&mut rt, |s| {
        s.previews
            .get("left")
            .is_some_and(|preview| preview.source.contains("长文"))
    });
    let bitmap = rt.state.card_bitmap(left).unwrap();
    let card = rt.state.scene.rect(left);
    assert!(bitmap.height as f32 > card.height as f32);
    assert!(bitmap.width > 1 && bitmap.height > 1);
    assert!(
        bitmap.rgba.as_chunks::<4>().0.iter().any(|pixel| pixel[3] > 0),
        "离屏渲染应包含可见像素"
    );
    rt.state.setup(std::sync::Arc::new(|| {}));
    rt.state.scene.select(left);
    rt.update(|s, tx| s.act(Action::CardCopyPng, tx));
    let write = rt.take_copy_request().expect("复制图片应写入系统剪贴板");
    assert!(write.copy_image_id().is_some(), "剪贴板请求应携带图片");
}

#[test]
fn desktop_modifiers_and_shortcuts_follow_unified_spec() {
    let (_dir, mut rt) = ready();
    rt.state.scene.snap.grid_snap = false;
    rt.state.scene.snap.snap_objects = false;
    rt.state.camera = animation::Camera::default();

    // 1. 0 键重置缩放到 100%
    rt.state.camera.zoom_at(Point::new(400., 300.), 1.5);
    for _ in 0..90 {
        rt.frame(1. / 60.);
    }
    assert!((rt.state.camera.zoom() - 1.5).abs() < 0.05);
    key(&mut rt, Key::Text("0".into()));
    for _ in 0..90 {
        rt.frame(1. / 60.);
    }
    assert!((rt.state.camera.zoom() - 1.0).abs() < 0.02);

    // 2. 脑图模式 vs 自由画布模式分流：
    // 自由画布下选根节点 left 按 Enter -> 进入编辑态；
    // 自由画布下选多卡按 Ctrl+Shift+Left -> 左对齐；
    rt.state.camera = animation::Camera::default();
    rt.state.scene.select(0);
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.editing.index, Some(0), "自由画布下 Enter 应编辑卡片");
    key(&mut rt, Key::Escape);
    assert!(rt.state.editing.index.is_none());

    // 开启脑图模式后：选根节点 left 按 Enter -> 新建子节点；选子节点按 Enter -> 新建兄弟节点
    rt.state.mindmap_set_mode(true);
    let before_mm = rt.state.scene.canvas.nodes().len();
    rt.state.scene.select(0);
    key(&mut rt, Key::Enter);
    assert_eq!(
        rt.state.scene.canvas.nodes().len(),
        before_mm + 1,
        "脑图模式下根节点按 Enter 应新建子节点"
    );
    key(&mut rt, Key::Escape);
    // 新建的子节点处于选中态且有父节点，按 Enter 应新建兄弟节点
    key(&mut rt, Key::Enter);
    assert_eq!(
        rt.state.scene.canvas.nodes().len(),
        before_mm + 2,
        "脑图模式下子节点按 Enter 应新建兄弟节点"
    );
    key(&mut rt, Key::Escape);

    // 脑图模式下单选非分组卡按 Ctrl+Shift+Down -> 定向新建子节点
    let before_dir = rt.state.scene.canvas.nodes().len();
    rt.key(KeyEvent {
        key: Key::Down,
        mods: Mods::CMD | Mods::SHIFT,
    });
    rt.frame(1. / 60.);
    assert_eq!(
        rt.state.scene.canvas.nodes().len(),
        before_dir + 1,
        "脑图模式下 Ctrl+Shift+方向键应定向建子节点"
    );
    key(&mut rt, Key::Escape);

    // 3. Ctrl+X 剪切：复制到内部剪贴板并删除原卡，Ctrl+Z 撤销恢复
    rt.state.mindmap_set_mode(false);
    let before_cut = rt.state.scene.canvas.nodes().len();
    let last_idx = before_cut - 1;
    rt.state.scene.select(last_idx);
    key(&mut rt, Key::Command('x'));
    assert!(rt.state.clipboard.is_some());
    assert_eq!(rt.state.scene.canvas.nodes().len(), before_cut - 1);
    key(&mut rt, Key::Command('z'));
    assert_eq!(rt.state.scene.canvas.nodes().len(), before_cut);

    // 4. Alt 原地拖拽复制与 Alt+Shift 正交拖拽复制（及单次 Ctrl+Z 撤销）
    rt.state.camera = animation::Camera::default();
    rt.state.scene.select(0);
    let left_rect = rt.state.screen_rect(0);
    let sx = left_rect.center().x as f32;
    let sy = left_rect.center().y as f32;
    let orig_pos = (
        rt.state.scene.canvas.nodes()[0].x,
        rt.state.scene.canvas.nodes()[0].y,
    );
    let before_dup = rt.state.scene.canvas.nodes().len();
    rt.physical_input(rune::PhysicalInput::Modifiers(Mods::ALT | Mods::SHIFT));
    rt.pointer_down(sx, sy);
    rt.pointer_move(sx + 120., sy + 30.);
    rt.frame(1. / 60.);
    assert!(rt.state.drag_duplicate, "Alt+Shift 拖动途中应激活复制预览态");
    rt.pointer_up(sx + 120., sy + 30.);
    rt.frame(1. / 60.);
    rt.physical_input(rune::PhysicalInput::Modifiers(Mods::NONE));
    assert_eq!(
        rt.state.scene.canvas.nodes().len(),
        before_dup + 1,
        "Alt+Shift 拖拽松手应原地创建副本"
    );
    assert_eq!(
        (
            rt.state.scene.canvas.nodes()[0].x,
            rt.state.scene.canvas.nodes()[0].y
        ),
        orig_pos,
        "原件必须停留在原始位置"
    );
    let cloned = rt.state.scene.canvas.nodes().last().unwrap();
    assert_eq!(cloned.x, orig_pos.0 + 120, "副本 X 应跟随水平移动 120");
    assert_eq!(cloned.y, orig_pos.1, "Alt+Shift 应正交锁定 Y 轴不偏移");
    key(&mut rt, Key::Command('z'));
    assert_eq!(
        rt.state.scene.canvas.nodes().len(),
        before_dup,
        "单次撤销应删除 Alt 拖拽复制出的副本"
    );
}

#[test]
fn wheel_modes_pan_shift_horizontal_ctrl_zoom_and_quick_settings_toggle() {
    let (_dir, mut rt) = ready();
    rt.state.camera.stop();
    assert_eq!(rt.state.wheel_mode, crate::state::WheelMode::Pan);

    let o0 = rt.state.camera.offset();
    let z0 = rt.state.camera.zoom();

    // 1) 默认 Pan 模式：上下滚轮垂直平移，不缩放
    rt.wheel_event(
        rune::WheelEvent::new(0., -60.)
            .at(400., 300.)
            .precise(false)
            .notch(true),
    );
    rt.frame(1. / 60.);
    assert!((rt.state.camera.zoom() - z0).abs() < 1e-6);
    assert!((rt.state.camera.offset().y - (o0.y - 60.)).abs() < 1e-4);

    // 2) Shift + 垂直滚轮：左右水平平移，不改动 Y
    let o1 = rt.state.camera.offset();
    let mut shift_ev = rune::WheelEvent::new(0., -50.)
        .at(400., 300.)
        .precise(false)
        .notch(true);
    shift_ev.mods = Mods::SHIFT;
    rt.wheel_event(shift_ev);
    rt.frame(1. / 60.);
    assert!((rt.state.camera.offset().x - (o1.x - 50.)).abs() < 1e-4);
    assert!((rt.state.camera.offset().y - o1.y).abs() < 1e-4);

    // 3) Ctrl + 滚轮：在 Pan 模式下缩放画布
    let mut ctrl_ev = rune::WheelEvent::new(0., 120.)
        .at(400., 300.)
        .precise(false)
        .notch(true);
    ctrl_ev.mods = Mods::CTRL;
    rt.wheel_event(ctrl_ev);
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
    assert!(rt.state.camera.zoom() > z0 * 1.1);

    // 4) 分 Tab 设置弹窗通过下拉菜单切换为 Zoom 模式后：直接滚轮缩放，Alt+滚轮上下平移；恢复默认回到 Pan
    click(&mut rt, "settings");
    click(&mut rt, "settings-tab-interaction");
    click(&mut rt, "settings-wheel-mode");
    click(&mut rt, "settings-wheel-mode-zoom");
    assert_eq!(rt.state.wheel_mode, crate::state::WheelMode::Zoom);
    click(&mut rt, "settings-close");
    let z1 = rt.state.camera.zoom();
    let o2 = rt.state.camera.offset();
    let mut alt_ev = rune::WheelEvent::new(0., 40.)
        .at(400., 300.)
        .precise(false)
        .notch(true);
    alt_ev.mods = Mods::ALT;
    rt.wheel_event(alt_ev);
    rt.frame(1. / 60.);
    assert!((rt.state.camera.offset().y - (o2.y + 40.)).abs() < 1e-4);
    assert!((rt.state.camera.zoom() - z1).abs() < 1e-6);

    rt.wheel_event(
        rune::WheelEvent::new(0., 120.)
            .at(400., 300.)
            .precise(false)
            .notch(true),
    );
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
    assert!(rt.state.camera.zoom() > z1 * 1.1);

    click(&mut rt, "settings");
    click(&mut rt, "settings-reset");
    assert_eq!(rt.state.wheel_mode, crate::state::WheelMode::Pan);
}

#[test]
fn preferences_persist_across_reloads_and_control_wheel_speed_blur_save_and_backdrop_close() {
    use crate::preferences::{GridStyle, NewCanvasFormat, PreferenceStore, SaveMode};

    let (dir, mut rt) = ready();
    let pref_dir = tempfile::tempdir().unwrap();
    let pref_path = pref_dir.path().join("preferences.json");
    rt.state.set_pref_store_path(pref_path.clone());

    // 1. 打开分 Tab 偏好设置弹窗，跨 Tab 通过下拉菜单/步进器/开关修改多项偏好
    click(&mut rt, "settings");
    assert!(rt.state.settings_open);

    let click_setting = |rt: &mut Runtime<State>, key: &str| {
        for _ in 0..10 {
            let (x, y) = rt.find(key).unwrap_or_else(|| panic!("找不到 {key}"));
            if let Some(([sx, sy, sw, sh], _)) = rt.presented("settings-scroll")
                && x >= sx
                && x <= sx + sw
            {
                if y > sy + sh - 12. {
                    rt.wheel_event(
                        rune::WheelEvent::new(0., -180.)
                            .at(sx + sw * 0.5, sy + sh * 0.5)
                            .precise(true),
                    );
                    rt.wheel_event(
                        rune::WheelEvent::new(0., 0.)
                            .at(sx + sw * 0.5, sy + sh * 0.5)
                            .precise(true)
                            .phase(rune::GesturePhase::Ended),
                    );
                    rt.frame(1. / 60.);
                    continue;
                }
                if y < sy + 12. {
                    rt.wheel_event(
                        rune::WheelEvent::new(0., 180.)
                            .at(sx + sw * 0.5, sy + sh * 0.5)
                            .precise(true),
                    );
                    rt.wheel_event(
                        rune::WheelEvent::new(0., 0.)
                            .at(sx + sw * 0.5, sy + sh * 0.5)
                            .precise(true)
                            .phase(rune::GesturePhase::Ended),
                    );
                    rt.frame(1. / 60.);
                    continue;
                }
            }
            tap_at(rt, x, y);
            return;
        }
        click(rt, key);
    };

    // 常规与保存 Tab：格式 -> Excalidraw，保存方式 -> 切出窗口时自动保存，关闭自动保存 -> 关
    click_setting(&mut rt, "settings-new-format");
    click_setting(&mut rt, "settings-new-format-excalidraw");
    click_setting(&mut rt, "settings-save-mode");
    click_setting(&mut rt, "settings-save-mode-blur");
    click_setting(&mut rt, "settings-save-on-close");

    // 外观与网格 Tab：网格纹理 -> Blueprint
    click(&mut rt, "settings-tab-appearance");
    click_setting(&mut rt, "settings-grid-style");
    click_setting(&mut rt, "settings-grid-style-blueprint");

    // 视图与交互 Tab：滚轮灵敏度调高，缩放手柄 -> 仅右下角，折叠长连线标签 -> 开
    click(&mut rt, "settings-tab-interaction");
    for _ in 0..4 {
        click_setting(&mut rt, "settings-wheel-speed-plus");
    }
    click_setting(&mut rt, "settings-resize-mode");
    click_setting(&mut rt, "settings-resize-mode-corner");
    click_setting(&mut rt, "settings-compact-edge-labels");
    assert!(rt.state.settings_open, "滚动后点击底端开关不应误关弹窗");

    // 2. 点击弹窗外部半透明遮罩应立即关闭偏好设置弹窗
    tap_at(&mut rt, 8., 8.);
    assert!(
        !rt.state.settings_open,
        "点击设置弹窗外部半透明遮罩应关闭弹窗"
    );

    // 3. 验证持久化文件完整落盘并可被新的 PreferenceStore 准确读回
    let reloaded = PreferenceStore::at(pref_path).load();
    assert_eq!(reloaded.new_format, NewCanvasFormat::Excalidraw);
    assert_eq!(reloaded.save_mode, SaveMode::Blur);
    assert!(!reloaded.save_on_close);
    assert_eq!(reloaded.grid_style, GridStyle::Blueprint);
    assert_eq!(reloaded.wheel_speed, 140);
    assert_eq!(reloaded.resize_mode, scene::ResizeMode::Corner);
    assert!(reloaded.compact_edge_labels);

    // 4. 验证滚轮灵敏度（140%）真实按比例放大滚轮平移量
    rt.state.camera.stop();
    let y0 = rt.state.camera.offset().y;
    rt.wheel_event(
        rune::WheelEvent::new(0., -100.)
            .at(400., 300.)
            .precise(false)
            .notch(true),
    );
    rt.frame(1. / 60.);
    assert!((rt.state.camera.offset().y - (y0 - 140.)).abs() < 1e-3);

    // 5. 验证 SaveMode::Blur：窗口失焦时立即自动保存画布到磁盘
    rt.state.write_source(0, "# 失焦保存验证".into());
    assert!(rt.state.dirty);
    rt.frame(3.0);
    assert!(
        rt.state.dirty && !rt.state.saving,
        "Blur 模式下不应由空闲定时器保存"
    );
    rt.update(|s, _| s.on_window_focus(false));
    wait_for(&mut rt, |s| !s.saving && !s.dirty);
    let disk = fs::read_to_string(dir.path().join("测试.canvas")).unwrap();
    assert!(disk.contains("失焦保存验证"));
}

#[test]
fn reveal_and_open_file_paths_work_for_canvas_and_file_cards() {
    use crate::state::Action;
    use rune::PathAction;

    let (dir, mut rt) = ready();
    let canvas_path = dir.path().join("测试.canvas").canonicalize().unwrap();
    let note_path = dir.path().join("手记.md").canonicalize().unwrap();

    // 1. 文档菜单顶部「打开所在位置」和「复制路径」+ 快捷键 Ctrl+Shift+R
    rt.update(|s, tx| s.act(Action::RevealCurrentFile, tx));
    let reqs = rt.take_path_requests();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].action, PathAction::Reveal);
    assert!(
        !reqs[0].path.to_string_lossy().starts_with(r"\\?\"),
        "定位路径不应带 Windows \\\\?\\ 前缀: {:?}",
        reqs[0].path
    );
    assert_eq!(reqs[0].path.canonicalize().unwrap(), canvas_path);

    rt.update(|s, tx| s.act(Action::CopyCurrentPath, tx));
    let copied = rt.take_copy_request().expect("复制路径应写入剪贴板");
    assert!(
        !copied.starts_with(r"\\?\"),
        "复制的路径不应带 Windows \\\\?\\ 前缀: {}",
        &*copied
    );
    assert_eq!(
        std::path::PathBuf::from(&*copied).canonicalize().unwrap(),
        canvas_path
    );

    // 2. 选中文件卡片后触发「在文件管理器中显示」与「用系统默认应用打开」
    let right = rt.state.scene.index_of("right").unwrap();
    rt.state.scene.select(right);
    rt.update(|s, tx| {
        s.act(Action::RevealSelectedFile, tx);
        s.act(Action::OpenSelectedFile, tx);
    });
    let reqs = rt.take_path_requests();
    assert_eq!(reqs.len(), 2);
    assert_eq!(reqs[0].action, PathAction::Reveal);
    assert!(!reqs[0].path.to_string_lossy().starts_with(r"\\?\"));
    assert_eq!(reqs[0].path.canonicalize().unwrap(), note_path);
    assert_eq!(reqs[1].action, PathAction::Open);
    assert!(!reqs[1].path.to_string_lossy().starts_with(r"\\?\"));
    assert_eq!(reqs[1].path.canonicalize().unwrap(), note_path);
}

#[test]
fn multi_tab_lifecycle_isolation_dedup_and_close_protection() {
    use crate::state::Action;

    let (dir, mut rt) = ready();
    let path_a = dir.path().join("测试.canvas");
    let path_b = dir.path().join("第二张.canvas");
    fs::write(
        &path_b,
        r#"{"nodes":[{"id":"b1","type":"text","x":0,"y":0,"width":220,"height":120,"text":"第二画布"}],"edges":[]}"#,
    )
    .unwrap();

    assert_eq!(rt.state.tab_count(), 1);
    assert_eq!(rt.state.title, "测试");

    // 1. 点击顶部 + 新建空白标签页并写入独立内容
    click(&mut rt, "tab-new");
    wait_for(&mut rt, |s| s.ready && s.path.is_none());
    assert_eq!(rt.state.tab_count(), 2);
    assert_eq!(rt.state.active_tab_index(), 1);
    rt.state.scene.add(canvas_schema::Node::new(
        "tab2-card",
        10,
        10,
        180,
        100,
        canvas_schema::NodeKind::Text {
            text: "仅在二号标签".into(),
        },
    ));
    rt.state.commit(true, false);
    assert!(rt.state.dirty);

    // 2. 切回一号标签页，确认文档内容与脏状态完全隔离
    click(&mut rt, "tab-1");
    assert_eq!(rt.state.active_tab_index(), 0);
    assert_eq!(rt.state.title, "测试");
    assert!(!rt.state.dirty);
    assert_eq!(rt.state.scene.canvas.nodes().len(), 2);

    // 3. 在新标签页打开第二张画布，再次打开测试.canvas 时应去重并聚焦一号标签页
    rt.update(|s, _| s.open_in_tab(&path_b));
    wait_for(&mut rt, |s| s.ready && s.title == "第二张");
    assert_eq!(rt.state.tab_count(), 3);
    assert_eq!(rt.state.scene.canvas.nodes().len(), 1);

    rt.update(|s, _| s.open_in_tab(&path_a));
    rt.frame(1. / 60.);
    assert_eq!(rt.state.tab_count(), 3, "已打开的文件不应重复创建标签页");
    assert_eq!(rt.state.active_tab_index(), 0);

    // 4. 关闭未保存的未命名二号标签页（save_on_close = false）-> 弹出确认框，支持取消和放弃关闭
    rt.state.save_on_close = false;
    rt.update(|s, _| {
        s.switch_tab(1);
    });
    rt.frame(1. / 60.);
    rt.update(|s, tx| s.act(Action::CloseTab, tx));
    rt.frame(1. / 60.);
    assert!(rt.find("tab-close-confirm").is_some());
    click(&mut rt, "tab-cancel-close");
    assert_eq!(rt.state.tab_count(), 3);
    rt.update(|s, tx| s.act(Action::CloseTab, tx));
    rt.frame(1. / 60.);
    click(&mut rt, "tab-discard-close");
    assert_eq!(rt.state.tab_count(), 2);

    // 5. 开启 save_on_close 后关闭修改过的磁盘标签页「第二张」-> 自动保存落盘并关闭标签
    rt.state.save_on_close = true;
    rt.update(|s, _| {
        s.switch_tab(1);
    });
    rt.frame(1. / 60.);
    assert_eq!(rt.state.title, "第二张");
    rt.state.write_source(0, "关闭前自动保存成功".into());
    assert!(rt.state.dirty);
    rt.update(|s, tx| s.act(Action::CloseTab, tx));
    wait_for(&mut rt, |s| s.tab_count() == 1);
    assert_eq!(rt.state.title, "测试");
    assert!(
        fs::read_to_string(&path_b)
            .unwrap()
            .contains("关闭前自动保存成功")
    );
}

#[test]
fn delete_group_cascades_contents_and_ink_atomically_and_respects_preference() {
    use crate::state::Action;
    use ink::{Brush, Ink, Sample, Stroke};

    let (_dir, mut rt) = ready();
    let json = r#"{
        "nodes": [
            {"id":"grp","type":"group","label":"测试组","x":0,"y":0,"width":400,"height":300},
            {"id":"inside","type":"text","text":"组内卡","x":30,"y":50,"width":160,"height":100},
            {"id":"outside","type":"text","text":"组外卡","x":520,"y":50,"width":160,"height":100}
        ],
        "edges": []
    }"#;
    rt.state.scene = scene::Scene::new(canvas_schema::Canvas::from_json(json).unwrap());
    rt.state.ink = Ink::new(vec![
        Stroke::new(
            "s-in",
            Brush::Pen,
            "#22675e",
            4.,
            1.,
            vec![
                Sample::new(Point::new(50., 210.), None, 0.),
                Sample::new(Point::new(150., 210.), None, 0.1),
            ],
        ),
        Stroke::new(
            "s-out",
            Brush::Pen,
            "#22675e",
            4.,
            1.,
            vec![
                Sample::new(Point::new(540., 210.), None, 0.),
                Sample::new(Point::new(640., 210.), None, 0.1),
            ],
        ),
    ]);

    // 1. 默认 delete_group_contents = true：删分组连同组内卡片与组内笔迹一并移除，组外完好
    assert!(rt.state.delete_group_contents);
    rt.state.scene.select(0);
    rt.update(|s, tx| s.act(Action::Delete, tx));
    assert_eq!(rt.state.scene.canvas.nodes().len(), 1);
    assert_eq!(rt.state.scene.canvas.nodes()[0].id, "outside");
    assert_eq!(rt.state.ink.strokes().len(), 1);
    assert_eq!(rt.state.ink.strokes()[0].id, "s-out");

    // 单步 Ctrl+Z 原子恢复分组、组内卡与组内笔迹
    rt.update(|s, tx| s.act(Action::Undo, tx));
    assert_eq!(rt.state.scene.canvas.nodes().len(), 3);
    assert_eq!(rt.state.ink.strokes().len(), 2);

    // 2. 关闭 delete_group_contents 后删分组仅移除分组框，保留组内卡片和笔迹
    rt.state.delete_group_contents = false;
    rt.state.scene.select(0);
    rt.update(|s, tx| s.act(Action::Delete, tx));
    assert_eq!(rt.state.scene.canvas.nodes().len(), 2);
    assert_eq!(rt.state.ink.strokes().len(), 2);
}

#[test]
fn auto_resize_optimize_layout_mindmap_export_and_folder_smart_drop() {
    use crate::state::Action;

    let (dir, mut rt) = ready();
    rt.state.auto_save = false;

    // 1. 编辑卡片时自动适应高度（默认关闭以对齐插件默认设置；开启后 220ms 防抖触发）
    assert!(!rt.state.auto_resize_nodes);
    rt.state.auto_resize_nodes = true;
    let initial_h = rt.state.scene.canvas.nodes()[0].height;
    click(&mut rt, "node-left");
    click(&mut rt, "node-left");
    assert_eq!(rt.state.editing.index, Some(0));
    key(&mut rt, Key::Text(format!("\n{}", "正文自动增高行\n".repeat(16))));
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
    assert!(
        rt.state.scene.canvas.nodes()[0].height > initial_h,
        "输入长文本后卡片高度应自动增长: initial_h={initial_h}, now_h={}",
        rt.state.scene.canvas.nodes()[0].height,
    );
    key(&mut rt, Key::Escape);

    // 2. 脑图导出 Markdown 大纲到剪贴板
    rt.state.scene.select(0);
    rt.update(|s, tx| s.act(Action::MindmapExportMd, tx));
    let outline = rt
        .take_copy_request()
        .expect("脑图导出大纲应写入系统剪贴板");
    assert!(
        outline.contains("日出") || outline.contains("手记"),
        "导出的大纲应包含节点内容: {}",
        &*outline
    );

    // 3. 优化布局动作：对重叠节点重排并支持撤销
    let mut crowded = canvas_schema::Canvas::default();
    for (id, x, y) in [("n1", 0, 0), ("n2", 20, 10), ("n3", 40, 20)] {
        crowded.nodes_mut().push(canvas_schema::Node::new(
            id,
            x,
            y,
            200,
            120,
            canvas_schema::NodeKind::Text { text: id.into() },
        ));
    }
    crowded
        .edges_mut()
        .push(canvas_schema::Edge::new("e1", "n1", "n2"));
    crowded
        .edges_mut()
        .push(canvas_schema::Edge::new("e2", "n2", "n3"));
    rt.state.scene = scene::Scene::new(crowded);
    let before_positions: Vec<_> = rt
        .state
        .scene
        .canvas
        .nodes()
        .iter()
        .map(|n| (n.x, n.y))
        .collect();
    rt.state.scene.select_all();
    rt.update(|s, tx| s.act(Action::OptimizeLayout, tx));
    let after_positions: Vec<_> = rt
        .state
        .scene
        .canvas
        .nodes()
        .iter()
        .map(|n| (n.x, n.y))
        .collect();
    assert_ne!(before_positions, after_positions, "优化布局应消除堆叠重叠");

    // 4. 拖入包含双链笔记的文件夹 -> 自动展开、自动按文件夹名建分组、自动建双链连线
    let folder = dir.path().join("知识专题");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("概念A.md"), "# 概念A\n关联 [[概念B]]").unwrap();
    fs::write(folder.join("概念B.md"), "# 概念B\n明细说明").unwrap();
    let nodes_before = rt.state.scene.canvas.nodes().len();
    let edges_before = rt.state.scene.canvas.edges().len();
    rt.state.drop_files(&[folder], Point::new(800., 300.));
    wait_for(&mut rt, |s| {
        s.scene.canvas.nodes().len() >= nodes_before + 3
    });
    assert!(
        rt.state.scene.canvas.nodes().iter().any(|n| matches!(
            &n.kind,
            canvas_schema::NodeKind::Group { label: Some(l), .. } if l == "知识专题"
        )),
        "拖入文件夹应自动以文件夹名创建分组框"
    );
    assert!(
        rt.state.scene.canvas.edges().len() > edges_before,
        "拖入含双链的文件夹应自动建立双链连线"
    );
}

#[test]
fn toggle_ui_shortcut_hides_and_restores_chrome() {
    let (_dir, mut rt) = ready();
    assert!(!rt.state.ui_hidden);
    assert!(rt.find("tools").is_some());
    assert!(rt.find("ui-restore").is_none());

    // Ctrl+\ 隐藏界面并展示右下角恢复按钮
    key(&mut rt, Key::Command('\\'));
    assert!(rt.state.ui_hidden);
    assert!(rt.find("tools").is_none());
    assert!(rt.find("ui-restore").is_some());

    // 点击右下角恢复按钮恢复完整界面
    click(&mut rt, "ui-restore");
    assert!(!rt.state.ui_hidden);
    assert!(rt.find("tools").is_some());
    assert!(rt.find("ui-restore").is_none());

    // 隐藏态下主动打开搜索面板应自动恢复界面显示
    key(&mut rt, Key::Command('\\'));
    assert!(rt.state.ui_hidden);
    key(&mut rt, Key::Command('f'));
    assert!(!rt.state.ui_hidden);
    assert!(rt.state.search_open);
}
