use animation::Point;
use canvas_schema::Canvas;
use scene::Scene;

fn shapes() -> Scene {
    Scene::new(
        Canvas::from_json(
            r#"{"nodes":[
        {"id":"line","type":"text","text":"","x":0,"y":0,"width":200,"height":1,
         "excalidraw":{"type":"line","strokeWidth":1,"points":[[0,0],[200,0]]}},
        {"id":"rotated","type":"text","text":"","x":400,"y":0,"width":200,"height":20,
         "excalidraw":{"type":"rectangle","angle":1.5707963267948966}},
        {"id":"arrow","type":"text","text":"","x":0,"y":100,"width":200,"height":200,
         "excalidraw":{"type":"arrow","points":[[0,0],[-200,200]]}},
        {"id":"oval","type":"text","text":"","x":0,"y":400,"width":200,"height":100,
         "excalidraw":{"type":"ellipse","arc":{"start":0,"sweep":1.5707963267948966}}},
        {"id":"gem","type":"text","text":"","x":400,"y":400,"width":200,"height":100,
         "excalidraw":{"type":"diamond"}},
        {"id":"polygon","type":"text","text":"","x":700,"y":400,"width":100,"height":100,
         "excalidraw":{"type":"line","polygon":true,"points":[[0,0],[100,0],[0,100]]}},
        {"id":"image","type":"file","file":"a.jpg","x":700,"y":0,"width":200,"height":40,
         "excalidraw":{"type":"image","angle":-1.5707963267948966}}
    ]}"#,
        )
        .unwrap(),
    )
}

#[test]
fn thin_line_screen_tolerance_allows_selection_and_drag_without_starting_a_wire() {
    let mut s = shapes();
    assert_eq!(s.hit_at(Point::new(60., 18.), 0.25), Some(0));
    assert_eq!(s.hit_at(Point::new(60., 18.), 1.), None);
    let center = Point::new(100., 0.);
    s.select(0);
    s.down(center, 1., false);
    assert!(s.preview().is_none());
    assert!(s.up(center + Point::new(0., -40.), 1.));
    assert_eq!(s.canvas.nodes()[0].y, -40);
    assert!(s.undo());
    s.down(Point::new(200., 1.), 1., false);
    s.up(Point::new(240., 6.), 1.);
    assert_eq!(s.canvas.nodes()[0].height, 6);
}

#[test]
fn inverse_rotation_hits_visible_area_and_marquee_uses_projected_bounds() {
    let mut s = shapes();
    for (i, x) in [(1, 500.), (6, 800.)] {
        let p = Point::new(x, -50.);
        assert!(!s.rect(i).contains(p));
        assert!(s.visual_bounds(i).contains(p));
        assert_eq!(s.hit_at(p, 1.), Some(i));
        assert_eq!(s.hit_at(Point::new(x - 80., 10.), 1.), None);
    }
    s.down(Point::new(460., -110.), 1., false);
    s.up(Point::new(540., 140.), 1.);
    assert_eq!(s.selected_indices().collect::<Vec<_>>(), [1]);
    assert!(s.group_selected());
    assert!(s.rect(1).contains_rect(s.visual_bounds(2)));
    s.toggle_group(1);
    assert!(s.hidden(2));
}

#[test]
fn shape_interiors_and_unpainted_corners_are_distinct() {
    let s = shapes();
    for (x, y, expected) in [
        (170., 130., Some(2)),
        (30., 130., None),
        (130., 470., Some(3)),
        (130., 430., None),
        (510., 470., Some(4)),
        (410., 410., None),
        (720., 420., Some(5)),
        (790., 490., None),
    ] {
        assert_eq!(s.hit_at(Point::new(x, y), 1.), expected);
    }
    assert_eq!(s.hit_at(Point::ZERO, f64::NAN), None);
}

#[test]
fn spatial_grid_matches_linear_hit_and_marquee_for_large_boards() {
    use canvas_schema::{Node, NodeKind};

    let mut nodes = Vec::new();
    for i in 0..36 {
        let col = (i % 6) as i64;
        let row = (i / 6) as i64;
        nodes.push(Node::new(
            format!("n{i}"),
            col * 320,
            row * 220,
            240,
            150,
            NodeKind::Text {
                text: format!("卡片 {i}"),
            },
        ));
    }
    // 叠加一张顶层卡片覆盖 n0 的右下角，测试倒序顶层优先。
    nodes.push(Node::new(
        "top-overlap",
        120,
        75,
        200,
        120,
        NodeKind::Text {
            text: "顶层".into(),
        },
    ));
    let mut s = Scene::new(Canvas {
        nodes: Some(nodes),
        edges: None,
        extra: Default::default(),
    });
    assert_eq!(s.hit_at(Point::new(50., 50.), 1.0), Some(0));
    assert_eq!(s.hit_at(Point::new(180., 120.), 1.0), Some(36));
    assert_eq!(s.hit_at(Point::new(5. * 320. + 100., 5. * 220. + 60.), 1.0), Some(35));
    assert_eq!(s.hit_at(Point::new(-50., -50.), 1.0), None);

    // 拖动顶层卡片移走后，空间索引必须即时失效，原位置重新命中下层 n0。
    s.select(36);
    s.down(Point::new(200., 120.), 1.0, false);
    assert!(s.up(Point::new(200., 120. + 600.), 1.0));
    assert_eq!(s.hit_at(Point::new(180., 120.), 1.0), Some(0));
    assert_eq!(s.hit_at(Point::new(200., 720.), 1.0), Some(36));

    // 撤销后空间索引同样同步恢复。
    assert!(s.undo());
    assert_eq!(s.hit_at(Point::new(180., 120.), 1.0), Some(36));

    // 框选右上角 2x2 区域（n4, n5, n10, n11），验证大画布走网格索引选区准确。
    s.clear_selection();
    s.down(Point::new(4. * 320. - 10., -10.), 1.0, false);
    s.up(Point::new(6. * 320. + 10., 2. * 220. + 10.), 1.0);
    assert_eq!(
        s.selected_indices().collect::<Vec<_>>(),
        vec![4, 5, 10, 11]
    );
}
