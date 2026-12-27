use animation::Point;
use canvas_schema::{Canvas, Edge, End, Node, NodeKind};
use scene::Scene;

fn original() -> Scene {
    Scene::new(Canvas::from_json(r##"{
        "plugin": {"value": [null, 4]},
        "nodes":[
            {"id":"pre","type":"link","x":-200,"y":0,"width":100,"height":80,"url":"https://example.org"},
            {"id":"g","type":"group","x":0,"y":0,"width":400,"height":400,"background":"wall.png","x-plugin":"group"},
            {"id":"h","type":"group","x":20,"y":60,"width":200,"height":240,"label":"子组"},
            {"id":"txt","type":"text","x":40,"y":140,"width":100,"height":80,"text":"旧标题","x-plugin":{"y":20}},
            {"id":"file","type":"file","x":260,"y":100,"width":120,"height":160,"file":"note.md","subpath":"#注释"},
            {"id":"post","type":"text","x":640,"y":0,"width":200,"height":80,"text":"尾"}
        ],
        "edges":[
            {"id":"e1","fromNode":"txt","toNode":"file","fromSide":"right","toEnd":"none","x-plugin":["a",1]},
            {"id":"e2","fromNode":"file","toNode":"post","label":"外部"},
            {"id":"e3","fromNode":"pre","toNode":"txt"},
            {"id":"e4","fromNode":"g","toNode":"post"}
        ]
    }"##).unwrap())
}

fn order(scene: &Scene) -> Vec<&str> {
    scene.canvas.nodes().iter().map(|n| n.id.as_str()).collect()
}

fn nested() -> Scene {
    let mut scene = original();
    scene.toggle_group(2);
    scene.toggle_group(1);
    scene.tick(2.);
    scene.select(1);
    scene
}

#[test]
fn deleting_folded_group_releases_contents_but_preserves_subgroup_and_attachment() {
    let mut s = nested();
    let before = s.canvas.clone();
    assert!(s.delete_selected());
    assert_eq!(order(&s), ["pre", "h", "txt", "file", "post"]);
    assert!(s.collapsed(1) && s.hidden(2) && !s.hidden(3));
    assert_eq!(s.canvas.edges(), &before.edges()[..3]);
    assert_eq!(s.canvas.nodes()[3], before.nodes()[4]);
    assert_eq!(s.index_of("file"), Some(3));
    assert_eq!(s.index_of("g"), None);
    let deleted = s.canvas.clone();
    assert!(s.undo());
    assert_eq!(s.canvas, before);
    assert!(s.selected(1) && s.collapsed(1) && s.collapsed(2) && s.hidden(2));
    assert!(s.redo());
    assert_eq!(s.canvas, deleted);
    assert!(s.collapsed(1) && s.hidden(2));
}

#[test]
fn select_all_and_delete_restores_disjoint_indices_order_and_nonincident_edges() {
    let mut s = original();
    s.toggle_group(2);
    let before = s.canvas.clone();
    s.select_all();
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [0, 1, 2, 4, 5]);
    assert!(s.delete_selected());
    assert_eq!(order(&s), ["txt"]);
    assert!(s.canvas.edges().is_empty() && !s.hidden(0));
    assert!(s.undo());
    assert_eq!(s.canvas, before);
    s.toggle_group(2);
    s.select(3);
    assert!(s.delete_selected());
    assert_eq!(
        s.canvas.edges(),
        [before.edges()[1].clone(), before.edges()[3].clone()]
    );
    assert!(s.undo());
    assert_eq!(s.canvas, before);
}

