/**
 * Obsidian Canvas Style Menu (`canvas-style-menu`) 连线样式配置兼容层。
 * - 支持直接解析 `canvas-style-menu` 的完整 `data.json` 或单个 `{ menuItems, subMenuItems }` 配置。
 * - 连线样式直接读写 `.canvas` 边对象的顶层扩展键（如 `lineType` / `lineStyle` / `lineThickness` 及任意自定义 `cat: "edge"` 键），
 *   与原版 Obsidian + Canvas Style Menu 100% 双向互通。
 */

export const DEFAULT_CSM_EDGE_CONFIG = Object.freeze({
  menuItems: Object.freeze([
    Object.freeze({
      class: 'cs-line-type',
      type: 'lineType',
      icon: 'edge-curve',
      name: '连线类型',
      cat: 'edge',
      selector: '',
      enable: true,
    }),
    Object.freeze({
      class: 'cs-line-style',
      type: 'lineStyle',
      icon: 'edge-dash-dashed',
      name: '线条样式',
      cat: 'edge',
      selector: '',
      enable: true,
    }),
    Object.freeze({
      class: 'cs-line-thickness',
      type: 'lineThickness',
      icon: 'edge-thick',
      name: '线条粗细',
      cat: 'edge',
      selector: '',
      enable: true,
    }),
  ]),
  subMenuItems: Object.freeze({
    lineType: Object.freeze([
      Object.freeze({ class: 'cs-line-straight', type: 'lineType', icon: 'edge-straight', name: '直线', enable: true }),
      Object.freeze({ class: 'cs-line-elbow', type: 'lineType', icon: 'edge-elbow', name: '折线', enable: true }),
      Object.freeze({ class: 'cs-line-wavy', type: 'lineType', icon: 'edge-wavy', name: '波浪线', enable: true }),
    ]),
    lineStyle: Object.freeze([
      Object.freeze({ class: 'cs-line-dashed', type: 'lineStyle', icon: 'edge-dash-dashed', name: '虚线', enable: true }),
      Object.freeze({ class: 'cs-line-dashed-round', type: 'lineStyle', icon: 'edge-dash-dashed', name: '圆头虚线', enable: true }),
      Object.freeze({ class: 'cs-line-dotted', type: 'lineStyle', icon: 'edge-dash-dotted', name: '点线', enable: true }),
      Object.freeze({ class: 'cs-line-dotted-line', type: 'lineStyle', icon: 'edge-dash-dotted', name: '点划线', enable: true }),
    ]),
    lineThickness: Object.freeze([
      Object.freeze({ class: 'cs-line-thick', type: 'lineThickness', icon: 'edge-thick', name: '加粗', enable: true }),
      Object.freeze({ class: 'cs-line-thicker', type: 'lineThickness', icon: 'edge-thicker', name: '特粗', enable: true }),
    ]),
  }),
})

const RESERVED_EDGE_KEYS = new Set([
  'id', 'fromNode', 'fromSide', 'fromEnd', 'toNode', 'toSide', 'toEnd',
  'color', 'label', 'excalidraw', 'excalidrawBoundText', 'runeStyle',
])

const ICON_MAP = Object.freeze({
  'cs-border-corner-pill': 'edge-curve',
  'cs-line-style': 'edge-dash-dashed',
  'cs-line-dashed': 'edge-dash-dashed',
  'cs-line-dotted': 'edge-dash-dotted',
  'cs-dotted-line': 'edge-dash-dotted',
  'cs-elbow': 'edge-elbow',
  'cs-thicker': 'edge-thick',
  'cs-thicker++': 'edge-thicker',
  minus: 'edge-straight',
  equal: 'edge-thick',
})

export function mapCsmIcon(name, fallback = 'edge-curve') {
  if (typeof name !== 'string' || !name.trim()) return fallback
  const trimmed = name.trim()
  return ICON_MAP[trimmed] || trimmed
}

function sanitizeMenuItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (raw.enable === false) return null
  const cat = String(raw.cat ?? '').trim().toLowerCase()
  if (cat !== 'edge') return null
  const type = String(raw.type ?? '').trim()
  const cls = String(raw.class ?? '').trim()
  if (!type || RESERVED_EDGE_KEYS.has(type)) return null
  return {
    class: cls || `cs-${type}`,
    type,
    icon: mapCsmIcon(raw.icon, type === 'lineStyle' ? 'edge-dash-dashed' : type === 'lineThickness' ? 'edge-thick' : 'edge-curve'),
    name: String(raw.name || raw.title || type).trim(),
    cat: 'edge',
    selector: String(raw.selector ?? ''),
    enable: true,
  }
}

function sanitizeSubItem(raw, fallbackType) {
  if (!raw || typeof raw !== 'object') return null
  if (raw.enable === false) return null
  const type = String(raw.type ?? fallbackType ?? '').trim()
  const cls = String(raw.class ?? '').trim()
  if (!type || !cls || RESERVED_EDGE_KEYS.has(type)) return null
  return {
    class: cls,
    type,
    icon: mapCsmIcon(raw.icon, cls === 'cs-line-straight' ? 'edge-straight'
      : cls === 'cs-line-elbow' ? 'edge-elbow'
      : cls === 'cs-line-wavy' ? 'edge-wavy'
      : cls === 'cs-line-dotted' || cls === 'cs-line-dotted-line' ? 'edge-dash-dotted'
      : cls === 'cs-line-thick' ? 'edge-thick'
      : cls === 'cs-line-thicker' ? 'edge-thicker'
      : 'edge-dash-dashed'),
    name: String(raw.name || raw.title || cls).trim(),
    enable: true,
  }
}

/**
 * 解析 Canvas Style Menu 配置（接受插件完整 settings、单个 config 对象或 JSON 字符串）。
 * 返回 `{ menuItems, subMenuItems }` 或 `null`（解析失败/不含 edge 项）。
 */
export function parseCanvasStyleMenuConfig(raw) {
  let obj = raw
  if (typeof obj === 'string') {
    const trimmed = obj.trim()
    if (!trimmed) return null
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return null
    }
  }
  if (!obj || typeof obj !== 'object') return null
  // 兼容完整插件 data.json：{ currentConfig, configs: { [key]: { menuItems, subMenuItems } } }
  if (obj.configs && typeof obj.configs === 'object') {
    const key = typeof obj.currentConfig === 'string' && obj.configs[obj.currentConfig]
      ? obj.currentConfig
      : Object.keys(obj.configs)[0]
    obj = key ? obj.configs[key] : null
  }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.menuItems)) return null

  const menuItems = []
  const seenTypes = new Set()
  for (const item of obj.menuItems) {
    const clean = sanitizeMenuItem(item)
    if (!clean || seenTypes.has(clean.type)) continue
    seenTypes.add(clean.type)
    menuItems.push(clean)
  }
  if (!menuItems.length) return null

  const subMenuItems = {}
  const rawSubs = obj.subMenuItems
  if (Array.isArray(rawSubs)) {
    for (const sub of rawSubs) {
      const clean = sanitizeSubItem(sub, sub?.type)
      if (!clean || !seenTypes.has(clean.type)) continue
      (subMenuItems[clean.type] ??= []).push(clean)
    }
  } else if (rawSubs && typeof rawSubs === 'object') {
    for (const item of menuItems) {
      const list = Array.isArray(rawSubs[item.type]) ? rawSubs[item.type] : []
      subMenuItems[item.type] = list.map(sub => sanitizeSubItem(sub, item.type)).filter(Boolean)
    }
  }
  for (const item of menuItems) {
    subMenuItems[item.type] ??= []
  }
  return { menuItems, subMenuItems }
}

export function resolveEdgeMenuConfig({ customJson = '', hostConfig = null, syncHost = true } = {}) {
  const fromCustom = parseCanvasStyleMenuConfig(customJson)
  if (fromCustom) return fromCustom
  if (syncHost && hostConfig) {
    const fromHost = parseCanvasStyleMenuConfig(hostConfig)
    if (fromHost) return fromHost
  }
  return DEFAULT_CSM_EDGE_CONFIG
}

