//! Obsidian 的独立 .draw.json 笔迹只读预览。解析在线程池，Rune 按显示尺寸复用几何。

use std::{io, sync::Arc};

use rune::{Color, El, LiveRev, Shape, TextStyle, canvas_with_live, el, text};
use serde_json::Value;

#[derive(Debug)]
struct Stroke {
    points: Vec<[f32; 2]>,
    color: Color,
    width: f32,
    start_arrow: bool,
    end_arrow: bool,
}

#[derive(Debug)]
struct Label {
    content: String,
    rect: [f32; 4],
    font_size: f32,
    color: Color,
}

#[derive(Clone, Debug)]
pub struct Drawing {
    width: f32,
    height: f32,
    strokes: Arc<[Stroke]>,
    labels: Arc<[Label]>,
    revision: LiveRev,
}

fn number(v: &Value) -> Option<f32> {
    v.as_f64().map(|v| v as f32).filter(|v| v.is_finite())
}

fn stroke_color(value: &Value) -> Color {
    let raw = value.as_str().unwrap_or_default().trim();
    match raw {
        "black" => Color::BLACK,
        "white" => Color::WHITE,
        "transparent" | "none" => Color::TRANSPARENT,
        _ => crate::paint::tint(raw.parse().ok().as_ref(), crate::paint::ink()),
    }
}

fn arrow(tip: [f32; 2], from: [f32; 2], thickness: f32) -> Option<[[f32; 2]; 3]> {
    let dx = tip[0] - from[0];
    let dy = tip[1] - from[1];
    let distance = dx.hypot(dy);
    if !distance.is_finite() || distance == 0. {
        return None;
    }
    let scale = (thickness * 4.5).max(8.).min(distance * 0.8) / distance;
    let (u, v) = (dx * scale, dy * scale);
    let back = [tip[0] - u, tip[1] - v];
    Some([
        [back[0] - v * 0.5, back[1] + u * 0.5],
        tip,
        [back[0] + v * 0.5, back[1] - u * 0.5],
    ])
}

impl Drawing {
    pub fn parse(source: &str) -> io::Result<Self> {
        let root: Value = serde_json::from_str(source.trim_start_matches('\u{feff}'))
            .map_err(|_| io::Error::other("笔迹附件不是有效的 JSON"))?;
        let positive = |v: &Value| number(v).filter(|v| *v > 0.);
        let (Some(width), Some(height), Some(elements)) = (
            positive(&root["width"]),
            positive(&root["height"]),
            root["elements"].as_array(),
        ) else {
            return Err(io::Error::other("笔迹尺寸或 elements 无效"));
        };
        let mut strokes = Vec::new();
        let mut labels = Vec::new();
        for item in elements {
            let kind = item["type"].as_str().unwrap_or_default();
            if kind == "text" {
                let Some(content) = item["text"].as_str() else {
                    continue;
                };
                labels.push(Label {
                    content: content.to_owned(),
                    rect: [
                        number(&item["x"]).unwrap_or(0.),
                        number(&item["y"]).unwrap_or(0.),
                        positive(&item["width"]).unwrap_or(width),
                        positive(&item["height"]).unwrap_or(height),
                    ],
                    font_size: positive(&item["fontSize"]).unwrap_or(16.),
                    color: stroke_color(&item["stroke"]),
                });
                continue;
            }
            if !matches!(
                kind,
                "pen"
                    | "pencil"
                    | "line"
                    | "stroke"
                    | "path"
                    | "brush"
                    | "freedraw"
                    | "highlighter"
            ) {
                continue;
            }
            let Some(raw) = item["points"].as_array() else {
                continue;
            };
            let mut points: Vec<_> = raw
                .iter()
                .filter_map(|p| Some([number(&p[0])?, number(&p[1])?]))
                .collect();
            points.dedup();
            if points.is_empty() {
                continue;
            }
            let color = stroke_color(&item["stroke"]);
            strokes.push(Stroke {
                points,
                color: if kind == "highlighter" {
                    color.alpha(0.4)
                } else {
                    color
                },
                width: positive(&item["strokeWidth"]).unwrap_or(2.),
                start_arrow: item["startArrowhead"] == "arrow",
                end_arrow: item["endArrowhead"] == "arrow",
            });
        }
        if strokes.is_empty() && labels.is_empty() && !elements.is_empty() {
            return Err(io::Error::other("未找到可显示的笔迹"));
        }
        Ok(Self {
            width,
            height,
            strokes: strokes.into(),
            labels: labels.into(),
            revision: LiveRev::new(),
        })
    }

