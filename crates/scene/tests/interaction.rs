use animation::{Point, Side};
use canvas_schema::{Canvas, Edge, Node, NodeKind, Side as Port};
use scene::Scene;

fn text(id: &str, x: i64, y: i64) -> Node {
    Node::new(id, x, y, 100, 80, NodeKind::Text { text: id.into() })
}

fn group(id: &str, x: i64, y: i64, size: i64) -> Node {
    Node::new(
        id,
        x,
        y,
        size,
        size,
        NodeKind::Group {
            label: None,
            background: None,
            background_style: None,
        },
    )
}

fn board<const N: usize>(nodes: [Node; N]) -> Scene {
    let mut canvas = Canvas::default();
    canvas.nodes_mut().extend(nodes);
    Scene::new(canvas)
}

#[test]
fn nested_group_drag_moves_each_child_once_and_preserves_text_and_z_order() {
    let mut s = board([
        group("outer", 0, 0, 400),
        group("inner", 20, 20, 200),
        text("nested", 40, 40),
        text("outside", 320, 320),
    ]);
    assert_eq!(s.hit(Point::new(52.0, 50.0)), Some(2));
    s.select(2);
    s.down(Point::new(10.0, 10.0), 1.0, true);
    assert!(s.up(Point::new(53.0, 71.0), 1.0));
    let nodes = s.canvas.nodes();
    assert_eq!(
        nodes.iter().map(|n| (&*n.id, n.x, n.y)).collect::<Vec<_>>(),
        [
            ("outer", 40, 60),
            ("inner", 60, 80),
            ("nested", 80, 100),
            ("outside", 320, 320),
        ]
    );
    let edited = NodeKind::Text {
        text: "已编辑".into(),
    };
    s.canvas.nodes_mut()[2].kind = edited.clone();
    assert!(s.undo());
    assert_eq!(s.canvas.nodes()[2].x, 40);
    assert_eq!(s.canvas.nodes()[2].kind, edited);
}

#[test]
fn reverse_marquee_then_cancel_restores_geometry_and_selection() {
    let mut s = board([text("a", 0, 0), text("b", 160, 0), text("c", 280, 0)]);
    s.select(2);
    s.down(Point::new(270.0, 90.0), 1.0, false);
    s.move_to(Point::new(-10.0, -10.0), 1.0);
    assert!(s.marquee().is_some());
    assert!(s.selected(0) && s.selected(1) && !s.selected(2));
    s.cancel();
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [2]);
    let before = s.canvas.clone();
    s.down(Point::new(310.0, 40.0), 1.0, false);
    s.move_to(Point::new(350.0, 64.0), 1.0);
    assert_ne!(s.canvas, before);
    s.cancel();
    assert_eq!(s.canvas, before);
    assert!(!s.undo());
}

#[test]
fn resize_snaps_and_click_does_not_shift_off_grid_positions() {
    let mut s = board([text("a", 3, -1)]);
    let at = Point::new(50.0, 30.0);
    s.down(at, 1.0, false);
    assert!(!s.up(at, 1.0));
    assert_eq!(s.canvas.nodes()[0].x, 3);
    assert!(s.control_at(Point::new(103.0, 79.0), 2.0));
    s.down(Point::new(103.0, 79.0), 2.0, false);
    s.move_to(Point::new(161.0, 119.0), 2.0);
    assert_eq!(
        s.guides()
            .map(|(vertical, coordinate, _, _)| (vertical, coordinate))
            .collect::<Vec<_>>(),
        [(true, 160.), (false, 120.)]
    );
    assert!(s.up(Point::new(161.0, 119.0), 2.0));
    let node = &s.canvas.nodes()[0];
    assert_eq!((node.x, node.y, node.width, node.height), (3, -1, 157, 121));
    assert!(s.undo());
    assert_eq!(s.canvas.nodes()[0], text("a", 3, -1));
}

