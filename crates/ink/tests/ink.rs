use animation::{Point, Rect};
use canvas_schema::{Canvas, Edge};
use ink::{Brush, Ink, Sample, Stroke};
use serde_json::json;

fn at(x: f64, y: f64) -> Point {
    Point::new(x, y)
}
fn input(x: f64, y: f64) -> Sample {
    Sample::new(at(x, y), None, x / 100.)
}
fn line(id: &str, y: f64) -> Stroke {
    Stroke::new(
        id,
        Brush::Highlighter,
        "#112233",
        8.,
        0.38,
        vec![input(0., y), input(100., y)],
    )
}

#[test]
fn marker_is_constant_width_has_round_caps_and_hits_along_its_actual_path() {
    let s = line("a", 20.);
    let bounds = s.bounds();
    assert_eq!(bounds.y, 16.);
    assert_eq!(bounds.height, 8.);
    assert!((bounds.x + 4.).abs() < 0.1);
    assert!((bounds.width - 108.).abs() < 0.15);
    assert!(s.hit(at(-3., 20.), 0.));
    assert!(!s.hit(at(-3., 23.), 0.));
    assert!(s.hit(at(50., 25.), 1.1));
    assert!(!s.hit(at(50., 25.), 0.8));
    assert_ne!(s.outline().first(), s.outline().last());
}

#[test]
fn single_tap_and_stationary_pen_make_a_finite_circle() {
    let mut ink = Ink::default();
    ink.begin(Brush::Pencil, "#333", 5., 0.7, input(-20.5, 10.6));
    let rev = ink.strokes()[0].geometry_revision();
    ink.push(input(-20.5, 10.6));
    ink.push(input(f64::INFINITY, 0.));
    assert!(ink.finish());
    let tap = &ink.strokes()[0];
    assert_eq!(tap.geometry_revision(), rev);
    assert_eq!(tap.samples.len(), 1);
    assert!(tap.hit(at(-20.5, 10.6), 0.));
    assert!(tap.outline().len() >= 16);
    assert!(tap.outline().iter().all(|p| p.is_finite()));
    assert!((tap.bounds().width - tap.bounds().height).abs() < 1e-10);
}

#[test]
fn pressure_and_speed_change_nib_size_and_taper_does_not_remove_the_ends() {
    let pen = |pressure, dt: f64| {
        Stroke::new(
            "p",
            Brush::Pen,
            "#234",
            12.,
            1.,
            (0..=20)
                .map(|n| Sample::new(at(n as f64 * 10., 0.), pressure, n as f64 * dt))
                .collect(),
        )
    };
    let wide = pen(Some(1.), 0.01);
    let thin = pen(Some(0.1), 0.01);
    assert!(wide.bounds().height > thin.bounds().height * 2.);
    assert!(pen(None, 0.04).hit(at(100., 3.), 0.));
    assert!(!pen(None, 0.002).hit(at(100., 3.), 0.));
    assert!(wide.hit(at(0., 0.), 0.));
    assert!(wide.hit(at(200., 0.), 0.));
    assert!(!wide.hit(at(200., 5.), 0.));
    assert!(wide.hit(at(100., 5.), 0.));
}

#[test]
fn sharp_corners_reversals_and_self_intersections_stay_covered() {
    let points = [
        (0., 0.),
        (60., 60.),
        (0., 60.),
        (60., 0.),
        (0., 60.),
        (60., 60.),
    ];
    let s = Stroke::new(
        "cross",
        Brush::Highlighter,
        "#ffff00",
        14.,
        0.3,
        points.iter().map(|&(x, y)| input(x, y)).collect(),
    );
    assert!(s.outline().len() > points.len() * 2);
    assert!(s.outline().iter().all(|p| p.is_finite()));
    for (x, y) in points {
        assert!(s.hit(at(x, y), 0.));
    }
    assert!(s.hit(at(30., 30.), 0.));
    assert!(!s.hit(at(1., 30.), 0.));
}

