//! JSON Canvas 扩展字段键名单一真源（Desktop、WASM 与前端 `web/schema-keys.js` 保持 1:1 映射）。

use serde_json::Value;

use crate::Extensions;

/// 画布级扩展字段
pub const RUNE_THEME: &str = "runeTheme";
pub const RUNE_MINDMAP: &str = "runeMindmap";
pub const RUNE_INK: &str = "runeInk";
pub const RUNE_INK_PROXY: &str = "runeInkProxy";

/// 节点级扩展字段
pub const RUNE_GROUP_FOLDED: &str = "runeGroupFolded";
pub const RUNE_FOLDED: &str = "runeFolded";
pub const RUNE_EXPANDED_HEIGHT: &str = "runeExpandedHeight";
/// 历史版本曾写入的旧键名，读取时自动回退兼容，写入时统一迁移为 `RUNE_EXPANDED_HEIGHT`。
pub const RUNE_FOLDED_HEIGHT_LEGACY: &str = "runeFoldedHeight";
pub const RUNE_HIDDEN: &str = "runeHidden";
pub const RUNE_EMBED: &str = "runeEmbed";
/// 脑图子树折叠标记（兼容 Obsidian MindMap / Canvas 生态）。
pub const NODE_COLLAPSED: &str = "collapsed";

/// 连线级扩展字段（兼容 Canvas Style Menu 顶层属性与历史 `runeStyle` 对象）。
pub const RUNE_STYLE: &str = "runeStyle";
pub const CSM_LINE_TYPE: &str = "lineType";
pub const CSM_LINE_STYLE: &str = "lineStyle";
pub const CSM_LINE_THICKNESS: &str = "lineThickness";

pub fn get_bool(extra: &Extensions, key: &str) -> bool {
    extra.get(key).and_then(Value::as_bool) == Some(true)
}

pub fn set_bool(extra: &mut Extensions, key: &str, value: bool) {
    if value {
        extra.insert(key.into(), Value::Bool(true));
    } else {
        extra.remove(key);
    }
}

pub fn get_str<'a>(extra: &'a Extensions, key: &str) -> Option<&'a str> {
    extra.get(key).and_then(Value::as_str)
}

pub fn set_str(extra: &mut Extensions, key: &str, value: Option<&str>) {
    match value {
        Some(v) if !v.is_empty() => {
            extra.insert(key.into(), Value::String(v.into()));
        }
        _ => {
            extra.remove(key);
        }
    }
}

pub fn get_i64(extra: &Extensions, key: &str) -> Option<i64> {
    extra.get(key).and_then(Value::as_i64)
}

/// 读取单卡片折叠前记录的展开高度，兼容旧版 `runeFoldedHeight`。
pub fn read_expanded_height(extra: &Extensions) -> Option<i64> {
    get_i64(extra, RUNE_EXPANDED_HEIGHT).or_else(|| get_i64(extra, RUNE_FOLDED_HEIGHT_LEGACY))
}

/// 写入或清除单卡片折叠前记录的展开高度，同时清理历史遗留的 `runeFoldedHeight`。
pub fn write_expanded_height(extra: &mut Extensions, height: Option<i64>) {
    extra.remove(RUNE_FOLDED_HEIGHT_LEGACY);
    match height {
        Some(h) => {
            extra.insert(RUNE_EXPANDED_HEIGHT.into(), Value::from(h));
        }
        None => {
            extra.remove(RUNE_EXPANDED_HEIGHT);
        }
    }
}
