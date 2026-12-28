/**
 * 脑图与画布增强薄适配层：所有图论、五向布局、折叠森林、多级标题拆分与大纲导出算法
 * 均编译运行于 Rust/WASM (`crates/canvas-kit` -> `web/core.js`) 单一真相源，不在此处重复实现。
 */
export const MINDMAP_DIRECTIONS = ['LR', 'RL', 'BI', 'TB', 'BT']

export function normalizeMindmap(raw, prefs = null) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const fallbackDir = MINDMAP_DIRECTIONS.includes(prefs?.mindmapDirection) ? prefs.mindmapDirection : 'LR'
  const direction = MINDMAP_DIRECTIONS.includes(String(src.direction || '').toUpperCase())
    ? String(src.direction).toUpperCase()
    : fallbackDir
  const clampInt = (v, lo, hi, fb) => {
    const n = Math.round(Number(v))
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb
  }
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : Boolean(prefs?.mindmapMode ?? false),
    direction,
    autoLayout: typeof src.autoLayout === 'boolean' ? src.autoLayout : Boolean(prefs?.mindmapAutoLayout ?? true),
    horizontalGap: clampInt(src.horizontalGap, 40, 480, clampInt(prefs?.mindmapHorizontalGap, 40, 480, 180)),
    verticalGap: clampInt(src.verticalGap, 12, 240, clampInt(prefs?.mindmapVerticalGap, 12, 240, 36)),
    inheritColor: typeof src.inheritColor === 'boolean' ? src.inheritColor : Boolean(prefs?.mindmapInheritColor ?? true),
    nodeWidth: clampInt(src.nodeWidth, 120, 640, clampInt(prefs?.mindmapNodeWidth, 120, 640, 240)),
    nodeHeight: clampInt(src.nodeHeight, 48, 420, clampInt(prefs?.mindmapNodeHeight, 48, 420, 84)),
  }
}

function requireCore(core) {
  if (!core || typeof core.mindmapOp !== 'function') {
    throw new Error('缺少 Rune WASM 核心实例')
  }
  return core
}

export function computeCollapsedState(core, board) {
  const raw = requireCore(core).mindmapState(board)
  return {
    hidden: new Map(Object.entries(raw?.hidden || {})),
    counts: new Map(Object.entries(raw?.counts || {})),
    parents: new Map(Object.entries(raw?.parents || {})),
  }
}

export function hasMindmapParent(core, board, nodeId) {
  return Boolean(requireCore(core).mindmapOp(board, { op: 'has-parent', nodeId })?.hasParent)
}

export function findRootId(core, board, nodeId) {
  return requireCore(core).mindmapOp(board, { op: 'find-root', nodeId })?.rootId ?? null
}

export function collectSubtreeIds(core, board, nodeId) {
  const ids = requireCore(core).mindmapOp(board, { op: 'subtree', nodeId })?.ids
  return new Set(Array.isArray(ids) ? ids : [])
}

export function layoutMindmapTree(core, board, rootId, config, { preserveSides = false } = {}) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'layout',
    nodeId: rootId,
    preserveSides,
    config: normalizeMindmap(config),
  })
  return res?.changed ? res.canvas : board
}

export function layoutAllMindmaps(core, board, config, { preserveSides = false } = {}) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'layout-all',
    preserveSides,
    config: normalizeMindmap(config),
  })
  return res?.changed ? res.canvas : board
}

export function createChildNode(core, board, parentId, config, overrideSide = null) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'child',
    nodeId: parentId,
    side: overrideSide || undefined,
    config: normalizeMindmap(config),
  })
  return res?.canvas ? { board: res.canvas, createdId: res.createdId } : null
}

export function createSiblingNode(core, board, nodeId, config, before = false) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'sibling',
    nodeId,
    before: Boolean(before),
    config: normalizeMindmap(config),
  })
  return res?.canvas ? { board: res.canvas, createdId: res.createdId } : null
}

export function createFloatingNode(core, board, refId, side, config) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'floating',
    nodeId: refId,
    side: side || 'right',
    config: normalizeMindmap(config),
  })
  return res?.canvas ? { board: res.canvas, createdId: res.createdId } : null
}

export function toggleNodeCollapse(core, board, nodeId, config) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'collapse',
    nodeId,
    config: normalizeMindmap(config),
  })
  return res?.canvas ? { board: res.canvas, collapsed: Boolean(res.collapsed) } : null
}

export function reorderSibling(core, board, nodeId, delta, config) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'reorder',
    nodeId,
    delta: Number(delta) || 0,
    config: normalizeMindmap(config),
  })
  return res?.canvas ?? null
}

export function deleteMindmapNode(core, board, nodeId, config) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'delete',
    nodeId,
    config: normalizeMindmap(config),
  })
  return res?.canvas ? { board: res.canvas, nextFocus: res.nextFocus ?? null } : null
}

export function navigateMindmap(core, board, currentId, side, hidden = null) {
  const hiddenIds = hidden instanceof Map ? [...hidden.keys()] : hidden instanceof Set ? [...hidden] : []
  return requireCore(core).mindmapOp(board, {
    op: 'navigate',
    nodeId: currentId,
    side,
    hiddenIds,
  })?.targetId ?? null
}

export function splitMarkdownToMindmap(core, board, nodeId, markdown, config) {
  const res = requireCore(core).mindmapOp(board, {
    op: 'split-headings',
    nodeId,
    markdown: String(markdown || ''),
    config: normalizeMindmap(config),
  })
  return res?.canvas ? { board: res.canvas, addedIds: res.addedIds || [] } : null
}

export function exportMindmapToMarkdown(core, board, rootId = null, noteTexts = {}) {
  return requireCore(core).mindmapOp(board, {
    op: 'export-md',
    nodeId: rootId || undefined,
    noteTexts: noteTexts && typeof noteTexts === 'object' ? noteTexts : {},
  })?.markdown ?? ''
}

export function syncMindmapAfterDrag(core, board, nodeIds, config, { reparented = false } = {}) {
  const list = Array.isArray(nodeIds) ? nodeIds : [...(nodeIds || [])]
  if (!list.length) return board
  const res = requireCore(core).mindmapOp(board, {
    op: 'sync-drag',
    nodeIds: list,
    reparented: Boolean(reparented),
    config: normalizeMindmap(config),
  })
  return res?.changed ? res.canvas : board
}
