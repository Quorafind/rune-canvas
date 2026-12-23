use animation::{Point, Side};
use canvas_schema::{Canvas, Node, NodeKind, Side as Port};
use scene::{Scene, SnapSettings};

fn board(rects: &[[i64; 4]]) -> Scene {
    let mut canvas = Canvas::default();
    for (i, &[x, y, w, h]) in rects.iter().enumerate() {
        canvas.nodes_mut().push(Node::new(
            i.to_string(),
            x,
            y,
            w,
            h,
            NodeKind::Text {
                text: String::new(),
            },
        ));
    }
    Scene::new(canvas)
}

fn group() -> NodeKind {
    NodeKind::Group {
        label: None,
        background: None,
        background_style: None,
    }
}

#[test]
fn settings_defaults_and_bypass_are_local_to_the_gesture() {
    let mut s = board(&[[0, 0, 80, 60]]);
    assert_eq!(
        s.snap,
        SnapSettings {
            grid_snap: true,
            grid_size: 20,
            smart_guides: true,
            snap_objects: true,
            guide_tolerance: 6,
            snap_ports: true
        }
    );
    s.snap.grid_size = 32;
    let from = Point::new(40., 30.);
    let to = from + Point::new(-31., 31.);
    s.down(from, 1., false);
    s.move_to(to, 1.);
    assert_eq!(s.canvas.nodes()[0].x, -32);
    assert_eq!(s.guides().count(), 2);
    s.bypass_snap(true);
    s.move_to(to, 1.);
    assert_eq!(s.rect(0).x, -31.);
    assert_eq!(s.guides().count(), 0);
    assert!(s.up(to, 1.));
    assert_eq!(s.canvas.nodes()[0].y, 31);
    assert!(s.undo());
    s.down(from, 1., false);
    assert!(s.up(to, 1.));
    assert_eq!(s.canvas.nodes()[0].x, -32);
    assert!(s.snap.grid_snap);
    assert!(s.undo());
    s.snap.grid_snap = false;
    s.down(from, 1., false);
    assert!(s.up(to, 1.));
    assert_eq!(s.canvas.nodes()[0].x, -31);
}

#[test]
fn object_overrides_grid_while_visibility_and_snap_switches_are_independent() {
    let mut s = board(&[[0, 0, 80, 60], [203, 220, 110, 70]]);
    let from = Point::new(40., 30.);
    let to = from + Point::new(121., 30.);
    s.down(from, 1., false);
    s.move_to(to, 1.);
    assert_eq!(s.canvas.nodes()[0].x, 123);
    assert_eq!(s.guides().collect::<Vec<_>>(), [(true, 203., 30., 290.)]);
    s.snap.smart_guides = false;
    s.move_to(to, 1.);
    assert_eq!(s.canvas.nodes()[0].x, 123);
    assert!(s.guides().next().is_none());
    s.snap.smart_guides = true;
    s.snap.snap_objects = false;
    s.move_to(to, 1.);
    assert_eq!(s.canvas.nodes()[0].x, 120);
    assert_eq!(s.guides().next(), Some((true, 203., 30., 290.)));
    s.snap.grid_snap = false;
    assert!(s.up(to, 1.));
    assert_eq!(s.canvas.nodes()[0].x, 121);
    assert!(s.guides().next().is_none());
    assert!(s.undo() && !s.can_undo());
}

#[test]
fn center_guides_use_screen_tolerance_and_nearest_row_but_never_center_to_edge() {
    let mut s = board(&[[0, 0, 40, 50], [200, 8000, 100, 60], [200, 180, 100, 60]]);
    s.snap.grid_snap = false;
    let from = Point::new(20., 25.);
    let to = from + Point::new(225., 0.);
    s.down(from, 2., false);
    s.move_to(to, 2.);
    assert_eq!(s.canvas.nodes()[0].x, 225);
    assert!(s.guides().next().is_none());
    s.snap.guide_tolerance = 10;
    s.move_to(to, 2.);
    assert_eq!(s.canvas.nodes()[0].x, 230);
    assert_eq!(s.guides().next(), Some((true, 250., 0., 240.)));
    s.move_to(from + Point::new(250., 0.), 2.);
    assert_eq!(s.canvas.nodes()[0].x, 250);
    assert!(s.guides().next().is_none());
    s.cancel();
}

