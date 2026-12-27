use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use canvas_schema::Node;
use std::time::{Duration, Instant};
use tempfile::TempDir;

mod embedded;

const PDF: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../examples/media/pages.pdf"
));

const EXAMPLE: &str = r#"{
    "nodes": [
        {"id":"a","type":"file","file":"笔记.MD","x":0,"y":0,"width":100,"height":90},
        {"id":"b","type":"file","file":"./笔记.MD","x":120,"y":0,"width":100,"height":90},
        {"id":"c","type":"group","background":"bg.png","x":0,"y":0,"width":220,"height":90},
        {"id":"d","type":"file","file":"../unknown.md","x":0,"y":110,"width":80,"height":20}
    ],
    "plugin":true
}"#;

fn example() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("示例.canvas");
    fs::write(&path, EXAMPLE).unwrap();
    fs::write(dir.path().join("笔记.MD"), "\u{feff}# 标题\r\n").unwrap();
    fs::write(dir.path().join("bg.png"), [0; 2]).unwrap();
    (dir, path)
}

fn next(storage: &mut Storage) -> Event {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(event) = storage.try_recv() {
            return event;
        }
        assert!(
            storage.busy() && Instant::now() < deadline,
            "未收到文件事件"
        );
        thread::sleep(Duration::from_millis(2));
    }
}

#[test]
fn draw_file_is_shared_read_only_and_keeps_its_double_extension() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("native.canvas");
    let source = dir.path().join("note.draw.json");
    let json = r#"{"type":"draw","version":1,"width":112.5,"height":90.25,"elements":[
      {"id":"a","type":"line","points":[[1,2],[80,75]],"endArrowhead":"arrow","strokeWidth":2}
    ]}"#;
    fs::write(&source, json).unwrap();
    fs::write(&board,r#"{"nodes":[{"id":"a","type":"draw","x":0.4,"y":2,"width":112.5,"height":90.25,"file":"note.draw.json"}]}"#).unwrap();
    let (mut session, mut doc) = Session::load(&board).unwrap();
    let path = doc.attachments["note.draw.json"].clone();
    assert_eq!(doc.drawings[&path].size(), (113, 91));
    assert_eq!(doc.markdown[&path], json);
    assert!(
        session
            .changed_notes(Files::from([(path, "changed".into())]))
            .is_err()
    );
    doc.canvas.nodes_mut()[0].y += 1;
    session
        .commit(Snapshot {
            canvas: doc.canvas.clone(),
            markdown: doc.markdown,
            strokes: vec![],
        })
        .unwrap();
    let saved: serde_json::Value = serde_json::from_slice(&fs::read(board).unwrap()).unwrap();
    assert_eq!(saved["nodes"][0]["type"], "draw");
    assert_eq!(fs::read_to_string(source).unwrap(), json);
    let output = tempfile::tempdir().unwrap();
    fs::create_dir(output.path().join("assets")).unwrap();
    let existing = output.path().join("assets/note.draw.json");
    fs::write(&existing, "keep").unwrap();
    let reloaded = session
        .save_as(
            &output.path().join("copy.canvas"),
            Snapshot {
                canvas: doc.canvas,
                markdown: Files::new(),
                strokes: vec![],
            },
        )
        .unwrap();
    let moved = &reloaded.attachments["assets/note-2.draw.json"];
    assert_eq!(fs::read_to_string(moved).unwrap(), json);
    assert!(reloaded.drawings.contains_key(moved));
    assert_eq!(fs::read_to_string(existing).unwrap(), "keep");
}

