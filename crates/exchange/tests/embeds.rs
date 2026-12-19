use canvas_schema::{Canvas, Node, NodeKind};
use exchange::{
    Embed, embed, excalidraw_md_json, excalidraw_md_references, from_excalidraw,
    from_excalidraw_md, make_embed, remap_images, set_embed, to_excalidraw, to_excalidraw_md,
    to_excalidraw_md_with_options,
};
use serde_json::{Value, json};
use std::collections::HashMap;

#[test]
fn actual_plugin_260_equation_roundtrip_and_reedit() {
    let original = include_str!("obsidian-formula-2.6.0.excalidraw.md");
    let mut c = from_excalidraw_md(original).unwrap();
    assert_eq!(c.nodes()[1].id, "LgGUVnRf");
    assert_eq!(embed(&c.nodes()[1]), Some(formula("x^2 + y^2 = r^2")));
    let saved = to_excalidraw_md(&c).unwrap();
    assert_eq!(scene(&saved), scene(original));
    assert_eq!(
        saved.split("## Drawing").next(),
        original.split("## Drawing").next()
    );
    c.nodes_mut()[1].x = 79;
    set_embed(&mut c.nodes_mut()[1], formula("E=mc^2")).unwrap();
    let out = to_excalidraw_md(&c).unwrap();
    assert!(out.contains("e54ab21a222a1348d4a8f2e76a9dc53a3c506add: $$E=mc^2$$"));
    let raw = scene(&out);
    let image = &raw["elements"][1];
    assert_eq!(image["type"], "image");
    assert_eq!(image["x"], 79);
    assert_eq!(image["fileId"], scene(original)["elements"][1]["fileId"]);
    let restored = from_excalidraw_md(&out).unwrap();
    assert_eq!(embed(&restored.nodes()[1]), Some(formula("E=mc^2")));
}

fn formula(s: &str) -> Embed {
    Embed::Latex { source: s.into() }
}
fn graph(s: &str) -> Embed {
    Embed::Mermaid { source: s.into() }
}
fn page(file: &str, page: u32, rect: Option<[f64; 4]>) -> Embed {
    Embed::Pdf {
        file: file.into(),
        page,
        rect,
    }
}
fn new(id: &str, value: Embed) -> Node {
    make_embed(id, 10, 20, 230, 120, value).unwrap()
}
fn scene(note: &str) -> Value {
    serde_json::from_str(&excalidraw_md_json(note).unwrap()).unwrap()
}
fn file(s: &str) -> String {
    let doc = json!({
       "type":"excalidraw","version":2,"source":"obsidian-qa",
       "elements":[
           {"type":"image","id":"formula1","fileId":"eq1","x":20.1,"y":30.4,"width":312,"height":100,"version":3,"versionNonce":172,"unknown":{"a":1},"scale":[1,1]},
           {"type":"image","id":"diagram1","fileId":"flow","x":200,"y":100,"width":320,"height":280,"version":2,"customData":{"mermaidText":"graph TD\nA-->B","vendor":{"style":true}}},
           {"type":"image","id":"pdf00001","fileId":"p1","x":400,"y":200,"width":310,"height":430,"version":7,"scale":[1,1],"link":"[[文稿.pdf#page=2&rect=12,40,198,360]]"},
           {"type":"image","id":"pdf00002","fileId":"p2","x":800,"y":200,"width":310,"height":430,"version":8,"scale":[1,1]}
       ],
       "appState":{"viewBackgroundColor":"#fffffa"},"files":{}
    });
    format!(
        "---\nexcalidraw-plugin: parsed\nproject: 记录\n---\n标题\n# Excalidraw Data\n## Text Elements\n\n## Embedded Files\neq1: {0}{s}{0}\n\np1: [[文稿.pdf#page=2&rect=12,40,198,360|原文]] {{\"blue\":\"red\"}}\n\np2: [[文稿.pdf#page=3]]\n\n%%\n## Drawing\n```json\n{doc}\n```\n%%\n后记\n",
        "$$"
    )
}

#[test]
fn authoritative_equation_mermaid_and_pdf_fields_and_roundtrip() {
    let raw = file("\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}");
    let c = from_excalidraw_md(&raw).unwrap();
    assert_eq!(c.nodes().len(), 4);
    assert_eq!(
        embed(&c.nodes()[0]),
        Some(formula(
            "\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}"
        ))
    );
    assert_eq!(embed(&c.nodes()[1]), Some(graph("graph TD\nA-->B")));
    assert_eq!(
        embed(&c.nodes()[2]),
        Some(page("文稿.pdf", 2, Some([12., 40., 198., 360.])))
    );
    assert_eq!(embed(&c.nodes()[3]), Some(page("文稿.pdf", 3, None)));
    let next = to_excalidraw_md(&c).unwrap();
    assert_eq!(scene(&next), scene(&raw));
    assert_eq!(
        next.split("## Drawing").next(),
        raw.split("## Drawing").next()
    );
    assert_eq!(excalidraw_md_references(&c).len(), 2);
}

