use super::*;
use serde_json::{Value, json};

fn stroke_json() -> String {
    json!({"id":"s","brush":"pen","color":"#1978bc","width":4,"opacity":1,
        "samples":[{"x":0,"y":0,"time":0,"pressure":0.5},{"x":80,"y":0,"time":0.1,"pressure":0.8}]})
    .to_string()
}

fn value(json: &str) -> Value {
    serde_json::from_str(json).unwrap()
}

#[test]
fn schema_and_errors_cross_the_same_boundary() {
    let original = r#"{"vendor":{"n":100000000000000003},"edges":[]}"#;
    let result = canvas_json(&format!("\u{feff}{original}"), true).unwrap();
    assert_eq!(value(&result), value(original));
    assert!(canvas_json(r#"{"nodes":null}"#, false).is_err());
    assert!(canvas_json(r#"{"runeInk":[{}]}"#, false).is_err());
    assert!(from_excalidraw(r#"{"elements":[]}"#).is_err());
}

#[test]
fn images_stay_mapped_through_attachment_extraction() {
    let input = r#"{"nodes":[{"type":"file","id":"a","file":"folder/image.png","x":2,"y":3,"width":4,"height":5}]}"#;
    let data = r#"{"folder/image.png":"data:image/png;base64,AQID"}"#;
    let scene = to_excalidraw(input, data).unwrap();
    let restored = from_excalidraw(&scene).unwrap();
    assert_eq!(value(&embedded_images(&restored).unwrap()), value(data));
    let external = strip_embedded_images(&restored, "{}").unwrap();
    assert_eq!(embedded_images(&external).unwrap(), "{}");
    let roundtrip = to_excalidraw(&external, data).unwrap();
    assert_eq!(value(&roundtrip)["files"], value(&scene)["files"]);
    assert!(to_excalidraw(input, &data.replace("png;", "jpeg;")).is_err());
    assert!(to_excalidraw(input, &data.replace("AQID", "++++!")).is_err());
}

#[test]
fn negative_arrow_keeps_its_direction() {
    let line = make_shape("L", "arrow", 4.3, 5.1, -30., -5., "#179cc1").unwrap();
    assert_eq!(value(&line)["x"], -26);
    assert_eq!(normalized_points(&line).unwrap(), [1., 1., 0., 0.]);
    assert!(make_shape("L", "line", f64::NAN, 1., 1., 1., "#112233").is_err());
}

#[test]
fn brush_eraser_and_svg_proxy_share_the_same_geometry() {
    let stroke = stroke_json();
    let strokes = format!("[{stroke}]");
    let input = format!(r#"{{"runeInk":{strokes}}}"#);
    assert!(outline(&stroke).unwrap().len() >= 6);
    assert!(bounds(&stroke).unwrap()[2] >= 80.);
    assert!(hit(&stroke, 42., 0., 0.).unwrap());
    assert!(!hit(&stroke, 42., 30., 1.).unwrap());
    let cut = erase(&strokes, 40., -10., 40., 10., 2., false).unwrap();
    assert_eq!(value(&cut).as_array().unwrap().len(), 2);
    assert_eq!(
        erase(&strokes, 40., -10., 40., 10., 2., true).unwrap(),
        "[]"
    );
    let exported = value(&make_svg(&input, "notes/drawing.svg").unwrap());
    assert!(exported["svg"].as_str().unwrap().contains("<path "));
    let saved = exported["canvas"].to_string();
    assert_eq!(value(&saved)["nodes"][0]["file"], "notes/drawing.svg");
    assert_eq!(value(&remove_svg_proxy(&saved).unwrap()), value(&input));
    let scene = value(&to_excalidraw(&saved, "{}").unwrap());
    assert_eq!(scene["elements"].as_array().unwrap().len(), 1);
    assert_eq!(scene["elements"][0]["type"], "freedraw");
    assert!(make_svg(&input, "notes/file.md").is_err());
}

#[test]
fn preview_exposes_line_relative_utf8_and_exact_task_edits() {
    let source = "# 标题\r\n- [ ] 中文 **Rust**\r\n```\n- [ ] sample\n```";
    let lines = value(&parse_markdown(source, Some(0)).unwrap());
    assert_eq!(lines[0]["kind"], "source");
    assert_eq!(lines[1]["checked"], false);
    assert_eq!(lines[1]["spans"][1]["rawStart"], 6);
    assert_eq!(lines[1]["spans"][2]["rawStart"], 15);
    assert_eq!(lines[1]["spans"][2]["style"]["bold"], true);
    assert_eq!(toggle_task(source, 1), source.replacen("[ ]", "[x]", 1));
    assert_eq!(toggle_task(source, 3), source);
}

#[test]
fn markdown_drawing_keeps_vault_references_and_frontmatter() {
    let file_id = "abcdef1234567890abcdef1234567890abcdef12";
    let scene = format!(
        r#"{{"type":"excalidraw","version":2,"vendor":12345678901234567890,
        "elements":[{{"type":"image","id":"aBCd3456","x":1,"y":2,"width":30,"height":40,
        "fileId":"{file_id}","status":"saved"}}],"files":{{}}}}"#
    );
    let source = format!(
        "---\nexcalidraw-plugin: parsed\nproject: Rune\n---\n\n前言\n\n# Excalidraw Data\n\n## Text Elements\n\n## Embedded Files\n{file_id}: [[附件/图示.png]]\n\n%%\n## Drawing\n```json\n{scene}\n```\n%%"
    );
    assert!(is_excalidraw_md(&source));
    assert!(!is_excalidraw_md("# 普通笔记\n不包含 Drawing"));
    assert_eq!(excalidraw_md_json(&source).unwrap().trim(), scene);
    let input = from_excalidraw_md(&source).unwrap();
    assert_eq!(value(&input)["nodes"][0]["file"], "附件/图示.png");
    assert_eq!(
        value(&excalidraw_md_references(&input).unwrap())[file_id],
        "附件/图示.png"
    );
    let plain = to_excalidraw_md(&input, "{}", None).unwrap();
    assert!(plain.contains("```json"));
    assert!(plain.contains("project: Rune"));
    assert!(plain.contains("前言"));
    assert!(plain.contains("[[附件/图示.png]]"));
    assert!(
        excalidraw_md_json(&plain)
            .unwrap()
            .contains("12345678901234567890")
    );
    let compressed = to_excalidraw_md(&input, "{}", Some(true)).unwrap();
    assert!(compressed.contains("```compressed-json"));
    let reopened = from_excalidraw_md(&compressed).unwrap();
    assert_eq!(value(&reopened)["nodes"][0]["file"], "附件/图示.png");
    assert!(from_excalidraw_md("# 普通笔记").is_err());
    assert!(from_excalidraw_md(&source.replace(&scene, "invalid")).is_err());
}

#[test]
fn markdown_drawing_supports_both_external_and_embedded_images() {
    let doc = r#"{"nodes":[{"type":"file","id":"Img12345","file":"素材/图.png","x":0,"y":0,"width":90,"height":45}]}"#;
    let data = r#"{"素材/图.png":"data:image/png;base64,AQID"}"#;
    let source = to_excalidraw_md(doc, "{}", None).unwrap();
    assert!(source.contains("```compressed-json"));
    assert!(source.contains("[[素材/图.png]]"));
    let scene = value(&excalidraw_md_json(&source).unwrap());
    assert_eq!(scene["elements"][0]["type"], "image");
    let source = to_excalidraw_md(doc, data, Some(false)).unwrap();
    assert!(source.contains("```json"));
    let canvas = from_excalidraw_md(&source).unwrap();
    assert_eq!(value(&embedded_images(&canvas).unwrap()), value(data));
    assert!(to_excalidraw_md(doc, &data.replace("image/png", "image/gif"), None).is_err());
}

#[test]
fn markdown_carries_non_image_browser_attachments_without_a_vault() {
    let doc = r#"{"nodes":[{"type":"file","id":"note1234","file":"笔记.md","x":0,"y":0,"width":90,"height":45}],
        "runeBrowser":{"version":1,"files":{"笔记.md":"data:text/markdown;base64,IyBIZWxsbw=="}}}"#;
    let source = to_excalidraw_md(doc, "{}", Some(true)).unwrap();
    let back = value(&from_excalidraw_md(&source).unwrap());
    assert_eq!(back["runeBrowser"], value(doc)["runeBrowser"]);
    assert!(
        back["runeExcalidraw"]["header"]
            .get("runeBrowser")
            .is_none()
    );
}