#[test]
fn duplicate_folded_group_copies_only_internal_edges_with_new_ids_and_all_metadata() {
    let mut s = nested();
    let before = s.canvas.clone();
    assert!(s.duplicate_selected());
    let after = s.canvas.clone();
    after.validate().unwrap();
    assert_eq!(after.nodes().len(), 10);
    assert_eq!(after.edges().len(), 5);
    assert_eq!(after.extra, before.extra);
    for i in 0..4 {
        let a = &before.nodes()[i + 1];
        let b = &after.nodes()[i + 6];
        assert_ne!(a.id, b.id);
        assert_eq!(a.extra, b.extra);
        assert_eq!(a.kind, b.kind);
        assert_eq!((b.x, b.y), (a.x + 40, a.y + 40));
    }
    let edge = &after.edges()[4];
    assert_eq!(edge.from_node, after.nodes()[8].id);
    assert_eq!(edge.to_node, after.nodes()[9].id);
    assert_eq!(edge.extra, before.edges()[0].extra);
    assert_eq!(edge.to_end, Some(End::None));
    assert!(s.selected(6) && s.collapsed(6) && s.collapsed(7) && s.hidden(8) && s.hidden(9));
    assert!(s.undo());
    assert_eq!(s.canvas, before);
    assert!(s.selected(1));
    assert!(s.redo());
    assert_eq!(s.canvas, after);
    s.toggle_group(6);
    assert!(s.collapsed(7) && !s.hidden(7) && s.hidden(8) && !s.hidden(9));
    assert!(s.collapsed(1) && s.hidden(2));
}

#[test]
fn clipboard_keeps_ids_unique_repeatedly_and_restores_absent_arrays() {
    let clip = nested().copy_selection().unwrap();
    let mut s = Scene::default();
    assert!(!s.paste(&clip, Point::new(f64::NAN, 1.)));
    assert!(s.paste(&clip, Point::new(100., 200.)));
    assert_eq!((s.canvas.nodes()[0].x, s.canvas.nodes()[0].y), (-100, 0));
    let once = s.canvas.clone();
    assert!(s.paste(&clip, Point::new(-200., -400.)));
    s.canvas.validate().unwrap();
    assert_eq!((s.canvas.nodes().len(), s.canvas.edges().len()), (8, 2));
    assert!(s.undo());
    assert_eq!(s.canvas, once);
    assert!(s.undo());
    assert_eq!(s.canvas, Canvas::default());
    assert!(s.redo());
    assert_eq!(s.canvas, once);
}

#[test]
fn layer_change_preserves_subtree_order_index_selection_folds_and_edge_targets() {
    let mut s = nested();
    let before = s.canvas.clone();
    assert!(s.bring_to_front());
    assert_eq!(order(&s), ["pre", "post", "g", "h", "txt", "file"]);
    assert!(s.selected(2) && s.collapsed(2) && s.hidden(3) && s.collapsed(3));
    assert_eq!(s.index_of("txt"), Some(4));
    assert!(s.edge(0).is_none() && s.edge(1).is_some());
    assert!(!s.bring_to_front());
    assert!(s.send_to_back());
    assert_eq!(order(&s), ["g", "h", "txt", "file", "pre", "post"]);
    assert_eq!(s.canvas.edges(), before.edges());
    assert!(s.undo() && s.undo());
    assert_eq!(s.canvas, before);
    assert!(s.redo() && s.redo());
    assert!(s.selected(0) && s.collapsed(0) && s.hidden(1));
}

#[test]
fn marquee_group_and_link_title_commands_are_reversible_without_losing_namespace() {
    let mut s = original();
    let before = s.canvas.clone();
    s.down(Point::new(-60., -40.), 1., false);
    s.up(Point::new(420., 404.), 1.);
    assert!(s.group_selected());
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [1]);
    assert!(s.rect(1).contains_rect(s.rect(2)));
    assert!(s.set_title(1, "场景".into()));
    assert!(s.set_title(0, "https://example.com".into()));
    assert!(s.set_title(4, "新标题".into()));
    assert!(!s.set_title(5, "不得覆盖文件路径".into()));
    assert!(s.set_color(Some("#123456".parse().unwrap())));
    assert_eq!(
        s.canvas.nodes()[1].color.as_ref().unwrap().as_str(),
        "#123456"
    );
    assert_eq!(s.canvas.nodes()[2].color, None);
    let after = s.canvas.clone();
    for _ in 0..5 {
        assert!(s.undo());
    }
    assert_eq!(s.canvas, before);
    assert!(!s.can_undo() && s.can_redo());
    for _ in 0..5 {
        assert!(s.redo());
    }
    assert_eq!(s.canvas, after);
    assert!(!s.can_redo());
}

