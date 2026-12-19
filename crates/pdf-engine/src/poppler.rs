//! 非 Windows 桌面可用系统安装的 Poppler。仅读取本地文件，像素通过管道交接。
use super::{Page, Viewport, region};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

fn run(
    program: &str,
    args: &[&str],
    path: &Path,
    limit: usize,
    deadline: Instant,
) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .args(args)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法运行 {program}，请检查 Poppler 安装，{e}"))?;
    let output = child.stdout.take().expect("子进程已配置标准输出管道");
    thread::scope(|scope| {
        // 一边读取一边检查子进程，避免满管道阻塞及恶意元数据无限分配。
        let reader = scope.spawn(move || {
            let mut bytes = Vec::new();
            output
                .take(limit as u64 + 1)
                .read_to_end(&mut bytes)
                .map(|_| bytes)
        });
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(Some(_)) => return Err(format!("{program} 无法读取此页")),
                Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(5)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("{program} 执行超时或进程异常"));
                }
            }
        }
        let bytes = reader
            .join()
            .map_err(|_| "PDF 读取线程异常")?
            .map_err(|e| e.to_string())?;
        if bytes.len() > limit {
            return Err("PDF 输出尺寸超限".into());
        }
        Ok(bytes)
    })
}

fn metadata(info: &str) -> Option<(u32, Viewport)> {
    let last = |field: &str| {
        info.lines().rev().find_map(|line| {
            let (name, value) = line.split_once(':')?;
            (name.starts_with("Page") && name.ends_with(field)).then_some(value.trim())
        })
    };
    let pages = last("Pages")?.parse().ok()?;
    let mut values = last(" CropBox")?.split_ascii_whitespace();
    let mut bounds = [0.; 4];
    for item in &mut bounds {
        *item = values.next()?.parse().ok()?;
    }
    let rotation = last(" rot")?.parse::<i32>().ok()?.rem_euclid(360) as u16;
    Some((pages, Viewport { bounds, rotation }))
}

pub(super) fn render(
    path: &Path,
    page: u32,
    rect: Option<[f64; 4]>,
    side: u32,
) -> Result<Page, String> {
    let deadline = Instant::now() + Duration::from_secs(15);
    let number = page.to_string();
    let info = run(
        "pdfinfo",
        &["-f", &number, "-l", &number, "-box"],
        path,
        256 * 1024,
        deadline,
    )?;
    let (pages, viewport) = metadata(&String::from_utf8_lossy(&info)).ok_or("无法读取 PDF 尺寸")?;
    let points = viewport.display_points(None).ok_or("无效的页面边界")?;
    if page > pages {
        return Err(format!("文档只有 {pages} 页"));
    }
    let r = region(viewport, rect, side)?;
    let scale = f64::from(side) / r.w.max(r.h);
    if points[0].max(points[1]) * scale > f64::from(i32::MAX) {
        return Err("PDF 坐标超出 Poppler 范围".into());
    }
    let (width, height) = (r.width, r.height);
    let area = (width * height) as usize;
    let xy = |n: f64| ((n * scale).floor() as u32).to_string();
    let ppm = run(
        "pdftoppm",
        &[
            "-f",
            &number,
            "-l",
            &number,
            "-singlefile",
            "-cropbox",
            "-r",
            &(72. * scale).to_string(),
            "-x",
            &xy(r.x),
            "-y",
            &xy(r.y),
            "-W",
            &width.to_string(),
            "-H",
            &height.to_string(),
        ],
        path,
        3 * area + 128,
        deadline,
    )?;
    let header = format!("P6\n{width} {height}\n255\n");
    let rgb = ppm
        .strip_prefix(header.as_bytes())
        .ok_or("无法识别 Poppler 返回的尺寸或格式")?;
    if rgb.len() != 3 * area {
        return Err("PDF 像素数据不完整".into());
    }
    let mut rgba = Vec::with_capacity(4 * area);
    for &[r, g, b] in rgb.as_chunks::<3>().0 {
        rgba.extend_from_slice(&[r, g, b, 255]);
    }
    Ok(Page {
        width,
        height,
        rgba,
        pages,
        points,
        viewport,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_pdfinfo_with_rotation() {
        let text =
            "Pages: 9\nPage   3 CropBox: 0 0 80.5 325\nPage   3 rot: 270\nFile size: 1200 bytes\n";
        let (pages, viewport) = metadata(text).unwrap();
        assert_eq!(pages, 9);
        assert_eq!(viewport.display_points(None), Some([325., 80.5]));
    }

    #[test]
    #[cfg_attr(windows, ignore = "非 Windows 后备通路，需安装 Poppler 工具")]
    fn poppler_reads_real_crop() {
        let path = Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/quadrants.pdf"));
        let page = render(path, 1, Some([300., 0., 600., 200.]), 120).unwrap();
        assert_eq!(page.points, [600., 400.]);
        assert_eq!((page.pages, page.width, page.height), (3, 120, 80));
        assert_eq!(page.rgba[480..484], [0, 255, 0, 255]);
        let rotated = render(path, 2, Some([120., 50., 280., 180.]), 160).unwrap();
        assert_eq!((rotated.width, rotated.height), (130, 160));
        assert_eq!(rotated.rgba[520..524], [255, 0, 0, 255]);
    }
}
