use crate::engine::Job;
use crate::{Frame, video};
use image::{DynamicImage, ImageDecoder, ImageReader, Limits};
use std::path::{Path, PathBuf};
use std::sync::Arc;

fn local_file(path: &Path) -> Result<PathBuf, String> {
    let name = path.to_string_lossy();
    if name.contains("://") || name.starts_with("//") {
        return Err("仅支持本地媒体文件".into());
    }
    let path = std::path::absolute(path).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p))
            if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return Err("只允许本机盘符路径".into());
        }
    }
    if !path.is_file() {
        return Err("媒体文件不存在或不可读".into());
    }
    Ok(path)
}

pub fn run(job: &Arc<Job>) -> Result<(), String> {
    let path = local_file(&job.path)?;
    if job.profile.fps > 0 {
        return video::stream(job, &path);
    }
    let mut reader = ImageReader::open(&path).map_err(|e| e.to_string())?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(32768);
    limits.max_image_height = Some(32768);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits.clone());
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    limits
        .reserve(decoder.total_bytes())
        .map_err(|e| e.to_string())?;
    let orientation = decoder.orientation().ok();
    let mut image = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    if job.cancelled() {
        return Ok(());
    }
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    let bound = job.profile.side;
    if image.width().max(image.height()) > bound {
        image = image.thumbnail(bound, bound);
    }
    job.publish(
        Frame {
            path: job.path.clone(),
            width: image.width(),
            height: image.height(),
            rgba: image.into_rgba8().into_raw(),
        },
        None,
    );
    Ok(())
}
