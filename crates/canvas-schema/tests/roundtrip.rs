use canvas_schema::{
    BackgroundStyle, Canvas, Color, Edge, End, Node, NodeKind, Side, ValidationError,
};
use serde_json::{Value, json};

const ALL_FEATURES: &str = r##"{
  "metadata": {"vendor": [null, true, {"exact": 123456789012345678901234567890.01234}]},
  "nodes": [
    {"type":"group","id":"g","x":-60,"y":-40,"width":980,"height":500,
     "label":"资料","background":"cover image.png","backgroundStyle":"repeat",
     "color":"#eF4b4B","locked":false},
    {"type":"group","id":"sub","x":0,"y":0,"width":700,"height":400},
    {"type":"text","id":"n","x":10,"y":15,"width":310,"height":80,
     "color":"6","text":"# 你好\r\n- [x] 🦀","file":{"plugin":true}},
    {"type":"file","id":"f","x":400,"y":30,"width":250,"height":140,
     "file":"文档/会议纪要.md","subpath":"#^block-id","text":null},
    {"type":"link","id":"l","x":700,"y":30,"width":120,"height":90,
     "url":"https://example.org/?key=a%20b#section"}
  ],
  "edges": [
    {"id":"a","fromNode":"n","fromSide":"right","fromEnd":"arrow",
     "toNode":"f","toSide":"left","toEnd":"none","color":"1","label":"引用",
     "style":{"dashed":true}},
    {"id":"b","fromNode":"f","toNode":"l"}
  ]
}"##;

fn value(input: &str) -> Value {
    serde_json::from_str(input).unwrap()
}

#[test]
fn all_fields_extensions_and_z_order_round_trip() {
    let canvas = Canvas::from_json(ALL_FEATURES).unwrap();
    let output = canvas.to_json().unwrap();
    assert_eq!(value(&output), value(ALL_FEATURES));
    assert_eq!(Canvas::from_json(&output).unwrap(), canvas);
    assert!(output.contains("123456789012345678901234567890.01234"));
    assert_eq!(output.matches("\"type\"").count(), 5);
    assert_eq!(output.matches("\"text\":").count(), 2);

    assert!(matches!(
        canvas.nodes()[0].kind,
        NodeKind::Group {
            background_style: Some(BackgroundStyle::Repeat),
            ..
        }
    ));
    assert_eq!(canvas.nodes()[2].extra["file"]["plugin"], true);
    assert!(!canvas.nodes()[2].extra.contains_key("text"));
    assert_eq!(canvas.edges()[0].from_side, Some(Side::Right));
    assert_eq!(canvas.edges()[0].to_side, Some(Side::Left));
    assert_eq!(canvas.edges()[0].from_end(), End::Arrow);
    assert_eq!(canvas.edges()[0].to_end(), End::None);
    assert_eq!(canvas.edges()[1].from_end(), End::None);
    assert_eq!(canvas.edges()[1].to_end(), End::Arrow);
}

#[test]
fn modifications_do_not_restore_old_fields_or_drop_extensions() {
    let mut canvas = Canvas::from_json(ALL_FEATURES).unwrap();
    let node = &mut canvas.nodes_mut()[2];
    node.x = i64::MIN;
    node.y = i64::MAX;
    let NodeKind::Text { text } = &mut node.kind else {
        panic!("节点类型不对");
    };
    *text = String::from("更新");
    canvas.edges_mut()[1].label = Some(String::new());

    let mut expected = value(ALL_FEATURES);
    expected["nodes"][2]["x"] = json!(i64::MIN);
    expected["nodes"][2]["y"] = json!(i64::MAX);
    expected["nodes"][2]["text"] = json!("更新");
    expected["edges"][1]["label"] = json!("");
    assert_eq!(value(&canvas.to_json().unwrap()), expected);
}

#[test]
fn absent_and_explicitly_empty_arrays_are_distinct() {
    for input in [
        "{}",
        r#"{"nodes":[]}"#,
        r#"{"edges":[]}"#,
        r#"{"nodes":[],"edges":[]}"#,
    ] {
        let canvas = Canvas::from_json(input).unwrap();
        assert!(canvas.nodes().is_empty());
        assert!(canvas.edges().is_empty());
        assert_eq!(value(&canvas.to_json().unwrap()), value(input));
    }
}

