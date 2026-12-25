// 全仓 JSON Canvas 扩展字段单一真源常量表。
// 与 crates/canvas-schema/src/ext.rs 及 crates/canvas-kit 保持严格同名。

export const RUNE_THEME = 'runeTheme'
export const RUNE_MINDMAP = 'runeMindmap'
export const RUNE_GROUP_FOLDED = 'runeGroupFolded'
export const RUNE_FOLDED = 'runeFolded'
export const RUNE_EXPANDED_HEIGHT = 'runeExpandedHeight'
export const LEGACY_FOLDED_HEIGHT = 'runeFoldedHeight'
export const RUNE_HIDDEN = 'runeHidden'
export const RUNE_INK = 'runeInk'
export const RUNE_INK_PROXY = 'runeInkProxy'
export const RUNE_EMBED = 'runeEmbed'
export const RUNE_STYLE = 'runeStyle'
export const RUNE_BROWSER = 'runeBrowser'

export const NODE_COLLAPSED = 'collapsed'
export const EXCALIDRAW_KEY = 'excalidraw'
export const EXCALIDRAW_BOUND_TEXT = 'excalidrawBoundText'

export const CSM_LINE_TYPE = 'lineType'
export const CSM_LINE_STYLE = 'lineStyle'
export const CSM_LINE_THICKNESS = 'lineThickness'

/** 读取折叠节点保存的展开前高度，兼容历史遗留拼写 runeFoldedHeight。 */
export function readExpandedHeight(node) {
  if (!node || typeof node !== 'object') return null
  if (typeof node[RUNE_EXPANDED_HEIGHT] === 'number' && Number.isFinite(node[RUNE_EXPANDED_HEIGHT])) {
    return node[RUNE_EXPANDED_HEIGHT]
  }
  if (typeof node[LEGACY_FOLDED_HEIGHT] === 'number' && Number.isFinite(node[LEGACY_FOLDED_HEIGHT])) {
    return node[LEGACY_FOLDED_HEIGHT]
  }
  return null
}

/** 写入并规范化折叠节点展开前高度，自动清理历史遗留键 runeFoldedHeight。 */
export function writeExpandedHeight(node, height) {
  if (!node || typeof node !== 'object') return node
  if (typeof height === 'number' && Number.isFinite(height)) {
    node[RUNE_EXPANDED_HEIGHT] = height
  }
  if (LEGACY_FOLDED_HEIGHT in node) {
    delete node[LEGACY_FOLDED_HEIGHT]
  }
  return node
}