#[test]
fn shared_notes_save_only_on_request_and_keep_encoding() {
    let (_dir, path) = example();
    let mut storage = Storage::open(&path);
    let Event::Opened(result) = next(&mut storage) else {
        panic!()
    };
    let mut doc = result.unwrap();
    assert!(!storage.busy());
    assert_eq!(doc.attachments.len(), 3);
    assert_eq!(doc.warnings.len(), 1);
    assert_eq!(doc.markdown.len(), 1);
    let note = &doc.attachments["笔记.MD"];
    assert_eq!(doc.markdown[note], "# 标题\r\n");
    doc.markdown.insert(note.clone(), "# 编辑\r\n".into());
    assert_eq!(fs::read_to_string(note).unwrap(), "\u{feff}# 标题\r\n");
    storage
        .save_with_ink(doc.canvas.clone(), doc.markdown.clone(), vec![])
        .unwrap();
    assert!(
        storage
            .save_with_ink(doc.canvas.clone(), Files::new(), vec![])
            .is_err()
    );
    assert!(matches!(next(&mut storage), Event::Saved(Ok(()))));
    assert_eq!(fs::read_to_string(&path).unwrap(), EXAMPLE);
    assert_eq!(fs::read_to_string(note).unwrap(), "\u{feff}# 编辑\r\n");
    doc.canvas.nodes_mut()[1].x = -999;
    storage
        .save_with_ink(doc.canvas.clone(), doc.markdown, vec![])
        .unwrap();
    assert!(matches!(next(&mut storage), Event::Saved(Ok(()))));
    let saved = Canvas::from_json(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(saved, doc.canvas);
}

#[test]
fn conflicts_and_unloaded_targets_are_rejected_before_commit() {
    let (_dir, path) = example();
    let (mut session, mut doc) = Session::load(&path).unwrap();
    doc.canvas.nodes_mut()[0].x = 1;
    for file in [
        doc.attachments["bg.png"].clone(),
        session.path.clone().unwrap(),
        path.with_extension("md"),
    ] {
        let malicious = HashMap::from([(file, "overwrite".into())]);
        assert!(
            session
                .commit(Snapshot {
                    canvas: doc.canvas.clone(),
                    markdown: malicious,
                    strokes: vec![]
                })
                .is_err()
        );
    }
    let note = &doc.attachments["笔记.MD"];
    fs::write(note, "另一窗口写入").unwrap();
    doc.markdown.insert(note.clone(), "冲突".into());
    assert!(
        session
            .commit(Snapshot {
                canvas: doc.canvas,
                markdown: doc.markdown,
                strokes: vec![]
            })
            .is_err()
    );
    assert_eq!(fs::read_to_string(note).unwrap(), "另一窗口写入");
    assert_eq!(fs::read_to_string(path).unwrap(), EXAMPLE);
}

#[test]
fn foreign_and_empty_ink_extensions_survive_unrelated_edits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("extension.canvas");
    for raw in [r#"{"runeInk":{"format":"future"}}"#, r#"{"runeInk":[]}"#] {
        fs::write(&path, raw).unwrap();
        let (mut session, mut doc) = Session::load(&path).unwrap();
        let original = doc.canvas.extra.clone();
        doc.canvas.nodes_mut().push(Node::new(
            "text",
            0,
            0,
            200,
            100,
            NodeKind::Text {
                text: "保持扩展数据".into(),
            },
        ));
        session
            .commit(Snapshot {
                canvas: doc.canvas,
                markdown: Files::new(),
                strokes: vec![],
            })
            .unwrap();
        let result = Canvas::from_json(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(result.extra, original);
    }
}

#[test]
fn rejects_unsafe_paths_and_reports_failed_open_once() {
    let (dir, path) = example();
    let root = dir.path().canonicalize().unwrap();
    for reference in [
        "../笔记.MD",
        r"..\笔记.MD",
        "/root",
        r"\\server\share",
        r"C:\note.md",
        "file:foo.md",
        "bg.png:notes.md",
        "https://x/y",
    ] {
        assert!(attachment(&root, reference).is_err(), "{reference}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("笔记.MD", root.join("alias.md")).unwrap();
        assert!(attachment(&root, "alias.md").is_err());
    }
    fs::write(&path, "{").unwrap();
    let mut storage = Storage::open(path);
    assert!(matches!(next(&mut storage), Event::Opened(Err(_))));
    assert!(!storage.busy());
    assert!(storage.try_recv().is_none());
    assert!(
        storage
            .save_with_ink(Canvas::default(), Files::new(), vec![])
            .is_err()
    );
}

#[test]
fn obsidian_shortens_references_on_native_resave() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let image = root.join("media/summit.png");
    fs::create_dir(root.join("media")).unwrap();
    fs::write(&image, b"one").unwrap();
    for name in ["lake.mp4", "ambient.weba", "参考.PDF"] {
        let media = root.join("media").join(name);
        fs::write(&media, if is_pdf(&media) { PDF } else { b"demo" }).unwrap();
        assert_eq!(
            super::assets::drawing_attachment(&root, name).unwrap(),
            media
        );
    }
    assert_eq!(
        super::assets::drawing_attachment(&root, "summit.png").unwrap(),
        image
    );
    fs::create_dir(root.join("assets")).unwrap();
    fs::write(root.join("assets/summit.png"), b"two").unwrap();
    assert!(super::assets::drawing_attachment(&root, "summit.png").is_err());
    assert_eq!(
        super::assets::drawing_attachment(&root, "media/summit.png").unwrap(),
        image
    );
}

fn add_file(canvas: &mut Canvas, file: String) {
    let id = format!("f{}", canvas.nodes().len());
    canvas.nodes_mut().push(Node::new(
        id,
        0,
        0,
        220,
        144,
        NodeKind::File {
            file,
            subpath: None,
        },
    ));
}

fn add_pdf(canvas: &mut Canvas, file: &str, page: u32, rect: Option<[f64; 4]>) {
    canvas.nodes_mut().push(
        exchange::make_embed(
            format!("pdf-page-{page}"),
            0,
            0,
            460,
            340,
            exchange::Embed::Pdf {
                file: file.to_owned(),
                page,
                rect,
            },
        )
        .unwrap(),
    );
}

#[test]
fn pdf_pages_survive_renames_and_share_one_resource_in_every_format() {
    let source = tempfile::tempdir().unwrap();
    let pdf = source.path().join("插页.PDF");
    fs::write(&pdf, PDF).unwrap();
    let (mut session, mut doc) = Session::empty().unwrap();
    let files = session.attach(vec![pdf.clone(), pdf.clone()]).unwrap();
    assert_eq!(files[0].path, files[1].path);
    assert_eq!(fs::read(&files[0].path).unwrap(), PDF);
    let crop = Some([11., 25., 120., 180.]);
    add_pdf(&mut doc.canvas, &files[0].file, 1, None);
    add_pdf(&mut doc.canvas, &files[0].file, 2, crop);
    for ext in ["canvas", "excalidraw", "excalidraw.md"] {
        let dir = source.path().join(ext);
        fs::create_dir_all(dir.join("assets")).unwrap();
        let NodeKind::File { file: previous, .. } = &doc.canvas.nodes()[0].kind else {
            panic!()
        };
        let previous = previous.clone();
        let existing = dir.join(&previous);
        fs::write(&existing, b"keep").unwrap();
        let target = dir.join(format!("页面.{ext}"));
        doc = session
            .save_as(
                &target,
                Snapshot {
                    canvas: doc.canvas,
                    markdown: Files::new(),
                    strokes: vec![],
                },
            )
            .unwrap();
        assert!(doc.warnings.is_empty(), "{:?}", doc.warnings);
        assert_eq!(fs::read(existing).unwrap(), b"keep");
        assert_eq!(doc.attachments.len(), 1);
        assert_eq!(doc.canvas.nodes().len(), 2);
        let (name, path) = doc.attachments.iter().next().unwrap();
        assert_ne!(name, &previous);
        assert_eq!(fs::read(path).unwrap(), PDF);
        for (node, (page, rect)) in doc.canvas.nodes().iter().zip([(1, None), (2, crop)]) {
            assert_eq!(node.extra[exchange::EMBED_KEY]["file"], name.as_str());
            assert_eq!(
                exchange::embed(node),
                Some(exchange::Embed::Pdf {
                    file: name.clone(),
                    page,
                    rect
                })
            );
        }
        if ext == "excalidraw.md" {
            let text = fs::read_to_string(target).unwrap();
            assert!(text.contains("#page=1]]"));
            assert!(text.contains("#page=2&rect=11,25,120,180]]"));
        }
    }
    assert_eq!(fs::read(pdf).unwrap(), PDF);
}

#[test]
fn rejects_disguised_pdf_before_copy_or_preview() {
    let input = tempfile::tempdir().unwrap();
    let bad = input.path().join("fake.pdf");
    fs::write(&bad, b"not a PDF").unwrap();
    let (mut session, doc) = Session::empty().unwrap();
    assert!(session.attach(vec![bad]).is_err());
    assert!(!doc.dir.join("assets").exists());
    let path = input.path().join("broken.canvas");
    let mut canvas = doc.canvas;
    add_pdf(&mut canvas, "fake.pdf", 1, None);
    fs::write(&path, canvas.to_json().unwrap()).unwrap();
    let (_, opened) = Session::load(&path).unwrap();
    assert!(opened.attachments.is_empty());
    assert!(
        opened
            .warnings
            .iter()
            .any(|message| message.contains("PDF"))
    );
    canvas.extra.insert(
        "runeBrowser".into(),
        serde_json::json!({
            "version":1,"files":{"fake.pdf":"data:application/pdf;base64,aW52YWxpZA=="}
        }),
    );
    fs::write(&path, canvas.to_json().unwrap()).unwrap();
    assert!(Session::load(&path).is_err());
}

fn plugin_document(json: &str, files: &str) -> String {
    format!(
        "---\nexcalidraw-plugin: parsed\nproject: 春季\n---\n保留说明\n# Excalidraw Data\n## Text Elements\n\n{files}\n%%\n## Drawing\n```json\n{json}\n```\n%%\n\n保留结尾\n"
    )
}

#[test]
fn vault_prefix_requires_an_exact_directory_suffix_and_local_file_wins() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("绘图").join("项目");
    fs::create_dir_all(root.join("media")).unwrap();
    fs::write(root.join("media/p.png"), b"local").unwrap();
    fs::write(tmp.path().join("outside.md"), "不应读取").unwrap();
    let root = root.canonicalize().unwrap();
    let resolve = |file| assets::drawing_attachment(&root, file);
    let expected = root.join("media").join("p.png");
    for name in [
        "项目/media/p.png",
        "绘图/项目/media/p.png",
        "./绘图/项目/media/p.png",
    ] {
        assert_eq!(resolve(name).unwrap(), expected);
    }
    for name in [
        "其他项目/media/p.png",
        "其他/项目/media/p.png",
        "绘图/项目/../../outside.md",
        "../outside.md",
        "file:///media/p.png",
        r"\\server\项目\media\p.png",
    ] {
        assert!(resolve(name).is_err(), "{name}");
    }
    let inner = root.join("项目").join("media");
    fs::create_dir_all(&inner).unwrap();
    fs::write(inner.join("p.png"), b"direct").unwrap();
    assert_eq!(resolve("项目/media/p.png").unwrap(), inner.join("p.png"));
}

