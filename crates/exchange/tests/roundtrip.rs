use canvas_schema::{Canvas, Edge, End, Node, NodeKind, Side};
use exchange::{
    bound_text, element, embedded_data_urls, embedded_images, from_excalidraw, make_shape,
    normalized_points, remap_images, strip_embedded_images, to_excalidraw,
    to_excalidraw_with_images,
};
use ink::{Brush, Sample, Stroke};
use serde_json::{Value, json};
use std::collections::HashMap;

fn drawing() -> Value {
    json!({
      "type":"excalidraw","version":2,"source":"https://excalidraw.com",
      "appState":{"viewBackgroundColor":"#f9f9f9","gridSize":20},"plugin": {"radius":42},
      "elements":[
         {"type":"frame","id":"frame","name":"灵感","x":-52,"y":-40,"width":700,"height":400},
         {"type":"ellipse","id":"a","x":10.4,"y":5.74,"width":150,"height":60,"angle":0.7,"frameId":"frame",
            "strokeColor":"#aa3344","backgroundColor":"#ffffad","fillStyle":"hachure","boundElements":[{"id":"body","type":"text"},{"id":"connection","type":"arrow"}],
            "groupIds":["g"],"customData":{"foreign":{"nested":true}}},
         {"type":"text","id":"body","containerId":"a","text":"原始\n标签","originalText":"原始标签","fontSize":20,"fontFamily":1,"x":30,"y":20,"width":70,"height":35},
         {"type":"diamond","id":"b","x":360,"y":50,"width":130,"height":130,
             "boundElements":[{"type":"arrow","id":"connection"}],"strokeColor":"#abc"},
         {"type":"arrow","id":"connection","x":160,"y":36,"width":200,"height":79,"points":[[0,0],[100,20],[200,79]],"strokeColor":"#123456",
             "startBinding":{"elementId":"a","mode":"orbit","fixedPoint":[1,0.5]},
             "endBinding":{"elementId":"b","mode":"orbit","fixedPoint":[0,0.5]},
             "startArrowhead":"bar","endArrowhead":"triangle","elbowed":false,"boundElements":[{"type":"text","id":"caption"}]},
         {"type":"text","id":"caption","containerId":"connection","text":"说明","fontSize":16,"labelPosition":0.75},
         {"type":"line","id":"path","x":620,"y":200,"points":[[0,0],[-50,70],[-150,40]],"angle":0.2,"version":8},
         {"type":"freedraw","id":"brush","x":40,"y":225,"width":150,"height":20,"angle":0.0,"opacity":45,"strokeWidth":2,
             "strokeColor":"#ff0000","points":[[0,0],[50,-20],[150,0]],"pressures":[0.2,0.71,0.4],"simulatePressure":false,
             "customData":{"pencil":"imported"}},
         {"type":"image","id":"photo","fileId":"../x","status":"saved","x":22,"y":120,"width":100,"height":70,"crop":null,"scale":[1,1]},
         {"type":"text","id":"plain","fontFamily":2,"text":"正文","fontSize":35,"x":5,"y":280,"width":120,"height":60},
         {"type":"future","id":"advanced","blob":{"alpha":9}},
         {"type":"rectangle","id":"deleted","isDeleted":true}
      ],
      "files":{"../x":{"id":"../x","mimeType":"image/png","created":150,"dataURL":"data:image/png;base64,AAEC"}}
    })
}

fn parse(s: &str) -> Value {
    serde_json::from_str(s).unwrap()
}
fn find<'a>(drawing: &'a Value, target: &str) -> &'a Value {
    drawing["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == target)
        .unwrap()
}

