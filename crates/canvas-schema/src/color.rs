use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// 保留十六进制颜色的大小写和原始位数。预设色由界面主题决定。
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub struct Color(String);

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("无效的 JSON Canvas 颜色 {0:?}，应为 1–6 或 # 开头的十六进制颜色")]
pub struct InvalidColor(String);

impl Color {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn preset(&self) -> Option<u8> {
        match self.0.as_bytes() {
            [digit @ b'1'..=b'6'] => Some(digit - b'0'),
            _ => None,
        }
    }

    /// 自定义颜色扩展到 RGBA，缺省 Alpha 为 255。
    pub fn rgba8(&self) -> Option<[u8; 4]> {
        let hex = self.0.strip_prefix('#')?;
        let stride = if hex.len() <= 4 { 1 } else { 2 };
        let mut rgba = [255; 4];
        for (channel, pair) in rgba.iter_mut().zip(hex.as_bytes().chunks_exact(stride)) {
            let byte = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
            *channel = if stride == 1 { byte * 17 } else { byte };
        }
        Some(rgba)
    }
}

impl TryFrom<String> for Color {
    type Error = InvalidColor;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let color = Self(value);
        if color.preset().is_some()
            || color.0.strip_prefix('#').is_some_and(|hex| {
                matches!(hex.len(), 3 | 4 | 6 | 8)
                    && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        {
            Ok(color)
        } else {
            Err(InvalidColor(color.0))
        }
    }
}

impl FromStr for Color {
    type Err = InvalidColor;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        value.to_owned().try_into()
    }
}
