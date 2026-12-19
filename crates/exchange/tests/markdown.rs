use canvas_schema::{Canvas, Edge, Node, NodeKind};
use exchange::{
    embedded_images, excalidraw_md_json, excalidraw_md_references, from_excalidraw,
    from_excalidraw_md, is_excalidraw_md, remap_images, strip_embedded_images, to_excalidraw,
    to_excalidraw_md, to_excalidraw_md_with_images, to_excalidraw_md_with_options,
};
use serde_json::{Value, json};
use std::collections::HashMap;

// 发布包 2.6.0 在独立 QA 场景中实际创建的文件。只读测试，图片路径无需访问磁盘。
const ORIGINAL: &str = include_str!("obsidian-2.6.0.excalidraw.md");
const HEADER: &str = "---\nexcalidraw-plugin: parsed\nproject: 秋游\ntags: [测试]\n---\n用户写在正文中的段落。\n\n```json\n{\"irrelevant\":true}\n```\n\n# Excalidraw Data\n\n";
fn drawing(note: &str) -> Value {
    serde_json::from_str(&excalidraw_md_json(note).unwrap()).unwrap()
}
fn md(pre: &str, value: &Value) -> String {
    format!("{HEADER}{pre}%%\n## Drawing\n```json\n{value}\n```\n%%\n\n用户书写的后记。\n")
}
fn native() -> Value {
    json!({"type":"excalidraw","version":2,"source":"https://example.com",
        "elements":[{"id":"Abcd1234","type":"text","text":"Hello","x":1.75,"y":4,"width":90,"height":32,"rawText":"Hello","originalText":"Hello"},
            {"id":"shape123","type":"rectangle","x":0,"y":0,"width":300,"height":150},
            {"id":"media001","type":"image","fileId":"asset1","x":0,"y":0,"width":100,"height":120}],
        "appState":{"theme":"dark","gridSize":16},"files":{}})
}

#[test]
fn short_wiki_names_keep_distinct_image_ids_and_aliases() {
    let mut input = native();
    input["elements"].as_array_mut().unwrap().push(json!({
        "type":"image","id":"media002","fileId":"asset2","x":120,"y":0,"width":100,"height":120
    }));
    let note = md(
        "## Embedded Files\nasset1: [[summit.png|全景]]\n\nasset2: [[summit.png|细节]]\n\n",
        &input,
    );
    let mut doc = from_excalidraw_md(&note).unwrap();
    doc.nodes_mut()[2].x += 40;
    let next = to_excalidraw_md(&doc).unwrap();
    let scene = drawing(&next);
    assert_eq!(scene["elements"][2]["fileId"], "asset1");
    assert_eq!(scene["elements"][3]["fileId"], "asset2");
    assert!(next.contains("asset1: [[summit.png|全景]]"));
    assert!(next.contains("asset2: [[summit.png|细节]]"));
}

#[test]
fn real_plugin_260_drawing_roundtrips_and_projects_its_image() {
    let c = from_excalidraw_md(ORIGINAL).unwrap();
    assert!(is_excalidraw_md(ORIGINAL));
    assert_eq!(c.nodes().len(), 4);
    assert_eq!(
        excalidraw_md_references(&c),
        vec![(
            "d94188d21151430de7bb9ffbad48f9bbaf896f62".to_owned(),
            "RuneCanvas-QA-20261219/media/summit.png".to_owned()
        )]
    );
    assert!(matches!(&c.nodes()[1].kind,NodeKind::Text{text} if text=="原版首笔 · 林间日记 🌲"));
    assert!(
        matches!(&c.nodes()[2].kind,NodeKind::File{file,..} if file=="RuneCanvas-QA-20261219/media/summit.png")
    );
    let fresh = to_excalidraw_md(&c).unwrap();
    assert!(fresh.starts_with(ORIGINAL.split("```compressed-json").next().unwrap()));
    assert_eq!(drawing(&fresh), drawing(ORIGINAL));
    assert_eq!(from_excalidraw_md(&fresh).unwrap(), c);
}