#[test]
fn obsidian_links_resolve_without_expanding_the_document_boundary() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("绘图").join("项目");
    fs::create_dir_all(root.join("media")).unwrap();
    fs::write(root.join("记录.md"), "# 事记").unwrap();
    fs::write(tmp.path().join("绘图/private.md"), "私有").unwrap();
    image::RgbaImage::new(3, 2)
        .save(root.join("media/p.png"))
        .unwrap();
    let path = root.join("测试.EXCALIDRAW.MD");
    let entries = [
        ("image001", "绘图/项目/media/p.png"),
        ("image002", "项目/记录#事记|别名"),
        ("image003", "missing.png"),
        ("image004", "../private.md"),
    ];
    let mut index = String::from("## Embedded Files\n");
    let mut elements = Vec::new();
    for (id, link) in entries {
        let image_id = format!("asset{id}");
        index.push_str(&format!("{image_id}: [[{link}]]\n\n"));
        elements.push(serde_json::json!({
            "id":id, "type":"image", "fileId":image_id, "status":"saved",
            "x":2, "y":5, "width":40, "height":72, "scale":[1,1], "angle":0
        }));
    }
    let raw = serde_json::json!({"type":"excalidraw","version":2,"elements":elements,"files":{}});
    let source = plugin_document(&raw.to_string(), &index).replace('\n', "\r\n");
    fs::write(&path, format!("\u{feff}{source}")).unwrap();
    let (mut session, mut doc) = Session::load(&path).unwrap();
    assert_eq!(doc.attachments.len(), 2, "{:?}", doc.warnings);
    assert_eq!(
        doc.attachments["绘图/项目/media/p.png"],
        root.join("media/p.png").canonicalize().unwrap()
    );
    assert_eq!(doc.markdown.values().next().unwrap(), "# 事记");
    assert_eq!(doc.markdown.len(), 1);
    assert!(doc.warnings.iter().any(|s| s.contains("missing.png")));
    assert!(!doc.attachments.contains_key("../private.md"));
    let note = doc.attachments["项目/记录"].clone();
    doc.markdown.insert(note, "# 后记".into());
    doc.canvas.nodes_mut()[0].x += 17;
    session
        .commit(Snapshot {
            canvas: doc.canvas.clone(),
            markdown: doc.markdown,
            strokes: vec![],
        })
        .unwrap();
    assert_eq!(fs::read_to_string(root.join("记录.md")).unwrap(), "# 后记");
    let saved = fs::read_to_string(&path).unwrap();
    assert!(saved.starts_with("\u{feff}---\r\n"));
    for text in [
        "project: 春季",
        "保留说明",
        "保留结尾",
        "项目/记录#事记|别名",
        "missing.png",
        "```json",
    ] {
        assert!(saved.contains(text), "未保留 {text}");
    }
    let native = session
        .save_as(
            &root.join("副本.canvas"),
            Snapshot {
                canvas: doc.canvas,
                markdown: Files::new(),
                strokes: vec![],
            },
        )
        .unwrap();
    assert!(native.attachments.contains_key("记录.md"));
    assert!(native.attachments.contains_key("media/p.png"));
}

