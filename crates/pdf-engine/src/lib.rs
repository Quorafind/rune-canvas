//! 后台 PDF 页渲染。坐标以 PDF 点为单位，所有公开页码从 1 开始。
use std::path::Path;

mod viewport;
pub use viewport::Viewport;

#[cfg(any(not(windows), test))]
mod poppler;
#[cfg(not(windows))]
use poppler as backend;
#[cfg(windows)]
mod winrt;
#[cfg(windows)]
use winrt as backend;

const MAX_SIDE: u32 = 4096;
const MAX_INPUT: u64 = 512 * 1024 * 1024;

#[derive(Debug)]
pub struct Page {
    pub width: u32,
    pub height: u32,
    /// 从上到下逐行存放，非预乘 sRGB RGBA8。
    pub rgba: Vec<u8>,
    pub pages: u32,
    /// 未局部裁剪的整页显示尺寸，1 点为 1/72 英寸。
    pub points: [f64; 2],
    pub viewport: Viewport,
}

/// 从本地文件渲染一页。此函数等待系统解码器完成，只应在后台工作线程中调用。
/// rect 使用未旋转的原始 PDF 点坐标，顺序为 [左、下、右、上]，部分越界时取交集。
/// 输出长边至多 4096 像素，可在缩放跨档时以新尺寸重绘原始内容。
pub fn render(
    path: &Path,
    page: u32,
    rect: Option<[f64; 4]>,
    target_side: u32,
) -> Result<Page, String> {
    if page == 0 {
        return Err("PDF 页码从 1 开始".into());
    }
    if target_side == 0 {
        return Err("渲染尺寸必须大于 0".into());
    }
    if let Some([left, bottom, right, top]) = rect
        && (![left, bottom, right, top].into_iter().all(f64::is_finite)
            || right <= left
            || top <= bottom)
    {
        return Err("PDF 裁剪区域无效".into());
    }
    let path = std::path::absolute(path).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p))
            if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return Err("仅支持本机 PDF 文件".into());
        }
    }
    let meta = path.metadata().map_err(|e| format!("无法读取 PDF，{e}"))?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_INPUT {
        return Err("请选择非空且不超过 512 MiB 的 PDF 文件".into());
    }
    backend::render(&path, page, rect, target_side.min(MAX_SIDE))
        .map_err(|e| format!("PDF 第 {page} 页渲染失败，{e}"))
}

struct Region {
    /// 渲染器使用左上原点，单位仍为点。
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    width: u32,
    height: u32,
}

fn region(viewport: Viewport, crop: Option<[f64; 4]>, side: u32) -> Result<Region, String> {
    let [w, h] = viewport
        .display_points(None)
        .ok_or("无法确定 PDF 页面尺寸")?;
    if ![w, h].iter().all(|&n| n.is_finite() && n > 0.0) {
        return Err("无法确定 PDF 页面尺寸".into());
    }
    let [left, top, _, _] = viewport
        .normalized(None, crop.unwrap_or(viewport.bounds))
        .ok_or("裁剪区域超出页面")?;
    let (x, y) = (left * w, top * h);
    let [clipped_w, clipped_h] = viewport.display_points(crop).ok_or("裁剪区域超出页面")?;
    let scale = f64::from(side) / clipped_w.max(clipped_h);
    if !scale.is_finite() || scale > 4096.0 {
        return Err("裁剪区域过小".into());
    }
    let pixels = |n: f64| (n * scale).round().clamp(1., f64::from(side)) as u32;
    Ok(Region {
        x,
        y,
        w: clipped_w,
        h: clipped_h,
        width: pixels(clipped_w),
        height: pixels(clipped_h),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_is_clipped_before_scaling_and_flipping_y() {
        let viewport = Viewport::new([600., 400.]);
        let r = region(viewport, Some([-20., 100., 300., 250.]), 900).unwrap();
        assert_eq!([r.x, r.y, r.w, r.h], [0., 150., 300., 150.]);
        assert_eq!([r.width, r.height], [900, 450]);
        assert!(region(viewport, Some([600., 100., 720., 250.]), 64).is_err());
    }

    #[test]
    fn malformed_arguments_fail_before_io() {
        let path = Path::new("missing.pdf");
        assert!(render(path, 0, None, 128).unwrap_err().contains("页码"));
        assert!(render(path, 1, None, 0).unwrap_err().contains("尺寸"));
        for rect in [[0., 0., f64::NAN, 2.], [5., 2., 3., 4.], [0., 0., 3., 0.]] {
            assert!(
                render(path, 1, Some(rect), 128)
                    .unwrap_err()
                    .contains("裁剪")
            );
        }
    }
}
