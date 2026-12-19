use canvas_schema::{Canvas, Node, NodeKind};
use exchange::{
    excalidraw_md_json, excalidraw_md_references, from_excalidraw, from_excalidraw_md,
    to_excalidraw, to_excalidraw_md, to_excalidraw_md_with_options,
};
use serde_json::{Value, json};

fn base(path: &str, view: Option<&str>) -> NodeKind {
    NodeKind::File {
        file: path.into(),
        subpath: view.map(str::to_owned),
    }
}

fn board() -> Canvas {
    let mut c = Canvas::default();
    for (id, view) in [
        ("db-node-1", Some("#在读 书单")),
        ("db-node-2", Some("#读完")),
        ("db-node-3", None),
    ] {
        let mut n = Node::new(id, 22, 30, 520, 320, base("项目/笔记.base", view));
        n.extra.insert(
            "vendor".into(),
            json!({"columns":["状态","主题"],"expanded":true}),
        );
        c.nodes_mut().push(n);
    }
    c.extra
        .insert("extraNote".into(), json!({"format":"yaml","unknown":42}));
    c
}
fn drawing(s: &str) -> Value {
    serde_json::from_str(&excalidraw_md_json(s).unwrap()).unwrap()
}
fn native(link: &str) -> Value {
    json!({"type":"excalidraw","version":2,"elements":[
    {"type":"embeddable","id":"Base0001","x":10.5,"y":50,"width":530,"height":270,
    "index":"a0","scale":[1,1],"version":4,"link":link,"customData":{"mdProps":{"filenameVisible":true},"foreign":["keep"]}}
],"files":{},"appState":{"theme":"light"}})
}
fn note(v: &Value) -> String {
    format!(
        "---\nexcalidraw-plugin: parsed\n---\n# Excalidraw Data\n## Text Elements\n## Element Links\nBase0001: {}\n\n%%\n## Drawing\n\x60\x60\x60json\n{v}\n\x60\x60\x60\n%%",
        v["elements"][0]["link"].as_str().unwrap()
    )
}

#[test]
fn each_view_stays_a_live_file_reference_across_all_three_formats() {
    let c = board();
    let c = Canvas::from_json(&c.to_json().unwrap()).unwrap();
    assert_eq!(from_excalidraw(&to_excalidraw(&c).unwrap()).unwrap(), c);
    for compressed in [true, false] {
        let md = to_excalidraw_md_with_options(&c, Some(compressed), |_| {
            panic!("Bases 不应交给图片加载器")
        })
        .unwrap();
        let d = drawing(&md);
        assert_eq!(d["files"], json!({}));
        assert!(!md.contains("## Embedded Files"));
        for (i, view) in ["#在读 书单", "#读完", ""].iter().enumerate() {
            let item = &d["elements"][i];
            let link = format!("[[项目/笔记.base{view}]]");
            assert_eq!(item["type"], "embeddable");
            assert_eq!(item["link"], link);
            assert!(item.get("fileId").is_none());
            assert!(md.contains(&format!("{}: {link}", item["id"].as_str().unwrap())));
        }
        let reopened = from_excalidraw_md(&md).unwrap();
        assert_eq!(reopened.nodes(), c.nodes());
        assert_eq!(reopened.extra["extraNote"], c.extra["extraNote"]);
        assert!(
            excalidraw_md_references(&reopened)
                .iter()
                .all(|(_, path)| path == "项目/笔记.base")
        );
        let bare = to_excalidraw(&reopened).unwrap();
        let again = from_excalidraw(&bare).unwrap();
        assert_eq!(again.nodes(), c.nodes());
        assert_eq!(drawing(&to_excalidraw_md(&again).unwrap()), d);
    }
}

#[test]
fn native_wiki_alias_and_properties_survive_path_and_view_edit() {
    let original = native("[[notes.BASE#Open items|清单]]");
    let mut c = from_excalidraw_md(&note(&original)).unwrap();
    assert_eq!(c.nodes()[0].kind, base("notes.BASE", Some("#Open items")));
    assert_eq!(drawing(&to_excalidraw_md(&c).unwrap()), original);
    assert_eq!(
        from_excalidraw(&original.to_string()).unwrap().nodes()[0].kind,
        c.nodes()[0].kind
    );
    c.nodes_mut()[0].kind = base("迁移/notes.BASE", Some("#Closed"));
    let out = to_excalidraw_md(&c).unwrap();
    assert!(out.contains("Base0001: [[迁移/notes.BASE#Closed|清单]]"));
    let item = &drawing(&out)["elements"][0];
    assert_eq!(item["link"], "[[迁移/notes.BASE#Closed|清单]]");
    assert_eq!(item["customData"], original["elements"][0]["customData"]);
    assert_eq!(item["x"], 10.5);
    assert_eq!(
        from_excalidraw_md(&out).unwrap().nodes()[0].kind,
        c.nodes()[0].kind
    );
}

#[test]
fn view_change_in_either_markdown_index_or_drawing_does_not_revert() {
    let c = board();
    let md = to_excalidraw_md_with_options(&c, Some(false), |_| Ok(None)).unwrap();
    let by_index = md.replacen("[[项目/笔记.base#在读 书单]]", "[[项目/笔记.base#查询]]", 1);
    let mut scene = drawing(&md);
    scene["elements"][0]["link"] = json!("[[项目/笔记.base#查询]]");
    let by_json = md.replace(&excalidraw_md_json(&md).unwrap(), &scene.to_string());
    for edited in [by_index, by_json] {
        let restored = from_excalidraw_md(&edited).unwrap();
        assert_eq!(
            restored.nodes()[0].kind,
            base("项目/笔记.base", Some("#查询"))
        );
        assert_eq!(restored.nodes()[1], c.nodes()[1]);
    }
}

#[test]
fn arbitrary_links_are_never_resolved_as_local_databases() {
    for link in [
        "[[../escaped.base#view]]",
        "[[file:///D:/private.base]]",
        "https://example.org/test.base",
        "[[//network/remote.base]]",
    ] {
        let c = from_excalidraw_md(&note(&native(link))).unwrap();
        assert!(matches!(c.nodes()[0].kind, NodeKind::Link { .. }));
        assert!(excalidraw_md_references(&c).is_empty());
    }
}