#[test]
fn nested_fold_redirects_external_edges_and_hides_internal_edges() {
    let mut s = board([
        group("outer", 0, 0, 440),
        group("inner", 40, 40, 200),
        text("a", 60, 60),
        text("b", 300, 60),
        text("out", 520, 40),
    ]);
    s.canvas
        .edges_mut()
        .extend([Edge::new("ab", "a", "b"), Edge::new("ao", "a", "out")]);
    let before = s.canvas.clone();
    s.toggle_group(1);
    assert!(s.tick(0.03));
    let mid = s.rect(1).height;
    assert!((40.0..200.0).contains(&mid));
    s.toggle_group(0);
    s.tick(2.0);
    assert!(s.hidden(1) && s.hidden(2) && s.hidden(3));
    assert!(s.edge(0).is_none());
    assert_eq!(s.edge(1).unwrap().start, s.rect(0).anchor(Side::Right));
    s.toggle_group(0);
    s.tick(2.0);
    assert!(!s.hidden(1) && s.hidden(2) && !s.hidden(3));
    assert_eq!(s.edge(0).unwrap().start, s.rect(1).anchor(Side::Right));
    assert_eq!(s.canvas, before);
}

#[test]
fn equal_sized_groups_do_not_form_a_cycle() {
    let mut s = board([group("first", 0, 0, 200), group("last", 0, 0, 200)]);
    s.toggle_group(1);
    s.toggle_group(0);
    assert!(!s.hidden(0) && s.hidden(1));
    s.toggle_group(0);
    assert!(!s.hidden(0) && !s.hidden(1));
}

#[test]
fn create_rewire_both_directions_and_undo_preserve_edge_metadata_and_missing_array() {
    let mut s = board([text("a", 0, 0), text("b", 240, 0), text("c", 480, 0)]);
    let before = s.canvas.clone();
    s.select(0);
    s.down(Point::new(100.0, 40.0), 2.0, false);
    s.move_to(Point::new(231.0, 40.0), 2.0);
    assert!(s.magnet().is_none());
    s.move_to(Point::new(234.0, 40.0), 2.0);
    assert_eq!(s.magnet(), Some((1, Side::Left)));
    assert!(s.tick(0.04));
    assert!(s.anchor_emphasis(1, Side::Left) > 0.0);
    assert_eq!(s.preview().unwrap().start, Point::new(100.0, 40.0));
    assert!(s.up(Point::new(234.0, 40.0), 2.0));
    let e = &mut s.canvas.edges_mut()[0];
    assert_eq!(
        (e.from_side, e.to_side),
        (Some(Port::Right), Some(Port::Left))
    );
    e.label = Some("保持标签".into());
    let labelled = s.canvas.clone();
    s.select(1);
    s.down(Point::new(240.0, 40.0), 1.0, true);
    assert!(s.edge(0).is_none() && s.preview().is_some());
    assert!(s.up(Point::new(480.0, 40.0), 1.0));
    assert_eq!(s.canvas.edges()[0].to_node, "c");
    s.select(0);
    s.down(Point::new(100.0, 40.0), 1.0, true);
    assert!(s.up(Point::new(340.0, 40.0), 1.0));
    let e = &s.canvas.edges()[0];
    assert_eq!(
        (&*e.from_node, &*e.to_node, e.label.as_deref()),
        ("b", "c", Some("保持标签"))
    );
    assert!(s.undo() && s.undo());
    assert_eq!(s.canvas, labelled);
    assert!(s.undo());
    assert_eq!(s.canvas, before);
}

#[test]
fn failed_connection_does_not_change_document_or_consume_undo() {
    let mut s = Scene::new(Canvas::default());
    s.add(text("first", 0, 0));
    s.down(Point::new(100.0, 40.0), 1.0, false);
    assert!(!s.up(Point::new(300.0, 300.0), 1.0));
    assert!(s.undo());
    assert_eq!(s.canvas, Canvas::default());
}