#[test]
fn resizing_uses_bottom_right_only_and_respects_minimum_size() {
    let mut s = board(&[[0, 0, 80, 60], [143, 173, 80, 60], [22, 200, 60, 50]]);
    s.select(0);
    s.down(Point::new(80., 60.), 1., false);
    s.move_to(Point::new(141., 171.), 1.);
    let node = &s.canvas.nodes()[0];
    assert_eq!((node.width, node.height), (143, 173));
    assert_eq!(
        s.guides().collect::<Vec<_>>(),
        [(true, 143., 0., 233.), (false, 173., 0., 223.)]
    );
    s.move_to(Point::new(23., 21.), 1.);
    assert!(s.guides().next().is_none());
    let node = &s.canvas.nodes()[0];
    assert_eq!((node.width, node.height), (32, 32));
    s.cancel();
    assert_eq!(s.canvas.nodes()[0].width, 80);
}

#[test]
fn rotated_reference_uses_the_edges_visible_on_screen() {
    let mut s = Scene::new(
        Canvas::from_json(
            r#"{
        "nodes":[
            {"id":"source","type":"text","x":0,"y":0,"width":50,"height":60,"text":""},
            {"id":"rotated","type":"text","x":300,"y":300,"width":200,"height":40,"text":"",
             "excalidraw":{"type":"rectangle","angle":1.5707963267948966}}
        ]
    }"#,
        )
        .unwrap(),
    );
    s.snap.grid_snap = false;
    s.down(Point::new(20., 30.), 1., false);
    s.move_to(Point::new(346., 30.), 1.);
    assert_eq!(s.canvas.nodes()[0].x, 330);
    let (vertical, axis, _, end) = s.guides().next().unwrap();
    assert!(vertical && (axis - 380.).abs() < 1e-6 && (end - 420.).abs() < 1e-6);
    s.cancel();
}

#[test]
fn moving_envelope_excludes_own_children_and_hidden_candidates() {
    let mut s = board(&[
        [0, 0, 240, 240],
        [100, 80, 100, 80],
        [600, 0, 400, 400],
        [748, 100, 100, 80],
    ]);
    s.canvas.nodes_mut()[0].kind = group();
    s.canvas.nodes_mut()[2].kind = group();
    s.toggle_group(2);
    s.tick(2.);
    s.snap.grid_snap = false;
    let start = Point::new(10., 10.);
    s.down(start, 1., false);
    for dx in [97, 745] {
        s.move_to(start + Point::new(dx as f64, 0.), 1.);
        assert_eq!(s.canvas.nodes()[0].x, dx);
        assert_eq!(s.canvas.nodes()[1].x, 100 + dx);
        assert!(s.guides().all(|(vertical, _, _, _)| !vertical));
    }
    s.cancel();
}

#[test]
fn multi_select_uses_one_delta_from_outer_extent() {
    let mut s = board(&[[0, 0, 80, 60], [205, 0, 80, 60], [400, 120, 80, 60]]);
    s.select(0);
    let start = Point::new(245., 30.);
    s.down(start, 1., true);
    assert!(s.up(start + Point::new(111., 0.), 1.));
    assert_eq!(s.canvas.nodes()[0].x, 115);
    assert_eq!(s.canvas.nodes()[1].x, 320);
    assert!(s.undo());
    assert_eq!(s.canvas.nodes()[1].x, 205);
}

#[test]
fn port_precision_and_bypass_do_not_prevent_explicit_connections() {
    let mut s = board(&[[0, 0, 100, 80], [240, 0, 100, 80]]);
    s.select(0);
    let start = Point::new(100., 40.);
    let near = Point::new(234., 40.);
    s.down(start, 2., false);
    s.move_to(near, 2.);
    assert_eq!(s.magnet(), Some((1, Side::Left)));
    s.bypass_snap(true);
    s.move_to(near, 2.);
    assert!(s.magnet().is_none());
    assert!(!s.up(near, 2.));
    s.snap.snap_ports = false;
    s.down(start, 2., false);
    s.move_to(near, 2.);
    assert!(s.magnet().is_none());
    let exact = Point::new(238., 40.);
    s.move_to(exact, 2.);
    assert_eq!(s.magnet(), Some((1, Side::Left)));
    assert!(s.up(exact, 2.));
    assert_eq!(s.canvas.edges()[0].to_side, Some(Port::Left));
    s.down(start, 1., false);
    let body = Point::new(290., 56.);
    s.move_to(body, 1.);
    assert!(s.magnet().is_none());
    assert!(s.up(body, 1.));
    assert_eq!(s.canvas.edges()[1].to_side, Some(Port::Bottom));
}