#[test]
fn edit_three_types_and_preserve_ids_alias_color_map_and_extensions() {
    let mut c = from_excalidraw_md(&file("x+y")).unwrap();
    set_embed(&mut c.nodes_mut()[0], formula("\\frac{x}{2}\n+\\sqrt{y}")).unwrap();
    set_embed(&mut c.nodes_mut()[1], graph("sequenceDiagram\nA->>B: 标题")).unwrap();
    set_embed(
        &mut c.nodes_mut()[2],
        page("新目录/文稿.pdf", 12, Some([32., 50., 201., 275.])),
    )
    .unwrap();
    c.nodes_mut()[1].x = 77;
    let encoded =
        to_excalidraw_md_with_options(&c, Some(true), |_| panic!("特殊资源不应传入普通图片解码器"))
            .unwrap();
    assert!(encoded.contains("eq1: $$\\frac{x}{2}\n+\\sqrt{y}$$"));
    assert!(
        encoded
            .contains("p1: [[新目录/文稿.pdf#page=12&rect=32,50,201,275|原文]] {\"blue\":\"red\"}")
    );
    assert!(encoded.contains("p2: [[文稿.pdf#page=3]]"));
    let json = scene(&encoded);
    assert_eq!(json["elements"][0]["unknown"]["a"], 1);
    assert_eq!(json["elements"][0]["fileId"], "eq1");
    assert!(json["elements"][0]["version"].as_u64().unwrap() > 3);
    assert_eq!(json["elements"][1]["x"], 77);
    assert_eq!(
        json["elements"][1]["customData"]["mermaidText"],
        "sequenceDiagram\nA->>B: 标题"
    );
    assert_eq!(json["elements"][1]["customData"]["vendor"]["style"], true);
    assert_eq!(
        json["elements"][2]["link"],
        "[[新目录/文稿.pdf#page=12&rect=32,50,201,275]]"
    );
    let changed = from_excalidraw_md(&encoded).unwrap();
    for i in 0..4 {
        assert_eq!(embed(&changed.nodes()[i]), embed(&c.nodes()[i]));
    }
}

#[test]
fn new_nodes_have_distinct_file_ids_and_survive_all_envelopes() {
    let mut c = Canvas::default();
    let values = [
        formula("x^2"),
        graph("flowchart TD\n A-->B"),
        page("source.pdf", 1, None),
        page("source.pdf", 2, Some([0., 10., 120., 150.])),
    ];
    for (i, value) in values.iter().enumerate() {
        c.nodes_mut().push(new(&format!("node-{i}"), value.clone()));
    }
    let note = to_excalidraw_md(&c).unwrap();
    let inner = scene(&note);
    let items = inner["elements"].as_array().unwrap();
    assert!(
        items
            .iter()
            .all(|e| e["type"] == "image" && e["fileId"].as_str().is_some_and(|s| s.len() == 40))
    );
    let ids: std::collections::HashSet<_> = items.iter().map(|e| &e["fileId"]).collect();
    assert_eq!(ids.len(), 4);
    assert!(note.contains("[[source.pdf#page=1]]"));
    assert!(note.contains("[[source.pdf#page=2&rect=0,10,120,150]]"));
    let c = from_excalidraw_md(&note).unwrap();
    let c = Canvas::from_json(&c.to_json().unwrap()).unwrap();
    let ex = to_excalidraw(&c).unwrap();
    let native: Value = serde_json::from_str(&ex).unwrap();
    assert!(
        native["elements"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["type"] == "text")
    );
    let back = from_excalidraw(&ex).unwrap();
    let next = to_excalidraw_md(&back).unwrap();
    for (i, value) in values.iter().enumerate() {
        assert_eq!(embed(&back.nodes()[i]), Some(value.clone()));
        assert_eq!(scene(&next)["elements"][i]["fileId"], items[i]["fileId"]);
    }
}