#[test]
fn inserting_group_at_bottom_and_undo_keep_edges_and_nested_folds_consistent() {
    let mut s = board([
        group("old", 20, 20, 220),
        text("a", 40, 40),
        text("b", 400, 0),
    ]);
    s.canvas.edges_mut().push(Edge::new("ab", "a", "b"));
    s.toggle_group(0);
    s.tick(2.0);
    let before = s.canvas.clone();
    let curve = s.edge(0);
    assert_eq!(s.add_group(group("bottom", 0, 0, 300)), 0);
    assert_eq!(s.canvas.nodes()[1].id, "old");
    assert!(s.collapsed(1) && s.hidden(2));
    assert_eq!(s.edge(0), curve);
    s.toggle_group(0);
    assert!(s.hidden(1));
    assert!(s.undo());
    assert_eq!(s.canvas, before);
    assert_eq!(s.edge(0), curve);
    assert!(s.collapsed(0) && s.hidden(1) && !s.hidden(2));
}

#[test]
fn adding_and_moving_inside_former_bounds_of_fold_does_not_hide_or_move_unrelated_node() {
    let mut s = board([group("box", 0, 0, 400), text("inside", 40, 40)]);
    s.toggle_group(0);
    s.tick(2.0);
    let loose = s.add(text("new", 100, 200));
    assert!(s.selected(loose) && !s.hidden(loose));
    s.down(Point::new(140.0, 240.0), 1.0, false);
    assert!(s.up(Point::new(160.0, 260.0), 1.0));
    s.down(Point::new(10.0, 20.0), 1.0, false);
    assert!(s.up(Point::new(90.0, 100.0), 1.0));
    assert!(!s.hidden(loose));
    assert_eq!(s.canvas.nodes()[loose], text("new", 120, 220));
    assert_eq!(s.canvas.nodes()[1], text("inside", 120, 120));
}

#[test]
fn later_edit_protects_added_node_without_discarding_its_move_record() {
    let mut s = Scene::default();
    let index = s.add(text("a", 0, 0));
    s.down(Point::new(40.0, 40.0), 1.0, false);
    s.up(Point::new(80.0, 40.0), 1.0);
    s.protect_edited(index);
    assert!(s.undo());
    assert!(!s.undo());
    assert_eq!(s.canvas.nodes()[index], text("a", 0, 0));
}

#[test]
fn reconnect_preview_retargets_automatic_opposite_side_before_release() {
    let mut s = board([text("a", 0, 0), text("b", 240, 0), text("c", -240, 0)]);
    s.canvas.edges_mut().push(Edge::new("ab", "a", "b"));
    s.select(1);
    s.down(Point::new(240.0, 40.0), 1.0, true);
    let end = Point::new(-140.0, 40.0);
    s.move_to(end, 1.0);
    let preview = s.preview().unwrap();
    assert_eq!(preview.from_side, Side::Left);
    assert!(s.up(end, 1.0));
    assert_eq!(s.edge(0), Some(preview));
    assert_eq!(s.canvas.edges()[0].from_side, None);
}

#[test]
fn reconnecting_a_visible_group_proxy_is_undoable() {
    let mut s = board([
        group("box", 0, 0, 300),
        text("a", 50, 50),
        text("b", 500, 0),
        text("c", 700, 0),
    ]);
    s.canvas.edges_mut().push(Edge::new("ab", "a", "b"));
    let before = s.canvas.clone();
    s.toggle_group(0);
    s.tick(2.);
    s.select(0);
    let at = s.edge(0).unwrap().start;
    s.down(at, 1.0, true);
    assert!(s.up(Point::new(700., 40.), 1.));
    assert_eq!(s.canvas.edges().len(), 1);
    assert_eq!(s.canvas.edges()[0].from_node, "c");
    assert!(s.undo());
    assert_eq!(s.canvas, before);
}

#[test]
fn wire_cannot_snap_to_any_port_on_its_source_or_preview_a_loop() {
    let mut s = board([text("only", 0, 0)]);
    let before = s.canvas.clone();
    let node = s.rect(0);
    s.select(0);
    for from in Side::ALL {
        for to in Side::ALL {
            s.down(node.anchor(from), 1.0, false);
            assert!(s.preview().is_none());
            s.move_to(node.anchor(from) + from.normal() * 60.0, 1.0);
            assert!(s.preview().is_some());
            for target in [node.anchor(to) + to.normal() * 5.0, node.anchor(to)] {
                s.move_to(target, 1.0);
                assert!(s.magnet().is_none());
                assert!(s.preview().is_none());
            }
            assert!(!s.up(node.anchor(to), 1.0));
        }
    }
    assert_eq!(s.canvas, before);
    assert!(!s.can_undo());
}