#[test]
fn colors_retain_case_and_decode_for_the_renderer() {
    for preset in 1_u8..=6 {
        let color: Color = preset.to_string().parse().unwrap();
        assert_eq!(color.preset(), Some(preset));
        assert_eq!(color.rgba8(), None);
        assert_eq!(
            serde_json::to_value(color).unwrap(),
            json!(preset.to_string())
        );
    }
    for (input, rgba) in [
        ("#ef4", [238, 255, 68, 255]),
        ("#ABC0", [170, 187, 204, 0]),
        ("#aBcDeF", [171, 205, 239, 255]),
        ("#ff002233", [255, 0, 34, 51]),
    ] {
        let color: Color = input.parse().unwrap();
        assert_eq!(color.as_str(), input);
        assert_eq!(color.rgba8(), Some(rgba));
        assert_eq!(color.preset(), None);
    }
    for input in [
        "", "0", "7", "1 ", "blue", "FFAABB", "#GG00FF", "#12345", "#中",
    ] {
        assert!(input.parse::<Color>().is_err(), "{input}");
    }
}

#[test]
fn explicit_and_implicit_defaults_stay_distinct() {
    let mut canvas = Canvas::default();
    canvas.nodes_mut().push(Node::new(
        "n",
        0,
        0,
        80,
        40,
        NodeKind::Text {
            text: String::new(),
        },
    ));
    let mut edge = Edge::new("self", "n", "n");
    edge.from_end = Some(End::None);
    edge.to_end = Some(End::Arrow);
    edge.from_side = Some(Side::Top);
    edge.to_side = Some(Side::Bottom);
    canvas.edges_mut().push(edge);
    let output = canvas.to_json().unwrap();
    assert_eq!(
        value(&output)["edges"][0],
        json!({"id":"self","fromNode":"n","toNode":"n","fromSide":"top","toSide":"bottom","fromEnd":"none","toEnd":"arrow"})
    );
    assert_eq!(Canvas::from_json(&output).unwrap(), canvas);
}

#[test]
fn extensions_cannot_overwrite_standard_fields_after_edits() {
    let mut canvas = Canvas::from_json(ALL_FEATURES).unwrap();
    // 插件在文本节点存储了 file 属性，切换节点类型后同名键会覆盖文件路径。
    canvas.nodes_mut()[2].kind = NodeKind::File {
        file: "page.md".into(),
        subpath: None,
    };
    assert_eq!(
        canvas.validate(),
        Err(ValidationError::ReservedKey("file".into()))
    );
    assert!(canvas.to_json().is_err());
}

#[test]
fn group_background_styles_are_spelled_as_in_the_file() {
    for (style, name) in [
        (BackgroundStyle::Cover, "cover"),
        (BackgroundStyle::Ratio, "ratio"),
        (BackgroundStyle::Repeat, "repeat"),
    ] {
        let mut input = value(ALL_FEATURES);
        input["nodes"][0]["backgroundStyle"] = json!(name);
        let canvas: Canvas = serde_json::from_value(input.clone()).unwrap();
        assert!(matches!(
            canvas.nodes()[0].kind,
            NodeKind::Group { background_style: Some(current), .. } if current == style
        ));
        assert_eq!(value(&canvas.to_json().unwrap()), input);
    }
}