#[test]
fn curve_click_label_color_ends_and_deletion_undo_redo_preserve_implicit_defaults() {
    let mut s = original();
    let before = s.canvas.clone();
    let p = s.edge(0).unwrap().sample(0.7);
    assert_eq!(s.hit_edge(p, 1.0), Some(0));
    s.down(p, 1.0, false);
    assert!(!s.up(p, 1.0));
    assert_eq!(s.selected_edge(), Some(0));
    assert!(s.selected_indices().next().is_none());
    assert!(s.set_edge_label(Some("连线".into())));
    assert!(s.set_edge_ends(Some(End::Arrow), None));
    assert!(s.set_color(Some("5".parse().unwrap())));
    assert!(!s.set_edge_label(Some("连线".into())));
    assert!(s.delete_selected() && s.selected_edge().is_none());
    let after = s.canvas.clone();
    assert!(s.undo());
    assert_eq!(s.selected_edge(), Some(0));
    assert_eq!(s.canvas.edges()[0].from_end, Some(End::Arrow));
    assert_eq!(s.canvas.edges()[0].to_end, None);
    assert_eq!(s.canvas.edges()[0].label.as_deref(), Some("连线"));
    assert!(s.undo() && s.undo() && s.undo());
    assert_eq!(s.canvas, before);
    assert!(s.redo() && s.redo() && s.redo() && s.redo());
    assert_eq!(s.canvas, after);
}

#[test]
fn click_tolerance_scales_with_zoom_and_cancel_restores_edge_selection() {
    let mut scene = Scene::default();
    for x in [0, 400] {
        scene.add(Node::new(
            x.to_string(),
            x,
            0,
            100,
            80,
            NodeKind::Text {
                text: String::new(),
            },
        ));
    }
    scene.canvas.edges_mut().push(Edge::new("wire", "0", "400"));
    let p = Point::new(250., 45.);
    assert_eq!(scene.hit_edge(p, 1.), Some(0));
    assert_eq!(scene.hit_edge(p, 2.), None);
    scene.select_edge(0);
    scene.down(Point::new(40., 40.), 1., false);
    assert_eq!(scene.selected_edge(), None);
    scene.cancel();
    assert_eq!(scene.selected_edge(), Some(0));
}

#[test]
fn geometry_history_replays_across_layer_changes_and_new_operation_invalidates_redo() {
    let mut s = original();
    let before = s.canvas.clone();
    s.down(Point::new(690., 40.), 1., false);
    assert!(s.up(Point::new(750., 100.), 1.));
    assert!(s.send_to_back());
    let after = s.canvas.clone();
    assert!(s.undo() && s.undo());
    assert_eq!(s.canvas, before);
    assert!(s.redo() && s.redo());
    assert_eq!(s.canvas, after);
    assert!(s.undo());
    s.select(5);
    assert!(s.set_color(Some("2".parse().unwrap())));
    assert!(!s.redo());
}

#[test]
fn native_route_and_hit_test_share_the_same_rounded_elbow_and_negative_span() {
    let canvas = Canvas::from_json(
        r#"{
        "nodes":[
            {"id":"a","type":"text","x":0,"y":100,"width":100,"height":80,"text":""},
            {"id":"b","type":"text","x":420,"y":0,"width":100,"height":80,"text":""}
        ],
        "edges":[{"id":"arrow","fromNode":"a","toNode":"b",
            "excalidraw":{"type":"arrow","elbowed":true,"roundness":{"type":3},
                "points":[[0,0],[100,0],[100,-40],[160,-40]]}
        }]
    }"#,
    )
    .unwrap();
    let scene = Scene::new(canvas);
    let edge = &scene.canvas.edges()[0];
    let curve = scene.edge(0).unwrap();
    let route = scene.native_route(edge, curve).unwrap();
    assert_eq!(route[0], curve.start);
    assert_eq!(route.last().copied(), Some(curve.end));
    assert!(route.len() > 4 && route.contains(&Point::new(288., 140.)));
    assert_eq!(scene.hit_edge(Point::new(300., 90.), 1.), Some(0));
    assert_eq!(scene.hit_edge(curve.sample(0.5), 1.), None);
}

