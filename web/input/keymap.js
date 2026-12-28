// 全平台画布快捷键单一真源（Web / Obsidian Scope / Morz Keymap 共用同一套精确匹配与前置谓词）。
import { exactMods, isMod } from './modifiers.js'

export const LETTER_COMMANDS = Object.freeze({
  v: 'select',
  h: 'hand',
  p: 'pen',
  b: 'pencil',
  m: 'highlighter',
  e: 'eraser',
  r: 'rectangle',
  o: 'ellipse',
  d: 'diamond',
  l: 'line',
  a: 'arrow',
  t: 'note',
  g: 'group',
  f: 'fit',
  c: 'palette',
  '0': 'one',
})

export const MOD_COMMANDS = Object.freeze({
  n: 'new',
  o: 'open',
  s: 'save',
  a: 'select-all',
  k: 'link',
  i: 'import',
  f: 'search',
  z: 'undo',
  y: 'redo',
  g: 'group-selection',
  d: 'duplicate',
  c: 'copy',
  x: 'cut',
  '\\': 'toggle-ui',
  // v (paste) 故意交给原生 paste 事件按剪贴板类型精确分发
})

function isBackslashKey(event, key) {
  return key === '\\' || key === '、' || event?.code === 'Backslash'
}

const ARROW_SIDES = Object.freeze({
  arrowleft: 'left',
  arrowright: 'right',
  arrowup: 'top',
  arrowdown: 'bottom',
})

const INPUT_SELECTOR = 'input,textarea,[contenteditable=true],[contenteditable=plaintext-only],.rc-native-editing'
const ARRANGE_PANEL_SELECTOR = '.rc-arrange'
const SIDE_PANEL_SELECTOR = '.rc-layers,.rc-backlinks'
const BLOCKING_PANEL_SELECTOR = '.rc-quick-settings,.rc-history,.rc-context-menu,.rc-base-content,.rc-search-panel,.rc-quick-link,.rc-ee-layer,.rc-dialog-cover'

/**
 * 供宿主（Obsidian Scope / Morz Keymap）批量注册的视图级快捷键清单。
 * 所有条目统一在触发前通过 studio.canHandleShortcut(action, value) 校验前置条件，
 * 不满足条件时返回 false / undefined 放行给宿主默认快捷键（例如 Alt+← 标签页后退）。
 */