#[test]
fn rejects_wrong_types_missing_fields_and_invalid_enums() {
    for bad in [
        json!({"edges":null}),
        json!({"nodes":[{"type":"group","x":0,"y":0,"width":1,"height":1}]}),
        json!({"nodes":[{"id":"t","type":"text","x":0,"y":0,"width":1,"height":1}]}),
        json!({"nodes":[{"id":"g","type":"group","x":"0.5","y":0,"width":1,"height":1}]}),
        json!({"nodes":[{"id":"g","type":"group","x":0,"y":0,"width":1,"height":1,"backgroundStyle":"stretch"}]}),
        json!({"nodes":[{"id":"g","type":"group","x":0,"y":0,"width":1,"height":1,"color":1}]}),
        json!({"edges":[{"id":"a","fromNode":"n","toNode":"f","toSide":"centre"}]}),
        json!({"edges":[{"id":"a","fromNode":"n","toNode":"f","fromEnd":"triangle"}]}),
    ] {
        assert!(
            serde_json::from_value::<Canvas>(bad.clone()).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn validates_graph_before_loading_or_saving() {
    let mut canvas = Canvas::from_json(ALL_FEATURES).unwrap();
    canvas.nodes_mut()[1].id = "g".into();
    assert!(matches!(
        canvas.validate(),
        Err(ValidationError::DuplicateNode(_))
    ));
    assert!(canvas.to_json().is_err());
    canvas.nodes_mut()[1].id = "sub".into();
    canvas.edges_mut()[1].id = "a".into();
    assert!(matches!(
        canvas.validate(),
        Err(ValidationError::DuplicateEdge(_))
    ));
    canvas.edges_mut()[1].id = "b".into();
    canvas.edges_mut()[1].to_node = "missing".into();
    assert!(matches!(
        canvas.validate(),
        Err(ValidationError::MissingNode { .. })
    ));
    assert!(Canvas::from_json(&serde_json::to_string(&canvas).unwrap()).is_err());
    canvas.edges_mut()[1].to_node = "l".into();
    if let NodeKind::File { subpath, .. } = &mut canvas.nodes_mut()[3].kind {
        *subpath = Some("No hash".into());
    }
    assert!(matches!(
        canvas.validate(),
        Err(ValidationError::InvalidSubpath(_))
    ));
}

#[test]
fn obsidian_decimal_geometry_survives_direct_and_pretty_serialization() {
    let raw = r##"{
      "nodes": [
        {"type":"file","id":"a","x":-1332.88,"y":37.5,"width":432.1234567890123456789,
         "height":201.025,"file":"资料.pdf","subpath":"#page=2","color":"#09a",
         "original":{"coordinates":false},"plugin":[1.125]},
        {"type":"group","id":"b","x":0.5,"y":-1.5,"width":400.0,"height":259.99}
      ],
      "edges":[{"id":"ab","fromNode":"a","toNode":"b","custom":{"weight":0.125}}],
      "other":{"version":1}
    }"##;
    let input = value(raw);
    let canvas = Canvas::from_json(raw).unwrap();
    let a = &canvas.nodes()[0];
    let b = &canvas.nodes()[1];
    assert_eq!([a.x, a.y, a.width, a.height], [-1333, 38, 432, 201]);
    assert_eq!([b.x, b.y, b.width, b.height], [1, -2, 400, 260]);
    assert_eq!(a.extra.len(), 2);
    assert!(b.extra.is_empty());
    assert_eq!(serde_json::to_value(a).unwrap(), input["nodes"][0]);
    assert_eq!(serde_json::to_value(&canvas).unwrap(), input);
    assert_eq!(value(&serde_json::to_string(&canvas).unwrap()), input);
    assert_eq!(value(&canvas.to_json().unwrap()), input);
    assert_eq!(serde_json::from_value::<Canvas>(input).unwrap(), canvas);
}

#[test]
fn moving_and_resizing_only_replace_the_edited_axes_and_undo_restores_decimals() {
    let input = r#"{"nodes":[{"id":"n","type":"text","text":"旧","x":-1332.88,
        "y":47.9,"width":302.5,"height":178.875,"other":true}]}"#;
    let mut canvas = Canvas::from_json(input).unwrap();
    let before = canvas.clone();
    let node = &mut canvas.nodes_mut()[0];
    node.x += 40;
    node.height = 210;
    node.kind = NodeKind::Text { text: "新".into() };
    let mut expected = value(input);
    expected["nodes"][0]["x"] = json!(-1293);
    expected["nodes"][0]["height"] = json!(210);
    expected["nodes"][0]["text"] = json!("新");
    let encoded = canvas.to_json().unwrap();
    assert_eq!(value(&encoded), expected);
    assert_eq!(Canvas::from_json(&encoded).unwrap(), canvas);
    assert_eq!(value(&before.to_json().unwrap()), value(input));
    let node = &mut canvas.nodes_mut()[0];
    node.x = before.nodes()[0].x;
    node.height = before.nodes()[0].height;
    let mut original = value(input);
    original["nodes"][0]["text"] = json!("新");
    assert_eq!(serde_json::to_value(&canvas).unwrap(), original);
}

