use super::*;

fn pixel(bytes: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
    let i = (y * width + x) * 4;
    bytes[i..i + 4].try_into().unwrap()
}

#[test]
fn transparent_canvas_preserves_css_position_at_high_dpi() {
    let mut surface = Surface::new();
    let card = [8., 8., 40., 34., 0xdadfdb as f32, 0xcc5511 as f32, 0., 1.];
    let bytes = surface.render(120, 104, 2., 1., &card, &[]).unwrap();
    assert_eq!(bytes.len(), 120 * 104 * 4);
    assert_eq!(pixel(&bytes, 120, 50, 50), [0xcc, 0x55, 0x11, 255]);
    assert!(pixel(&bytes, 120, 16, 16)[3] < 40);
    assert!(pixel(&bytes, 120, 50, 88)[3] > 0);
    assert_eq!(
        bytes,
        surface.render_rgba(120, 104, 2., 1., &card, &[]).unwrap()
    );
    let cleared = surface.render_rgba(120, 104, 2., 1., &[], &[]).unwrap();
    assert!(cleared.iter().all(|v| *v == 0));
}

#[test]
fn group_and_selection_use_unpremultiplied_color_and_paint_order() {
    let mut surface = Surface::new();
    let nodes = [
        0.,
        0.,
        100.,
        80.,
        0xff0000 as f32,
        0xff0000 as f32,
        1.,
        0.08,
        30.,
        20.,
        40.,
        40.,
        0x22675e as f32,
        0.,
        10.,
        0.,
    ];
    let bytes = surface.render(100, 80, 1., 1., &nodes, &[]).unwrap();
    let group = pixel(&bytes, 100, 50, 40);
    assert_eq!(&group[..3], &[255, 0, 0]);
    assert!((19..=22).contains(&group[3]));
    assert_eq!(pixel(&bytes, 100, 30, 40), [34, 103, 94, 255]);
    assert_eq!(pixel(&bytes, 100, 0, 0), [0; 4]);
}

#[test]
fn curves_arrowheads_and_resize_preserve_consistent_pixels() {
    let mut surface = Surface::new();
    let line = [12., 24., 36., 24., 64., 24., 88., 24., 0x124082 as f32, 3.];
    let frame = surface.render(100, 56, 1., 1., &[], &line).unwrap();
    assert!(pixel(&frame, 100, 50, 24)[3] > 100);
    for x in [20, 79] {
        assert!(pixel(&frame, 100, x, 26)[3] > 120);
    }
    let curve = [12., 12., 42., 12., 58., 44., 88., 44., 0., 4.];
    let updated = surface.render(100, 56, 1., 1., &[], &curve).unwrap();
    assert!(pixel(&updated, 100, 50, 28)[3] > 100);
    assert_eq!(pixel(&updated, 100, 20, 24), [0; 4]);
    let resized = surface.render(200, 112, 2., 1., &[], &curve).unwrap();
    assert!(pixel(&resized, 200, 100, 56)[3] > 100);
    assert_eq!(
        resized,
        Surface::new()
            .render(200, 112, 2., 1., &[], &curve)
            .unwrap()
    );
}

#[test]
fn malformed_data_is_rejected_before_rendering() {
    assert!(validate_frame(f32::NAN, &[], &[]).is_err());
    assert!(validate_frame(1., &[0.; 7], &[]).is_err());
    assert!(validate_frame(1., &[], &[0.; 9]).is_err());
    assert!(validate_frame(1., &[f32::INFINITY; 8], &[]).is_err());
    let mut surface = Surface::new();
    for (w, h, s) in [
        (0, 10, 1.),
        (10, 10, 0.),
        (u32::MAX, u32::MAX, 1.),
        (8192, 8192, 1.),
    ] {
        assert!(surface.render(w, h, s, 1., &[], &[]).is_err());
    }
}