#[test]
fn native_route_preserves_detour_on_an_axis_with_zero_span() {
    let canvas = Canvas::from_json(
        r#"{
        "nodes":[
            {"id":"a","type":"text","x":0,"y":0,"width":100,"height":80,"text":""},
            {"id":"b","type":"text","x":300,"y":0,"width":100,"height":80,"text":""}
        ],
        "edges":[{"id":"line","fromNode":"a","toNode":"b",
            "excalidraw":{"type":"line","points":[[10,10],[60,130],[110,10]]}
        }]
    }"#,
    )
    .unwrap();
    let scene = Scene::new(canvas);
    let path = scene
        .native_route(&scene.canvas.edges()[0], scene.edge(0).unwrap())
        .unwrap();
    assert_eq!(
        path,
        [
            Point::new(100., 40.),
            Point::new(200., 160.),
            Point::new(300., 40.)
        ]
    );
    assert_eq!(scene.hit_edge(Point::new(200., 160.), 2.), Some(0));
}

#[test]
fn live_edit_produces_one_history_entry_after_composition() {
    let mut s = Scene::default();
    let i = s.add(Node::new(
        "note",
        0,
        0,
        200,
        60,
        NodeKind::Text {
            text: String::new(),
        },
    ));
    assert!(!s.remember_text(i, String::new()));
    let NodeKind::Text { text } = &mut s.canvas.nodes_mut()[i].kind else {
        unreachable!()
    };
    text.push_str("编辑");
    text.push_str("内容");
    assert!(s.remember_text(i, String::new()));
    let edited = s.canvas.clone();
    assert!(s.undo());
    assert!(matches!(&s.canvas.nodes()[i].kind, NodeKind::Text { text } if text.is_empty()));
    assert!(s.undo());
    assert_eq!(s.canvas, Canvas::default());
    assert!(s.redo() && s.redo());
    assert_eq!(s.canvas, edited);
}

#[test]
fn replacement_keeps_indices_selection_and_edges_across_page_and_source_edits() {
    let mut s = original();
    s.select_all();
    let selected = s.selected_indices().collect::<Vec<_>>();
    let before = s.canvas.clone();
    let mut file = s.canvas.nodes()[3].clone();
    file.kind = NodeKind::File {
        file: "说明.pdf".into(),
        subpath: Some("#page=2".into()),
    };
    file.width = 420;
    file.height = 560;
    file.extra.insert("page".into(), 2.into());
    assert!(s.replace_node(3, file.clone()));
    let after = s.canvas.clone();
    assert_eq!(s.index_of("txt"), Some(3));
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), selected);
    assert_eq!(after.nodes()[3], file);
    assert_eq!(after.edges(), before.edges());
    assert!(s.undo());
    assert_eq!(s.canvas, before);
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), selected);
    assert!(s.redo());
    assert_eq!(s.canvas, after);

    s.select_edge(0);
    let mut source = file;
    source.kind = NodeKind::Text {
        text: "嵌入源码".into(),
    };
    assert!(s.replace_node(3, source.clone()));
    assert_eq!(s.selected_edge(), Some(0));
    assert!(s.undo());
    assert_eq!(s.canvas, after);
    assert_eq!(s.selected_edge(), Some(0));
    assert!(s.redo());
    assert_eq!(s.canvas.nodes()[3], source);
}