export function formatDefaultEdgeMenuJson() {
  return JSON.stringify(DEFAULT_CSM_EDGE_CONFIG, null, 2)
}

/** 读取连线上某个样式分组当前生效的 CSS 类名（兼容旧版 runeStyle）。 */
export function edgeAttrValue(edge, type) {
  if (!edge || !type) return ''
  const direct = edge[type]
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  const sa = edge.styleAttributes?.[type]
  if (typeof sa === 'string' && sa.trim()) return sa.trim()
  const rs = edge.runeStyle
  if (rs && typeof rs === 'object') {
    if (type === 'lineType' && typeof rs.shape === 'string') {
      if (rs.shape === 'straight') return 'cs-line-straight'
      if (rs.shape === 'elbow') return 'cs-line-elbow'
      if (rs.shape === 'wavy') return 'cs-line-wavy'
    }
    if (type === 'lineStyle' && typeof rs.dash === 'string') {
      if (rs.dash === 'dashed') return 'cs-line-dashed'
      if (rs.dash === 'dashed-round') return 'cs-line-dashed-round'
      if (rs.dash === 'dotted') return 'cs-line-dotted'
      if (rs.dash === 'dotted-line') return 'cs-line-dotted-line'
    }
  }
  return ''
}

/** 收集连线上所有生效的 Canvas Style Menu CSS 类名，挂载到连线 SVG `<g>` 以支持用户 CSS Snippets。 */
export function edgeStyleClasses(edge, config = DEFAULT_CSM_EDGE_CONFIG) {
  if (!edge) return []
  const classes = new Set()
  for (const key of ['lineType', 'lineStyle', 'lineThickness']) {
    const v = edgeAttrValue(edge, key)
    if (v) classes.add(v)
  }
  for (const item of config?.menuItems || []) {
    const v = edge[item.type]
    if (typeof v === 'string' && v.trim()) classes.add(v.trim())
  }
  return [...classes]
}

/**
 * 写入或清除连线的 Canvas Style Menu 顶层属性（自动迁移并清理旧版 `runeStyle`）。
 * 传入 `cssClass = '' | null` 或与当前值相同时，清除该属性恢复默认。
 */
export function applyEdgeStyleAttr(edge, type, cssClass, { toggle = true } = {}) {
  if (!edge || !type || RESERVED_EDGE_KEYS.has(type)) return edge
  const current = edgeAttrValue(edge, type)
  const target = typeof cssClass === 'string' ? cssClass.trim() : ''
  const nextVal = (!target || (toggle && current === target)) ? '' : target
  const next = { ...edge }

  // 迁移旧版 runeStyle 中的其余维度，避免修改一个维度时丢掉另一个维度
  if (next.runeStyle && typeof next.runeStyle === 'object') {
    if (type !== 'lineType' && !next.lineType) {
      const migratedType = edgeAttrValue(edge, 'lineType')
      if (migratedType) next.lineType = migratedType
    }
    if (type !== 'lineStyle' && !next.lineStyle) {
      const migratedStyle = edgeAttrValue(edge, 'lineStyle')
      if (migratedStyle) next.lineStyle = migratedStyle
    }
    delete next.runeStyle
  }

  if (nextVal) next[type] = nextVal
  else delete next[type]

  // 修改内置形状/线型/粗细时清理可能冲突的旧 excalidraw 覆盖字段
  if (next.excalidraw && typeof next.excalidraw === 'object') {
    if (type === 'lineType' && 'elbowed' in next.excalidraw) {
      const raw = { ...next.excalidraw }
      delete raw.elbowed
      next.excalidraw = raw
    } else if (type === 'lineStyle' && 'strokeStyle' in next.excalidraw) {
      const raw = { ...next.excalidraw }
      delete raw.strokeStyle
      next.excalidraw = raw
    } else if (type === 'lineThickness' && 'strokeWidth' in next.excalidraw) {
      const raw = { ...next.excalidraw }
      delete raw.strokeWidth
      next.excalidraw = raw
    }
  }
  return next
}