#[test]
fn markdown_is_authoritative_but_original_display_is_preserved_when_unchanged() {
    let input=md("## Text Elements\n原文 **有效**\n第二行 ^Abcd1234\n\n## Element Links\nshape123: [[链接#标题|别名]]\n\n## Embedded Files\nasset1: [[便笺#标题|别名]] {\"one\":\"two\"}\n\nformula: $$x^2$$\n\n", &native()).replace('\n',"\r\n");
    let mut c = from_excalidraw_md(&input).unwrap();
    assert!(matches!(&c.nodes()[0].kind,NodeKind::Text{text} if text=="原文 **有效**\n第二行"));
    assert!(
        matches!(&c.nodes()[2].kind,NodeKind::File{file,subpath:Some(fragment)} if file=="便笺" && fragment=="#标题")
    );
    assert_eq!(
        c.nodes()[1].extra["excalidraw"]["link"],
        "[[链接#标题|别名]]"
    );
    c.nodes_mut()[0].kind = NodeKind::Text {
        text: "下一次修改 🌞\n继续编辑".into(),
    };
    c.nodes_mut()[1].extra["excalidraw"]["link"] = json!("https://example.org");
    if let NodeKind::File { file, .. } = &mut c.nodes_mut()[2].kind {
        *file = "assets/便笺.md".into();
    }
    remap_images(
        &mut c,
        &HashMap::from([("便笺".into(), "assets/便笺.md".into())]),
    );
    let output = to_excalidraw_md(&c).unwrap();
    assert!(output.starts_with(&HEADER.trim_end().replace('\n', "\r\n")));
    assert!(output.contains("# Excalidraw Data\r\n## Text Elements\r\n下一次修改"));
    assert!(output.ends_with("\r\n%%\r\n\r\n用户书写的后记。\r\n"));
    assert!(!output.replace("\r\n", "").contains('\n'));
    assert!(output.contains("下一次修改 🌞\r\n继续编辑 ^Abcd1234"));
    assert!(output.contains("shape123: https://example.org"));
    assert!(output.contains("[[assets/便笺.md#标题|别名]] {\"one\":\"two\"}"));
    assert!(output.contains("formula: $$x^2$$"));
    let scene = drawing(&output);
    for name in ["text", "originalText", "rawText"] {
        assert_eq!(scene["elements"][0][name], "下一次修改 🌞\n继续编辑");
    }
    assert_eq!(scene["elements"][0]["x"], 1.75);
    assert_eq!(scene["elements"][1]["link"], "https://example.org");
}

#[test]
fn parsed_display_text_and_legacy_headings_remain_readable() {
    let mut src = native();
    src["elements"][0]["rawText"] = json!("[[笔记|Hello]]");
    let md = md(
        "# Text Elements\n[[笔记|Hello]] ^Abcd1234\n\n# Embedded files\nasset1: [[图.png]]\n\n",
        &src,
    );
    let c = from_excalidraw_md(&md).unwrap();
    assert!(matches!(&c.nodes()[0].kind,NodeKind::Text{text} if text=="[[笔记|Hello]]"));
    let saved = to_excalidraw_md_with_options(&c, Some(true), |_| Ok(None)).unwrap();
    assert!(saved.contains("```compressed-json"));
    assert_eq!(drawing(&saved)["elements"][0], src["elements"][0]);
    let again = from_excalidraw_md(&saved).unwrap();
    let out = to_excalidraw_md_with_options(&again, Some(false), |_| Ok(None)).unwrap();
    assert!(out.contains("## Drawing\n```json"));
}

#[test]
fn fresh_scene_uses_eight_character_ids_without_rewriting_contents_or_topology() {
    let mut canvas = Canvas::default();
    let original = "Token that is in text";
    for id in ["Token", "custom-long-id"] {
        canvas.nodes_mut().push(Node::new(
            id,
            0,
            0,
            100,
            40,
            NodeKind::Text {
                text: original.into(),
            },
        ));
    }
    let mut edge = Edge::new("wire", "Token", "custom-long-id");
    edge.label = Some("附注".into());
    canvas.edges_mut().push(edge);
    let out = to_excalidraw_md(&canvas).unwrap();
    assert!(out.starts_with("---\nexcalidraw-plugin: parsed"));
    let scene = drawing(&out);
    let nodes = scene["elements"].as_array().unwrap();
    for e in nodes.iter().filter(|e| e["type"] == "text") {
        let key = e["id"].as_str().unwrap();
        assert_eq!(key.len(), 8);
        assert!(out.contains(&format!(" ^{key}\n")));
    }
    assert_eq!(nodes[0]["text"], original);
    assert_eq!(nodes[2]["startBinding"]["elementId"], nodes[0]["id"]);
    assert_eq!(nodes[2]["endBinding"]["elementId"], nodes[1]["id"]);
    assert_eq!(nodes[2]["boundElements"][0]["id"], nodes[3]["id"]);
    let mut reopened = from_excalidraw_md(&out).unwrap();
    reopened.extra.shift_remove("runeExcalidrawMd");
    assert_eq!(reopened, canvas);
}

