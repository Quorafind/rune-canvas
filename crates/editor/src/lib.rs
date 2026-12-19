//! 为 Rune 的文本输入提供完整的 Obsidian Markdown 实时预览。原文始终保留在文本模型中，
//! 后台只生成基于源码 UTF-8 字节位置的样式、隐藏区间、替换文本与行背景填充。

#![forbid(unsafe_code)]

mod pool;
mod preview;
mod source;

pub use pool::PreviewPool;
pub use preview::{
    CalloutKind, Decorations, Line, LineFillKind, LineKind, Preview, Span, Style, TableAlign,
};
pub use source::{line_at, line_range, replace_line, toggle_task};

#[cfg(test)]
mod tests;