#[test]
fn failed_or_redundant_replacement_preserves_redo_and_document() {
    let mut s = original();
    let before = s.canvas.clone();
    let original = before.nodes()[4].clone();
    let mut updated = original.clone();
    updated.extra.insert("page".into(), 3.into());
    assert!(s.replace_node(4, updated.clone()));
    assert!(s.undo());
    assert!(!s.replace_node(4, original.clone()));
    assert!(!s.replace_node(5, updated.clone()));
    assert!(!s.replace_node(usize::MAX, updated.clone()));
    s.down(Point::new(300., 170.), 1., false);
    assert!(!s.replace_node(4, updated.clone()));
    s.cancel();
    let mut invalid = original.clone();
    invalid.kind = NodeKind::File {
        file: "file.pdf".into(),
        subpath: Some("page=1".into()),
    };
    assert!(!s.replace_node(4, invalid));
    let mut conflict = original;
    conflict.extra.insert("file".into(), 1.into());
    assert!(!s.replace_node(4, conflict));
    assert_eq!(s.canvas, before);
    assert!(s.redo());
    assert_eq!(s.canvas.nodes()[4], updated);
}

#[test]
fn replacing_a_folded_group_releases_contents_and_undo_restores_the_fold_tree() {
    let mut s = nested();
    let mut node = s.canvas.nodes()[1].clone();
    node.kind = NodeKind::Text {
        text: "替换".into(),
    };
    assert!(s.replace_node(1, node));
    assert!(s.selected(1) && !s.collapsed(1) && !s.hidden(2));
    assert!(s.collapsed(2) && s.hidden(3));
    assert!(s.undo());
    assert!(s.selected(1) && s.collapsed(1) && s.hidden(2));
    assert!(s.redo());
    assert!(!s.hidden(2) && s.collapsed(2) && s.hidden(3));
}

#[test]
fn geometry_batch_is_one_step_and_keeps_folds_selection_and_links() {
    let mut s = nested();
    let before = s.canvas.clone();
    let changes = [
        (1, [120, -52, 600, 480]),
        (2, [140, 8, 200, 240]),
        (3, [160, 88, 150, 86]),
        (4, [380, 48, 120, 160]),
    ];
    let mut expected = before.clone();
    for (i, [x, y, width, height]) in changes {
        let n = &mut expected.nodes_mut()[i];
        (n.x, n.y, n.width, n.height) = (x, y, width, height);
    }
    let edge = s.edge(1).unwrap();
    assert!(s.apply_geometry(&changes));
    assert_eq!(s.canvas, expected);
    assert!(s.selected(1) && s.collapsed(1) && s.hidden(2) && s.hidden(4));
    let routed = s.edge(1).unwrap();
    assert_ne!(routed.start, edge.start);
    assert_eq!(routed.start, s.rect(1).anchor(routed.from_side));
    assert_eq!(routed.end, s.rect(5).anchor(routed.to_side));
    assert!(s.undo() && !s.can_undo());
    assert_eq!(s.canvas, before);
    assert_eq!(s.edge(1), Some(edge));
    assert!(s.selected(1) && s.hidden(2));
    assert!(s.redo() && !s.can_redo());
    assert_eq!(s.canvas, expected);
    s.toggle_group(1);
    assert!(s.collapsed(2) && s.hidden(3) && !s.hidden(4));
}

