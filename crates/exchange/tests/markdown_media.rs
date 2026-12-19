//! 来自本地 2.6.0 创建的独立 QA 绘图。测试只解析文档，不打开媒体网络或磁盘资源。
use canvas_schema::{Canvas, Node, NodeKind};
use exchange::{
    excalidraw_md_json, excalidraw_md_references, from_excalidraw_md, to_excalidraw,
    to_excalidraw_md, to_excalidraw_md_with_options,
};
use serde_json::{Value, json};

const NATIVE: &str = include_str!("obsidian-video-2.6.0.excalidraw.md");
const LEGACY: &str = include_str!("legacy-media.excalidraw.md");

fn json(note: &str) -> Value {
    serde_json::from_str(&excalidraw_md_json(note).unwrap()).unwrap()
}
fn source(path: &str) -> Canvas {
    let mut c = Canvas::default();
    c.nodes_mut().push(Node::new(
        "a-custom-and-long-id",
        30,
        40,
        350,
        220,
        NodeKind::File {
            file: path.into(),
            subpath: None,
        },
    ));
    c
}
fn file(c: &Canvas) -> &str {
    let NodeKind::File { file, .. } = &c.nodes()[0].kind else {
        panic!("没有恢复成本地媒体")
    };
    file
}

#[test]
fn native_260_uses_the_short_wiki_name_without_duplicating_the_legacy_index() {
    let c = from_excalidraw_md(NATIVE).unwrap();
    assert_eq!(file(&c), "lake.mp4");
    assert_eq!(
        excalidraw_md_references(&c),
        vec![("bT17iotZ".to_owned(), "lake.mp4".to_owned())]
    );
    let out = to_excalidraw_md(&c).unwrap();
    assert_eq!(json(NATIVE), json(&out));
    assert!(out.contains("[[lake.mp4]] ^bT17iotZ"));
    assert!(!out.contains("## Element Links"));
    assert!(!out.contains("## Embedded Files"));
}

#[test]
fn audio_and_video_have_native_links_and_no_binary_copies() {
    for path in [
        "目录/录音 1.wav",
        "assets/test.mp3",
        "movie.WEBM",
        "local/lake.mp4",
        "app/片段.m4a",
        "sample.weba",
    ] {
        let c = source(path);
        let out = to_excalidraw_md_with_options(&c, Some(false), |_| {
            panic!("视频和录音不能传给图片加载器")
        })
        .unwrap();
        let scene = json(&out);
        let item = &scene["elements"][0];
        let key = item["id"].as_str().unwrap();
        assert_eq!(key.len(), 8);
        assert_eq!(item["type"], "embeddable");
        assert_eq!(item["link"], format!("[[{path}]]"));
        assert!(out.contains(&format!("## Element Links\n{key}: [[{path}]]")));
        assert!(!out.contains("## Embedded Files"));
        assert!(item.get("fileId").is_none() && item.get("text").is_none());
        assert_eq!(item["scale"], json!([1, 1]));
        assert_eq!(scene["files"], json!({}));
        let recovered = from_excalidraw_md(&out).unwrap();
        assert_eq!(recovered.nodes(), c.nodes());
        let bare: Value = serde_json::from_str(&to_excalidraw(&recovered).unwrap()).unwrap();
        assert_eq!(bare["elements"][0]["type"], "text");
        assert_eq!(bare["elements"][0]["text"], path);
        let next = to_excalidraw_md(&recovered).unwrap();
        assert_eq!(json(&next), scene);
    }
}

#[test]
fn old_rune_path_text_is_migrated_and_its_video_height_restored() {
    let c = from_excalidraw_md(LEGACY).unwrap();
    let video = c
        .nodes()
        .iter()
        .find(|n| n.id == "c5fb7b0e5e0866f0")
        .unwrap();
    assert_eq!(video.height, 203);
    let out = to_excalidraw_md(&c).unwrap();
    let target = "RuneCanvas-QA-20261219/media/lake.mp4";
    assert!(!out.contains(&format!("{target} ^rb636610")));
    assert!(out.contains(&format!("rb636610: [[{target}]]")));
    let scene = json(&out);
    let entries = scene["elements"].as_array().unwrap();
    let item = entries.iter().find(|e| e["id"] == "rb636610").unwrap();
    assert_eq!(item["type"], "embeddable");
    assert_eq!(item["height"].as_f64(), Some(203.));
    assert_eq!(entries.iter().filter(|e| e["type"] == "image").count(), 2);
    assert_eq!(scene["files"], json(LEGACY)["files"]);
    assert!(out.contains("\x60\x60\x60compressed-json"));
}

#[test]
fn original_edits_links_position_and_alias_after_generated_files() {
    let md =
        to_excalidraw_md_with_options(&source("movie.mp4"), Some(false), |_| Ok(None)).unwrap();
    let current = json(&md);
    let mut modified = current.clone();
    modified["elements"][0]["link"] = json!("[[视频/新片.mp4#t=5|新标题]]");
    modified["elements"][0]["x"] = json!(244.75);
    let md = md.replace(&excalidraw_md_json(&md).unwrap(), &modified.to_string());
    let mut c = from_excalidraw_md(&md).unwrap();
    assert_eq!(file(&c), "视频/新片.mp4");
    assert_eq!(c.nodes()[0].x, 245);
    if let NodeKind::File { file, .. } = &mut c.nodes_mut()[0].kind {
        *file = "素材/另存.mp4".into();
    }
    let next = to_excalidraw_md(&c).unwrap();
    assert_eq!(
        json(&next)["elements"][0]["link"],
        "[[素材/另存.mp4#t=5|新标题]]"
    );
    assert_eq!(json(&next)["elements"][0]["x"], 244.75);
    let updated = next.replacen("[[素材/另存.mp4#t=5|新标题]]", "[[新录音.wav]]", 1);
    assert_eq!(file(&from_excalidraw_md(&updated).unwrap()), "新录音.wav");
}

#[test]
fn external_links_and_arbitrary_text_are_not_local_media() {
    for link in [
        "https://example.org/lake.mp4",
        "[[file:///C:/m.mp4]]",
        "[[../private.mp4]]",
        "[[missing.md]]",
        "[[//server/s.mp3]]",
    ] {
        let changed = NATIVE.replacen("[[lake.mp4]]", link, 1);
        let c = from_excalidraw_md(&changed).unwrap();
        assert!(matches!(c.nodes()[0].kind, NodeKind::Link { .. }));
        assert!(excalidraw_md_references(&c).is_empty());
    }
    let mut c = source("a.mp4");
    c.nodes_mut()[0].kind = NodeKind::Text {
        text: "a.mp4".into(),
    };
    let out = to_excalidraw_md(&c).unwrap();
    assert_eq!(json(&out)["elements"][0]["type"], "text");
}