    pub fn size(&self) -> (u32, u32) {
        (self.width.ceil() as u32, self.height.ceil() as u32)
    }

    fn shape(&self, w: f32, h: f32, shape: Shape) -> Shape {
        // view_box 缩放路径坐标，但 Rune 的笔宽单位是显示点，需单独按缩放比例换算。
        let mut out = shape.view_box(self.width, self.height);
        let scale = (w / self.width).min(h / self.height);
        for s in self.strokes.iter() {
            if let [[x, y]] = s.points.as_slice() {
                let r = s.width * 0.5;
                out = out.rounded_rect([x - r, y - r, s.width, s.width], r, s.color);
            } else {
                let thickness = (scale * s.width).max(0.35);
                out = out.stroke(s.points.clone(), thickness, s.color);
                let last = s.points.len() - 1;
                for (enabled, tip, from) in [(s.start_arrow, 0, 1), (s.end_arrow, last, last - 1)] {
                    if enabled && let Some(head) = arrow(s.points[tip], s.points[from], s.width) {
                        out = out.stroke(head, thickness, s.color);
                    }
                }
            }
        }
        out
    }

    pub fn view(&self, w: f32, h: f32) -> El {
        let drawing = self.clone();
        let path = canvas_with_live(&self.revision, move |[w, h], _, shape| {
            drawing.shape(w, h, shape)
        })
        .size(w, h)
        .absolute(0., 0.);
        let mut frame = el().size(w, h).clip_soft(0.).child(path);
        let (sx, sy) = (w / self.width, h / self.height);
        for label in self.labels.iter() {
            let [x, y, width, height] = label.rect;
            let size = (label.font_size * sx.min(sy)).clamp(0.5, 1024.);
            frame = frame.child(
                text(label.content.clone())
                    .font(TextStyle::new(size, 400.))
                    .color(label.color)
                    .wrap()
                    .size(width * sx, height * sy)
                    .absolute(x * sx, y * sy),
            );
        }
        frame.inert()
    }
}

pub fn view(source: &str, w: f32, h: f32) -> El {
    match Drawing::parse(source) {
        Ok(drawing) => drawing.view(w, h),
        Err(_) => el()
            .size(w, h)
            .center()
            .child(text("无法读取笔迹").color(crate::paint::muted())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_pen_text_and_two_real_arrowheads() {
        let raw = r##"{"type":"draw","version":1,"width":100.5,"height":80.5,"elements":[
            {"type":"pen","points":[[1,2],[1,2],[8,6]],"stroke":"4","strokeWidth":1.2},
            {"type":"text","x":2,"y":5,"width":50,"height":20,"fontSize":14,"text":"合成文本"},
            {"type":"line","points":[[10,20],[90,40]],"stroke":"#22675e","strokeWidth":2,
             "startArrowhead":"arrow","endArrowhead":"arrow"}]}"##;
        let drawing = Drawing::parse(raw).unwrap();
        assert_eq!(drawing.size(), (101, 81));
        assert_eq!(drawing.labels[0].content, "合成文本");
        assert_eq!(drawing.strokes[0].points.len(), 2);
        assert_eq!(drawing.shape(201., 161., Shape::new()).ops.len(), 4);
        assert!(arrow([1., 2.], [1., 2.], 3.).is_none());
        let _ = view(raw, 201., 161.);
    }
}