#[test]
fn decimal_geometry_rounds_precisely_without_saturating_or_accepting_non_numbers() {
    let source =
        |n: &str| format!(r#"{{"id":"n","type":"group","x":{n},"y":0,"width":20,"height":20}}"#);
    for (n, layout) in [
        ("-133288e-2", -1333),
        ("1.95e+2", 195),
        ("-0.50000", -1),
        ("0.4999999999999999999999999", 0),
        ("9.1e-1000", 0),
        ("-0.0", 0),
        ("9007199254740993.125", 9007199254740993),
        ("9223372036854775807.0", i64::MAX),
        ("-9223372036854775808.0", i64::MIN),
        ("9223372036854775806.8", i64::MAX),
        ("-9223372036854775807.9", i64::MIN),
    ] {
        let node: Node = serde_json::from_str(&source(n)).unwrap();
        assert_eq!(node.x, layout, "{n}");
        assert_eq!(
            serde_json::to_value(&node).unwrap(),
            value(&source(n)),
            "{n}"
        );
    }
    for n in [
        "9223372036854775808",
        "-9223372036854775809",
        "9223372036854775807.000000000001",
        "-9223372036854775808.1",
        "1e2000",
        "-1e999999999999999999999",
        "true",
        "null",
        "[]",
        "{}",
        "\"0.5\"",
    ] {
        assert!(serde_json::from_str::<Node>(&source(n)).is_err(), "{n}");
    }
}

#[test]
fn obsidian_draw_files_with_decimals_round_trip_without_private_fields() {
    let raw = r##"{
      "nodes":[
        {"type":"draw","id":"d","x":-1332.88,"y":0.35,"width":421.875,"height":240.125,
         "file":"未命名-1.draw.json","color":"#1Ab","plugin":{"type":"note","p":1.125}},
        {"type":"draw","id":"d2","x":1,"y":1,"width":20,"height":10,"file":"内页.draw.json","subpath":"#区域"},
        {"type":"file","id":"f","x":80,"y":40,"width":70,"height":30,"file":"普通.draw.json"}
      ],
      "edges":[{"id":"e","fromNode":"d","toNode":"f"}]
    }"##;
    let original = value(raw);
    let mut serialized = raw.to_owned();
    for _ in 0..5 {
        let canvas = Canvas::from_json(&serialized).unwrap();
        let node = &canvas.nodes()[0];
        assert!(
            matches!(&node.kind, NodeKind::File {file,subpath:None} if file == "未命名-1.draw.json")
        );
        assert_eq!(node.extra.len(), 1);
        assert_eq!(serde_json::to_value(node).unwrap(), original["nodes"][0]);
        assert_eq!(value(&canvas.to_json().unwrap()), original);
        serialized = serde_json::to_string(&canvas).unwrap();
        assert_eq!(value(&serialized), original);
    }
}

#[test]
fn draw_marker_survives_layout_edits_but_never_leaks_to_another_kind_or_file() {
    let raw = r#"{"type":"draw","id":"d","file":"示例.draw.json","x":1.125,"y":2.5,"width":40,"height":50}"#;
    let mut node: Node = serde_json::from_str(raw).unwrap();
    let mut expected = value(raw);
    node.x = 18;
    expected["x"] = json!(18);
    assert_eq!(serde_json::to_value(&node).unwrap(), expected);
    let mut regular = expected.clone();
    regular["type"] = json!("file");
    assert_ne!(node, serde_json::from_value::<Node>(regular).unwrap());
    node.kind = NodeKind::File {
        file: "assets/示例-2.draw.json".into(),
        subpath: None,
    };
    assert_eq!(serde_json::to_value(&node).unwrap()["type"], "draw");
    node.kind = NodeKind::File {
        file: "资料.pdf".into(),
        subpath: None,
    };
    assert_eq!(serde_json::to_value(&node).unwrap()["type"], "file");
    node.kind = NodeKind::Text {
        text: "变成文本".into(),
    };
    let text = serde_json::to_value(&node).unwrap();
    assert_eq!(text["type"], "text");
    assert!(text.get("file").is_none());
    assert_eq!(serde_json::from_value::<Node>(text).unwrap(), node);
    expected.as_object_mut().unwrap().shift_remove("file");
    assert!(serde_json::from_value::<Node>(expected).is_err());
}
