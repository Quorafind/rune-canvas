//! 自由笔迹的世界坐标模型。只持久化采样和画笔参数，不保存 GPU 网格或撤销记录。
#![forbid(unsafe_code)]

mod contour;
mod gesture;
mod svg;

pub use gesture::Ink;
pub use svg::{add_svg_proxy, remove_svg_proxy, svg};

use animation::{Point, Rect};
use canvas_schema::Canvas;
use contour::Geometry;
use serde::{Deserialize, Serialize};
use std::{
    ops::Deref,
    sync::{Arc, OnceLock},
};

pub const KEY: &str = canvas_schema::ext::RUNE_INK;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Brush {
    #[default]
    Pen,
    Pencil,
    Highlighter,
}

/// pressure 为 0..=1 的真实压感，缺省时根据笔速模拟。time 为单调时钟秒数。
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Sample {
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure: Option<f64>,
    #[serde(default)]
    pub time: f64,
}

impl Sample {
    pub fn new(point: Point, pressure: Option<f64>, time: f64) -> Self {
        Self {
            x: point.x,
            y: point.y,
            pressure: pressure.filter(|p| p.is_finite()).map(|p| p.clamp(0., 1.)),
            time: if time.is_finite() { time } else { 0. },
        }
    }

    pub fn point(self) -> Point {
        Point::new(self.x, self.y)
    }
}

fn is_false(v: &bool) -> bool {
    !*v
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StrokeData {
    pub id: String,
    pub brush: Brush,
    pub color: String,
    pub width: f64,
    pub opacity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "groupId")]
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
    pub samples: Vec<Sample>,
}

/// 快照共享原始采样与已生成的轮廓。仅允许通过手势层更改几何，防止轮廓缓存失效。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Stroke {
    data: Arc<StrokeData>,
    #[serde(skip)]
    geometry: Arc<OnceLock<Geometry>>,
}

impl Deref for Stroke {
    type Target = StrokeData;
    fn deref(&self) -> &StrokeData {
        &self.data
    }
}

impl PartialEq for Stroke {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.data, &other.data) || self.data == other.data
    }
}

impl Stroke {
    pub fn new(
        id: impl Into<String>,
        brush: Brush,
        color: impl Into<String>,
        width: f64,
        opacity: f64,
        mut samples: Vec<Sample>,
    ) -> Self {
        samples.retain(|sample| sample.point().is_finite());
        for sample in &mut samples {
            *sample = Sample::new(sample.point(), sample.pressure, sample.time);
        }
        Self {
            data: Arc::new(StrokeData {
                id: id.into(),
                brush,
                color: color.into(),
                width: if width.is_finite() {
                    width.clamp(0.01, 1e6)
                } else {
                    1.
                },
                opacity: if opacity.is_finite() {
                    opacity.clamp(0., 1.)
                } else {
                    1.
                },
                group_id: None,
                hidden: false,
                samples,
            }),
            geometry: Arc::default(),
        }
    }

    /// 设置笔迹的逻辑组合标识与隐藏状态（供序列化/Excalidraw 导入复用）。
    pub fn with_meta(mut self, group_id: Option<String>, hidden: bool) -> Self {
        let data = Arc::make_mut(&mut self.data);
        data.group_id = group_id;
        data.hidden = hidden;
        self
    }

    fn geometry(&self) -> &Geometry {
        self.geometry.get_or_init(|| Geometry::build(self))
    }

    /// 世界坐标中的闭合路径，不重复末点。使用非零绕数填充可保留自交处颜色。
    pub fn outline(&self) -> &[Point] {
        &self.geometry().outline
    }

    pub fn bounds(&self) -> Rect {
        self.geometry().bounds
    }

    pub fn geometry_revision(&self) -> u64 {
        self.geometry().revision
    }

    fn invalidate(&mut self) {
        if let Some(cell) = Arc::get_mut(&mut self.geometry) {
            cell.take();
        } else {
            self.geometry = Arc::default();
        }
    }

    /// 在实际渲染轮廓上测试，容差也用世界坐标表示。
    pub fn hit(&self, at: Point, tolerance: f64) -> bool {
        self.geometry().touches(at, at, tolerance)
    }
}

pub fn read(canvas: &Canvas) -> serde_json::Result<Vec<Stroke>> {
    let Some(raw) = canvas.extra.get(KEY) else {
        return Ok(Vec::new());
    };
    let strokes = Vec::<Stroke>::deserialize(raw)?;
    for stroke in &strokes {
        if stroke.samples.is_empty()
            || !(0.01..=1e6).contains(&stroke.width)
            || !(0.0..=1.0).contains(&stroke.opacity)
            || stroke.samples.iter().any(|s| {
                !s.point().is_finite()
                    || !s.time.is_finite()
                    || s.pressure.is_some_and(|p| !(0.0..=1.0).contains(&p))
            })
        {
            return Err(serde::de::Error::custom(format!(
                "笔迹 {} 的宽度、透明度或采样无效",
                stroke.id
            )));
        }
    }
    Ok(strokes)
}

pub fn write(canvas: &mut Canvas, strokes: &[Stroke]) -> serde_json::Result<()> {
    if strokes.is_empty() {
        canvas.extra.shift_remove(KEY);
    } else {
        canvas
            .extra
            .insert(KEY.to_owned(), serde_json::to_value(strokes)?);
    }
    Ok(())
}