#[test]
fn native_scene_roundtrip_is_exact_and_editable() {
    let source = drawing();
    let c = from_excalidraw(&source.to_string()).unwrap();
    let c = Canvas::from_json(&c.to_json().unwrap()).unwrap();
    assert_eq!(c.nodes().len(), 7);
    assert!(matches!(c.nodes()[0].kind, NodeKind::Group { .. }));
    assert_eq!(element(&c.nodes()[1]).unwrap()["type"], "ellipse");
    assert_eq!(bound_text(&c.nodes()[1]).unwrap()["fontSize"], 20);
    assert_eq!(c.nodes()[1].x, 10);
    assert!(matches!(&c.nodes()[1].kind,NodeKind::Text{text} if text=="原始标签"));
    assert_eq!(c.edges().len(), 1);
    assert_eq!(c.edges()[0].label.as_deref(), Some("说明"));
    assert_eq!(c.edges()[0].from_end(), End::Arrow);
    assert_eq!(c.edges()[0].to_side, Some(Side::Left));
    let pts = normalized_points(&c.nodes()[3]);
    assert_eq!(pts[0], [1., 0.]);
    assert_eq!(pts[2], [0., 40. / 70.]);
    let strokes = ink::read(&c).unwrap();
    assert_eq!(strokes.len(), 1);
    assert_eq!(strokes[0].samples[1].pressure, Some(0.71));
    assert_eq!(strokes[0].samples[1].y, 205.);
    assert_eq!(strokes[0].opacity, 0.45);
    let urls = embedded_data_urls(&c).unwrap();
    assert_eq!(urls[0].0, "rune-media/excalidraw-0.png");
    assert_eq!(urls[0].1, "data:image/png;base64,AAEC");
    assert_eq!(embedded_images(&c).unwrap()[0].1, [0, 1, 2]);
    assert_eq!(parse(&to_excalidraw(&c).unwrap()), source);
}

#[test]
fn edits_project_into_excalidraw_instead_of_replaying_the_input() {
    let mut c = from_excalidraw(&drawing().to_string()).unwrap();
    c.nodes_mut()[1].x += 30;
    c.nodes_mut()[1].kind = NodeKind::Text {
        text: "修改".into(),
    };
    c.nodes_mut()[1].color = Some("5".parse().unwrap());
    c.edges_mut()[0].to_end = Some(End::None);
    c.edges_mut()[0].label = Some("新标注".into());
    let applied = parse(&to_excalidraw(&c).unwrap());
    assert_eq!(find(&applied, "a")["x"], 40);
    assert_eq!(find(&applied, "a")["y"], 5.74);
    assert_eq!(find(&applied, "a")["strokeColor"], "#348eaf");
    assert_eq!(find(&applied, "body")["text"], "修改");
    assert_eq!(find(&applied, "caption")["text"], "新标注");
    assert_eq!(find(&applied, "connection")["startArrowhead"], "bar");
    assert_eq!(find(&applied, "connection")["endArrowhead"], Value::Null);
    assert_eq!(find(&applied, "connection")["x"].as_f64(), Some(190.));
    assert_eq!(find(&applied, "a")["customData"]["foreign"]["nested"], true);
    assert_eq!(find(&applied, "brush"), find(&drawing(), "brush"));
}

#[test]
fn canvas_roundtrip_retains_absence_preset_extensions_and_native_edits() {
    for s in [
        "{}",
        r#"{"nodes":[]}"#,
        r#"{"edges":[]}"#,
        r#"{"runeInk":[],"plugin":2}"#,
    ] {
        let c = Canvas::from_json(s).unwrap();
        assert_eq!(from_excalidraw(&to_excalidraw(&c).unwrap()).unwrap(), c);
    }
    let mut c = Canvas::from_json(include_str!("../../../examples/Studio.canvas")).unwrap();
    c.extra.insert("vendor".into(), json!({"enabled":true}));
    c.nodes_mut()[1]
        .extra
        .insert("lockImage".into(), json!(true));
    c.nodes_mut()[2].color = Some("6".parse().unwrap());
    c.edges_mut()[0].id = c.nodes()[1].id.clone();
    c.edges_mut()[1].from_side = None;
    c.edges_mut()[1].to_side = None;
    let mut ex = parse(&to_excalidraw(&c).unwrap());
    assert_eq!(from_excalidraw(&ex.to_string()).unwrap(), c);
    ex.as_object_mut().unwrap().shift_remove("runeCanvas");
    let b = ex["elements"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|v| v["id"] == "brief")
        .unwrap();
    b["originalText"] = json!("外部编辑");
    b["text"] = json!("外部编辑");
    b["x"] = json!(500.);
    b["strokeColor"] = json!("#aa12ef");
    let changed = from_excalidraw(&ex.to_string()).unwrap();
    assert_eq!(changed.extra, c.extra);
    assert_eq!(changed.nodes()[3].x, 500);
    assert_eq!(
        changed.nodes()[3].color.as_ref().unwrap().as_str(),
        "#aa12ef"
    );
    assert!(matches!(&changed.nodes()[3].kind,NodeKind::Text{text} if text=="外部编辑"));
}

