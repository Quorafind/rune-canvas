//! 本机 2.6.0 真实移动图元并保存的公开样本。
use canvas_schema::{Canvas, NodeKind, Side};
use exchange::{excalidraw_md_json, from_excalidraw_md, to_excalidraw_md};
use serde_json::Value;

const EDITED: &str = include_str!("obsidian-edited-2.6.0.excalidraw.md");
fn scene(note: &str) -> Value {
    serde_json::from_str(&excalidraw_md_json(note).unwrap()).unwrap()
}
fn element<'a>(root: &'a Value, id: &str) -> &'a Value {
    root["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == id)
        .unwrap()
}
fn open() -> Canvas {
    from_excalidraw_md(EDITED).unwrap()
}
fn save(c: &Canvas) -> Value {
    scene(&to_excalidraw_md(c).unwrap())
}
fn diffs(a: &Value, b: &Value) -> Vec<String> {
    let mut changed = Vec::new();
    for (i, p) in a["elements"].as_array().unwrap().iter().enumerate() {
        let q = &b["elements"][i];
        for key in p
            .as_object()
            .unwrap()
            .keys()
            .chain(q.as_object().into_iter().flat_map(|o| o.keys()))
        {
            if p.get(key) != q.get(key) {
                changed.push(format!("{}.{key}", p["id"]));
            }
        }
    }
    changed.sort();
    changed.dedup();
    changed
}
#[test]
fn edits_from_original_260_round_trip_at_native_precision() {
    let old = scene(EDITED);
    let mut c = open();
    for _ in 0..3 {
        let out = to_excalidraw_md(&Canvas::from_json(&c.to_json().unwrap()).unwrap()).unwrap();
        let next = scene(&out);
        assert_eq!(diffs(&old, &next), Vec::<String>::new());
        assert_eq!(old, next);
        c = from_excalidraw_md(&out).unwrap();
    }
}
#[test]
fn editing_a_title_does_not_move_unrelated_bindings() {
    let original = scene(EDITED);
    let mut c = open();
    c.nodes_mut()[0].kind = NodeKind::Text {
        text: "图像观测".into(),
    };
    let next = save(&c);
    assert_eq!(element(&next, "intro001")["text"], "图像观测");
    assert_eq!(element(&next, "intro001")["height"], 67.5);
    let hint = &element(&next, "intro001")["customData"]["runeCanvas"]["node"];
    assert_eq!(hint["text"], "图像观测");
    assert_eq!(hint["height"], 129);
    assert!(hint.get("excalidraw").is_none());
    assert!(
        diffs(&original, &next)
            .iter()
            .all(|s| s.starts_with("\"intro001\"."))
    );
}
#[test]
fn node_moves_and_reconnection_do_update_the_affected_arrows() {
    let mut c = open();
    c.nodes_mut()[2].x += 51;
    let next = save(&c);
    assert_eq!(element(&next, "chart001")["x"], 88);
    assert_ne!(
        element(&next, "average2")["x"],
        element(&scene(EDITED), "average2")["x"]
    );
    assert_eq!(
        element(&next, "average1"),
        element(&scene(EDITED), "average1")
    );
    c.edges_mut()[2].to_node = "pdfcrop3".into();
    c.edges_mut()[2].to_side = Some(Side::Top);
    c.edges_mut()[2].label = Some("对照裁切页".into());
    let next = save(&c);
    assert_eq!(
        element(&next, "reading1")["endBinding"]["elementId"],
        "pdfcrop3"
    );
    assert_eq!(element(&next, "r835e64c")["text"], "对照裁切页");
    assert_eq!(element(&next, "r835e64c")["height"], 22.5);
    assert_eq!(
        element(&next, "reading1")["startBinding"],
        element(&scene(EDITED), "reading1")["startBinding"]
    );
    let again = from_excalidraw_md(&to_excalidraw_md(&c).unwrap()).unwrap();
    assert_eq!(again.edges()[2].to_node, "pdfcrop3");
    assert_eq!(again.edges()[2].label.as_deref(), Some("对照裁切页"));
}

#[test]
fn implicit_canvas_side_keeps_the_native_fixed_point() {
    let mut input = scene(EDITED);
    let arrow = &mut input["elements"][5];
    let hint = arrow["customData"]["runeCanvas"]["edge"]
        .as_object_mut()
        .unwrap();
    hint.shift_remove("fromSide");
    hint.shift_remove("toSide");
    let note = format!(
        "{}## Drawing\n```json\n{input}\n```\n%%",
        EDITED.split_once("## Drawing").unwrap().0
    );
    let c = from_excalidraw_md(&note).unwrap();
    assert!(c.edges()[0].from_side.is_none());
    assert!(c.edges()[0].to_side.is_none());
    assert_eq!(element(&save(&c), "average1"), element(&input, "average1"));
}