#[test]
fn embedded_images_become_local_assets_for_obsidian_and_keep_compression() {
    let input = tempfile::tempdir().unwrap();
    let photo = input.path().join("photo.png");
    image::RgbaImage::new(6, 4).save(&photo).unwrap();
    let (mut session, mut doc) = Session::empty().unwrap();
    let asset = session.attach(vec![photo.clone()]).unwrap().pop().unwrap();
    add_file(&mut doc.canvas, asset.file);
    let ex = session
        .save_as(
            &input.path().join("input.excalidraw"),
            Snapshot {
                canvas: doc.canvas,
                markdown: Files::new(),
                strokes: vec![],
            },
        )
        .unwrap();
    let output = tempfile::tempdir().unwrap();
    let target = output.path().join("输出.excalidraw.md");
    let mut board = session
        .save_as(
            &target,
            Snapshot {
                canvas: ex.canvas,
                markdown: Files::new(),
                strokes: vec![],
            },
        )
        .unwrap();
    assert!(board.warnings.is_empty(), "{:?}", board.warnings);
    assert!(board.markdown.is_empty());
    assert_eq!(
        fs::read(output.path().join("assets/photo.png")).unwrap(),
        fs::read(photo).unwrap()
    );
    board.canvas.nodes_mut()[0].x = -89;
    session
        .commit(Snapshot {
            canvas: board.canvas,
            markdown: Files::new(),
            strokes: vec![],
        })
        .unwrap();
    let saved = fs::read_to_string(&target).unwrap();
    assert!(saved.contains("## Embedded Files"));
    assert!(saved.contains("[[assets/photo.png]]"));
    assert!(saved.contains("```compressed-json"));
    let (_session, doc) = Session::load(&target).unwrap();
    assert_eq!(doc.canvas.nodes()[0].x, -89);
    assert!(
        session
            .changed_notes(Files::from([(
                target.canonicalize().unwrap(),
                "替换".to_owned()
            )]))
            .is_err()
    );
}