#[test]
fn native_pressure_and_brush_parameters_survive_canvas_roundtrip() {
    let mut c = Canvas::default();
    let samples = vec![
        Sample {
            x: 11.01,
            y: -4.903,
            time: 0.151,
            pressure: Some(0.15),
        },
        Sample {
            x: 12.301,
            y: 44.5,
            time: 0.159,
            pressure: None,
        },
        Sample {
            x: 34.6,
            y: 72.6,
            time: 0.19,
            pressure: Some(0.75),
        },
    ];
    let stroke = Stroke::new("first", Brush::Pencil, "#9824aa", 8.63, 0.56, samples);
    ink::write(&mut c, &[stroke]).unwrap();
    let ex = to_excalidraw(&c).unwrap();
    assert_eq!(parse(&ex)["elements"][0]["type"], "freedraw");
    assert_eq!(from_excalidraw(&ex).unwrap(), c);
}

#[test]
fn generated_shapes_keep_negative_direction_and_labels() {
    let mut c = Canvas::default();
    c.nodes_mut()
        .push(make_shape("a", "arrow", 120, 55, -40, -10, "#199933"));
    c.nodes_mut()
        .push(make_shape("b", "diamond", 10, 100, 60, 80, "#abc"));
    c.nodes_mut()[1].kind = NodeKind::Text {
        text: "标签".to_owned(),
    };
    let ex = to_excalidraw(&c).unwrap();
    assert_eq!(from_excalidraw(&ex).unwrap(), c);
    assert_eq!(find(&parse(&ex), "a")["points"][1], json!([-40, -10]));
}

#[test]
fn shared_image_and_frame_background_are_embedded_once_and_remapped() {
    let mut c = Canvas::default();
    c.nodes_mut().push(Node::new(
        "frame",
        0,
        0,
        500,
        500,
        NodeKind::Group {
            label: None,
            background: Some("media/p.PNG".into()),
            background_style: None,
        },
    ));
    c.nodes_mut().push(Node::new(
        "im",
        0,
        0,
        200,
        100,
        NodeKind::File {
            file: "media/p.PNG".into(),
            subpath: None,
        },
    ));
    let mut reads = 0;
    let ex = to_excalidraw_with_images(&c, |_| {
        reads += 1;
        Ok(Some(vec![0, 1, 2]))
    })
    .unwrap();
    assert_eq!(reads, 1);
    let mut c = from_excalidraw(&ex).unwrap();
    assert_eq!(c.nodes().len(), 2);
    assert_eq!(
        embedded_images(&c).unwrap(),
        vec![("media/p.PNG".to_owned(), vec![0, 1, 2])]
    );
    strip_embedded_images(&mut c);
    assert!(embedded_images(&c).unwrap().is_empty());
    remap_images(
        &mut c,
        &HashMap::from([("media/p.PNG".into(), "new.png".into())]),
    );
    c.nodes_mut()[1].kind = NodeKind::File {
        file: "new.png".into(),
        subpath: None,
    };
    let ex = to_excalidraw_with_images(&c, |name| Ok((name == "new.png").then(|| vec![2, 3, 4])))
        .unwrap();
    assert_eq!(
        parse(&ex)["files"]["rune-0"]["dataURL"],
        "data:image/png;base64,AgME"
    );
}