#[test]
fn reconnecting_either_end_to_its_fixed_node_rejects_all_sides() {
    let mut s = board([text("a", 0, 0), text("b", 260, 0)]);
    s.canvas.edges_mut().push(Edge::new("ab", "a", "b"));
    let before = s.canvas.clone();
    let b = s.edge(0).unwrap();
    for (moving, fixed, origin) in [(0, 1, b.start), (1, 0, b.end)] {
        s.select(moving);
        for side in Side::ALL {
            s.down(origin, 1.0, true);
            let target = s.rect(fixed).anchor(side);
            s.move_to(target, 1.0);
            assert!(s.magnet().is_none() && s.preview().is_none());
            assert!(!s.up(target, 1.0));
            assert_eq!(s.edge(0), Some(b));
        }
    }
    assert_eq!(s.canvas, before);
    assert!(!s.can_undo());
}

#[test]
fn folded_proxy_cannot_become_its_own_target() {
    let mut s = board([
        group("outer", 0, 0, 400),
        group("inner", 20, 20, 240),
        text("a", 60, 60),
        text("b", 600, 0),
    ]);
    s.canvas.edges_mut().extend([
        Edge::new("outer-a", "outer", "a"),
        Edge::new("a-b", "a", "b"),
    ]);
    let before = s.canvas.clone();
    s.toggle_group(1);
    s.toggle_group(0);
    s.tick(2.);
    assert!(s.edge(0).is_none());
    let origin = s.edge(1).unwrap().end;
    s.select(3);
    s.down(origin, 1.0, true);
    let target = s.rect(0).anchor(Side::Top);
    s.move_to(target, 1.0);
    assert!(s.magnet().is_none() && s.preview().is_none());
    assert!(!s.up(target, 1.0));
    assert_eq!(s.canvas, before);
    s.toggle_group(0);
    assert!(s.edge(0).is_some());
}

#[test]
fn old_self_edges_are_lossless_but_never_drawn_selected_or_duplicated() {
    let before = Canvas::from_json(
        r#"{
        "nodes":[{"id":"a","type":"text","x":0,"y":0,"width":100,"height":80,"text":""}],
        "edges":[{"id":"legacy","fromNode":"a","fromSide":"right","toNode":"a",
                  "toSide":"top","label":"保留","plugin":{"folded":true}}]
    }"#,
    )
    .unwrap();
    let mut s = Scene::new(before.clone());
    assert!(s.edge(0).is_none());
    assert!(s.hit_edge(Point::new(100., 40.), 1.).is_none());
    s.select_edge(0);
    assert!(s.selected_edge().is_none());
    assert_eq!(
        Canvas::from_json(&s.canvas.to_json().unwrap()).unwrap(),
        before
    );
    s.select(0);
    assert!(s.duplicate_selected());
    assert_eq!(s.canvas.edges(), before.edges());
    assert!(s.undo());
    assert_eq!(s.canvas, before);
}

#[test]
fn overlapping_nodes_with_distinct_ids_can_connect_even_at_the_same_port() {
    let mut s = board([text("a", 0, 0), text("b", 0, 0)]);
    s.select(0);
    let start = s.rect(0).anchor(Side::Right);
    s.down(start, 1., false);
    let next = start + Point::new(4., 0.);
    s.move_to(next, 1.);
    assert_eq!(s.magnet(), Some((1, Side::Right)));
    assert!(s.up(next, 1.));
    let edge = &s.canvas.edges()[0];
    assert_eq!((edge.from_node.as_str(), edge.to_node.as_str()), ("a", "b"));
    let curve = s.edge(0).unwrap();
    assert_eq!(
        [curve.start, curve.control1, curve.control2, curve.end],
        [start; 4]
    );
    s.down(start, 1., false);
    assert!(s.up(s.rect(1).anchor(Side::Left), 1.));
    assert!(s.edge(1).is_some());
}
