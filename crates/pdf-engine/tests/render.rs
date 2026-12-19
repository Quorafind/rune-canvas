use pdf_engine::{Page, render};
use std::path::Path;

fn fixture() -> &'static Path {
    Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/quadrants.pdf"))
}

fn pixel(page: &Page, x: u32, y: u32) -> &[u8] {
    let offset = ((y * page.width + x) * 4) as usize;
    &page.rgba[offset..offset + 4]
}

#[test]
fn actual_document_returns_correct_page_pixels() {
    let path = fixture().canonicalize().unwrap();
    let page = render(&path, 1, None, 300).unwrap();
    assert_eq!((page.pages, page.width, page.height), (3, 300, 200));
    assert!((page.points[0] - 600.).abs() < 0.1 && (page.points[1] - 400.).abs() < 0.1);
    assert_eq!(page.rgba.len(), 300 * 200 * 4);
    assert_eq!(pixel(&page, 20, 30), [0, 0, 255, 255]);
    assert_eq!(pixel(&page, 190, 30), [255, 255, 0, 255]);
    assert_eq!(pixel(&page, 20, 125), [255, 0, 0, 255]);
    assert_eq!(pixel(&page, 190, 125), [0, 255, 0, 255]);
    assert!(render(&path, 4, None, 100).is_err());
}

#[test]
fn direct_render_of_bottom_right_quadrant_at_two_resolutions() {
    for size in [120, 720] {
        let page = render(fixture(), 1, Some([300., 0., 600., 200.]), size).unwrap();
        assert_eq!(page.width, size);
        assert_eq!(page.height, size * 2 / 3);
        assert_eq!(pixel(&page, 3, 3), [0, 255, 0, 255]);
        assert_eq!(pixel(&page, size - 4, page.height - 4), [0, 255, 0, 255]);
    }
}

#[test]
fn page_size_reflects_crop_box_and_rotation() {
    let rotated = render(fixture(), 2, None, 400).unwrap();
    assert_eq!((rotated.width, rotated.height), (300, 400));
    let unrotated = render(fixture(), 3, None, 400).unwrap();
    assert_eq!((unrotated.width, unrotated.height), (400, 300));
}

#[test]
fn crop_uses_original_pdf_coordinates_even_on_a_rotated_page() {
    for index in [2, 3] {
        let page = render(fixture(), index, Some([120., 50., 280., 180.]), 160).unwrap();
        assert_eq!(page.viewport.bounds, [100., 30., 500., 330.]);
        assert_eq!(page.viewport.rotation, if index == 2 { 90 } else { 0 });
        assert_eq!(
            (page.width, page.height),
            if index == 2 { (130, 160) } else { (160, 130) }
        );
        assert_eq!(pixel(&page, 2, 2), [255, 0, 0, 255]);
        assert_eq!(
            pixel(&page, page.width - 3, page.height - 3),
            [255, 0, 0, 255]
        );
    }
}

#[test]
fn project_example_renders_all_three_pages() {
    let path = Path::new(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../examples/media/pages.pdf"
    ));
    let mut panels = Vec::new();
    for index in 1..=3 {
        let page = render(path, index, None, 600).unwrap();
        assert_eq!((page.pages, page.width, page.height), (3, 600, 400));
        let paper = pixel(&page, 5, 5);
        assert!(paper[0] >= 250 && paper[1] >= 248 && paper[2] >= 242 && paper[3] == 255);
        panels.push(
            render(path, index, Some([30., 60., 570., 280.]), 270)
                .unwrap()
                .rgba,
        );
    }
    assert!(panels.windows(2).all(|pair| pair[0] != pair[1]));
}