#[test]
fn malformed_inputs_are_reported_without_untrusted_file_access() {
    for s in [
        "{}",
        r#"{"type":"excalidraw","elements":{}}"#,
        r#"{"type":"excalidraw","elements":[{"id":"a","type":"line"},{"id":"a","type":"ellipse"}]}"#,
    ] {
        assert!(from_excalidraw(s).is_err());
    }
    let mut c = Canvas::default();
    c.edges_mut().push(Edge::new("e", "n", "n"));
    assert!(to_excalidraw(&c).is_err());
    let mut scene = drawing();
    scene["files"]["../x"]["dataURL"] = json!("data:text/plain;base64,AAEC");
    assert!(embedded_images(&from_excalidraw(&scene.to_string()).unwrap()).is_err());
}

#[test]
fn frame_children_are_placed_under_cards_on_import_and_before_frame_on_export() {
    let mut c = Canvas::default();
    c.nodes_mut().push(Node::new(
        "g",
        0,
        0,
        300,
        300,
        NodeKind::Group {
            label: Some("分组".into()),
            background: None,
            background_style: None,
        },
    ));
    c.nodes_mut()
        .push(make_shape("n", "rectangle", 40, 40, 160, 120, "#998877"));
    let ex = parse(&to_excalidraw(&c).unwrap());
    assert_eq!(ex["elements"][0]["id"], "n");
    assert_eq!(ex["elements"][0]["frameId"], "g");
    assert_eq!(ex["elements"][1]["id"], "g");
    assert_eq!(from_excalidraw(&ex.to_string()).unwrap(), c);
    let mut native = ex;
    native.as_object_mut().unwrap().shift_remove("runeCanvas");
    for e in native["elements"].as_array_mut().unwrap() {
        e.as_object_mut().unwrap().shift_remove("customData");
    }
    let restored = from_excalidraw(&native.to_string()).unwrap();
    assert_eq!(restored.nodes()[0].id, "g");
    assert_eq!(parse(&to_excalidraw(&restored).unwrap()), native);
}

