//! 离屏渲染：把卡片元素栅格化为可写入剪贴板的 PNG 像素。

use rune::{
    El, Env, FontSmoothing, Runtime,
    render::cpu_boot::{CpuPainter, Scene, Target, attach_text},
};

pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// `width`/`height` 是逻辑尺寸，`scale` 同时用于布局倍率与像素密度。
pub fn render(root: El, width: f32, height: f32, scale: f32) -> Result<Bitmap, String> {
    if !width.is_finite() || !height.is_finite() || width <= 0. || height <= 0. {
        return Err("卡片尺寸无效".into());
    }
    let scale = scale.clamp(0.25, 4.);
    let pixel_w = (width * scale).round().clamp(1., 4096.) as u32;
    let pixel_h = (height * scale).round().clamp(1., 4096.) as u32;
    let mut runtime = Runtime::new(
        root,
        |el: &El, _| el.clone(),
        (width, height),
        Env::new(false, scale),
    );
    runtime.set_transparent(true);
    runtime.set_srgb_blend(true);
    runtime.set_font_smoothing(FontSmoothing::On);
    attach_text(&mut runtime.text.atlas);
    runtime.frame(0.);
    let mut painter = CpuPainter::new(1);
    painter.fill_masks(&mut runtime.text.atlas);
    let scene = Scene::new(
        &runtime.instances,
        &runtime.text.atlas,
        &runtime.images,
        (pixel_w, pixel_h),
        runtime.clear_color(),
    )
    .fade_stops(runtime.fade_stops());
    let mut pixels = vec![0; (pixel_w * pixel_h * 4) as usize];
    painter
        .paint(&scene, &mut Target::new(&mut pixels, pixel_w, pixel_h))
        .map_err(|err| format!("卡片图片绘制失败，{err:?}"))?;
    // CpuPainter 输出预乘 BGRA；剪贴板与 PNG 都需要非预乘 sRGB RGBA。
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
        let alpha = u16::from(pixel[3]);
        if (1..255).contains(&alpha) {
            for channel in &mut pixel[..3] {
                *channel = ((u16::from(*channel) * 255 + alpha / 2) / alpha).min(255) as u8;
            }
        }
    }
    Ok(Bitmap {
        width: pixel_w,
        height: pixel_h,
        rgba: pixels,
    })
}
