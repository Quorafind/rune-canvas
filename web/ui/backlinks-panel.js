import { nodeTitle } from './layers-panel.js'

const GLYPHS = {
  backlinks: 'M10 14L14 10 M8 12L6 14A4 4 0 0 0 12 18L14 16 M16 12L18 10A4 4 0 0 0 10 6L8 8',
  close: 'M6 6L18 18 M18 6L6 18',
  refresh: 'M20 11A8 8 0 1 0 18.3 16.6 M20 4V11H13',
  plus: 'M12 5V19 M5 12H19',
  note: 'M6 3H14L19 8V21H6Z M14 3V8H19 M9 12H16 M9 16H14',
  canvas: 'M4 4H20V20H4Z M8 8H12V12H8Z M13 13H17V17H13Z',
  base: 'M4 5H20V19H4Z M4 10H20 M4 14H20 M9 5V19',
  file: 'M6 3H14L19 8V21H6Z M14 3V8H19',
  link: 'M10 14L14 10 M8 12L6 14A4 4 0 0 0 12 18L14 16 M16 12L18 10A4 4 0 0 0 10 6L8 8',
  out: 'M7 17L17 7 M9 7H17V15',
  in: 'M17 7L7 17 M15 17H7V9',
  both: 'M7 7L17 17 M7 17L17 7',
}

function append(parent, cls, text, tag = 'div') {
  const el = parent.ownerDocument.createElement(tag)
  el.className = cls
  if (text != null) el.textContent = text
  parent.append(el)
  return el
}