#[test]
fn erasing_between_pointer_events_and_cancelling_restore_originals() {
    let mut ink = Ink::new(vec![line("a", 0.), line("b", 80.)]);
    ink.begin_erase(at(45., -80.), 1.);
    ink.push(input(45., 20.));
    assert_eq!(ink.strokes().len(), 1);
    assert_eq!(ink.strokes()[0].id, "b");
    ink.cancel();
    assert_eq!(ink.strokes().len(), 2);
    assert!(!ink.can_undo());
    ink.begin_erase(at(50., 0.), 0.);
    assert!(ink.finish());
    assert!(ink.undo());
    assert_eq!(ink.strokes().len(), 2);
    assert!(ink.redo());
    assert_eq!(ink.strokes().len(), 1);
}

#[test]
fn partial_eraser_interpolates_new_endpoints_between_sparse_points() {
    let original = Stroke::new(
        "a",
        Brush::Highlighter,
        "#ABc",
        10.,
        0.4,
        vec![
            Sample::new(at(0., 0.), Some(0.), 0.),
            Sample::new(at(100., 0.), Some(1.), 1.),
        ],
    );
    let mut ink = Ink::new(vec![original.clone()]);
    ink.begin_cut(at(50., -30.), 5.);
    ink.push(input(50., 30.));
    assert!(ink.finish());
    let [a, b] = ink.strokes() else {
        panic!("原笔迹应切成两段");
    };
    assert_eq!(a.id, original.id);
    assert_ne!(a.id, b.id);
    assert_eq!(a.samples[1], Sample::new(at(40., 0.), Some(0.4), 0.4));
    assert_eq!(b.samples[0], Sample::new(at(60., 0.), Some(0.6), 0.6));
    assert!(ink.hit(at(50., 0.), 4.9).is_none());
    assert!(ink.hit(at(43., 0.), 0.).is_some());
    assert!(ink.undo());
    assert_eq!(ink.strokes(), [original]);
    assert!(ink.redo());
    assert_eq!(ink.strokes().len(), 2);
}

#[test]
fn hit_order_selection_lasso_and_reordering_respect_z_order() {
    let mut ink = Ink::new(vec![line("a", 0.), line("b", 2.), line("c", 50.)]);
    assert_eq!(ink.hit(at(10., 1.), 0.), Some(1));
    ink.select_rect(Rect::new(110., 10., -120., -20.), false);
    assert_eq!(ink.selected_indices().collect::<Vec<_>>(), [0, 1]);
    ink.select(1, true);
    assert!(ink.bring_to_front());
    assert!(ink.selected(2));
    assert_eq!(ink.strokes()[2].id, "a");
    assert_eq!(ink.hit(at(10., 1.), 0.), Some(2));
    assert!(ink.send_to_back());
    assert_eq!(ink.strokes()[0].id, "a");
    assert!(!ink.send_to_back());
    ink.select_all();
    assert!(ink.delete_selected());
    assert!(ink.strokes().is_empty());
    assert!(ink.undo());
    assert_eq!(ink.selected_indices().count(), 3);
}

#[test]
fn selection_move_and_scale_are_anchored_to_the_original_pose() {
    let mut ink = Ink::new(vec![line("a", 0.), line("b", 40.)]);
    ink.select_all();
    let before = ink.selection_bounds().unwrap();
    ink.begin_transform(Point::ZERO, false);
    ink.push(input(30., 60.));
    ink.push(input(20., 25.));
    assert!(ink.finish());
    let after = ink.selection_bounds().unwrap();
    assert!((after.x - before.x - 20.).abs() < 1e-6);
    assert!((after.y - before.y - 25.).abs() < 1e-6);
    ink.begin_transform(Point::ZERO, true);
    ink.push(input(after.width, after.height));
    assert!(ink.finish());
    let resized = ink.selection_bounds().unwrap();
    assert!((resized.width - after.width * 2.).abs() < 0.2);
    assert!((resized.height - after.height * 2.).abs() < 0.2);
    assert_eq!(ink.strokes()[1].width, 16.);
    assert!(ink.undo());
    assert_eq!(ink.selection_bounds(), Some(after));
    assert!(ink.undo());
    assert_eq!(ink.selection_bounds(), Some(before));
}