#[test]
fn geometry_rejects_bad_batches_atomically_and_keeps_redo() {
    let mut s = original();
    s.select_edge(1);
    let before = s.canvas.clone();
    let first = (1, [50, 50, 300, 300]);
    assert!(s.apply_geometry(&[first]));
    assert_eq!(s.selected_edge(), Some(1));
    assert!(s.undo());
    assert!(!s.apply_geometry(&[]));
    assert!(!s.apply_geometry(&[(1, [0, 0, 400, 400])]));
    for bad in [
        (usize::MAX, [20, 30, 40, 50]),
        (0, [20, 30, 40, 50]),
        (1, [20, 30, 40, 50]),
        (2, [1, 2, -1, 10]),
        (2, [1, 2, 1, 0]),
        (2, [i64::MAX, 2, 1, 1]),
        (2, [0, 1, 1, i64::MAX]),
    ] {
        assert!(!s.apply_geometry(&[first, bad]));
        assert_eq!(s.canvas, before);
        assert_eq!(s.selected_edge(), Some(1));
        assert!(s.can_redo() && !s.can_undo());
    }
    assert!(s.redo());
    assert_eq!(s.canvas.nodes()[1].width, 300);
}

#[test]
fn ungroup_removes_only_chosen_frames_and_their_own_edges() {
    let mut s = nested();
    s.canvas.edges_mut().extend([
        Edge::new("in", "pre", "g"),
        Edge::new("hidden", "h", "post"),
    ]);
    let tap = Point::new(-150., 40.);
    s.down(tap, 1., true);
    s.up(tap, 1.);
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [0, 1]);
    let before = s.canvas.clone();
    assert!(s.ungroup_selected());
    s.canvas.validate().unwrap();
    assert_eq!(order(&s), ["pre", "h", "txt", "file", "post"]);
    assert!(s.collapsed(1) && s.hidden(2) && !s.hidden(3));
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [0, 1, 3]);
    assert_eq!(s.canvas.edges()[..3], before.edges()[..3]);
    assert_eq!(s.canvas.edges()[3..], before.edges()[5..]);
    assert_eq!(s.canvas.nodes()[1..], before.nodes()[2..]);
    let after = s.canvas.clone();
    assert!(s.undo() && !s.can_undo());
    assert_eq!(s.canvas, before);
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [0, 1]);
    assert!(s.hidden(2) && s.collapsed(2) && s.collapsed(1));
    assert!(s.redo());
    assert_eq!(s.canvas, after);
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [0, 1, 3]);
}

#[test]
fn ungroup_multiple_levels_does_not_delete_selected_children() {
    let mut s = original();
    s.select_all();
    let before = s.canvas.clone();
    assert!(s.ungroup_selected());
    assert_eq!(order(&s), ["pre", "txt", "file", "post"]);
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [0, 1, 2, 3]);
    assert_eq!(s.canvas.edges(), &before.edges()[..3]);
    assert!(!s.ungroup_selected());
    assert!(s.undo() && !s.can_undo());
    assert_eq!(s.canvas, before);
}

#[test]
fn select_contents_reveals_only_frozen_members_and_leaves_history_alone() {
    let mut s = nested();
    let late = s.add(Node::new(
        "late",
        34,
        304,
        64,
        60,
        NodeKind::Text {
            text: String::new(),
        },
    ));
    s.clear_history();
    s.select(1);
    let before = s.canvas.clone();
    assert!(s.select_contents());
    assert!(!s.collapsed(1) && s.collapsed(2) && s.hidden(3));
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [2, 4]);
    assert!(!s.selected(late));
    assert!(!s.select_contents());
    s.select(1);
    assert!(s.select_contents());
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [2, 4, late]);
    s.select(2);
    assert!(s.select_contents());
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [3]);
    assert!(!s.select_contents());
    assert!(!s.can_undo() && !s.can_redo());
    assert_eq!(s.canvas, before);
}

#[test]
fn group_operations_respect_empty_groups_edges_and_live_gestures() {
    let mut s = original();
    s.select_edge(1);
    assert!(!s.ungroup_selected() && !s.select_contents());
    assert_eq!(s.selected_edge(), Some(1));
    let before = s.canvas.clone();
    s.down(Point::new(10., 10.), 1., false);
    assert!(s.selected(1) && s.dragging());
    assert!(!s.apply_geometry(&[(2, [24, 36, 150, 250])]));
    assert!(!s.ungroup_selected() && !s.select_contents());
    assert!(s.dragging());
    s.cancel();
    assert_eq!(s.canvas, before);
    assert!(!s.can_undo());
    assert!(s.apply_geometry(&[(3, [440, 240, 100, 80])]));
    s.select(2);
    s.toggle_group(2);
    assert!(!s.select_contents());
    assert!(s.collapsed(2) && s.selected(2));
    assert!(s.undo());
    assert_eq!(s.canvas, before);
}