#[test]
fn source_parent_body_does_not_capture_drop_in_empty_space() {
    let mut s = board(&[[0, 0, 500, 500], [40, 40, 100, 80]]);
    s.canvas.nodes_mut()[0].kind = group();
    s.select(1);
    let start = Point::new(140., 80.);
    s.down(start, 1., false);
    assert!(!s.up(Point::new(320., 300.), 1.));
    assert!(s.canvas.edges().is_empty());
    s.down(start, 1., false);
    assert!(s.up(Point::new(500., 250.), 1.));
    assert_eq!(s.canvas.edges()[0].to_node, "0");
}

#[test]
fn spatial_index_keeps_topmost_equal_distance_target_in_dense_board() {
    let mut rects: Vec<_> = (0..4096)
        .map(|i| [i % 64 * 200, i / 64 * 200, 100, 80])
        .collect();
    rects.push(rects[3333]);
    let mut s = board(&rects);
    s.select(0);
    s.down(Point::new(100., 40.), 1., false);
    for i in (1..4096).step_by(31) {
        s.move_to(s.rect(i).anchor(Side::Top), 1.);
        let index = if i == 3333 { 4096 } else { i };
        assert_eq!(s.magnet(), Some((index, Side::Top)));
    }
    assert!(s.up(s.rect(3333).anchor(Side::Left), 1.));
    assert_eq!(s.canvas.edges()[0].to_node, "4096");
}

#[test]
fn odd_even_center_guides_coexist_with_edge_guides_and_hover_ports_connect_directly() {
    // 奇偶高度节点居中（左高 84 中心 142，右高 157 顶边 64 对齐右上底边 64 且中心 142.5 仅差 0.5px）
    let mut s = board(&[[40, 100, 200, 84], [320, 140, 233, 157], [580, 0, 160, 64]]);
    s.snap.grid_snap = false;
    let from = Point::new(400., 200.);
    s.down(from, 1., false);
    s.move_to(Point::new(400., 124.), 1.);
    assert_eq!(s.canvas.nodes()[1].y, 64);
    let y_guides: Vec<_> = s.guides_detailed().filter(|g| !g.vertical).collect();
    assert!(
        y_guides
            .iter()
            .any(|g| g.kind == scene::GuideKind::Edge && (g.axis - 64.).abs() < 1e-6),
        "应保留边缘参考线"
    );
    assert!(
        y_guides
            .iter()
            .any(|g| g.kind == scene::GuideKind::Center && (g.axis - 142.).abs() < 1e-6),
        "同轴应同时展示中心参考线"
    );
    assert!(s.up(Point::new(400., 124.), 1.));

    // 仅水平移动时，奇偶尺寸中心参考线不应因 0.5px 固有误差消失
    s.down(Point::new(400., 120.), 1., false);
    s.move_to(Point::new(430., 120.), 1.);
    assert!(
        s.guides_detailed()
            .any(|g| !g.vertical && g.kind == scene::GuideKind::Center)
    );
    s.cancel();

    // 未选中节点在 hover 态即可直接从边缘端口拖出连线
    s.clear_selection();
    s.set_hovered(Some(0));
    let right_port = s.rect(0).anchor(Side::Right);
    assert!(s.control_at(right_port, 1.));
    s.down(right_port, 1., false);
    let target_port = s.rect(1).anchor(Side::Left);
    s.move_to(target_port, 1.);
    assert!(s.up(target_port, 1.));
    assert_eq!(s.canvas.edges().len(), 1);
    assert_eq!(s.canvas.edges()[0].from_node, "0");
    assert_eq!(s.canvas.edges()[0].to_node, "1");

    // 拖动并附带断线（up_with_edges）单步撤销与重做保持一致
    s.select(1);
    s.down(Point::new(400., 120.), 1., false);
    s.move_to(Point::new(400., 200.), 1.);
    assert!(s.up_with_edges(Point::new(400., 200.), 1., vec![0], None));
    assert!(s.canvas.edges().is_empty());
    assert_eq!(s.canvas.nodes()[1].y, 144);
    assert!(s.undo());
    assert_eq!(s.canvas.edges().len(), 1);
    assert_eq!(s.canvas.nodes()[1].y, 64);
    assert!(s.redo());
    assert!(s.canvas.edges().is_empty());
    assert_eq!(s.canvas.nodes()[1].y, 144);
}
