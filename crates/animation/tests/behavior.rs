use animation::{Bezier, Camera, Point, Rect, Side, Spring, nearest_anchor, snap_to_grid};

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-8, "{actual} != {expected}");
}

fn close_point(actual: Point, expected: Point) {
    close(actual.x, expected.x);
    close(actual.y, expected.y);
}

#[test]
fn spring_can_reverse_without_a_position_or_velocity_jump() {
    let mut spring = Spring::new(0.0);
    spring.set_target(1.0);
    assert!(spring.tick(0.05));
    let state = (spring.value(), spring.velocity());
    spring.set_target(0.0);
    assert_eq!((spring.value(), spring.velocity()), state);
    for _ in 0..120 {
        spring.tick(1.0 / 120.0);
    }
    assert!(!spring.is_animating());
    assert_eq!(spring.value(), 0.0);
    assert_eq!(spring.velocity(), 0.0);
}

#[test]
fn spring_is_independent_of_frame_rate_and_handles_suspension() {
    let mut fast = Spring::new(-123.0);
    fast.set_target(77.0);
    let mut slow = fast;
    for _ in 0..24 {
        fast.tick(1.0 / 120.0);
    }
    slow.tick(0.2);
    close(slow.value(), fast.value());
    close(slow.velocity(), fast.velocity());
    assert!(!fast.tick(10_000.0));
    assert_eq!(fast.value(), 77.0);
}

#[test]
fn wheel_events_accumulate_and_keep_the_pointer_fixed_on_every_frame() {
    let mut camera = Camera::new(Point::new(-754.25, 313.125), 0.5);
    let cursor = Point::new(542.0, 44.0);
    let pinned = camera.screen_to_world(cursor);
    camera.zoom_at(cursor, 1.5);
    camera.zoom_at(cursor, 2.0);
    assert_eq!(camera.zoom(), 0.5);
    for _ in 0..120 {
        camera.tick(1.0 / 120.0);
        close_point(camera.world_to_screen(pinned), cursor);
    }
    assert!(!camera.is_animating());
    close(camera.zoom(), 1.5);
}

#[test]
fn reversing_zoom_at_a_new_anchor_does_not_shift_the_map() {
    let mut camera = Camera::default();
    camera.zoom_at(Point::new(-15.0, 42.0), 4.0);
    camera.tick(0.04);
    let cursor = Point::new(53.5, 62.75);
    let pinned = camera.screen_to_world(cursor);
    camera.zoom_at(cursor, 0.125);
    for _ in 0..60 {
        camera.tick(1.0 / 60.0);
        close_point(camera.screen_to_world(cursor), pinned);
    }
    close(camera.zoom(), 0.5);
}

#[test]
fn inertial_pan_is_frame_independent_and_can_be_interrupted() {
    let mut camera = Camera::default();
    camera.begin_pan();
    let delta = Point::new(16.0, -5.0);
    camera.pan_by(delta, 0.016);
    camera.tick(0.016);
    assert_eq!(camera.offset(), delta);
    camera.end_pan();
    let mut copy = camera.clone();
    for _ in 0..12 {
        camera.tick(1.0 / 60.0);
    }
    for _ in 0..24 {
        copy.tick(1.0 / 120.0);
    }
    assert!(camera.offset().x > delta.x && camera.offset().y < delta.y);
    close_point(camera.offset(), copy.offset());
    let offset = camera.offset();
    camera.begin_pan();
    assert!(!camera.tick(2.0));
    assert_eq!(camera.offset(), offset);
    assert!(!copy.tick(2.0));
    assert!(copy.offset().x > offset.x);
}

#[test]
fn holding_before_release_cancels_stale_velocity() {
    let mut camera = Camera::default();
    let delta = Point::new(10.0, 4.0);
    camera.pan_by(delta, 0.015);
    camera.tick(0.1);
    camera.end_pan();
    assert!(!camera.tick(0.1));
    assert_eq!(camera.offset(), delta);
}

#[test]
fn invalid_input_is_ignored_and_extreme_zoom_is_bounded() {
    let mut camera = Camera::default();
    for factor in [f64::NAN, f64::INFINITY, -1.0, 0.0] {
        camera.zoom_at(Point::ZERO, factor);
    }
    assert!(!camera.is_animating());
    camera.zoom_at(Point::ZERO, f64::MAX);
    camera.tick(f64::NAN);
    assert_eq!(camera.zoom(), 1.0);
    camera.tick(3.0);
    close(camera.zoom(), Camera::MAX_ZOOM);
    camera.zoom_at(Point::ZERO, f64::MIN_POSITIVE);
    camera.tick(3.0);
    close(camera.zoom(), Camera::MIN_ZOOM);
}

#[test]
fn negative_selection_and_grid_snap_work_across_the_origin() {
    let selection = Rect::new(30.0, 60.0, -70.0, -90.0);
    assert!(selection.contains(Point::new(-40.0, -30.0)));
    assert!(selection.contains_rect(Rect::new(-35.0, -5.0, 20.0, 30.0)));
    assert!(selection.intersects(Rect::new(29.0, 59.0, 5.0, 5.0)));
    assert!(!selection.intersects(Rect::new(31.0, 59.0, 5.0, 5.0)));
    let point = Point::new(-23.5, 14.0);
    assert_eq!(snap_to_grid(point, 8.0, 1.0), Point::new(-24.0, 14.0));
    assert_eq!(snap_to_grid(point, 0.0, 1.0), point);
}

#[test]
fn automatic_ports_and_manual_arrow_tangents_match_their_sides() {
    let a = Rect::new(0.0, 0.0, 80.0, 40.0);
    let b = Rect::new(96.0, 10.0, 80.0, 40.0);
    let edge = Bezier::between(a, None, b, None);
    assert_eq!((edge.from_side, edge.to_side), (Side::Right, Side::Left));
    assert_eq!(edge.sample(0.0), Point::new(80.0, 20.0));
    assert_eq!(edge.sample(1.0), Point::new(96.0, 30.0));
    close_point(edge.sample(0.5), Point::new(88.0, 25.0));
    let edge = Bezier::between(a, Some(Side::Bottom), b, Some(Side::Right));
    close_point(edge.tangent(0.0).normalized(), Side::Bottom.normal());
    close_point(edge.tangent(1.0).normalized(), -Side::Right.normal());
    assert_eq!(
        nearest_anchor(a, Point::new(80.0, 23.0), 3.0),
        Some(Side::Right)
    );
    assert_eq!(nearest_anchor(a, Point::new(80.0, 23.0), 2.0), None);
}

#[test]
fn coincident_rectangles_and_zero_length_ports_do_not_seed_a_loop() {
    let node = Rect::new(0.0, 0.0, 310.0, 170.0);
    let curve = Bezier::between(node, None, node, None);
    assert_ne!(curve.start, curve.end);
    close_point(curve.sample(0.5), node.center());
    for side in Side::ALL {
        let at = node.anchor(side);
        let same = Bezier::between(node, Some(side), node, Some(side));
        assert_eq!(
            [same.start, same.control1, same.control2, same.end],
            [at; 4]
        );
        let opposite = Bezier::new(at, side, at, Side::Left);
        assert_eq!(opposite.control1, at);
        assert_eq!(opposite.control2, at);
    }
    assert_eq!(Point::ZERO.normalized(), Point::ZERO);
}