export const HOST_VIEW_SHORTCUTS = Object.freeze([
  { modifiers: ['Mod'], key: 's', morzKey: 'Mod-s', action: 'save', allowInInput: true },
  { modifiers: ['Mod', 'Shift'], key: 's', morzKey: 'Mod-Shift-s', action: 'save-as', allowInInput: true },
  { modifiers: ['Mod', 'Shift'], key: 'm', morzKey: 'Mod-Shift-m', action: 'save-excalidraw.md' },
  { modifiers: ['Mod'], key: 'f', morzKey: 'Mod-f', action: 'search' },
  { modifiers: ['Mod'], key: 'a', morzKey: 'Mod-a', action: 'select-all' },
  { modifiers: ['Mod'], key: 'z', morzKey: 'Mod-z', action: 'undo' },
  { modifiers: ['Mod', 'Shift'], key: 'z', morzKey: 'Mod-Shift-z', action: 'redo' },
  { modifiers: ['Mod'], key: 'y', morzKey: 'Mod-y', action: 'redo' },
  { modifiers: ['Mod'], key: 'g', morzKey: 'Mod-g', action: 'group-selection' },
  { modifiers: ['Mod', 'Shift'], key: 'g', morzKey: 'Mod-Shift-g', action: 'ungroup' },
  { modifiers: ['Mod'], key: 'd', morzKey: 'Mod-d', action: 'duplicate' },
  { modifiers: ['Mod'], key: 'k', morzKey: 'Mod-k', action: 'link' },
  { modifiers: ['Mod'], key: 'i', morzKey: 'Mod-i', action: 'import' },
  { modifiers: ['Mod', 'Shift'], key: 'k', morzKey: 'Mod-Shift-k', action: 'quick-link' },
  { modifiers: ['Mod', 'Shift'], key: 'l', morzKey: 'Mod-Shift-l', action: 'arrange' },
  { modifiers: ['Mod'], key: '\\', morzKey: 'Mod-\\', action: 'toggle-ui' },
  { modifiers: ['Mod'], key: '/', morzKey: 'Mod-/', action: 'mindmap-collapse' },
  { modifiers: ['Alt'], key: 'm', morzKey: 'Alt-m', action: 'mindmap-toggle' },
  { modifiers: ['Alt'], key: 'l', morzKey: 'Alt-l', action: 'layers' },
  { modifiers: ['Alt'], key: 'b', morzKey: 'Alt-b', action: 'backlinks' },
  { modifiers: ['Alt'], key: 'h', morzKey: 'Alt-h', action: 'arrange-distribute', value: 'distribute-x' },
  { modifiers: ['Alt'], key: 'v', morzKey: 'Alt-v', action: 'arrange-distribute', value: 'distribute-y' },
  { modifiers: ['Mod'], key: 'ArrowUp', morzKey: 'Mod-ArrowUp', action: 'mindmap-float', value: 'top' },
  { modifiers: ['Mod'], key: 'ArrowDown', morzKey: 'Mod-ArrowDown', action: 'mindmap-float', value: 'bottom' },
  { modifiers: ['Mod'], key: 'ArrowLeft', morzKey: 'Mod-ArrowLeft', action: 'mindmap-float', value: 'left' },
  { modifiers: ['Mod'], key: 'ArrowRight', morzKey: 'Mod-ArrowRight', action: 'mindmap-float', value: 'right' },
  { modifiers: ['Mod', 'Shift'], key: 'ArrowUp', morzKey: 'Mod-Shift-ArrowUp', action: 'mod-shift-arrow', value: 'top' },
  { modifiers: ['Mod', 'Shift'], key: 'ArrowDown', morzKey: 'Mod-Shift-ArrowDown', action: 'mod-shift-arrow', value: 'bottom' },
  { modifiers: ['Mod', 'Shift'], key: 'ArrowLeft', morzKey: 'Mod-Shift-ArrowLeft', action: 'mod-shift-arrow', value: 'left' },
  { modifiers: ['Mod', 'Shift'], key: 'ArrowRight', morzKey: 'Mod-Shift-ArrowRight', action: 'mod-shift-arrow', value: 'right' },
  { modifiers: ['Alt'], key: 'ArrowUp', morzKey: 'Alt-ArrowUp', action: 'mindmap-navigate', value: 'top' },
  { modifiers: ['Alt'], key: 'ArrowDown', morzKey: 'Alt-ArrowDown', action: 'mindmap-navigate', value: 'bottom' },
  { modifiers: ['Alt'], key: 'ArrowLeft', morzKey: 'Alt-ArrowLeft', action: 'mindmap-navigate', value: 'left' },
  { modifiers: ['Alt'], key: 'ArrowRight', morzKey: 'Alt-ArrowRight', action: 'mindmap-navigate', value: 'right' },
  { modifiers: ['Alt', 'Shift'], key: 'ArrowUp', morzKey: 'Alt-Shift-ArrowUp', action: 'mindmap-move-sibling', value: -1 },
  { modifiers: ['Alt', 'Shift'], key: 'ArrowDown', morzKey: 'Alt-Shift-ArrowDown', action: 'mindmap-move-sibling', value: 1 },
  { modifiers: ['Alt', 'Shift'], key: 'ArrowLeft', morzKey: 'Alt-Shift-ArrowLeft', action: 'mindmap-move-sibling', value: -1 },
  { modifiers: ['Alt', 'Shift'], key: 'ArrowRight', morzKey: 'Alt-Shift-ArrowRight', action: 'mindmap-move-sibling', value: 1 },
])

/** 判定当前焦点目标所属的快捷键作用域类别。 */
export function classifyFocusTarget(target) {
  const inInput = Boolean(target?.closest?.(INPUT_SELECTOR))
  if (inInput) return 'input'
  if (target?.closest?.(BLOCKING_PANEL_SELECTOR)) return 'blocking-panel'
  if (target?.closest?.(ARRANGE_PANEL_SELECTOR)) return 'arrange-panel'
  if (target?.closest?.(SIDE_PANEL_SELECTOR)) return 'side-panel'
  return 'canvas'
}

