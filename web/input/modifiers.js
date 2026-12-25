// 全平台修饰键判定与展示格式化工具（无全局 window/document 依赖，兼容 eslint-plugin-obsidianmd）。

/** 检测当前宿主是否运行在 macOS / iPadOS（⌘ 为平台主修饰键）。 */
export function detectMac(win) {
  const nav = win?.navigator
  if (!nav) return false
  const platform = String(nav.userAgentData?.platform || nav.platform || nav.userAgent || '')
  return /mac|iphone|ipad|ipod/i.test(platform)
}

/**
 * 判定当前事件是否按下平台主修饰键 Mod：
 * - macOS：仅认 ⌘ (metaKey)，避免物理 Control 键抢占系统 Control+Click 右键与终端按键；
 * - Windows / Linux：认 Ctrl (ctrlKey)，并兼容部分环境中映射出的 metaKey。
 */
export function isMod(event, isMac = false) {
  if (!event) return false
  return isMac ? Boolean(event.metaKey) : Boolean(event.ctrlKey || event.metaKey)
}

/**
 * 判断是否为 macOS 上标准的 Control + 左键单击（用于唤起系统右键菜单）。
 * 命中时手势层必须放行，不得启动框选/区域拉框/节点拖拽或修改选区。
 */
export function isMacContextClick(event, isMac = false) {
  if (!isMac || !event) return false
  return (event.button ?? 0) === 0 && Boolean(event.ctrlKey) && !event.metaKey
}

/**
 * 严格精确匹配修饰键组合（Exact Chord Matching）。
 * macOS 下若按下未预期的物理 ctrlKey 也会被拒绝，防止吞掉系统/Emacs 组合键。
 */
export function exactMods(event, isMac = false, { mod = false, shift = false, alt = false } = {}) {
  if (!event) return false
  if (isMac && event.ctrlKey) return false
  return (
    isMod(event, isMac) === Boolean(mod) &&
    Boolean(event.shiftKey) === Boolean(shift) &&
    Boolean(event.altKey) === Boolean(alt)
  )
}

/**
 * 将规范化快捷键文案按当前平台转换为可读展示形式：
 * - Windows / Linux：统一使用 Ctrl+ / Alt+ / Shift+
 * - macOS：转换为 ⌘+ / ⌥+ / ⇧+
 */
export function formatShortcut(text, isMac = false) {
  if (typeof text !== 'string' || !text) return ''
  const normalized = text.replace(/\b(?:Control|Mod)\+/gi, 'Ctrl+')
  if (!isMac) return normalized
  return normalized
    .replace(/\bCtrl\+/gi, '⌘+')
    .replace(/\bAlt\+/gi, '⌥+')
    .replace(/\bShift\+/gi, '⇧+')
    .replace(/\bCtrl\b/g, '⌘')
    .replace(/\bAlt\b/g, '⌥')
    .replace(/\bShift\b/g, '⇧')
}
