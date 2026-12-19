//! 这些函数只在 Rune 的 Latest 后台任务中执行。El 和 Runtime 保持在线程内。
use std::{
    cell::Cell,
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};

use exchange::Embed;
use rune::{
    Color, Env, FontSmoothing, Image, ImageCache, PaintCommand, Runtime, TextStyle,
    render::cpu_boot::{CpuPainter, Scene, Target, attach_text},
};
use rune_kit_core::{Markdown, MarkdownStyle, math};
use rune_mermaid::{DiagramStyle, Hover, MermaidError, try_render_drawing};

struct Bitmap {
    width: u32,
    height: u32,
    rgba: Arc<[u8]>,
}

pub(super) fn image(source: Embed, cache: &ImageCache) -> Result<Image, String> {
    let bitmap = match source {
        Embed::Latex { source } => equation(&source)?,
        Embed::Mermaid { source } => diagram(&source)?,
        Embed::Pdf { .. } => return Err("PDF 应由页面引擎处理".into()),
    };
    let image = cache.rgba(bitmap.width, bitmap.height, bitmap.rgba);
    image.warm();
    Ok(image)
}

fn equation(source: &str) -> Result<Bitmap, String> {
    let source = source.trim();
    let source = source
        .strip_prefix("$$")
        .and_then(|s| s.strip_suffix("$$"))
        .unwrap_or(source)
        .trim();
    if source.is_empty() || source.len() > 16 * 1024 {
        return Err("公式为空或超过 16 KiB".into());
    }
    // 公式只能占一个封闭的代码块，不能被原文中的反引号提前关闭。
    let fence = "`".repeat(
        3.max(
            source
                .lines()
                .map(|line| {
                    let line = line.trim_start();
                    line.len() - line.trim_start_matches('`').len() + 1
                })
                .max()
                .unwrap_or_default(),
        ),
    );
    let doc = format!("{fence}math\n{source}\n{fence}");
    let client = math::Client::default();
    let (send, done) = mpsc::sync_channel(1);
    client.set_waker(Arc::new(move || {
        let _ = send.try_send(());
    }));

    // 超长公式可能超过 RaTeX 的 4096px / 1Mpx 限制，第二档减小字号和采样倍率。
    for (size, scale) in [(34., 3.), (16., 1.5)] {
        let style = MarkdownStyle::neutral(false)
            .body_font(TextStyle::new(size, 400.))
            .math_scale(scale)
            .text(Color::srgb(0x1e302f))
            .code_margin(0., 0.);
        let mut runtime = Runtime::new(
            (doc.clone(), style, Cell::new(false)),
            |(doc, style, finished), _| {
                finished.set(math::version("equation") != 0);
                math::collect("equation", || Markdown::new(doc.as_str()).render(style))
            },
            (4096., 1024.),
            Env::new(false, 1.),
        );
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            // 语义快照直接提供 Rune 公式位图，无需创建窗口、GPU 表面或回读纹理。
            let snapshot = runtime.frame_snapshot(0.).snapshot;
            for cmd in snapshot.commands {
                if let PaintCommand::Image {
                    size_px: [width, height],
                    rgba8,
                    ..
                } = cmd
                {
                    return Ok(Bitmap {
                        width,
                        height,
                        rgba: rgba8,
                    });
                }
            }
            if runtime.state.2.get()
                || done
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .is_err()
            {
                break;
            }
            if client.changed() {
                // 快照取的是排版后的静态图。跳过源码到公式的淡入，以免在零时刻读到透明帧。
                runtime.update(|_, tx| tx.instant());
            }
        }
    }
    Err("公式无法排版，请检查 LaTeX 语法或公式长度".into())
}

fn mermaid_error(reason: MermaidError) -> String {
    match reason {
        MermaidError::Empty => "Mermaid 源码中没有图表".into(),
        MermaidError::UnsupportedDiagram { header } => {
            format!(
                "不支持的 Mermaid 图表类型 {}",
                &header[..header.floor_char_boundary(64)]
            )
        }
        MermaidError::ItemLimitExceeded { limit, .. } => format!("Mermaid 图表超出 {limit} 项限制"),
        MermaidError::DepthLimitExceeded { limit, .. } => {
            format!("Mermaid 图表最多嵌套 {limit} 层")
        }
        MermaidError::LayoutLimitExceeded { .. } => "Mermaid 连线过于复杂，请简化图表".into(),
        MermaidError::NoItems { line: Some(n), .. } => format!("无法解析 Mermaid 第 {n} 行"),
        _ => "Mermaid 排版失败，请检查图表语法".into(),
    }
}

fn diagram(source: &str) -> Result<Bitmap, String> {
    if source.trim().is_empty() || source.len() > 128 * 1024 {
        return Err("Mermaid 源码为空或超过 128 KiB".into());
    }
    let mut style = DiagramStyle::neutral(false).min_scale(0.);
    style.max_width = 2048.;
    let drawing =
        try_render_drawing(source, &style, Hover::Off, Color::BLACK).map_err(mermaid_error)?;
    let [w, h] = drawing.size;
    if !w.is_finite() || !h.is_finite() || w <= 0. || h <= 0. {
        return Err("Mermaid 没有可绘制区域".into());
    }
    // DrawingModel 持有 Rc，不能跨线程。使用 Rune 的原生文本回退与矢量绘制，
    // 只在源码改变时栅格一次。长边与像素总数双重限制单张纹理的开销。
    let scale = (2304. / w.max(h))
        .min((2_097_152. / (w * h)).sqrt())
        .min(4.);
    let width = (w * scale).ceil().clamp(1., 2304.) as u32;
    let height = (h * scale).ceil().clamp(1., 2304.) as u32;
    let mut runtime = Runtime::new(
        drawing.el.size(w, h),
        |el, _| el.clone(),
        (w, h),
        Env::new(false, scale),
    );
    runtime.set_transparent(true);
    runtime.set_srgb_blend(true);
    runtime.set_font_smoothing(FontSmoothing::Off);
    attach_text(&mut runtime.text.atlas);
    runtime.frame(0.);
    let mut painter = CpuPainter::new(1);
    painter.fill_masks(&mut runtime.text.atlas);
    let scene = Scene::new(
        &runtime.instances,
        &runtime.text.atlas,
        &runtime.images,
        (width, height),
        runtime.clear_color(),
    )
    .fade_stops(runtime.fade_stops());
    let mut pixels = vec![0; (width * height * 4) as usize];
    painter
        .paint(&scene, &mut Target::new(&mut pixels, width, height))
        .map_err(|e| format!("Mermaid 图像绘制失败，{e:?}"))?;
    // CpuPainter 输出预乘 BGRA，ImageCache 接受非预乘 sRGB RGBA。
    for p in pixels.as_chunks_mut::<4>().0 {
        p.swap(0, 2);
        let alpha = u16::from(p[3]);
        if (1..255).contains(&alpha) {
            for c in &mut p[..3] {
                *c = ((u16::from(*c) * 255 + alpha / 2) / alpha).min(255) as u8;
            }
        }
    }
    Ok(Bitmap {
        width,
        height,
        rgba: pixels.into(),
    })
}
