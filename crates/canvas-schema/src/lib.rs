//! [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/) 的文件模型。
//!
//! 节点顺序即绘制顺序。读写保留可选字段是否存在及扩展 JSON 值，
//! 不承诺保留原始空白、转义方式和对象键顺序。
//! 兼容 Obsidian 实际写出的非整数几何值。Rust 布局使用最近整数，
//! 保存时每个未修改的坐标或尺寸独立写回原 JSON 数值。
//! Obsidian 的扩展 draw 节点在 Rust 中按文件处理，原绘图附件写回时保留 draw 标记。

mod color;
mod coordinates;
pub mod ext;

use std::collections::HashSet;

pub use color::{Color, InvalidColor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

pub type Extensions = serde_json::Map<String, Value>;

// 缺省用 None，显式 null 应当报错，避免重新保存时静默丢失字段。
fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Canvas {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub nodes: Option<Vec<Node>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub edges: Option<Vec<Edge>>,
    #[serde(flatten)]
    pub extra: Extensions,
}

impl Canvas {
    pub fn from_json(input: &str) -> serde_json::Result<Self> {
        let canvas: Self = serde_json::from_str(input)?;
        canvas
            .validate()
            .map_err(<serde_json::Error as serde::de::Error>::custom)?;
        Ok(canvas)
    }

    pub fn to_json(&self) -> serde_json::Result<String> {
        self.validate()
            .map_err(<serde_json::Error as serde::ser::Error>::custom)?;
        serde_json::to_string_pretty(self)
    }

    pub fn nodes(&self) -> &[Node] {
        self.nodes.as_deref().unwrap_or_default()
    }

    pub fn nodes_mut(&mut self) -> &mut Vec<Node> {
        self.nodes.get_or_insert_default()
    }

    pub fn edges(&self) -> &[Edge] {
        self.edges.as_deref().unwrap_or_default()
    }

    pub fn edges_mut(&mut self) -> &mut Vec<Edge> {
        self.edges.get_or_insert_default()
    }

    /// 允许自环、平行边和重叠节点。分组仅为视觉容器，不添加私有父子字段。
    pub fn validate(&self) -> Result<(), ValidationError> {
        check_extensions(&self.extra, &["nodes", "edges"])?;
        let mut nodes = HashSet::with_capacity(self.nodes().len());
        for node in self.nodes() {
            if !nodes.insert(node.id.as_str()) {
                return Err(ValidationError::DuplicateNode(node.id.clone()));
            }
            // 修改节点类型后，旧类型的扩展键可能与新类型的标准字段重名。
            if !node.extra.is_empty() {
                check_extensions(&node.extra, &["id", "x", "y", "width", "height", "color"])?;
                let fields = match &node.kind {
                    NodeKind::Text { .. } => TEXT_FIELDS,
                    NodeKind::File { .. } => FILE_FIELDS,
                    NodeKind::Link { .. } => LINK_FIELDS,
                    NodeKind::Group { .. } => GROUP_FIELDS,
                };
                check_extensions(&node.extra, fields)?;
            }
            if let NodeKind::File {
                subpath: Some(path),
                ..
            } = &node.kind
                && !path.starts_with('#')
            {
                return Err(ValidationError::InvalidSubpath(node.id.clone()));
            }
        }

        let mut edges = HashSet::with_capacity(self.edges().len());
        for edge in self.edges() {
            if !edges.insert(edge.id.as_str()) {
                return Err(ValidationError::DuplicateEdge(edge.id.clone()));
            }
            check_extensions(
                &edge.extra,
                &[
                    "id", "fromNode", "fromSide", "fromEnd", "toNode", "toSide", "toEnd", "color",
                    "label",
                ],
            )?;
            for id in [&edge.from_node, &edge.to_node] {
                if !nodes.contains(id.as_str()) {
                    return Err(ValidationError::MissingNode {
                        edge: edge.id.clone(),
                        node: id.clone(),
                    });
                }
            }
        }
        Ok(())
    }
}

fn check_extensions(extra: &Extensions, reserved: &[&str]) -> Result<(), ValidationError> {
    if let Some(key) = extra.keys().find(|key| reserved.contains(&key.as_str())) {
        return Err(ValidationError::ReservedKey(key.clone()));
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ValidationError {
    #[error("节点 ID 重复 {0:?}")]
    DuplicateNode(String),
    #[error("连线 ID 重复 {0:?}")]
    DuplicateEdge(String),
    #[error("连线 {edge:?} 引用了不存在的节点 {node:?}")]
    MissingNode { edge: String, node: String },
    #[error("文件节点 {0:?} 的 subpath 必须以 # 开头")]
    InvalidSubpath(String),
    #[error("扩展属性 {0:?} 与标准字段冲突")]
    ReservedKey(String),
}

#[derive(Clone, Debug, Deserialize)]
#[serde(try_from = "WireNode")]
pub struct Node {
    pub id: String,
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
    pub color: Option<Color>,
    pub kind: NodeKind,
    pub extra: Extensions,
    original: Option<coordinates::Original>,
    draw_source: Option<std::sync::Arc<str>>,
}

impl Node {
    pub fn new(
        id: impl Into<String>,
        x: i64,
        y: i64,
        width: i64,
        height: i64,
        kind: NodeKind,
    ) -> Self {
        Self {
            id: id.into(),
            x,
            y,
            width,
            height,
            color: None,
            kind,
            extra: Extensions::new(),
            original: None,
            draw_source: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum NodeKind {
    Text {
        text: String,
    },
    #[serde(alias = "draw")]
    File {
        file: String,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        subpath: Option<String>,
    },
    Link {
        url: String,
    },
    Group {
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        label: Option<String>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        background: Option<String>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        background_style: Option<BackgroundStyle>,
    },
}

const TEXT_FIELDS: &[&str] = &["type", "text"];
const FILE_FIELDS: &[&str] = &["type", "file", "subpath"];
const LINK_FIELDS: &[&str] = &["type", "url"];
const GROUP_FIELDS: &[&str] = &["type", "label", "background", "backgroundStyle"];

// Serde 同时 flatten 内部标签枚举和扩展映射时，映射也会收到枚举已消费的键。
// 按当前节点类型移出专属属性，避免写回重复键，并保留其他类型同名的扩展属性。
#[derive(Deserialize)]
struct WireNode {
    id: String,
    x: Number,
    y: Number,
    width: Number,
    height: Number,
    #[serde(default, deserialize_with = "present")]
    color: Option<Color>,
    #[serde(flatten)]
    fields: Extensions,
}

impl TryFrom<WireNode> for Node {
    type Error = serde_json::Error;

    fn try_from(raw: WireNode) -> Result<Self, Self::Error> {
        let mut extra = raw.fields;
        let tag = extra.get("type").and_then(Value::as_str);
        let draw = tag == Some("draw");
        let keys: &[&str] = match tag {
            Some("text") => TEXT_FIELDS,
            Some("file" | "draw") => FILE_FIELDS,
            Some("link") => LINK_FIELDS,
            Some("group") => GROUP_FIELDS,
            _ => &["type"],
        };
        // 大部分节点不带扩展，直接移交整个映射，避免为每个节点保留空哈希表的容量。
        let payload = if extra.keys().all(|name| keys.contains(&name.as_str())) {
            std::mem::take(&mut extra)
        } else {
            keys.iter()
                .filter_map(|key| extra.shift_remove_entry(*key))
                .collect()
        };
        let kind = serde_json::from_value(Value::Object(payload))?;
        let draw_source = match &kind {
            NodeKind::File { file, .. } if draw => Some(std::sync::Arc::from(file.as_str())),
            _ => None,
        };
        let ([x, y, width, height], original) =
            coordinates::project([raw.x, raw.y, raw.width, raw.height])?;
        Ok(Self {
            id: raw.id,
            x,
            y,
            width,
            height,
            color: raw.color,
            kind,
            extra,
            original,
            draw_source,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BackgroundStyle {
    Cover,
    Ratio,
    Repeat,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub id: String,
    pub from_node: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub from_side: Option<Side>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub from_end: Option<End>,
    pub to_node: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub to_side: Option<Side>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub to_end: Option<End>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub color: Option<Color>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub label: Option<String>,
    #[serde(flatten)]
    pub extra: Extensions,
}

impl Edge {
    pub fn new(
        id: impl Into<String>,
        from_node: impl Into<String>,
        to_node: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            from_node: from_node.into(),
            from_side: None,
            from_end: None,
            to_node: to_node.into(),
            to_side: None,
            to_end: None,
            color: None,
            label: None,
            extra: Extensions::new(),
        }
    }

    #[allow(
        clippy::wrong_self_convention,
        reason = "fromEnd 是规范中的连线起点属性"
    )]
    pub fn from_end(&self) -> End {
        self.from_end.unwrap_or(End::None)
    }

    pub fn to_end(&self) -> End {
        self.to_end.unwrap_or(End::Arrow)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Top,
    Right,
    Bottom,
    Left,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum End {
    None,
    Arrow,
}