#[test]
fn axis_lock_aspect_resize_marquee_modes_and_port_reconnect_mods() {
    use scene::MarqueeMode;

    // 1. Shift 正交轴向锁定移动 & Shift 等比缩放
    let mut s = Scene::new(
        Canvas::from_json(
            r#"{
        "nodes":[
            {"id":"a","type":"text","x":0,"y":0,"width":200,"height":100,"text":"A"},
            {"id":"b","type":"text","x":350,"y":0,"width":100,"height":100,"text":"B"}
        ],
        "edges":[{"id":"e1","fromNode":"a","toNode":"b","fromSide":"right","toSide":"left"}]
    }"#,
        )
        .unwrap(),
    );
    s.snap.grid_snap = false;
    s.snap.snap_objects = false;
    s.select(0);
    s.down(Point::new(50., 50.), 1., false);
    s.set_drag_modifiers(false, true, false, false);
    s.move_to(Point::new(150., 80.), 1.);
    assert_eq!((s.canvas.nodes()[0].x, s.canvas.nodes()[0].y), (100, 0));
    s.cancel();

    // 等比缩放：200x100 (2:1) 拖动右下角 (200,100) -> (300,120)，X 轴变化 50%，保持 2:1 -> 300x150
    s.select(0);
    s.down(Point::new(200., 100.), 1., false);
    s.set_drag_modifiers(false, false, true, false);
    s.move_to(Point::new(300., 120.), 1.);
    assert_eq!(
        (s.canvas.nodes()[0].width, s.canvas.nodes()[0].height),
        (300, 150)
    );
    s.cancel();

    // 2. MarqueeMode 三档与 Alt 临时反转
    s.marquee_mode = MarqueeMode::Contain;
    s.down_with_mods(Point::new(-20., -20.), 1., false, false);
    s.move_to(Point::new(100., 50.), 1.);
    assert!(!s.marquee_intersect());
    assert!(s.selected_indices().next().is_none(), "完全包围模式不应选中仅相交的节点");
    // 按住 Alt 实时反转 -> 触碰相交选中节点 a
    s.set_drag_modifiers(false, false, false, true);
    s.move_to(Point::new(100., 50.), 1.);
    assert!(s.marquee_intersect());
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [0]);
    s.cancel();

    // 按方向模式：从右往左拖（dx < 0）触发相交选中，从左往右拖（dx > 0）完全包围
    s.marquee_mode = MarqueeMode::Direction;
    s.down_with_mods(Point::new(260., 140.), 1., false, false);
    s.move_to(Point::new(100., 50.), 1.);
    assert!(s.marquee_intersect());
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [0]);
    s.cancel();

    // 3. 端口重连仅 Shift (reconnect=true)，Ctrl (additive=true, reconnect=false) 新建连线而非重连
    s.select(0);
    let port_a_right = Point::new(200., 50.);
    s.down_with_mods(port_a_right, 1., true, false);
    s.move_to(Point::new(350., 50.), 1.);
    assert!(s.up(Point::new(350., 50.), 1.));
    assert_eq!(
        s.canvas.edges().len(),
        2,
        "Ctrl+拖已有端口（reconnect=false）应新建连线而非重连原边"
    );
    assert!(s.undo());
    assert_eq!(s.canvas.edges().len(), 1);
}

