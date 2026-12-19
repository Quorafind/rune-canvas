//! 异步媒体解码与纹理驻留。上层拥有渲染器句柄，本库只移动帧所有权。
#![forbid(unsafe_code)]

mod decode;
mod engine;
mod pool;
mod video;

pub use engine::{MediaEngine, Profile};
pub use pool::TexturePool;

use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaKind {
    Image,
    Video,
}

impl MediaKind {
    pub fn of(path: &Path) -> Option<Self> {
        // 可见性、绘制和导入都调用这里，短 ASCII 扩展名无需反复堆分配。
        let ext = path.extension()?.as_encoded_bytes();
        let mut buf = [0; 4];
        let lower = buf.get_mut(..ext.len())?;
        lower.copy_from_slice(ext);
        lower.make_ascii_lowercase();
        match &*lower {
            // SVG 由 Rune 渲染，通用位图后备路径会报告格式不支持。
            b"png" | b"jpg" | b"jpeg" | b"webp" | b"gif" | b"bmp" | b"tif" | b"tiff" | b"ico"
            | b"svg" => Some(Self::Image),
            b"mp4" | b"m4v" | b"mkv" | b"mov" | b"webm" | b"avi" | b"mpeg" | b"mpg" | b"ts" => {
                Some(Self::Video)
            }
            _ => None,
        }
    }
}

/// 一个可见引用的物理像素尺寸。相同路径可多次提交，按最大显示尺寸解码。
#[derive(Clone, Debug)]
pub struct Demand {
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
    start: f64,
}

impl Demand {
    pub fn new(path: impl Into<PathBuf>, width: u32, height: u32) -> Self {
        Self {
            path: path.into(),
            width,
            height,
            start: 0.0,
        }
    }

    /// 用于从其他后端切入时续播。已可见的流不会被逐帧重新定位。
    pub fn start_at(mut self, seconds: f64) -> Self {
        if seconds.is_finite() && seconds >= 0.0 {
            self.start = seconds;
        }
        self
    }
}

/// 从上到下、非预乘 sRGB RGBA8，直接移动给 Rune Pixels。
#[derive(Debug)]
pub struct Frame {
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}