#[test]
fn base_files_are_shared_utf8_attachments_with_no_schema_rewrite() {
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("任务.BaSe");
    let yaml =
        "filters: 'file.hasTag(\"work\")'\r\nviews:\r\n  - type: table\r\n    name: 任务\r\n";
    let raw = format!("\u{feff}{yaml}");
    fs::write(&original, &raw).unwrap();
    let (mut session, mut doc) = Session::empty().unwrap();
    let items = session
        .attach(vec![original.clone(), original.clone()])
        .unwrap();
    assert_eq!(items[0].path, items[1].path);
    assert_eq!(items[0].markdown.as_deref(), Some(yaml));
    let changed = yaml.replace("任务", "待办");
    doc.markdown.insert(items[0].path.clone(), changed.clone());
    for item in items {
        add_file(&mut doc.canvas, item.file);
    }
    let saved = session
        .save_as(
            &dir.path().join("看板.canvas"),
            Snapshot {
                canvas: doc.canvas,
                markdown: doc.markdown,
                strokes: vec![],
            },
        )
        .unwrap();
    assert_eq!(saved.markdown.len(), 1);
    let file = saved.attachments["assets/任务.BaSe"].clone();
    assert_eq!(saved.markdown[&file], changed);
    assert_eq!(
        fs::read_to_string(&file).unwrap(),
        format!("\u{feff}{changed}")
    );
    assert_eq!(fs::read_to_string(original).unwrap(), raw);
    let snapshot = |text: &str| Snapshot {
        canvas: saved.canvas.clone(),
        markdown: Files::from([(file.clone(), text.to_owned())]),
        strokes: vec![],
    };
    session.commit(snapshot("views: []\r\n")).unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), "\u{feff}views: []\r\n");
    fs::write(&file, "外部更改").unwrap();
    assert!(session.commit(snapshot("冲突")).is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "外部更改");
}

#[test]
fn invalid_base_is_rejected_before_importing_it() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("bad.base");
    fs::write(&file, [0xff, 0xfe]).unwrap();
    let (mut session, mut doc) = Session::empty().unwrap();
    assert!(session.attach(vec![file]).is_err());
    assert!(!doc.dir.join("assets").exists());
    add_file(&mut doc.canvas, "bad.base".into());
    let board = dir.path().join("bad.canvas");
    doc.canvas.extra.insert(
        "runeBrowser".into(),
        serde_json::json!({"version":1,"files":{
            "bad.base":"data:application/yaml;base64,//4="
        }}),
    );
    fs::write(&board, doc.canvas.to_json().unwrap()).unwrap();
    assert!(Session::load(&board).is_err());
}