function glyph(parent, name, size = 14) {
  const doc = parent.ownerDocument
  const ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns, 'svg')
  for (const [key, value] of Object.entries({
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(key, String(value))
  const path = doc.createElementNS(ns, 'path')
  path.setAttribute('d', GLYPHS[name] || GLYPHS.file)
  svg.append(path)
  parent.append(svg)
  return svg
}

const iconFor = kind => (kind === 'canvas' ? 'canvas' : kind === 'base' ? 'base' : kind === 'note' ? 'note' : kind === 'link' ? 'link' : 'file')
const directionLabel = direction => (direction === 'out' ? '出链' : direction === 'in' ? '入链' : '互相引用')
const kindOf = node => {
  if (node.type === 'group') return 'canvas'
  if (node.type === 'link') return 'link'
  if (node.type !== 'file') return 'note'
  const path = String(node.file || '').toLowerCase()
  if (path.endsWith('.canvas')) return 'canvas'
  if (path.endsWith('.base')) return 'base'
  return /\.(md|markdown)$/.test(path) ? 'note' : 'file'
}

/**
 * 画板内的反向链接与关联卡片面板：
 * - 单张卡片：列出同画布中的出链/入链邻居，以及库内指向该笔记的反链与它链接到的文件；
 * - 未选中卡片：展示引用当前画板的笔记或画板；
 * - 列表项可点击定位画布内卡片，或打开/插入库内文件。
 */
export function backlinksPanel(root, {
  onClose,
  onRefresh,
  onSelectNode,
  onOpenPath,
  onInsertPath,
  onLinkPath,
} = {}) {
  const doc = root.ownerDocument
  const element = append(root, 'rc-chrome rc-backlinks')
  element.hidden = true
  element.dataset.interactive = ''
  element.tabIndex = -1
  element.setAttribute('role', 'complementary')
  element.setAttribute('aria-label', '反向链接与关联卡片')

  let open = false
  let state = null
  let destroyed = false

  const stopWheel = event => event.stopPropagation()
  element.addEventListener?.('wheel', stopWheel, { passive: true })
  element.addEventListener?.('pointerdown', event => event.stopPropagation())
  element.onkeydown = event => {
    event.stopPropagation()
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault()
      onClose?.()
    }
  }
  element.onkeyup = element.onkeypress = event => event.stopPropagation()

  const head = append(element, 'rc-bl-header')
  const heading = append(head, 'rc-bl-heading')
  const titleRow = append(heading, 'rc-bl-title-row')
  glyph(titleRow, 'backlinks', 16)
  append(titleRow, 'rc-bl-title', '反向链接', 'span')
  const subtitle = append(heading, 'rc-bl-subtitle', '选中卡片查看关联，或查看引用本画板的笔记')
  const headActions = append(head, 'rc-bl-head-actions')
  const refreshBtn = append(headActions, 'rc-bl-icon-btn', null, 'button')
  refreshBtn.type = 'button'
  refreshBtn.dataset.action = 'backlinks-refresh'
  refreshBtn.title = '刷新反向链接'
  refreshBtn.setAttribute('aria-label', '刷新反向链接')
  glyph(refreshBtn, 'refresh', 15)
  refreshBtn.onclick = () => onRefresh?.()
  const closeBtn = append(headActions, 'rc-bl-icon-btn', null, 'button')
  closeBtn.type = 'button'
  closeBtn.dataset.action = 'backlinks-close'
  closeBtn.title = '关闭反向链接面板 · Alt+B'
  closeBtn.setAttribute('aria-label', '关闭反向链接面板')
  glyph(closeBtn, 'close', 16)
  closeBtn.onclick = () => onClose?.()

  const body = append(element, 'rc-bl-body')
  body.setAttribute('role', 'list')
  body.setAttribute('aria-label', '反向链接与关联卡片列表')
  const footer = append(element, 'rc-bl-footer')
  append(footer, 'rc-bl-hint', 'Alt+B 开关 · 点击定位或打开', 'span')

  function itemRow(fragment, sectionKey, item) {
    const row = append(fragment, 'rc-bl-row')
    row.dataset.section = sectionKey
    if (item.type === 'node') row.dataset.backlinkNode = item.id
    else row.dataset.backlinkPath = item.path

    const main = append(row, 'rc-bl-main', null, 'button')
    main.type = 'button'
    main.dataset.action = item.type === 'node' ? 'backlinks-select' : 'backlinks-open'
    const icoWrap = append(main, 'rc-bl-type', null, 'span')
    glyph(icoWrap, item.type === 'node' ? (item.kind || 'note') : iconFor(item.kind), 14)
    const text = append(main, 'rc-bl-text')
    append(text, 'rc-bl-name', item.title, 'strong')
    append(text, 'rc-bl-path', item.type === 'node' ? directionLabel(item.direction) : item.path, 'span')
    main.title = item.type === 'node'
      ? `${item.title}（${directionLabel(item.direction)}，点击定位）`
      : `${item.path}（点击打开）`
    main.onclick = event => {
      event.stopPropagation()
      if (destroyed || element.hidden) return
      if (item.type === 'node') onSelectNode?.(item.id)
      else onOpenPath?.(item.path)
    }
    if (item.type === 'node' && item.direction) {
      const badge = append(row, 'rc-bl-direction')
      badge.dataset.direction = item.direction
      glyph(badge, item.direction === 'out' ? 'out' : item.direction === 'in' ? 'in' : 'both', 13)
    }
    if (item.type === 'file' && (typeof onInsertPath === 'function' || (state?.canLink && typeof onLinkPath === 'function'))) {
      const ops = append(row, 'rc-bl-ops')
      if (state?.canLink && typeof onLinkPath === 'function') {
        const link = append(ops, 'rc-bl-icon-btn rc-bl-link', null, 'button')
        link.type = 'button'
        link.dataset.action = 'backlinks-link'
        link.title = '关联到当前卡片'
        link.setAttribute('aria-label', `关联 ${item.title} 到当前卡片`)
        glyph(link, 'link', 14)
        link.onclick = event => {
          event.stopPropagation()
          if (!destroyed && !element.hidden) onLinkPath?.(item.path)
        }
      }
      if (typeof onInsertPath === 'function') {
        const insert = append(ops, 'rc-bl-icon-btn rc-bl-insert', null, 'button')
        insert.type = 'button'
        insert.dataset.action = 'backlinks-insert'
        insert.title = '插入为画布卡片'
        insert.setAttribute('aria-label', `插入 ${item.title} 为画布卡片`)
        glyph(insert, 'plus', 14)
        insert.onclick = event => {
          event.stopPropagation()
          if (!destroyed && !element.hidden) onInsertPath?.(item.path)
        }
      }
    }
    return row
  }

  function render() {
    if (destroyed) return
    if (typeof body.replaceChildren === 'function') body.replaceChildren()
    else body.children.length = 0
    if (!state) return
    subtitle.textContent = state.subtitle || '暂无关联'
    const sections = (state.sections || []).filter(section => section.items?.length)
    if (!sections.length) {
      const empty = append(body, 'rc-bl-empty')
      empty.setAttribute('role', 'status')
      append(empty, 'rc-bl-empty-title', state.emptyTitle || '暂无反向链接')
      if (state.emptyHint) append(empty, 'rc-bl-empty-hint', state.emptyHint)
      return
    }
    const fragment = doc.createDocumentFragment()
    for (const section of sections) {
      const wrap = append(fragment, 'rc-bl-section')
      wrap.dataset.section = section.key
      const headRow = append(wrap, 'rc-bl-section-head')
      append(headRow, 'rc-bl-section-title', section.title)
      append(headRow, 'rc-bl-count', String(section.items.length), 'span')
      if (section.hint) append(headRow, 'rc-bl-section-hint', section.hint, 'span')
      const list = append(wrap, 'rc-bl-list')
      for (const item of section.items) itemRow(list, section.key, item)
    }
    if (typeof body.replaceChildren === 'function') body.replaceChildren(fragment)
    else {
      for (const child of Array.from(fragment.children || [])) body.append(child)
    }
  }

  return {
    element,
    isOpen: () => open,
    setOpen(next) {
      const value = Boolean(next)
      if (value === open) return
      open = value
      element.hidden = !value
      if (value) {
        if (typeof body.scrollTop === 'number') body.scrollTop = 0
        element.focus?.({ preventScroll: true })
        render()
      }
    },
    update(next) {
      state = next || null
      if (open) render()
    },
    getState: () => state,
    destroy() {
      if (destroyed) return
      destroyed = true
      open = false
      element.hidden = true
      element.remove?.()
    },
  }
}

/** 计算单张卡片在画板内的出链/入链邻居，同一邻居双向引用时合并为 both。 */
export function buildInternalLinks(nodes = [], edges = [], selectedId = null) {
  if (!selectedId) return []
  const byId = new Map(nodes.map(node => [node.id, node]))
  const seen = new Map()
  for (const edge of edges) {
    if (!edge || edge.fromNode === edge.toNode) continue
    let other = null
    let direction = null
    if (edge.fromNode === selectedId) {
      other = edge.toNode
      direction = 'out'
    } else if (edge.toNode === selectedId) {
      other = edge.fromNode
      direction = 'in'
    }
    if (!other || !byId.has(other)) continue
    const previous = seen.get(other)
    if (previous && previous !== direction) seen.set(other, 'both')
    else seen.set(other, direction)
  }
  const rank = { both: 0, out: 1, in: 2 }
  return [...seen.entries()]
    .map(([id, direction]) => {
      const node = byId.get(id)
      return {
        type: 'node',
        id,
        title: nodeTitle(node),
        kind: kindOf(node),
        direction,
      }
    })
    .sort((a, b) => (rank[a.direction] - rank[b.direction]) || a.title.localeCompare(b.title, 'zh'))
}
