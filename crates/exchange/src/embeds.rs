//! 各宿主共用的可编辑嵌入物。PDF 的 rect 坐标来自 PDF 页的左下原点，单位为点。
use super::*;
use canvas_schema::NodeKind;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const EMBED_KEY: &str = "runeEmbed";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Embed {
    Latex {
        source: String,
    },
    Mermaid {
        source: String,
    },
    Pdf {
        file: String,
        page: u32,
        #[serde(default, deserialize_with = "read_rect")]
        rect: Option<[f64; 4]>,
    },
}

// serde_json 开启 arbitrary_precision 时，内部标签枚举会把小数先缓存为数值映射。
// 通过 Value 还原后按指定的四点数组反序列化，避免误拒绝合法的小数坐标。
fn read_rect<'de, D: serde::Deserializer<'de>>(decoder: D) -> Result<Option<[f64; 4]>, D::Error> {
    let value = Value::deserialize(decoder)?;
    serde_json::from_value(value).map_err(serde::de::Error::custom)
}

fn pdf_name(file: &str) -> bool {
    Path::new(file)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
}

impl Embed {
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Self::Latex { source } | Self::Mermaid { source } => {
                if source.trim().is_empty() || source.len() > 1024 * 1024 || source.contains('\0') {
                    return Err("嵌入源码应为 1 MiB 以内的非空文本".into());
                }
                if matches!(self, Self::Latex { .. }) && source.contains("$$") {
                    return Err("请提供不含 $$ 分隔符的 LaTeX 源码".into());
                }
            }
            Self::Pdf { file, page, rect } => {
                if !pdf_name(file)
                    || file.contains(['\0', '\r', '\n', '|', '#'])
                    || file.contains("[[")
                    || file.contains("]]")
                    || file.contains("://")
                {
                    return Err("请输入有效的本地 PDF 文件名".into());
                }
                if *page == 0 {
                    return Err("PDF 页码从 1 开始".into());
                }
                if let Some([l, b, r, t]) = rect
                    && (![l, b, r, t].iter().all(|n| n.is_finite()) || l >= r || b >= t)
                {
                    return Err("PDF 裁剪需要左、下、右、上四个有限坐标，宽高须为正".into());
                }
            }
        }
        Ok(())
    }

    pub fn from_pdf(file: &str, subpath: Option<&str>) -> Option<Self> {
        if !pdf_name(file) {
            return None;
        }
        let mut page = 1;
        let mut rect = None;
        for pair in subpath.unwrap_or("").trim_start_matches('#').split('&') {
            let Some((key, val)) = pair.split_once('=') else {
                continue;
            };
            if key.eq_ignore_ascii_case("page") {
                page = val.parse().ok()?;
            } else if key.eq_ignore_ascii_case("rect") {
                let mut numbers = val.split(',').map(|s| s.trim().parse::<f64>().ok());
                rect = Some([
                    numbers.next()??,
                    numbers.next()??,
                    numbers.next()??,
                    numbers.next()??,
                ]);
                if numbers.next().is_some() {
                    return None;
                }
            }
        }
        let result = Self::Pdf {
            file: file.to_owned(),
            page,
            rect,
        };
        result.validate().ok()?;
        Some(result)
    }

    /// 修改页码时保留原生选区等附加参数，不把文件别名加入片段。
    pub fn subpath(&self, previous: Option<&str>) -> Option<String> {
        let Self::Pdf { file, page, rect } = self else {
            return None;
        };
        if previous.is_some() && Self::from_pdf(file, previous).as_ref() == Some(self) {
            return previous.map(str::to_owned);
        }
        let mut path = format!("#page={page}");
        for field in previous
            .unwrap_or_default()
            .trim_start_matches('#')
            .split('&')
        {
            let key = field.split('=').next().unwrap_or_default();
            if !field.is_empty()
                && !key.eq_ignore_ascii_case("page")
                && !key.eq_ignore_ascii_case("rect")
            {
                path.push('&');
                path.push_str(field);
            }
        }
        if let Some([l, b, r, t]) = rect {
            path.push_str(&format!("&rect={l},{b},{r},{t}"));
        }
        Some(path)
    }
}

/// 文本正文、文件路径和片段为当前值，允许其它 JSON Canvas 应用直接修改这些字段。
pub fn embed(node: &Node) -> Option<Embed> {
    let entry = node.extra.get(EMBED_KEY);
    let value = match &node.kind {
        NodeKind::Text { text } => match entry?["type"].as_str()? {
            "latex" => {
                let trimmed = text.trim();
                let source = trimmed
                    .strip_prefix("$$")
                    .and_then(|s| s.strip_suffix("$$"))
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty() && !s.contains("$$"))
                    .unwrap_or_else(|| text.clone());
                Embed::Latex { source }
            }
            "mermaid" => Embed::Mermaid {
                source: text.clone(),
            },
            _ => return None,
        },
        NodeKind::File { file, subpath } if pdf_name(file) => {
            if subpath.is_none()
                && let Some(v) = entry
                && let Ok(Embed::Pdf { page, rect, .. }) = serde_json::from_value(v.clone())
            {
                Embed::Pdf {
                    file: file.clone(),
                    page,
                    rect,
                }
            } else {
                return Embed::from_pdf(file, subpath.as_deref());
            }
        }
        _ => return None,
    };
    value.validate().ok()?;
    Some(value)
}