#[test]
fn browser_attachments_are_isolated_and_markdown_roundtrips_in_all_formats() {
    for ext in ["canvas", "excalidraw", "excalidraw.md"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("web.{ext}"));
        let local = dir.path().join("note.md");
        fs::write(&local, "本机同名文件").unwrap();
        let mut canvas = Canvas::default();
        add_file(&mut canvas, "./note.md".into());
        add_file(&mut canvas, "assets/任务.base".into());
        add_file(&mut canvas, "assets/clip.weba".into());
        add_pdf(&mut canvas, "assets/pages.pdf", 2, None);
        let data = format!("data:application/pdf;base64,{}", STANDARD.encode(PDF));
        let drawing = is_excalidraw_md(&path);
        let inner = if drawing {
            path.with_extension("")
        } else {
            path.clone()
        };
        let mut raw: serde_json::Value =
            serde_json::from_str(&export::encode(&inner, &canvas, &[], &Links::new()).unwrap())
                .unwrap();
        raw["runeBrowser"] = serde_json::json!({"version":1,"files":{
            "note.md": "data:text/markdown;base64,IyBIaQ==",
            "assets/任务.base":format!("data:text/yaml;base64,{}",STANDARD.encode("views: []")),
            "assets/clip.weba": "data:audio/webm;base64,AQID",
            "assets/pages.pdf":data
        }});
        let payload = if drawing {
            plugin_document(&raw.to_string(), "")
        } else {
            raw.to_string()
        };
        fs::write(&path, payload).unwrap();
        let (mut session, mut doc) = Session::load(&path).unwrap();
        assert!(doc.warnings.is_empty());
        let temp = &doc.attachments["./note.md"];
        assert!(!temp.starts_with(&doc.dir));
        assert_eq!(doc.markdown[temp], "# Hi");
        let base = &doc.attachments["assets/任务.base"];
        assert_eq!(doc.markdown[base], "views: []");
        let base_yaml = "views:\n  - type: list\n    name: 计划\n";
        doc.markdown.insert(base.clone(), base_yaml.to_owned());
        assert_eq!(
            fs::read(&doc.attachments["assets/clip.weba"]).unwrap(),
            [1, 2, 3]
        );
        assert_eq!(fs::read(&doc.attachments["assets/pages.pdf"]).unwrap(), PDF);
        assert!(!dir.path().join("assets").exists());
        doc.markdown.insert(temp.clone(), "新笔记".into());
        session
            .commit(Snapshot {
                canvas: doc.canvas,
                markdown: doc.markdown,
                strokes: vec![],
            })
            .unwrap();
        let mut source = fs::read_to_string(&path).unwrap();
        if drawing {
            source = exchange::excalidraw_md_json(&source).unwrap();
        }
        let saved: serde_json::Value = serde_json::from_str(&source).unwrap();
        assert_eq!(saved["runeBrowser"]["files"]["assets/pages.pdf"], data);
        assert_eq!(
            saved["runeBrowser"]["files"]["assets/任务.base"],
            format!("data:text/yaml;base64,{}", STANDARD.encode(base_yaml))
        );
        assert_eq!(
            saved["runeBrowser"]["files"]["note.md"],
            format!("data:text/markdown;base64,{}", STANDARD.encode("新笔记"))
        );
        assert_eq!(fs::read_to_string(&local).unwrap(), "本机同名文件");
        let (_, reread) = Session::load(&path).unwrap();
        assert_eq!(reread.markdown[&reread.attachments["./note.md"]], "新笔记");
        assert_eq!(
            reread.markdown[&reread.attachments["assets/任务.base"]],
            base_yaml
        );
        let output = dir.path().join("native.canvas");
        let converted = session
            .save_as(
                &output,
                Snapshot {
                    canvas: reread.canvas,
                    markdown: Files::new(),
                    strokes: vec![],
                },
            )
            .unwrap();
        assert_eq!(
            converted.markdown[&converted.attachments["assets/note.md"]],
            "新笔记"
        );
        assert_eq!(
            converted.markdown[&converted.attachments["assets/任务.base"]],
            base_yaml
        );
        assert_eq!(
            fs::read(&converted.attachments["assets/pages.pdf"]).unwrap(),
            PDF
        );
        assert!(!fs::read_to_string(output).unwrap().contains("runeBrowser"));
        assert_eq!(fs::read_to_string(local).unwrap(), "本机同名文件");
    }
}

#[test]
fn invalid_embedded_markdown_never_falls_back_to_a_real_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("bad.canvas");
    fs::write(dir.path().join("n.md"), "private").unwrap();
    for data in ["data:text/markdown;base64,!", "data:image/png;base64,AA=="] {
        let mut canvas = Canvas::default();
        add_file(&mut canvas, "n.md".into());
        canvas.extra.insert(
            "runeBrowser".into(),
            serde_json::json!({"version":1, "files":{"n.md":data}}),
        );
        fs::write(&path, canvas.to_json().unwrap()).unwrap();
        assert!(Session::load(&path).is_err());
    }
}