#[test]
fn mermaid_only_creates_empty_file_index_for_260() {
    let mut c = Canvas::default();
    c.nodes_mut()
        .push(new("node", graph("graph TD\n  A --> B")));
    let out = to_excalidraw_md(&c).unwrap();
    assert!(out.contains("## Embedded Files\n"));
    assert!(!out.contains("graph TD"));
    let graph = scene(&out);
    assert_eq!(
        graph["elements"][0]["customData"]["mermaidText"],
        "graph TD\n  A --> B"
    );
}

#[test]
fn replacing_a_formula_with_a_pdf_and_deleting_a_page_updates_file_index() {
    let mut c = from_excalidraw_md(&file("x^2")).unwrap();
    set_embed(&mut c.nodes_mut()[0], page("新文件.pdf", 2, None)).unwrap();
    c.nodes_mut().pop();
    let md = to_excalidraw_md(&c).unwrap();
    assert!(!md.contains("p2:"));
    assert!(md.contains("eq1: [[新文件.pdf#page=2]]"));
    assert!(!md.contains("$$x^2$$"));
    let reloaded = from_excalidraw_md(&md).unwrap();
    assert_eq!(
        embed(&reloaded.nodes()[0]),
        Some(page("新文件.pdf", 2, None))
    );
}

#[test]
fn external_native_mermaid_source_and_semantic_metadata_survive() {
    let drawing = json!({
        "type":"excalidraw","version":2,"elements":[{
            "type":"image","id":"mermaid1","fileId":"svgFile", "x":1.125,"y":22,"width":50,"height":80,
            "customData":{"mermaidText":"graph TD\n  A-->B","tags":["原图"]}
        }],
        "files":{"svgFile":{"mimeType":"image/svg+xml","id":"svgFile","dataURL":"data:image/svg+xml;base64,PHN2Zy8+"}}
    });
    let mut c = from_excalidraw(&drawing.to_string()).unwrap();
    exchange::strip_embedded_images(&mut c);
    assert_eq!(
        serde_json::from_str::<Value>(&to_excalidraw(&c).unwrap()).unwrap(),
        drawing
    );
    set_embed(&mut c.nodes_mut()[0], graph("graph TD\n  A-->C")).unwrap();
    let next = scene(&to_excalidraw_md(&c).unwrap());
    assert_eq!(next["elements"][0]["customData"]["tags"], json!(["原图"]));
    assert_eq!(
        next["elements"][0]["customData"]["mermaidText"],
        "graph TD\n  A-->C"
    );
}

#[test]
fn typed_schema_accepts_fractional_pdf_coordinates_and_rejects_invalid_numbers() {
    let rect = Some([0.125, 0.25, 240.5, 302.0625]);
    let expected = page("文稿.pdf", 7, rect);
    assert_eq!(
        serde_json::from_str::<Embed>(&serde_json::to_string(&expected).unwrap()).unwrap(),
        expected
    );
    assert_eq!(
        Embed::from_pdf("文稿.pdf", Some("#page=7&rect=0.125,0.25,240.5,302.0625")),
        Some(expected)
    );
    assert_eq!(Embed::from_pdf("文稿.pdf", Some("#page=0")), None);
    assert_eq!(
        Embed::from_pdf("文稿.pdf", Some("#page=2&rect=0,0,nan,200")),
        None
    );
}

#[test]
fn pdf_validation_and_asset_relocation() {
    let mut c = Canvas::default();
    let mut n = new("node", page("docs/source.pdf", 3, None));
    let prior = n.clone();
    for invalid in [
        page("invalid.txt", 1, None),
        page("file.pdf", 0, None),
        page("bad.pdf", 3, Some([1., 5., 0., 9.])),
        page("file.pdf", 3, Some([f64::NAN, 1., 4., 9.])),
        formula("$$invalid$$"),
        graph(" "),
    ] {
        assert!(set_embed(&mut n, invalid).is_err());
        assert_eq!(n, prior);
    }
    let NodeKind::File { file, subpath } = &mut n.kind else {
        panic!()
    };
    *file = "assets/moved.pdf".into();
    *subpath = Some("#page=3&selection=4,5,6".into());
    c.nodes_mut().push(n);
    remap_images(
        &mut c,
        &HashMap::from([("docs/source.pdf".into(), "assets/moved.pdf".into())]),
    );
    assert_eq!(c.nodes()[0].extra["runeEmbed"]["file"], "assets/moved.pdf");
    set_embed(
        &mut c.nodes_mut()[0],
        page("assets/moved.pdf", 18, Some([2., 5., 88., 96.])),
    )
    .unwrap();
    assert!(
        to_excalidraw_md(&c)
            .unwrap()
            .contains("[[assets/moved.pdf#page=18&selection=4,5,6&rect=2,5,88,96]]")
    );
}