#[test]
fn linked_and_independent_images_keep_original_file_id_and_mime() {
    let mut c = Canvas::default();
    c.nodes_mut().push(Node::new(
        "image",
        0,
        0,
        400,
        260,
        NodeKind::File {
            file: "pictures/图.png".into(),
            subpath: None,
        },
    ));
    let linked = to_excalidraw_md(&c).unwrap();
    assert!(linked.contains("## Embedded Files\n"));
    assert!(linked.contains("[[pictures/图.png]]"));
    let image = drawing(&linked);
    assert_eq!(image["elements"][0]["type"], "image");
    assert!(image["files"].as_object().unwrap().is_empty());
    let back = from_excalidraw_md(&linked).unwrap();
    let portable = to_excalidraw_md_with_images(&back, |file| {
        assert_eq!(file, "pictures/图.png");
        Ok(Some(vec![1, 2, 3]))
    })
    .unwrap();
    let imported = drawing(&portable);
    assert_eq!(
        image["elements"][0]["fileId"],
        imported["elements"][0]["fileId"]
    );
    let mut c = from_excalidraw_md(&portable).unwrap();
    assert_eq!(
        embedded_images(&c).unwrap(),
        vec![("pictures/图.png".to_owned(), vec![1, 2, 3])]
    );
    strip_embedded_images(&mut c);
    assert!(embedded_images(&c).unwrap().is_empty());
}

#[test]
fn envelope_survives_both_container_conversions_and_non_image_web_attachments() {
    let wrapped = md("## Text Elements\nHello ^Abcd1234\n\n", &native());
    let ex = to_excalidraw(&from_excalidraw_md(&wrapped).unwrap()).unwrap();
    let c = from_excalidraw(&ex).unwrap();
    let c = Canvas::from_json(&c.to_json().unwrap()).unwrap();
    let restored = to_excalidraw_md(&c).unwrap();
    assert!(restored.starts_with(HEADER.trim_end()));
    assert!(restored.contains("# Excalidraw Data\n## Text Elements\nHello ^Abcd1234"));
    assert!(restored.ends_with("用户书写的后记。\n"));
    assert_eq!(drawing(&restored), drawing(&wrapped));
    let mut c = Canvas::default();
    c.extra.insert(
        "runeBrowser".into(),
        json!({"version":1,"files":{"a.md":"data:text/markdown;base64,YWJj"}}),
    );
    let browser = to_excalidraw_md(&c).unwrap();
    assert_eq!(drawing(&browser)["runeBrowser"], c.extra["runeBrowser"]);
    assert_eq!(
        from_excalidraw_md(&browser).unwrap().extra["runeExcalidraw"]["header"]["runeBrowser"],
        c.extra["runeBrowser"]
    );
}

#[test]
fn malformed_drawings_are_reported_before_writing() {
    assert!(!is_excalidraw_md("# 普通 Markdown"));
    for invalid in [
        "---\nexcalidraw-plugin: parsed\n---\n",
        "## Drawing\n```json\n{}\n```",
        "## Drawing\n```compressed-json\ninvalid!\n```",
        "## Drawing\n```json\n{\"type\":\"excalidraw\",\"elements\":[]}",
    ] {
        assert!(from_excalidraw_md(invalid).is_err());
    }
}

#[test]
fn unsafe_index_syntax_does_not_damage_notes_or_disappear() {
    for body in [
        "开头 ^ABCD1234\n另一行",
        "\nplain",
        "## Drawing\n```json\n{}\n```",
        "%%\n## Text Elements\n",
        "a\r\nb",
    ] {
        let mut c = Canvas::default();
        c.nodes_mut().push(Node::new(
            "id",
            12,
            11,
            80,
            80,
            NodeKind::Text { text: body.into() },
        ));
        let doc = to_excalidraw_md(&c).unwrap();
        let restored = from_excalidraw_md(&doc).unwrap();
        assert_eq!(restored.nodes(), c.nodes());
        assert_eq!(drawing(&doc)["elements"][0]["rawText"], body);
    }
}

#[test]
fn edited_native_elements_get_new_revisions_and_untouched_elements_keep_theirs() {
    let mut scene = from_excalidraw_md(ORIGINAL).unwrap();
    scene.nodes_mut()[1].kind = NodeKind::Text {
        text: "测试版本".into(),
    };
    let edited = drawing(&to_excalidraw_md(&scene).unwrap());
    let original = drawing(ORIGINAL);
    let row = &edited["elements"][1];
    let prev = &original["elements"][1];
    assert!(row["version"].as_u64() > prev["version"].as_u64());
    assert!(row["updated"].as_u64() > prev["updated"].as_u64());
    assert_ne!(row["versionNonce"], prev["versionNonce"]);
    assert_eq!(edited["elements"][0], original["elements"][0]);
    let edited_again = drawing(&to_excalidraw_md(&scene).unwrap());
    assert!(edited_again["elements"][1]["version"].as_u64() > row["version"].as_u64());
}
