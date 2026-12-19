use super::*;

fn board(files: &[&str]) -> Canvas {
    let mut canvas = Canvas::default();
    for name in files {
        add_file(&mut canvas, (*name).to_string());
    }
    canvas
}

#[test]
fn existing_child_is_referenced_without_copy_but_the_parent_cannot_embed_itself() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path().join("parent.canvas");
    let child = dir.path().join("稿件.CANVAS");
    fs::write(&parent, "{}").unwrap();
    fs::write(&child, "").unwrap();
    let (mut session, _) = Session::load(&parent).unwrap();
    assert!(session.attach(vec![parent]).is_err());
    let file = session.attach(vec![child.clone()]).unwrap().pop().unwrap();
    assert_eq!(file.file, "稿件.CANVAS");
    assert_eq!(file.path, child.canonicalize().unwrap());
    assert!(
        read_embedded_canvas(&file.path)
            .unwrap()
            .canvas
            .nodes()
            .is_empty()
    );
    assert!(!dir.path().join("assets").exists());
    assert_eq!(fs::read(&child).unwrap(), b"");
}

#[test]
fn importing_and_saving_keeps_only_reachable_relative_files() {
    let source = tempfile::tempdir().unwrap();
    let folder = source.path().join("分镜");
    fs::create_dir_all(folder.join("part/notes")).unwrap();
    let entry = folder.join("入口.canvas");
    let mut canvas = board(&["part/detail.canvas", "missing.png", "../private.md"]);
    canvas.nodes_mut().push(Node::new(
        "group",
        0,
        0,
        500,
        300,
        NodeKind::Group {
            label: None,
            background: Some("cover.png".into()),
            background_style: None,
        },
    ));
    let original = format!("\u{feff}{}\r\n", canvas.to_json().unwrap());
    fs::write(&entry, &original).unwrap();
    fs::write(
        folder.join("part/detail.canvas"),
        board(&["notes/text.md"]).to_json().unwrap(),
    )
    .unwrap();
    fs::write(folder.join("part/notes/text.md"), "对子图可见").unwrap();
    fs::write(folder.join("part/notes/unused.md"), "不应复制").unwrap();
    fs::write(folder.join("cover.png"), b"cover").unwrap();
    fs::write(source.path().join("private.md"), "越界").unwrap();
    let (mut session, _) = Session::empty().unwrap();
    let items = session.attach(vec![entry.clone(), entry.clone()]).unwrap();
    assert_eq!(items[0].path, items[1].path);
    assert_eq!(fs::read_to_string(&items[0].path).unwrap(), original);
    let output = tempfile::tempdir().unwrap();
    let saved = session
        .save_as(
            &output.path().join("new.canvas"),
            Snapshot {
                canvas: board(&[&items[0].file]),
                markdown: Files::new(),
                strokes: vec![],
            },
        )
        .unwrap();
    let asset = saved.attachments.values().next().unwrap();
    assert!(asset.starts_with(&saved.dir));
    let view = read_embedded_canvas(asset).unwrap();
    assert_eq!(view.path.as_deref(), Some(asset.as_path()));
    assert_eq!(view.attachments.len(), 2);
    assert_eq!(fs::read(&view.attachments["cover.png"]).unwrap(), b"cover");
    assert!(!view.dir.join("part/notes/unused.md").exists());
    assert!(!view.attachments.contains_key("../private.md"));
    let detail = read_embedded_canvas(&view.attachments["part/detail.canvas"]).unwrap();
    assert_eq!(
        detail.markdown[&detail.attachments["notes/text.md"]],
        "对子图可见"
    );
    assert_eq!(fs::read_to_string(entry).unwrap(), original);
}

#[test]
fn cycles_are_finite_and_the_fifth_child_still_has_its_media() {
    let dir = tempfile::tempdir().unwrap();
    for n in 1..=6 {
        let next = format!("{}.canvas", n + 1);
        let mut files = vec![next.as_str(), "1.canvas"];
        if n == 5 {
            files.push("ok.md");
        }
        fs::write(
            dir.path().join(format!("{n}.canvas")),
            board(&files).to_json().unwrap(),
        )
        .unwrap();
    }
    fs::write(dir.path().join("ok.md"), "五层").unwrap();
    let (mut session, _) = Session::empty().unwrap();
    let items = session.attach(vec![dir.path().join("1.canvas")]).unwrap();
    let root = items[0].path.parent().unwrap();
    let fifth = read_embedded_canvas(&root.join("5.canvas")).unwrap();
    assert_eq!(fifth.attachments["1.canvas"], items[0].path);
    assert_eq!(fifth.markdown[&fifth.attachments["ok.md"]], "五层");
    assert!(!root.join("6.canvas").exists());
}

fn verify_portable(parent: &Document) {
    let child = read_embedded_canvas(parent.attachments.values().next().unwrap()).unwrap();
    let leaf = read_embedded_canvas(&child.attachments["leaf.canvas"]).unwrap();
    assert_eq!(leaf.markdown[&leaf.attachments["notes/one.md"]], "内嵌笔记");
    assert_eq!(leaf.attachments["node.canvas"], child.path.unwrap());
    assert!(!leaf.dir.join("unrelated.md").exists());
}

#[test]
fn web_bundle_resolves_grandchildren_relative_to_the_child_and_can_be_extracted() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("portable.canvas");
    let data = |text: &str| format!("data:application/json;base64,{}", STANDARD.encode(text));
    let mut canvas = board(&["nested/node.canvas"]);
    canvas.extra.insert("runeBrowser".into(),serde_json::json!({"version":1,"files":{
        "nested/node.canvas":data(&board(&["leaf.canvas"]).to_json().unwrap()),
        "nested/leaf.canvas":data(&board(&["node.canvas","notes/one.md"]).to_json().unwrap()),
        "nested/notes/one.md":format!("data:text/markdown;base64,{}",STANDARD.encode("内嵌笔记")),
        "nested/unrelated.md":"data:text/markdown;base64,WA=="
    }}));
    fs::write(&path, canvas.to_json().unwrap()).unwrap();
    verify_portable(&read_embedded_canvas(&path).unwrap());
    let mut storage = Storage::open(&path);
    let Event::Opened(Ok(doc)) = next(&mut storage) else {
        panic!()
    };
    assert!(storage.is_temporary(&doc.attachments["nested/node.canvas"]));
    storage
        .save_as(
            dir.path().join("new.canvas"),
            doc.canvas,
            doc.markdown,
            vec![],
        )
        .unwrap();
    let Event::SavedAs(Ok(saved)) = next(&mut storage) else {
        panic!()
    };
    assert!(!storage.is_temporary(saved.attachments.values().next().unwrap()));
    verify_portable(&saved);
    assert!(!dir.path().join("nested").exists());
}