#[test]
fn eight_way_resize_supports_edges_and_corners_and_respects_mode() {
    let mut s = Scene::new(
        Canvas::from_json(
            r#"{
        "nodes":[
            {"id":"a","type":"text","x":100,"y":100,"width":200,"height":120,"text":"A"}
        ],
        "edges":[]
    }"#,
        )
        .unwrap(),
    );
    s.snap.grid_snap = false;
    s.snap.snap_objects = false;
    s.select(0);
    assert_eq!(s.resize_mode, scene::ResizeMode::All);

    // 拖动左上角 (100,100) 向左上移 (-40, -20) -> x=60, y=80, w=240, h=140
    assert_eq!(
        s.resize_handle_at(Point::new(100., 100.), 1.),
        Some((0, scene::ResizeEdge::Nw))
    );
    s.down(Point::new(100., 100.), 1., false);
    assert!(s.up(Point::new(60., 80.), 1.));
    let n = &s.canvas.nodes()[0];
    assert_eq!((n.x, n.y, n.width, n.height), (60, 80, 240, 140));
    assert!(s.undo());
    let n = &s.canvas.nodes()[0];
    assert_eq!((n.x, n.y, n.width, n.height), (100, 100, 200, 120));

    // 拖动上边非中点处 (130, 100) 向上移 30 -> y=70, h=150, x/w 不变
    assert_eq!(
        s.resize_handle_at(Point::new(130., 100.), 1.),
        Some((0, scene::ResizeEdge::N))
    );
    s.down(Point::new(130., 100.), 1., false);
    assert!(s.up(Point::new(150., 70.), 1.));
    let n = &s.canvas.nodes()[0];
    assert_eq!((n.x, n.y, n.width, n.height), (100, 70, 200, 150));

    // 拖动左边非中点处 (100, 95) 向右超过最小值 -> 钳制在 MIN_SIZE=16 且右边锚定 300
    s.down(Point::new(100., 95.), 1., false);
    assert!(s.up(Point::new(340., 95.), 1.));
    let n = &s.canvas.nodes()[0];
    assert_eq!((n.x, n.width), (284, 16));
    assert!(s.undo());

    // 四边中点仍优先作为连线端口，不被四边缩放抢占
    assert_eq!(s.resize_handle_at(Point::new(200., 70.), 1.), None);

    // 切换到 Corner 模式后，仅右下角可缩放
    s.resize_mode = scene::ResizeMode::Corner;
    assert_eq!(s.resize_handle_at(Point::new(100., 70.), 1.), None);
    assert_eq!(s.resize_handle_at(Point::new(130., 70.), 1.), None);
    assert_eq!(
        s.resize_handle_at(Point::new(300., 220.), 1.),
        Some((0, scene::ResizeEdge::Se))
    );
}

#[test]
fn delete_selected_with_contents_cascades_and_undoes_atomically() {
    let mut s = original();
    let before = s.canvas.clone();
    // 选中外层分组 g（包含子组 h、txt、file，不含外部 pre/post）
    let g = s.index_of("g").unwrap();
    s.select(g);
    let (changed, cascaded) = s.delete_selected_with_contents(true);
    assert!(changed);
    assert_eq!(cascaded, 3, "应级联删除 h、txt、file 共 3 个内部节点");
    assert_eq!(order(&s), ["pre", "post"]);
    assert!(s.canvas.edges().is_empty());
    assert!(s.undo());
    assert_eq!(s.canvas, before);

    // 关闭级联删除时仅删除分组框本身
    s.select(g);
    let (changed, cascaded) = s.delete_selected_with_contents(false);
    assert!(changed);
    assert_eq!(cascaded, 0);
    assert_eq!(order(&s), ["pre", "h", "txt", "file", "post"]);
    assert!(s.undo());

    // 已折叠的嵌套分组级联删除同样一并移除内部成员且可撤销
    let mut folded = nested();
    let (changed, cascaded) = folded.delete_selected_with_contents(true);
    assert!(changed && cascaded == 3);
    assert_eq!(order(&folded), ["pre", "post"]);
    assert!(folded.undo());
    assert_eq!(order(&folded), ["pre", "g", "h", "txt", "file", "post"]);
    assert!(folded.collapsed(1));
}
