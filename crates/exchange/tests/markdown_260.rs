use canvas_schema::{Canvas, Node, NodeKind};
use exchange::{Embed, embed, excalidraw_md_json, from_excalidraw_md, to_excalidraw_md};
use serde_json::Value;

// 本机原版 2.6.0 与 Rune 联调时生成的独立 QA 样本。测试不访问真实笔记库。
const OLD: &str = include_str!("rune-legacy-gap.excalidraw.md");
const NATIVE: &str = include_str!("obsidian-pdf-2.6.0.excalidraw.md");
const TITLE: &str = "# 山谷里的光线\n\n选一页观测图，比较光照变化。";
const SYSTEM: &str = "# Excalidraw Data\n## Text Elements\n";

fn drawing(note: &str) -> Value {
    serde_json::from_str(&excalidraw_md_json(note).unwrap()).unwrap()
}

// 重现原版两级匹配与切片，不能只用 Rune 自己的宽松解析器断言。
fn plugin_first(note: &str) -> &str {
    let content = &note[note.find("# Excalidraw Data\n").unwrap()..];
    let length = if content.starts_with(SYSTEM) {
        SYSTEM.len()
    } else {
        "## Text Elements\n".len()
    };
    content[length..].split_once(" ^").unwrap().0
}

#[test]
fn new_and_previously_exported_documents_have_a_contiguous_index() {
    assert_eq!(
        plugin_first(OLD),
        format!("\n\n## Text Elements\n\n{TITLE}")
    );
    let mut fresh = Canvas::default();
    fresh.nodes_mut().push(Node::new(
        "intro001",
        0,
        0,
        300,
        100,
        NodeKind::Text {
            text: TITLE.to_owned(),
        },
    ));
    for mut doc in [fresh, from_excalidraw_md(OLD).unwrap()] {
        for _ in 0..3 {
            let output = to_excalidraw_md(&doc).unwrap();
            assert_eq!(plugin_first(&output), TITLE);
            assert_eq!(output.matches("## Text Elements\n").count(), 1);
            assert_eq!(drawing(&output)["elements"][0]["rawText"], TITLE);
            doc = from_excalidraw_md(&output).unwrap();
            assert!(matches!(&doc.nodes()[0].kind,NodeKind::Text{text} if text==TITLE));
        }
    }
}

#[test]
fn already_contaminated_plugin_resave_is_repaired_once() {
    let original_head = OLD.split_once("## Drawing\n").unwrap().0;
    let header = original_head.replacen(
        "# Excalidraw Data\n\n## Text Elements\n\n",
        "# Excalidraw Data\n## Text Elements\n\n\n## Text Elements\n\n",
        1,
    );
    let mut scene = drawing(OLD);
    for field in ["rawText", "text", "originalText"] {
        scene["elements"][0][field] = Value::String(plugin_first(OLD).to_owned());
    }
    let contaminated = format!("{header}## Drawing\n```json\n{scene}\n```\n%%\n");
    let out = to_excalidraw_md(&from_excalidraw_md(&contaminated).unwrap()).unwrap();
    assert_eq!(plugin_first(&out), TITLE);
    assert_eq!(out.matches("## Text Elements\n").count(), 1);
    for field in ["rawText", "text", "originalText"] {
        assert_eq!(drawing(&out)["elements"][0][field], TITLE);
    }
}

#[test]
fn native_page_and_rune_crop_keep_page_geometry_and_file_ids() {
    let doc = from_excalidraw_md(NATIVE).unwrap();
    let pdf = doc.nodes().iter().find(|n| n.id == "Qx9JiZmK").unwrap();
    assert_eq!(
        embed(pdf),
        Some(Embed::Pdf {
            file: "pages.pdf".into(),
            page: 2,
            rect: None
        })
    );
    assert_eq!((pdf.x, pdf.y, pdf.width, pdf.height), (580, 62, 2400, 1600));
    let saved = to_excalidraw_md(&doc).unwrap();
    assert_eq!(drawing(&saved), drawing(NATIVE));
    assert_eq!(
        saved.split_once("## Drawing").unwrap().0,
        NATIVE.split_once("## Drawing").unwrap().0
    );
    let doc = from_excalidraw_md(OLD).unwrap();
    let crop = doc.nodes().iter().find(|n| n.id == "pdfcrop3").unwrap();
    assert_eq!(
        embed(crop),
        Some(Embed::Pdf {
            file: "media/pages.pdf".into(),
            page: 3,
            rect: Some([28., 281., 571., 384.])
        })
    );
    let saved = to_excalidraw_md(&doc).unwrap();
    assert!(saved.contains("[[media/pages.pdf#page=3&rect=28,281,571,384]]"));
    for i in [3usize, 4] {
        assert_eq!(
            drawing(&saved)["elements"][i]["fileId"],
            drawing(OLD)["elements"][i]["fileId"]
        );
    }
}