/** 判断某条宿主级快捷键在当前画布状态下是否应当被消费（不满足时放行给宿主）。 */
export function canTriggerShortcut(action, value, ctx) {
  if (!ctx || ctx.locked || ctx.loading) {
    return action === 'save' || action === 'save-as'
  }
  const hasSelection = (ctx.selectedCount || 0) + (ctx.selectedInkCount || 0) > 0
  const singleNode = ctx.selectedCount === 1 && !ctx.selectedInkCount ? ctx.singleNode : null
  const singleCard = singleNode && singleNode.type !== 'group' ? singleNode : null

  switch (action) {
    case 'save':
    case 'save-as':
    case 'save-excalidraw.md':
    case 'search':
    case 'select-all':
    case 'undo':
    case 'redo':
    case 'group-selection':
    case 'link':
    case 'import':
    case 'mindmap-toggle':
    case 'layers':
    case 'backlinks':
    case 'toggle-ui':
      return true
    case 'duplicate':
      return hasSelection
    case 'quick-link':
      return Boolean(singleCard)
    case 'mindmap-float':
    case 'mindmap-collapse':
    case 'mindmap-move-sibling':
      return Boolean(singleNode)
    case 'mindmap-navigate':
      if (singleNode) return true
      return value === 'left' && Boolean(ctx.inNested)
    case 'arrange':
      return Boolean(ctx.canArrange)
    case 'arrange-distribute':
      return hasSelection
    case 'ungroup':
      return Boolean(ctx.canUngroup)
    case 'mod-shift-arrow':
      if (ctx.mindmapEnabled && singleCard) return true
      return hasSelection
    default:
      return true
  }
}

/**
 * 统一解析画布捕获阶段的键盘事件。
 * 返回：
 * - null：不消费，放行给控件/浏览器/宿主；
 * - { action, value?, allowRepeat?, lockedSave? }：应由画布消费并阻断传播。
 */