/// 只更新特有字段、正文或附件。保留节点 ID、几何、连接、来源图元和未知扩展。
pub fn set_embed(node: &mut Node, value: Embed) -> Result<(), String> {
    value.validate()?;
    let mut raw = serde_json::to_value(&value).map_err(|e| e.to_string())?;
    if let Some(prior) = node.extra.get(EMBED_KEY).and_then(Value::as_object) {
        for (key, val) in prior {
            if !matches!(key.as_str(), "type" | "source" | "page" | "rect" | "file") {
                raw[key] = val.clone();
            }
        }
    }
    node.kind = match &value {
        Embed::Latex { source } | Embed::Mermaid { source } => NodeKind::Text {
            text: source.to_owned(),
        },
        Embed::Pdf { file, .. } => {
            let old = if let NodeKind::File { subpath, .. } = &node.kind {
                subpath.as_deref()
            } else {
                None
            };
            NodeKind::File {
                file: file.clone(),
                subpath: value.subpath(old),
            }
        }
    };
    node.extra.insert(EMBED_KEY.into(), raw);
    Ok(())
}

pub fn make_embed(
    id: impl Into<String>,
    x: i64,
    y: i64,
    width: i64,
    height: i64,
    value: Embed,
) -> Result<Node, String> {
    let mut node = Node::new(
        id,
        x,
        y,
        width.max(1),
        height.max(1),
        NodeKind::Text {
            text: String::new(),
        },
    );
    set_embed(&mut node, value)?;
    Ok(node)
}

/// 裸 Excalidraw 没有公式或 PDF 页类型，以源码文本加元素级兼容字段适配。
pub(crate) fn label(spec: &Embed, node: &Node) -> String {
    match spec {
        Embed::Latex { source } => format!("LaTeX\n{source}"),
        Embed::Mermaid { source } => format!("Mermaid\n{source}"),
        Embed::Pdf { file, .. } => {
            let sub = if let NodeKind::File { subpath, .. } = &node.kind {
                subpath.as_deref()
            } else {
                None
            };
            format!("PDF\n{file}{}", spec.subpath(sub).unwrap_or_default())
        }
    }
}

pub(crate) fn from_raw(raw: &Value) -> Option<Embed> {
    if kind(raw) != "image" {
        return None;
    }
    let value = if let Some(source) = raw["customData"]["mermaidText"].as_str() {
        Embed::Mermaid {
            source: source.to_owned(),
        }
    } else {
        serde_json::from_value(raw["customData"].get(EMBED_KEY)?.clone()).ok()?
    };
    value.validate().ok()?;
    Some(value)
}

pub(crate) fn restore(node: &mut Node, raw: &Value) -> Result<bool, String> {
    let Some(spec) = embed(node).filter(|_| node.extra.contains_key(EMBED_KEY)) else {
        return Ok(false);
    };
    if kind(raw) == "image" {
        let mut clean = raw.clone();
        if let Some(attrs) = clean.get_mut("customData").and_then(Value::as_object_mut) {
            attrs.shift_remove(TAG);
            if attrs.is_empty()
                && let Some(fields) = clean.as_object_mut()
            {
                fields.shift_remove("customData");
            }
        }
        if let Some(next) = from_raw(&clean) {
            set_embed(node, next)?;
        }
        node.extra.insert(ELEMENT.into(), clean);
    } else if kind(raw) == "text" {
        let value = text(raw);
        if value != label(&spec, node) {
            let next = match spec {
                Embed::Latex { .. } => Some(Embed::Latex {
                    source: value.strip_prefix("LaTeX\n").unwrap_or(value).to_owned(),
                }),
                Embed::Mermaid { .. } => Some(Embed::Mermaid {
                    source: value.strip_prefix("Mermaid\n").unwrap_or(value).to_owned(),
                }),
                Embed::Pdf { .. } => {
                    let path = value.strip_prefix("PDF\n").unwrap_or(value);
                    let name = path.split('#').next().unwrap_or(path);
                    Embed::from_pdf(name, path.get(name.len()..))
                }
            };
            if let Some(value) = next {
                set_embed(node, value)?;
            }
        }
    } else {
        return Ok(false);
    }
    [node.x, node.y, node.width, node.height] = shapes::bbox(raw);
    if raw["strokeColor"] != hex(node.color.as_ref()) {
        node.color = color(raw);
    }
    Ok(true)
}
