use super::{MAX_INPUT, Page, Viewport, region};
use std::error::Error;
use std::future::{Future, IntoFuture};
use std::path::Path;
use std::pin::pin;
use std::sync::{Arc, mpsc};
use std::task::{Context, Poll, Wake, Waker};
use std::time::{Duration, Instant};
use windows::Data::Pdf::{PdfDocument, PdfPage, PdfPageRenderOptions};
use windows::Foundation::Rect;
use windows::Graphics::Imaging::{
    BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapPixelFormat, BitmapTransform,
    ColorManagementMode, ExifOrientationMode,
};
use windows::Storage::FileAccessMode;
use windows::Storage::Streams::{IRandomAccessStream, InMemoryRandomAccessStream};
use windows::Win32::System::WinRT::{
    CreateRandomAccessStreamOnFile, RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize,
};
use windows::core::{HSTRING, Interface, Result as WinResult};
use windows_future::IAsyncInfo;

type RenderResult<T> = Result<T, Box<dyn Error>>;
const DIP_PER_POINT: f64 = 96. / 72.;

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: 仅在当前线程成功初始化后创建本地守卫，最后释放。
        unsafe { RoUninitialize() };
    }
}

struct OpenPage(PdfPage);
impl Drop for OpenPage {
    fn drop(&mut self) {
        let _ = self.0.Close();
    }
}

struct Ready(mpsc::SyncSender<()>);
impl Wake for Ready {
    fn wake(self: Arc<Self>) {
        let _ = self.0.try_send(());
    }
}

// 只挂起调用方工作线程，由 WinRT 完成事件唤醒。打开、渲染和读回共享同一截止时间。
fn wait<T>(
    op: impl IntoFuture<Output = WinResult<T>> + Interface,
    deadline: Instant,
) -> RenderResult<T> {
    let control = op.cast::<IAsyncInfo>()?;
    let (sender, receiver) = mpsc::sync_channel(1);
    let waker = Waker::from(Arc::new(Ready(sender)));
    let mut task = pin!(op.into_future());
    loop {
        if let Poll::Ready(result) = task.as_mut().poll(&mut Context::from_waker(&waker)) {
            return Ok(result?);
        }
        if receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .is_err()
        {
            let _ = control.Cancel();
            return Err("系统 PDF 服务超时".into());
        }
    }
}

pub(super) fn render(
    path: &Path,
    page: u32,
    crop: Option<[f64; 4]>,
    side: u32,
) -> RenderResult<Page> {
    // SAFETY: 在同一工作线程配对 RoInitialize / RoUninitialize，不改变已存在的 STA。
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let _apartment = Apartment;
    let deadline = Instant::now() + Duration::from_secs(15);
    // SAFETY: 路径已校验为本地绝对路径，HSTRING 以 NUL 结尾且在调用期间有效。
    let input: IRandomAccessStream = unsafe {
        CreateRandomAccessStreamOnFile(&HSTRING::from(path), FileAccessMode::Read.0 as u32)
    }
    .map_err(|e| format!("无法打开文件流，{e}"))?;
    if input.Size()? > MAX_INPUT {
        return Err("PDF 文件过大".into());
    }
    let doc = wait(PdfDocument::LoadFromStreamAsync(&input)?, deadline)
        .map_err(|e| format!("系统无法加载文档，{e}"))?;
    let pages = doc.PageCount()?;
    if page > pages {
        return Err(format!("页码超出范围，文档共 {pages} 页").into());
    }
    let opened = OpenPage(doc.GetPage(page - 1)?);
    let size = opened.0.Size()?;
    // Size 按显示方向返回 DIP，CropBox/MediaBox 仍是原始左下角坐标。
    let point = |n| {
        let pt = f64::from(n) / DIP_PER_POINT;
        if (pt - pt.round()).abs() < 1e-4 {
            pt.round()
        } else {
            pt
        }
    };
    let points = [size.Width, size.Height].map(point);
    let boxes = opened.0.Dimensions()?;
    let (trim, media) = (boxes.CropBox()?, boxes.MediaBox()?);
    let left = point(trim.X.max(media.X));
    let bottom = point(trim.Y.max(media.Y));
    let turns = opened.0.Rotation()?.0.rem_euclid(4) as u16;
    let [w, h] = if turns.is_multiple_of(2) {
        points
    } else {
        [points[1], points[0]]
    };
    let viewport = Viewport {
        bounds: [left, bottom, left + w, bottom + h],
        rotation: turns * 90,
    };
    let r = region(viewport, crop, side)?;
    let options = PdfPageRenderOptions::new()?;
    if crop.is_some() {
        let dip = |n| (n * DIP_PER_POINT) as f32;
        options.SetSourceRect(Rect {
            X: dip(r.x),
            Y: dip(r.y),
            Width: dip(r.w),
            Height: dip(r.h),
        })?;
    }
    options.SetDestinationWidth(r.width)?;
    options.SetDestinationHeight(r.height)?;
    options.SetIsIgnoringHighContrast(true)?;
    // BMP 仅作为内存内的系统编解码器交接格式，避免先压缩再解压 PNG。
    options.SetBitmapEncoderId(BitmapEncoder::BmpEncoderId()?)?;
    let output = InMemoryRandomAccessStream::new()?;
    wait(
        opened.0.RenderWithOptionsToStreamAsync(&output, &options)?,
        deadline,
    )?;
    drop(opened);
    output.Seek(0)?;
    let decoder = wait(BitmapDecoder::CreateAsync(&output)?, deadline)?;
    let (width, height) = (decoder.PixelWidth()?, decoder.PixelHeight()?);
    if (width, height) != (r.width, r.height) {
        return Err(format!("系统返回了意外的页面尺寸 {width} × {height}").into());
    }
    let pixels = wait(
        decoder.GetPixelDataTransformedAsync(
            BitmapPixelFormat::Rgba8,
            BitmapAlphaMode::Straight,
            &BitmapTransform::new()?,
            ExifOrientationMode::IgnoreExifOrientation,
            ColorManagementMode::DoNotColorManage,
        )?,
        deadline,
    )?
    .DetachPixelData()?;
    if pixels.len() != (width * height * 4) as usize {
        return Err("系统返回了不完整的像素数据".into());
    }
    Ok(Page {
        width,
        height,
        rgba: pixels.to_vec(),
        pages,
        points,
        viewport,
    })
}