#[test]
fn arrange_individual_strokes_preserves_selection_and_undoes_as_one_edit() {
    let original = vec![line("a", 5.), line("b", 25.), line("c", 80.)];
    let mut ink = Ink::new(original.clone());
    ink.select(0, false);
    ink.select(1, true);
    let unchanged_revision = original[1].geometry_revision();

    assert!(ink.move_strokes(&[(2, at(0., -30.)), (0, at(-2.5, 45.))]));
    let moved = ink.strokes().to_vec();
    assert_eq!(moved[0].samples[0].point(), at(-2.5, 50.));
    assert_eq!(moved[0].samples[1].point(), at(97.5, 50.));
    assert_eq!(moved[2].samples[1].point(), at(100., 50.));
    assert_eq!(moved[1].geometry_revision(), unchanged_revision);
    assert_eq!(ink.selected_indices().collect::<Vec<_>>(), [0, 1]);
    assert!(ink.undo());
    assert_eq!(ink.strokes(), original);
    assert!(!ink.can_undo());
    assert_eq!(ink.selected_indices().collect::<Vec<_>>(), [0, 1]);
    assert!(ink.redo());
    assert_eq!(ink.strokes(), moved);
    assert!(!ink.can_redo());
    assert_eq!(ink.selected_indices().collect::<Vec<_>>(), [0, 1]);
}

#[test]
fn arranging_ignores_invalid_entries_and_uses_last_finite_offset_per_stroke() {
    let mut ink = Ink::new(vec![line("a", 0.), line("b", 20.)]);
    assert!(ink.move_strokes(&[
        (0, at(10., 10.)),
        (1, at(15., -5.)),
        (usize::MAX, at(12., 0.)),
        (0, at(21., -9.)),
        (0, at(0., f64::INFINITY)),
        (1, Point::ZERO),
    ]));
    assert_eq!(ink.strokes()[0].samples[0].point(), at(21., -9.));
    assert_eq!(ink.strokes()[1].samples[0].point(), at(0., 20.));
    assert!(ink.undo());
    assert!(!ink.move_strokes(&[]));
    assert!(!ink.move_strokes(&[(0, Point::ZERO), (1, at(f64::NAN, 1.)), (2, at(1., 1.))]));
    assert!(ink.can_redo());
    ink.begin(Brush::Pen, "#222", 2., 1., input(0., 0.));
    assert!(!ink.move_strokes(&[(0, at(8., 9.))]));
    ink.cancel();
    assert!(ink.redo());
    assert!(ink.translate_indices(&[0, 0, 99], at(-21., 9.)));
    assert_eq!(ink.strokes()[0].samples[0].point(), Point::ZERO);
}

#[test]
fn arrangement_skips_an_entire_stroke_if_one_sample_would_overflow() {
    let huge = Stroke::new(
        "huge",
        Brush::Pen,
        "#123",
        4.,
        1.,
        vec![
            Sample::new(Point::ZERO, None, 0.),
            Sample::new(at(f64::MAX, 1.), Some(0.4), 1.),
        ],
    );
    let mut ink = Ink::new(vec![huge.clone(), line("safe", 1.)]);
    assert!(ink.move_strokes(&[(0, at(f64::MAX, 5.)), (1, at(0., 2.))]));
    assert_eq!(ink.strokes()[0], huge);
    assert_eq!(ink.strokes()[1].samples[0].point(), at(0., 3.));
}