#[test]
fn new_document_reuses_imports_and_carries_recordings_without_overwrite() {
    let dir = tempfile::tempdir().unwrap();
    let note = dir.path().join("会议.md");
    fs::write(&note, "原始").unwrap();
    let mut storage = Storage::empty();
    let Event::Opened(Ok(mut doc)) = next(&mut storage) else {
        panic!()
    };
    assert!(doc.path.is_none());
    let recording = doc.dir.join("speech.wav");
    fs::write(&recording, b"RIFF").unwrap();
    storage
        .attach(vec![note.clone(), note.clone(), recording.clone()])
        .unwrap();
    let Event::Attached(Ok(batch)) = next(&mut storage) else {
        panic!()
    };
    let added = batch.files;
    assert_eq!(added[0].file, added[1].file);
    assert_eq!(added[0].markdown.as_deref(), Some("原始"));
    assert_eq!(added[2].path, recording);
    doc.markdown
        .insert(added[0].path.clone(), "改动".to_owned());
    for asset in added {
        add_file(&mut doc.canvas, asset.file);
    }
    let target = dir.path().join("new.canvas");
    fs::create_dir(dir.path().join("assets")).unwrap();
    let existing = dir.path().join("assets/会议.md");
    fs::write(&existing, "保留").unwrap();
    storage
        .save_as(target.clone(), doc.canvas, doc.markdown, vec![])
        .unwrap();
    let Event::SavedAs(Ok(doc)) = next(&mut storage) else {
        panic!()
    };
    assert_eq!(
        doc.path.as_deref(),
        Some(target.canonicalize().unwrap().as_path())
    );
    assert_eq!(doc.attachments.len(), 2);
    assert_eq!(doc.markdown.len(), 1);
    assert_eq!(doc.markdown.values().next().unwrap(), "改动");
    assert_eq!(fs::read_to_string(note).unwrap(), "原始");
    assert_eq!(fs::read_to_string(existing).unwrap(), "保留");
    assert_eq!(
        fs::read(dir.path().join("assets/speech.wav")).unwrap(),
        b"RIFF"
    );
    let before = fs::read(&target).unwrap();
    storage
        .save_as(target.clone(), Canvas::default(), Files::new(), vec![])
        .unwrap();
    assert!(matches!(next(&mut storage), Event::SavedAs(Err(_))));
    assert_eq!(fs::read(target).unwrap(), before);
}

#[test]
fn image_survives_excalidraw_and_canvas_conversion_in_a_new_directory() {
    let dir = tempfile::tempdir().unwrap();
    let photo = dir.path().join("sample.png");
    image::RgbaImage::new(5, 8).save(&photo).unwrap();
    let (mut session, mut document) = Session::empty().unwrap();
    let asset = session.attach(vec![photo.clone()]).unwrap().pop().unwrap();
    assert_eq!(asset.size, Some((5, 8)));
    add_file(&mut document.canvas, asset.file);
    let ex_path = dir.path().join("photo.excalidraw");
    let ex = session
        .save_as(
            &ex_path,
            Snapshot {
                canvas: document.canvas,
                markdown: Files::new(),
                strokes: vec![],
            },
        )
        .unwrap();
    let before = fs::read_to_string(&ex_path).unwrap();
    assert!(before.contains("data:image/png;base64,"));
    let out = tempfile::tempdir().unwrap();
    fs::create_dir(out.path().join("assets")).unwrap();
    let existing = out.path().join("assets/sample.png");
    fs::write(&existing, "不要覆盖").unwrap();
    let canvas = session
        .save_as(
            &out.path().join("photo.canvas"),
            Snapshot {
                canvas: ex.canvas,
                markdown: Files::new(),
                strokes: vec![],
            },
        )
        .unwrap();
    let image = &canvas.attachments["assets/sample-2.png"];
    assert!(image.starts_with(out.path().canonicalize().unwrap()));
    assert_eq!(fs::read(image).unwrap(), fs::read(photo).unwrap());
    assert_eq!(fs::read_to_string(existing).unwrap(), "不要覆盖");
    assert!(canvas.warnings.is_empty());
    let after = export::encode(&ex_path, &canvas.canvas, &[], &canvas.attachments).unwrap();
    let image_id = |raw: &str| {
        serde_json::from_str::<serde_json::Value>(raw).unwrap()["elements"][0]["fileId"].clone()
    };
    assert_eq!(image_id(&before), image_id(&after));
}

#[test]
fn ink_preview_is_for_other_canvas_readers_only() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ink.canvas");
    let samples = vec![
        ink::Sample::new(animation::Point::ZERO, Some(0.5), 0.),
        ink::Sample::new(animation::Point::new(50., 30.), Some(0.7), 0.1),
    ];
    let stroke = ink::Stroke::new("s", ink::Brush::Pen, "#123456", 3., 1., samples);
    let (mut session, doc) = Session::empty().unwrap();
    let loaded = session
        .save_as(
            &path,
            Snapshot {
                canvas: doc.canvas,
                markdown: Files::new(),
                strokes: vec![stroke],
            },
        )
        .unwrap();
    assert!(loaded.canvas.nodes().is_empty());
    assert_eq!(ink::read(&loaded.canvas).unwrap().len(), 1);
    let raw = Canvas::from_json(&fs::read_to_string(path).unwrap()).unwrap();
    let NodeKind::File { file, .. } = &raw.nodes()[0].kind else {
        panic!()
    };
    assert!(
        fs::read_to_string(dir.path().join(file))
            .unwrap()
            .contains("<svg")
    );
}
#[test]
fn empty_canvas_can_be_opened_without_initializing_the_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("未命名.canvas");
    for before in ["", "\u{feff} \n"] {
        std::fs::write(&path, before).unwrap();
        let (_, board) = super::Session::load(&path).unwrap();
        assert!(board.canvas.nodes().is_empty());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
    }
    std::fs::write(&path, "{").unwrap();
    assert!(super::Session::load(&path).is_err());
}

