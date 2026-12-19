//! 桌面、浏览器与 Obsidian 共用的无状态排列引擎。坐标使用画布世界单位。
#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Default)]
#[serde(default)]
pub struct Item {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
    pub group: bool,
    pub selected: bool,
    pub locked: bool,
    /// 笔迹可以整体移动，不能改变尺寸。
    pub fixed: bool,
    /// 绕中心旋转的弧度。
    pub angle: f64,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Update {
    pub index: usize,
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    Left,
    CenterX,
    Right,
    Top,
    CenterY,
    Bottom,
    DistributeX,
    DistributeY,
    JustifyX,
    JustifyY,
    Row,
    Column,
    #[default]
    Grid,
    Masonry,
    Circle,
    FlowRight,
    FlowDown,
    SameWidth,
    SameHeight,
    SameSize,
    Fit,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Order {
    #[default]
    Visual,
    Layer,
    Reverse,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(default)]
pub struct Options {
    pub mode: Mode,
    pub gap: i64,
    pub padding: i64,
    pub columns: usize,
    pub fit: bool,
    pub order: Order,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            mode: Mode::Grid,
            gap: 24,
            padding: 24,
            columns: 0,
            fit: true,
            order: Order::Visual,
        }
    }
}

/// 只返回发生变化的图元，index 对应输入数组，不改变层级顺序。
pub fn plan(items: &[Item], links: &[[usize; 2]], options: Options) -> Result<Vec<Update>, String> {
    engine::plan(items, links, options)
}

pub use engine::translate;

mod engine;
mod flow;
mod geometry;
mod index;
mod layout;