export function resolveCanvasKeydown(event, ctx, isMac = false) {
  if (!event || event.isComposing) return null
  const key = String(event.key || '').toLowerCase()
  const mod = isMod(event, isMac)
  const focus = classifyFocusTarget(event.target)

  if (ctx.locked) {
    if (exactMods(event, isMac, { mod: true }) && key === 's') {
      return { action: 'save', lockedSave: true }
    }
    if (exactMods(event, isMac, { mod: true, shift: true }) && key === 's') {
      return { action: 'save-as', lockedSave: true }
    }
    return null
  }

  // 输入框与阻断型浮层（搜索、设置、历史、右键菜单、嵌入编辑器、弹窗）仅放行保存与另存为。
  if (focus === 'input' || focus === 'blocking-panel') {
    if (exactMods(event, isMac, { mod: true }) && key === 's') return { action: 'save' }
    if (exactMods(event, isMac, { mod: true, shift: true }) && key === 's') return { action: 'save-as' }
    return null
  }

  // 图层/反链侧栏内非输入框区域：只消费保存与自身开关热键，Enter/Space/方向键/字母键交给侧栏控件。
  if (focus === 'side-panel') {
    if (exactMods(event, isMac, { mod: true }) && key === 's') return { action: 'save' }
    if (exactMods(event, isMac, { mod: true, shift: true }) && key === 's') return { action: 'save-as' }
    if (exactMods(event, isMac, { mod: true }) && isBackslashKey(event, key)) return { action: 'toggle-ui' }
    if (exactMods(event, isMac, { alt: true }) && key === 'l') return { action: 'layers' }
    if (exactMods(event, isMac, { alt: true }) && key === 'b') return { action: 'backlinks' }
    return null
  }

  const arrowSide = ARROW_SIDES[key] || null
  const hasSelection = (ctx.selectedCount || 0) + (ctx.selectedInkCount || 0) > 0
  const singleNode = ctx.selectedCount === 1 && !ctx.selectedInkCount ? ctx.singleNode : null
  const singleCard = singleNode && singleNode.type !== 'group' ? singleNode : null

  // 排列面板聚焦时：放行排列快捷键、撤销重做、保存与面板开关，避免打开面板后快捷键自锁。
  if (focus === 'arrange-panel') {
    if (exactMods(event, isMac, { mod: true }) && key === 's') return { action: 'save' }
    if (exactMods(event, isMac, { mod: true, shift: true }) && key === 's') return { action: 'save-as' }
    if (exactMods(event, isMac, { mod: true }) && isBackslashKey(event, key)) return { action: 'toggle-ui' }
    if (exactMods(event, isMac, { mod: true, shift: true }) && key === 'l') return { action: 'arrange' }
    if (exactMods(event, isMac, { mod: true, shift: true }) && key === 'g') return { action: 'ungroup' }
    if (exactMods(event, isMac, { mod: true }) && key === 'z') return { action: 'undo' }
    if ((exactMods(event, isMac, { mod: true, shift: true }) && key === 'z') || (exactMods(event, isMac, { mod: true }) && key === 'y')) {
      return { action: 'redo' }
    }
    if (arrowSide && exactMods(event, isMac, { mod: true, shift: true }) && hasSelection) {
      return { action: 'arrange-align', value: arrowSide }
    }
    if (exactMods(event, isMac, { alt: true }) && (key === 'h' || key === 'v') && hasSelection) {
      return { action: 'arrange-distribute', value: key === 'h' ? 'distribute-x' : 'distribute-y' }
    }
    return null
  }

  // 1) Alt 组合键（严格 !mod）
  if (event.altKey && !mod) {
    if (isMac && event.ctrlKey) return null
    if (arrowSide) {
      if (event.shiftKey) {
        if (singleNode) {
          const delta = arrowSide === 'top' || arrowSide === 'left' ? -1 : 1
          return { action: 'mindmap-move-sibling', value: delta }
        }
        return null
      }
      if (singleNode) return { action: 'mindmap-navigate', value: arrowSide }
      if (arrowSide === 'left' && ctx.inNested) return { action: 'leave-nested' }
      return null
    }
    if (event.shiftKey) return null
    if (key === 'm') return { action: 'mindmap-toggle' }
    if (key === 'l') return { action: 'layers' }
    if (key === 'b') return { action: 'backlinks' }
    if ((key === 'h' || key === 'v') && hasSelection) {
      return { action: 'arrange-distribute', value: key === 'h' ? 'distribute-x' : 'distribute-y' }
    }
    return null
  }

  // 2) Mod 组合键（严格 !alt）
  if (mod && !event.altKey) {
    if (isMac && event.ctrlKey) return null
    if (arrowSide) {
      if (event.shiftKey) {
        // 按模式分流：脑图模式下单选非分组卡定向建子节点；自由画布模式或多选/分组始终四向贴边对齐。
        if (ctx.mindmapEnabled && singleCard) {
          return { action: 'mindmap-child', value: arrowSide }
        }
        if (hasSelection) {
          return { action: 'arrange-align', value: arrowSide }
        }
        return null
      }
      if (singleNode) {
        return { action: 'mindmap-float', value: arrowSide }
      }
      return null
    }
    if (event.shiftKey) {
      if (key === 's') return { action: 'save-as' }
      if (key === 'm') return { action: 'save-excalidraw.md' }
      if (key === 'k') return { action: 'quick-link' }
      if (key === 'z') return { action: 'redo' }
      if (key === 'g') return { action: 'ungroup' }
      if (key === 'l') return { action: 'arrange' }
      return null
    }
    if (key === '/') {
      return singleNode ? { action: 'mindmap-collapse' } : null
    }
    if (isBackslashKey(event, key)) {
      return { action: 'toggle-ui' }
    }
    const cmd = MOD_COMMANDS[key]
    return cmd ? { action: cmd } : null
  }

  // 同时按下 Mod + Alt 的键盘快捷键不拦截，放行给系统/宿主/AltGr
  if (mod || event.altKey || (isMac && event.ctrlKey)) return null

  // 3) 无 Mod / Alt 的单键与功能键
  if (key === 'tab') {
    if (event.shiftKey) return null
    if (singleCard) return { action: 'mindmap-child' }
    return null
  }
  if (key === 'f2') {
    if (event.shiftKey) return null
    if (ctx.selectedCount === 1 || ctx.hasEdge) return { action: 'edit' }
    return null
  }
  if (key === 'delete' || key === 'backspace') {
    if (event.shiftKey) return null
    if (ctx.polyline) return { action: 'polyline-undo' }
    return { action: 'delete' }
  }
  if (key === 'enter') {
    if (ctx.polyline) return { action: 'polyline-finish' }
    if (singleNode?.type === 'group') return { action: 'fold-group-single', value: singleNode.id }
    // 按模式分流：仅在脑图模式下 Enter 建兄弟/根节点建子节点；自由画布模式下始终编辑。
    if (ctx.mindmapEnabled && singleCard) {
      if (ctx.hasMindmapParent) {
        return { action: event.shiftKey ? 'mindmap-sibling-before' : 'mindmap-sibling' }
      }
      return { action: 'mindmap-child' }
    }
    return { action: 'edit' }
  }
  if (key === 'escape') {
    if (event.shiftKey) return null
    return { action: 'escape' }
  }
  if (key === ' ') {
    if (event.shiftKey) return null
    return { action: 'space-down' }
  }
  if (event.key === '?') {
    return { action: 'help' }
  }
  if (event.key === '+' || (event.key === '=' && !event.shiftKey)) {
    return { action: 'plus', allowRepeat: true }
  }
  if (event.key === '-' && !event.shiftKey) {
    return { action: 'minus', allowRepeat: true }
  }
  if (event.shiftKey) return null
  const letter = LETTER_COMMANDS[key]
  return letter ? { action: letter } : null
}