#[test]
fn style_edits_reuse_mesh_until_width_or_points_change() {
    let mut ink = Ink::new(vec![line("a", 0.)]);
    let rev = ink.strokes()[0].geometry_revision();
    ink.select_all();
    assert!(ink.recolor("#abcdef"));
    assert!(ink.set_opacity(0.6));
    assert_eq!(ink.strokes()[0].geometry_revision(), rev);
    assert!(ink.set_width(20.));
    assert_ne!(ink.strokes()[0].geometry_revision(), rev);
    assert!(ink.undo());
    assert_eq!(ink.strokes()[0].geometry_revision(), rev);
    assert!(ink.duplicate_selected());
    assert!(!ink.can_redo());
    assert_eq!(ink.strokes().len(), 2);
    assert_eq!(ink.strokes()[1].samples[0].point(), at(20., 20.));
    assert_ne!(ink.strokes()[0].id, ink.strokes()[1].id);
    assert!(ink.selected(1));
    ink.clear_history();
    assert!(!ink.can_undo());
}

#[test]
fn serialization_preserves_original_samples_and_ignores_runtime_state() {
    let mut canvas = Canvas::from_json(r#"{"vendor":{"locked":true}}"#).unwrap();
    let mut ink = Ink::new(vec![line("rune-ink-5", 0.)]);
    ink.begin(
        Brush::Pen,
        "#AdC67F",
        4.5,
        0.9,
        Sample::new(at(-2.5, 3.1), Some(0.5), 1.5),
    );
    let rev = ink.strokes()[1].geometry_revision();
    ink.push(input(20., 31.));
    assert_ne!(ink.strokes()[1].geometry_revision(), rev);
    ink.finish();
    assert_eq!(ink.strokes()[1].id, "rune-ink-6");
    ink.write_to(&mut canvas).unwrap();
    let raw = canvas.to_json().unwrap();
    assert!(!raw.contains("outline"));
    assert!(!raw.contains("history"));
    assert_eq!(canvas.extra["vendor"]["locked"], true);
    let saved = Canvas::from_json(&raw).unwrap();
    let restored = Ink::from_canvas(&saved).unwrap();
    assert_eq!(restored.strokes(), ink.strokes());
    assert!(!restored.can_undo());
    assert!(saved.nodes.is_none());
    ink::write(&mut canvas, &[]).unwrap();
    assert!(!canvas.extra.contains_key(ink::KEY));
}

#[test]
fn svg_is_bounded_xml_safe_and_portable_to_ordinary_json_canvas() {
    let mut canvas = Canvas::default();
    let mut ink = Ink::new(vec![line("a", -12.5)]);
    ink.select_all();
    ink.recolor("\"><script/>");
    ink.write_to(&mut canvas).unwrap();
    let (rect, xml) = ink::svg(ink.strokes()).unwrap();
    assert!(rect.contains_rect(ink.strokes()[0].bounds()));
    assert!(xml.contains("fill-opacity=\"0.38\""));
    assert!(!xml.contains("script"));
    let original = canvas.clone();
    ink::add_svg_proxy(&mut canvas, rect, "assets/drawing.svg".into());
    ink::add_svg_proxy(&mut canvas, rect, "assets/drawing.svg".into());
    assert_eq!(canvas.nodes().len(), 1);
    let mut reopened = Canvas::from_json(&canvas.to_json().unwrap()).unwrap();
    ink::remove_svg_proxy(&mut reopened);
    assert_eq!(reopened, original);
    let id = canvas.nodes()[0].id.clone();
    canvas.edges_mut().push(Edge::new("a", &id, &id));
    ink::remove_svg_proxy(&mut canvas);
    assert!(canvas.validate().is_ok());
}

#[test]
fn invalid_or_missing_data_never_becomes_a_silent_blank_rewrite() {
    let mut canvas = Canvas::default();
    assert!(ink::read(&canvas).unwrap().is_empty());
    canvas.extra.insert(
        ink::KEY.into(),
        json!([{"id":"bad","width":1,"opacity":2,
        "brush":"pen","color":"#010203","samples":[]}]),
    );
    assert!(Ink::from_canvas(&canvas).is_err());
    assert_eq!(canvas.extra[ink::KEY][0]["id"], "bad");
}

#[test]
fn eraser_tracks_the_smoothed_curve_between_sparse_samples() {
    let stroke = Stroke::new(
        "arc",
        Brush::Highlighter,
        "#123",
        2.,
        1.,
        vec![input(0., 0.), input(100., 0.), input(100., 100.)],
    );
    // 三次曲线在 (56,-6) 附近经过，单纯检查控制折线会漏擦。
    let point = at(56., -6.);
    assert!(stroke.hit(point, 0.));
    let mut ink = Ink::new(vec![stroke.clone()]);
    ink.begin_cut(point, 1.);
    assert!(ink.finish());
    assert_eq!(ink.strokes().len(), 2);
    assert_eq!(ink.strokes()[0].samples[0], stroke.samples[0]);
    assert_eq!(ink.strokes()[1].samples.last(), stroke.samples.last());
    assert!(ink.hit(point, 0.2).is_none());
}

#[test]
fn dense_straight_line_keeps_all_editable_points_but_reduces_mesh() {
    let samples = (0..5000).map(|i| input(i as f64 * 0.25, 0.)).collect();
    let stroke = Stroke::new("fast", Brush::Highlighter, "#abcd00", 8., 0.3, samples);
    assert_eq!(stroke.samples.len(), 5000);
    assert!(stroke.outline().len() < 256);
    assert!(stroke.hit(at(1234., 0.), 0.));
}

#[test]
fn pressure_spikes_survive_straight_line_simplification() {
    let samples = (0..100)
        .map(|i| {
            Sample::new(
                at(i as f64 * 2., 0.),
                Some(if i == 30 { 1. } else { 0.1 }),
                i as f64 / 40.,
            )
        })
        .collect();
    let stroke = Stroke::new("variable", Brush::Pen, "#abcd00", 8., 0.3, samples);
    assert!(stroke.hit(at(60., 3.), 0.));
    assert!(!stroke.hit(at(30., 3.), 0.));
}

#[test]
fn drawing_gesture_retargets_cancel_and_undo_never_mutate_a_saved_snapshot() {
    let mut ink = Ink::new(vec![line("a", 0.)]);
    ink.begin(Brush::Pencil, "#935", 4., 0.8, input(10., 20.));
    let saved = ink.strokes().to_vec();
    let revision = saved[1].geometry_revision();
    ink.push(input(60., 90.));
    assert_eq!(saved[1].geometry_revision(), revision);
    assert_eq!(saved[1].samples.len(), 1);
    assert_ne!(ink.strokes()[1].geometry_revision(), revision);
    ink.cancel();
    assert_eq!(ink.strokes().len(), 1);
    assert!(!ink.can_undo());
}

#[test]
fn clipboard_keeps_order_centres_bounds_reassigns_ids_and_undoes_in_one_step() {
    let mut source = Ink::new(vec![line("rune-ink-1", 0.), line("b", 20.), line("c", 80.)]);
    source.select(2, false);
    source.select(0, true);
    let copied = source.copy_selected();
    assert_eq!(copied.len(), 2);
    assert_eq!(copied[0].id, "rune-ink-1");
    let mut target = Ink::default();
    let at = at(-400., 680.);
    assert!(target.paste(&copied, at));
    assert_eq!(target.selection_bounds().unwrap().center(), at);
    assert_eq!(
        target.strokes()[1].samples[0].y - target.strokes()[0].samples[0].y,
        80.
    );
    assert_ne!(target.strokes()[0].id, copied[0].id);
    assert_ne!(target.strokes()[0].id, target.strokes()[1].id);
    assert!(!target.paste(&[], at));
    assert!(target.undo());
    assert!(target.strokes().is_empty());
    assert!(target.redo());
    assert_eq!(target.strokes().len(), 2);
}