#[test]
fn reconnecting_copying_and_deleting_update_reverse_bindings() {
    let mut c = from_excalidraw(&drawing().to_string()).unwrap();
    let mut duplicate = c.nodes()[1].clone();
    duplicate.id = "copy".into();
    duplicate.x = 240;
    c.nodes_mut().push(duplicate);
    c.edges_mut()[0].from_node = "copy".into();
    let ex = parse(&to_excalidraw(&c).unwrap());
    assert_eq!(find(&ex, "a")["boundElements"].as_array().unwrap().len(), 1);
    let links = find(&ex, "copy")["boundElements"].as_array().unwrap();
    assert_eq!(links.len(), 2);
    let caption = links.iter().find(|l| l["type"] == "text").unwrap()["id"]
        .as_str()
        .unwrap();
    assert_ne!(caption, "body");
    assert_eq!(find(&ex, caption)["containerId"], "copy");
    assert_eq!(find(&ex, "connection")["startBinding"]["elementId"], "copy");
    let mut changed = from_excalidraw(&ex.to_string()).unwrap();
    changed.edges_mut().clear();
    let removed = parse(&to_excalidraw(&changed).unwrap());
    assert!(
        find(&removed, "b")["boundElements"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn external_style_updates_survive_another_roundtrip() {
    let mut c = Canvas::default();
    c.nodes_mut()
        .push(make_shape("a", "rectangle", 10, 20, 30, 40, "#123456"));
    let mut ex = parse(&to_excalidraw(&c).unwrap());
    let shape = &mut ex["elements"][0];
    shape["fillStyle"] = json!("zigzag");
    shape["angle"] = json!(0.675);
    shape["customData"]["foreign"] = json!("third party");
    let restored = from_excalidraw(&ex.to_string()).unwrap();
    let raw = element(&restored.nodes()[0]).unwrap();
    assert_eq!(raw["angle"], 0.675);
    assert!(raw["customData"].get("runeCanvas").is_none());
    assert_eq!(raw["customData"]["foreign"], "third party");
    let saved = parse(&to_excalidraw(&restored).unwrap());
    assert_eq!(saved["elements"][0]["fillStyle"], "zigzag");
    assert_eq!(from_excalidraw(&saved.to_string()).unwrap(), restored);
}

#[test]
fn new_blank_cards_and_third_party_paths_survive_browser_edits() {
    let mut c = Canvas::default();
    for name in ["a", "b"] {
        c.nodes_mut().push(Node::new(
            name,
            if name == "a" { 0 } else { 300 },
            0,
            120,
            100,
            NodeKind::Text {
                text: String::new(),
            },
        ));
    }
    c.edges_mut().push(Edge::new("wire", "a", "b"));
    let mut external = parse(&to_excalidraw(&c).unwrap());
    assert_eq!(find(&external, "a")["type"], "rectangle");
    assert_eq!(from_excalidraw(&external.to_string()).unwrap(), c);
    external["appState"]["viewBackgroundColor"] = json!("#ffeeaa");
    external["elements"][2]["endArrowhead"] = json!("circle");
    external["elements"][2]["points"] = json!([[0, 0], [40, 36], [180, 0]]);
    let revised = from_excalidraw(&external.to_string()).unwrap();
    let emitted = parse(&to_excalidraw(&revised).unwrap());
    assert_eq!(emitted["appState"]["viewBackgroundColor"], "#ffeeaa");
    assert_eq!(find(&emitted, "wire")["endArrowhead"], "circle");
    assert_eq!(find(&emitted, "wire")["points"][1], json!([40.0, 36.0]));
}

#[test]
fn csm_edges_ink_groups_centered_shape_text_and_v05_meta_roundtrip() {
    let mut c = Canvas::default();
    c.extra.insert("runeTheme".into(), json!("blueprint"));

    // 1. 闭合图形居中多行文字（矩形）与隐藏/折叠元数据
    let mut rect = make_shape("box1", "rectangle", 0, 0, 220, 120, "#22675e");
    rect.kind = NodeKind::Text {
        text: "居中标题\n第二行内容".into(),
    };
    let mut hidden_card = Node::new(
        "card2",
        360,
        20,
        180,
        100,
        NodeKind::Text {
            text: "隐藏节点".into(),
        },
    );
    hidden_card.extra.insert("runeHidden".into(), json!(true));
    let mut folded_group = Node::new(
        "grp1",
        -40,
        -60,
        300,
        240,
        NodeKind::Group {
            label: Some("折叠组".into()),
            background: None,
            background_style: None,
        },
    );
    folded_group
        .extra
        .insert("runeGroupFolded".into(), json!(true));
    c.nodes_mut().push(folded_group);
    c.nodes_mut().push(rect);
    c.nodes_mut().push(hidden_card);

    // 2. Canvas Style Menu 连线（折线 + 虚线 + 加粗 + 自定义字段）与波浪线
    let mut e1 = Edge::new("e1", "box1", "card2");
    e1.extra.insert("lineType".into(), json!("cs-line-elbow"));
    e1.extra.insert("lineStyle".into(), json!("cs-line-dashed"));
    e1.extra.insert("lineThickness".into(), json!("cs-line-thick"));
    e1.extra.insert("customGlow".into(), json!("cs-neon"));
    let mut e2 = Edge::new("e2", "card2", "box1");
    e2.extra.insert("lineType".into(), json!("cs-line-wavy"));
    e2.extra.insert("lineStyle".into(), json!("cs-line-dotted"));
    e2.extra
        .insert("lineThickness".into(), json!("cs-line-thicker"));
    c.edges_mut().push(e1);
    c.edges_mut().push(e2);

    // 3. 笔迹无边框组合（groupId）与隐藏笔迹（hidden）
    let s1 = ink::Stroke::new(
        "st1",
        ink::Brush::Pen,
        "#22675e",
        4.0,
        1.0,
        vec![
            ink::Sample { x: 10., y: 10., pressure: Some(0.5), time: 0.0 },
            ink::Sample { x: 80., y: 30., pressure: Some(0.6), time: 0.1 },
        ],
    )
    .with_meta(Some("ink-grp-42".into()), false);
    let s2 = ink::Stroke::new(
        "st2",
        ink::Brush::Pen,
        "#d45151",
        4.0,
        1.0,
        vec![
            ink::Sample { x: 20., y: 40., pressure: Some(0.5), time: 0.0 },
            ink::Sample { x: 90., y: 60., pressure: Some(0.6), time: 0.1 },
        ],
    )
    .with_meta(Some("ink-grp-42".into()), true);
    ink::write(&mut c, &[s1.clone(), s2.clone()]).unwrap();

    // 导出为 Excalidraw 并核验原生属性映射
    let raw = parse(&to_excalidraw(&c).unwrap());
    let box_el = find(&raw, "box1");
    let bound_id = box_el["boundElements"][0]["id"].as_str().unwrap();
    let label_el = find(&raw, bound_id);
    assert_eq!(label_el["containerId"], "box1");
    assert_eq!(label_el["textAlign"], "center");
    assert_eq!(label_el["verticalAlign"], "middle");
    assert_eq!(label_el["originalText"], "居中标题\n第二行内容");

    let arrow1 = find(&raw, "e1");
    assert_eq!(arrow1["elbowed"], true);
    assert_eq!(arrow1["strokeStyle"], "dashed");
    assert_eq!(arrow1["strokeWidth"], 3.0);

    let arrow2 = find(&raw, "e2");
    assert_eq!(arrow2["strokeStyle"], "dotted");
    assert_eq!(arrow2["strokeWidth"], 4.5);
    assert!(arrow2["points"].as_array().unwrap().len() > 6, "波浪线导出应包含多点波浪采样");

    assert_eq!(find(&raw, "st1")["groupIds"], json!(["ink-grp-42"]));
    assert_eq!(find(&raw, "st2")["groupIds"], json!(["ink-grp-42"]));

    // 反向导入回 Canvas，全部属性与元数据无损还原
    let back = from_excalidraw(&raw.to_string()).unwrap();
    assert_eq!(back.extra.get("runeTheme"), Some(&json!("blueprint")));
    assert_eq!(
        back.nodes()[0].extra.get("runeGroupFolded"),
        Some(&json!(true))
    );
    assert_eq!(back.nodes()[2].extra.get("runeHidden"), Some(&json!(true)));
    assert_eq!(back.edges()[0].extra.get("lineType"), Some(&json!("cs-line-elbow")));
    assert_eq!(back.edges()[0].extra.get("lineStyle"), Some(&json!("cs-line-dashed")));
    assert_eq!(back.edges()[0].extra.get("lineThickness"), Some(&json!("cs-line-thick")));
    assert_eq!(back.edges()[0].extra.get("customGlow"), Some(&json!("cs-neon")));
    assert_eq!(back.edges()[1].extra.get("lineType"), Some(&json!("cs-line-wavy")));

    let back_strokes = ink::read(&back).unwrap();
    assert_eq!(back_strokes.len(), 2);
    assert_eq!(back_strokes[0].group_id.as_deref(), Some("ink-grp-42"));
    assert!(!back_strokes[0].hidden);
    assert_eq!(back_strokes[1].group_id.as_deref(), Some("ink-grp-42"));
    assert!(back_strokes[1].hidden);

    // 清空闭合图形文字后再导出，不应残留绑定文本
    let mut cleared = back.clone();
    cleared.nodes_mut()[1].kind = NodeKind::Text {
        text: String::new(),
    };
    let raw_cleared = parse(&to_excalidraw(&cleared).unwrap());
    let box_cleared = find(&raw_cleared, "box1");
    let has_text_bound = box_cleared["boundElements"]
        .as_array()
        .is_some_and(|arr| arr.iter().any(|b| b["type"] == "text"));
    assert!(!has_text_bound, "清空图形文字后应移除 boundElements 中的文本引用");
}