#[test]
fn custom_asset_root_resolves_vault_relative_files_and_keeps_traversal_blocked() {
    let vault = tempfile::tempdir().unwrap();
    let sub = vault.path().join("项目A");
    let media = vault.path().join("media");
    let notes = vault.path().join("notes");
    fs::create_dir_all(&sub).unwrap();
    fs::create_dir_all(&media).unwrap();
    fs::create_dir_all(&notes).unwrap();
    fs::write(media.join("图.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    fs::write(notes.join("构思.md"), "# 来自库根\n").unwrap();
    fs::write(sub.join("同名.md"), "画布目录优先").unwrap();
    fs::write(vault.path().join("同名.md"), "库根后备").unwrap();

    let board = sub.join("白板.canvas");
    fs::write(
        &board,
        r#"{
          "nodes": [
            {"id":"img","type":"file","file":"media/图.png","x":0,"y":0,"width":200,"height":120},
            {"id":"md","type":"file","file":"notes/构思.md","x":240,"y":0,"width":260,"height":180},
            {"id":"local","type":"file","file":"同名.md","x":520,"y":0,"width":200,"height":120},
            {"id":"escape","type":"file","file":"../越界.md","x":760,"y":0,"width":200,"height":120}
          ]
        }"#,
    )
    .unwrap();

    // 未设定附件查找目录时，库根下的文件找不到，但画布同级文件正常找到
    let (_, without_root) = Session::load(&board).unwrap();
    assert!(!without_root.attachments.contains_key("media/图.png"));
    assert!(!without_root.attachments.contains_key("notes/构思.md"));
    assert!(without_root.attachments.contains_key("同名.md"));

    // 设定附件查找目录为库根目录后，库根相对文件全部解析，且画布同级优先、目录穿越仍被拒绝
    let (mut session, with_root) =
        Session::load_with_root(&board, Some(vault.path().to_owned())).unwrap();
    let img = with_root.attachments.get("media/图.png").unwrap();
    let md = with_root.attachments.get("notes/构思.md").unwrap();
    let local = with_root.attachments.get("同名.md").unwrap();
    assert_eq!(img, &media.join("图.png").canonicalize().unwrap());
    assert_eq!(md, &notes.join("构思.md").canonicalize().unwrap());
    assert_eq!(local, &sub.join("同名.md").canonicalize().unwrap());
    assert_eq!(with_root.markdown[md], "# 来自库根\n");
    assert_eq!(with_root.markdown[local], "画布目录优先");
    assert!(!with_root.attachments.contains_key("../越界.md"));

    // 编辑库根下的关联笔记并显式保存，应原子写回原文件
    let mut edited = with_root.markdown.clone();
    edited.insert(md.clone(), "# 已更新\n".into());
    session
        .commit(Snapshot {
            canvas: with_root.canvas,
            markdown: edited,
            strokes: Vec::new(),
        })
        .unwrap();
    assert_eq!(fs::read_to_string(notes.join("构思.md")).unwrap(), "# 已更新\n");
}

#[test]
fn display_path_and_clean_path_strip_windows_verbatim_prefix() {
    assert_eq!(
        display_path(Path::new(r"\\?\F:\工作区\Studio.canvas")),
        r"F:\工作区\Studio.canvas"
    );
    assert_eq!(
        clean_path(Path::new(r"\\?\C:\Users\bon\notes.md")),
        PathBuf::from(r"C:\Users\bon\notes.md")
    );
    assert_eq!(display_path(Path::new(r"\\?\d:")), r"d:");
    assert_eq!(
        display_path(Path::new(r"\\?\UNC\fileserver\share\board.canvas")),
        r"\\fileserver\share\board.canvas"
    );
    // 设备/卷 GUID 路径必须保持原样
    assert_eq!(
        display_path(Path::new(r"\\?\Volume{1234}\Studio.canvas")),
        r"\\?\Volume{1234}\Studio.canvas"
    );
    // 常规路径原样返回
    assert_eq!(
        display_path(Path::new(r"F:\工作区\Studio.canvas")),
        r"F:\工作区\Studio.canvas"
    );
    assert_eq!(
        display_path(Path::new("/Users/bon/Studio.canvas")),
        "/Users/bon/Studio.canvas"
    );
}
