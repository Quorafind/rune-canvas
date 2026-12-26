import { bounds, colorOf, contains } from './geometry.js'
import { isShape } from '../shapes.js'
import { specOf } from '../embedded.js'
import { isCanvas } from '../nested.js'
import { isDrawing } from './drawing-file.js'

const GLYPHS = {
  layers: 'M12 2L2 7L12 12L22 7L12 2Z M2 12L12 17L22 12 M2 17L12 22L22 17',
  group: 'M4 5Q4 4 5 4H10L12 6H19Q20 6 20 7V18Q20 19 19 19H5Q4 19 4 18Z',
  text: 'M5 7V5H19V7 M12 5V19 M9 19H15',
  file: 'M6 3H14L19 8V21H6Z M14 3V8H19',
  link: 'M10 13Q12 16 15 13L18 10A3.5 3.5 0 0 0 13 5L11 7 M14 11Q12 8 9 11L6 14A3.5 3.5 0 0 0 11 19L13 17',
  shape: 'M5 5H13V13H5Z M15 15m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  embed: 'M8 4H16V8H8Z M4 16H10V20H4Z M14 16H20V20H14Z M12 8V12 M7 16V12H17V16',
  canvas: 'M4 4H20V20H4Z M8 8H12V12H8Z M13 13H17V17H13Z',
  ink: 'M4 19L6 13L15 4L20 9L11 18Z M13 6L18 11',
  eye: 'M2 12S5.5 6 12 6S22 12 22 12S18.5 18 12 18S2 12 2 12Z M12 9.5A2.5 2.5 0 1 0 12 14.5A2.5 2.5 0 1 0 12 9.5',
  eyeOff: 'M3 3L21 21 M10.6 10.6A2.5 2.5 0 0 0 13.4 13.4 M9.4 6.3A10.7 10.7 0 0 1 12 6C18.5 6 22 12 22 12A18 18 0 0 1 18.7 15.8 M6.6 8.3A17.7 17.7 0 0 0 2 12S5.5 18 12 18A10.4 10.4 0 0 0 15.3 17.4',
  down: 'M6 9L12 15L18 9',
  right: 'M9 6L15 12L9 18',
  up: 'M18 15L12 9L6 15',
  close: 'M6 6L18 18 M18 6L6 18',
  search: 'M11 4A7 7 0 1 0 11 18A7 7 0 1 0 11 4Z M20 20L16 16',
}

function append(parent, cls, text, tag = 'div') {
  const el = parent.ownerDocument.createElement(tag)
  el.className = cls
  if (text != null) el.textContent = text
  parent.append(el)
  return el
}

function glyph(parent, name, size = 14) {
  const doc = parent.ownerDocument, ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns, 'svg')
  for (const [k, v] of Object.entries({
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(k, String(v))
  const path = doc.createElementNS(ns, 'path')
  path.setAttribute('d', GLYPHS[name] || '')
  svg.append(path)
  parent.append(svg)
  return svg
}

function shapeLabel(type) {
  const names = {
    rectangle: '矩形', ellipse: '椭圆', diamond: '菱形', arrow: '箭头', line: '线条',
    text: '文字', stickynote: '便签', triangle: '三角形', star: '星形', cloud: '云朵',
  }
  return names[type] || '图形'
}

export function nodeTitle(node) {
  if (!node) return '未命名'
  if (typeof node.alias === 'string' && node.alias.trim()) return node.alias.trim().slice(0, 32)
  if (node.type === 'group') return (node.label || '').trim() || '未命名分组'
  if (isDrawing(node)) return (node.file || '').split('/').pop() || '笔迹文件'
  if (isCanvas(node)) return ((node.file || '').split('/').pop() || '嵌套画布').replace(/\.canvas$/i, '')
  const spec = specOf(node)
  if (spec) {
    if (spec.type === 'latex') return 'LaTeX 公式'
    if (spec.type === 'mermaid') return 'Mermaid 图表'
    if (spec.type === 'pdf') return ((spec.file || '').split('/').pop() || 'PDF') + (spec.page ? ' · P' + spec.page : '')
  }
  if (isShape(node)) {
    const t = String(node.text || '').trim().split(/\r?\n/)[0]
    return t ? t.slice(0, 28) : shapeLabel(node.excalidraw?.type)
  }
  if (node.type === 'text') {
    const first = String(node.text || '').split(/\r?\n/).map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean)
    return (first || '空白卡片').slice(0, 32)
  }
  if (node.type === 'file') {
    const name = (node.file || '').split('/').pop() || '文件'
    return name.replace(/\.md$/i, '')
  }
  if (node.type === 'link') {
    return String(node.url || '链接').replace(/^https?:\/\//i, '').replace(/\/$/, '').slice(0, 32)
  }
  return '节点'
}

function nodeIconType(node) {
  if (node.type === 'group') return 'group'
  if (isCanvas(node)) return 'canvas'
  if (specOf(node)) return 'embed'
  if (isDrawing(node)) return 'ink'
  if (isShape(node)) return 'shape'
  if (node.type === 'file') return 'file'
  if (node.type === 'link') return 'link'
  return 'text'
}

/**
 * 基于画布节点与笔迹的几何包含关系构建图层树：
 * - 群组作为父节点，内部包含的卡片、嵌套子群组与组内笔迹自动归入子树；
 * - 同一层级按 Z-order 自顶向下排列（数组末尾最上层排在最前）；
 * - 自由画笔按 `groupId` 聚合成一行逻辑图形，散笔独立成行。
 */
export function buildLayerTree(nodes = [], strokes = [], getStrokeBounds = null) {
  const area = r => Math.max(0, r.width) * Math.max(0, r.height)
  const groups = nodes
    .filter(n => n.type === 'group')
    .sort((a, b) => area(a) - area(b))

  function parentGroupOf(rect, excludeId = null) {
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]
      if (g.id === excludeId) continue
      if (contains(g, rect)) return g.id
    }
    return null
  }

  // 构建节点条目与直接父群组映射
  const parentMap = new Map()
  for (const n of nodes) {
    const pid = parentGroupOf(n, n.id)
    if (pid) parentMap.set(n.id, pid)
  }
  // 防止极端重叠几何形成环
  for (const g of groups) {
    const seen = new Set([g.id])
    let cur = parentMap.get(g.id)
    while (cur) {
      if (seen.has(cur)) { parentMap.delete(g.id); break }
      seen.add(cur)
      cur = parentMap.get(cur)
    }
  }

  const itemsById = new Map()
  const childrenMap = new Map()
  const roots = []
  const pushChild = (pid, item) => {
    if (!pid) { roots.push(item); return }
    let list = childrenMap.get(pid)
    if (!list) { list = []; childrenMap.set(pid, list) }
    list.push(item)
  }

  // 按数组顺序建立条目，最后反转同级使最上层在顶
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    const item = {
      kind: 'node',
      id: n.id,
      ids: [n.id],
      order: i,
      type: nodeIconType(n),
      isGroup: n.type === 'group',
      title: nodeTitle(n),
      color: n.color || null,
      folded: Boolean(n.type === 'group' && n.runeGroupFolded),
      ownHidden: Boolean(n.runeHidden),
      effectiveHidden: false,
      hiddenByAncestor: false,
      descendantCount: 0,
      children: [],
    }
    itemsById.set(n.id, item)
    pushChild(parentMap.get(n.id) || null, item)
  }

  // 聚合自由画笔：同一 groupId 合并为一个条目
  const groupedStrokes = new Map()
  const inkEntries = []
  for (let i = 0; i < strokes.length; i++) {
    const st = strokes[i]
    if (!st?.id) continue
    if (st.groupId) {
      let bucket = groupedStrokes.get(st.groupId)
      if (!bucket) {
        bucket = { id: st.groupId, strokes: [], order: i }
        groupedStrokes.set(st.groupId, bucket)
        inkEntries.push(bucket)
      }
      bucket.strokes.push(st)
      bucket.order = i
    } else {
      inkEntries.push({ id: st.id, strokes: [st], order: i })
    }
  }

  const brushNames = { pen: '钢笔笔迹', pencil: '铅笔笔迹', highlighter: '荧光笔迹' }
  for (const entry of inkEntries) {
    const boxes = getStrokeBounds
      ? entry.strokes.map(st => getStrokeBounds(st)).filter(Boolean)
      : []
    const box = boxes.length ? bounds(boxes) : null
    const pid = box ? parentGroupOf(box, null) : null
    const first = entry.strokes[0]
    const isLogicalGroup = entry.strokes.length > 1 && Boolean(first.groupId)
    const ownHidden = entry.strokes.every(st => Boolean(st.hidden))
    const item = {
      kind: 'ink',
      id: entry.id,
      ids: entry.strokes.map(st => st.id),
      order: nodes.length + entry.order,
      type: 'ink',
      isGroup: false,
      title: isLogicalGroup ? `手绘图形 (${entry.strokes.length} 笔)` : (brushNames[first.brush] || '手绘笔迹'),
      color: first.color || null,
      folded: false,
      ownHidden,
      effectiveHidden: false,
      hiddenByAncestor: false,
      descendantCount: 0,
      children: [],
    }
    pushChild(pid, item)
  }

  let totalCount = 0
  let hiddenCount = 0
  function finalize(list, depth, ancestorHidden) {
    // 自顶向下排序（后绘制的在最上方）
    list.sort((a, b) => b.order - a.order)
    let subtotal = 0
    for (let idx = 0; idx < list.length; idx++) {
      const item = list[idx]
      item.depth = depth
      item.hiddenByAncestor = ancestorHidden
      item.effectiveHidden = item.ownHidden || ancestorHidden
      item.canMoveUp = idx > 0
      item.canMoveDown = idx < list.length - 1
      totalCount++
      if (item.ownHidden) hiddenCount++
      const kids = childrenMap.get(item.id)
      if (kids?.length) {
        item.children = kids
        item.descendantCount = finalize(kids, depth + 1, item.effectiveHidden)
      }
      subtotal += 1 + item.descendantCount
    }
    return subtotal
  }
  finalize(roots, 0, false)

  return { roots, totalCount, hiddenCount }
}

/**
 * 左侧可折叠画布图层与分层面板。
 * 支持树状分层展示、眼睛一键隐藏/显示、群组折叠/展开、关键字过滤、点击选中/双击定位与层级微调。
 */
export function layersPanel(root, {
  onClose,
  onSelect,
  onFocus,
  onToggleHide,
  onToggleFold,
  onShowAll,
  onMoveOrder,
} = {}) {
  const doc = root.ownerDocument
  const element = append(root, 'rc-chrome rc-layers')
  element.hidden = true
  element.dataset.interactive = ''
  element.tabIndex = -1
  element.setAttribute('role', 'region')
  element.setAttribute('aria-label', '画布图层面板')

  const VIRTUAL_THRESHOLD = 100
  const ROW_STRIDE = 32
  const OVERSCAN = 10

  let open = false
  let query = ''
  let filter = 'all' // 'all' | 'groups' | 'hidden'
  let lastState = null
  let cachedTree = null
  let treeDirty = true
  let flatRows = []
  let virtualMode = false
  let renderedStart = -1
  let renderedEnd = -1

  const stopWheel = e => e.stopPropagation()
  element.addEventListener?.('wheel', stopWheel, { passive: true })
  element.addEventListener?.('pointerdown', e => e.stopPropagation())
  element.onkeydown = e => {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault()
      onClose?.()
    }
  }
  element.onkeyup = element.onkeypress = e => e.stopPropagation()

  // 顶栏
  const head = append(element, 'rc-ly-header')
  const headLeft = append(head, 'rc-ly-heading')
  const titleRow = append(headLeft, 'rc-ly-title-row')
  glyph(titleRow, 'layers', 16)
  append(titleRow, 'rc-ly-title', '图层与分层', 'span')
  const stats = append(headLeft, 'rc-ly-stats', '0 项')
  const headActions = append(head, 'rc-ly-head-actions')
  const showAllBtn = append(headActions, 'rc-ly-text-btn', '全部显示', 'button')
  showAllBtn.type = 'button'
  showAllBtn.dataset.action = 'layers-show-all'
  showAllBtn.title = '显示当前画布全部已隐藏对象'
  showAllBtn.hidden = true
  showAllBtn.onclick = () => onShowAll?.()
  const closeBtn = append(headActions, 'rc-ly-icon-btn', null, 'button')
  closeBtn.type = 'button'
  closeBtn.dataset.action = 'layers-close'
  closeBtn.setAttribute('aria-label', '关闭图层面板')
  closeBtn.title = '关闭图层面板 · Alt+L'
  glyph(closeBtn, 'close', 16)
  closeBtn.onclick = () => onClose?.()

  // 搜索与筛选
  const controls = append(element, 'rc-ly-controls')
  const searchBox = append(controls, 'rc-ly-search')
  glyph(searchBox, 'search', 14)
  const searchInput = append(searchBox, 'rc-ly-input', null, 'input')
  searchInput.type = 'text'
  searchInput.placeholder = '筛选卡片、分组或笔迹…'
  searchInput.setAttribute('aria-label', '筛选图层')
  searchInput.oninput = () => {
    query = searchInput.value.trim().toLowerCase()
    if (body.scrollTop) body.scrollTop = 0
    renderList(false)
  }
  const filterRow = append(controls, 'rc-ly-filters')
  const filterBtns = new Map()
  for (const [key, label] of [['all', '全部'], ['groups', '分组'], ['hidden', '已隐藏']]) {
    const btn = append(filterRow, 'rc-ly-chip', label, 'button')
    btn.type = 'button'
    btn.dataset.action = 'layers-filter-' + key
    btn.setAttribute('aria-pressed', String(key === filter))
    btn.onclick = () => {
      filter = key
      for (const [k, b] of filterBtns) b.setAttribute('aria-pressed', String(k === filter))
      if (body.scrollTop) body.scrollTop = 0
      renderList(false)
    }
    filterBtns.set(key, btn)
  }

  // 树列表主体
  const body = append(element, 'rc-ly-body')
  body.setAttribute('role', 'tree')
  body.setAttribute('aria-label', '画布分层列表')
  body.addEventListener?.('scroll', () => {
    if (open && virtualMode) renderWindow(false)
  }, { passive: true })

  function buildFlatRows(tree) {
    const matched = new Set()
    const check = item => {
      let childHit = false
      for (let i = 0; i < item.children.length; i++) {
        if (check(item.children[i])) childHit = true
      }
      const selfHit = (!query || item.title.toLowerCase().includes(query)) &&
        (filter === 'all' ||
          (filter === 'groups' && item.isGroup) ||
          (filter === 'hidden' && (item.ownHidden || item.effectiveHidden)))
      if (selfHit || childHit) {
        matched.add(item)
        return true
      }
      return false
    }
    for (let i = 0; i < tree.roots.length; i++) check(tree.roots[i])

    const out = []
    const expandAll = Boolean(query) || filter === 'hidden'
    const walk = list => {
      for (let i = 0; i < list.length; i++) {
        const item = list[i]
        if (!matched.has(item)) continue
        out.push(item)
        if (item.children.length > 0 && (!item.folded || expandAll)) walk(item.children)
      }
    }
    walk(tree.roots)
    return out
  }

  function createRowEl(frag, item, selected, selectedInk, palette) {
    const isSelected = item.kind === 'node'
      ? selected?.has(item.id)
      : item.ids.every(id => selectedInk?.has(id))
    const row = append(frag, 'rc-ly-row')
    row.setAttribute('role', 'treeitem')
    row.setAttribute('aria-selected', String(Boolean(isSelected)))
    row.dataset.layerKind = item.kind
    row.dataset.layerId = item.id
    if (isSelected) row.classList.add('rc-ly-selected')
    if (item.effectiveHidden) row.classList.add('rc-ly-hidden')
    if (item.folded) row.classList.add('rc-ly-folded')
    if (row.style) row.style.setProperty('--ly-depth', String(item.depth))

    // 左侧折叠开关（仅群组）或占位
    if (item.isGroup) {
      const foldBtn = append(row, 'rc-ly-fold', null, 'button')
      foldBtn.type = 'button'
      foldBtn.dataset.action = 'layer-fold-' + item.id
      foldBtn.setAttribute('aria-label', item.folded ? '展开群组' : '折叠群组')
      foldBtn.setAttribute('aria-expanded', String(!item.folded))
      foldBtn.title = item.folded ? '展开群组并显示内部卡片' : '折叠群组并隐藏内部卡片'
      glyph(foldBtn, item.folded ? 'right' : 'down', 13)
      foldBtn.onclick = e => {
        e.stopPropagation()
        onToggleFold?.(item.id)
      }
    } else {
      append(row, 'rc-ly-spacer', null, 'span')
    }

    // 主体点击区（选中 / 双击定位）
    const main = append(row, 'rc-ly-main', null, 'button')
    main.type = 'button'
    main.dataset.action = 'layer-select-' + item.id
    main.title = item.title + '（点击选中，双击定位）'
    const icoWrap = append(main, 'rc-ly-type-ico', null, 'span')
    glyph(icoWrap, item.type, 14)
    if (item.color) {
      const dot = append(main, 'rc-ly-color-dot', null, 'span')
      const resolved = colorOf(item.color, null, palette)
      if (resolved && dot.style) dot.style.backgroundColor = resolved
    }
    append(main, 'rc-ly-name', item.title, 'span')
    if (item.isGroup && item.descendantCount > 0) {
      append(main, 'rc-ly-badge', String(item.descendantCount), 'span')
    }
    main.onclick = e => {
      e.stopPropagation()
      onSelect?.(item, { additive: Boolean(e?.ctrlKey || e?.metaKey || e?.shiftKey) })
    }
    main.ondblclick = e => {
      e.stopPropagation()
      onFocus?.(item)
    }

    // 右侧快捷操作区（上移 / 下移 / 眼睛隐藏）
    const ops = append(row, 'rc-ly-ops')
    const upBtn = append(ops, 'rc-ly-op rc-ly-order', null, 'button')
    upBtn.type = 'button'
    upBtn.dataset.action = 'layer-up-' + item.id
    upBtn.title = '上移一层'
    upBtn.setAttribute('aria-label', '上移一层')
    upBtn.disabled = !item.canMoveUp
    glyph(upBtn, 'up', 12)
    upBtn.onclick = e => { e.stopPropagation(); onMoveOrder?.(item, 1) }

    const downBtn = append(ops, 'rc-ly-op rc-ly-order', null, 'button')
    downBtn.type = 'button'
    downBtn.dataset.action = 'layer-down-' + item.id
    downBtn.title = '下移一层'
    downBtn.setAttribute('aria-label', '下移一层')
    downBtn.disabled = !item.canMoveDown
    glyph(downBtn, 'down', 12)
    downBtn.onclick = e => { e.stopPropagation(); onMoveOrder?.(item, -1) }

    const hideBtn = append(ops, 'rc-ly-op rc-ly-eye', null, 'button')
    hideBtn.type = 'button'
    hideBtn.dataset.action = 'layer-hide-' + item.id
    hideBtn.setAttribute('aria-pressed', String(item.ownHidden))
    if (item.ownHidden) hideBtn.classList.add('rc-ly-eye-off')
    else if (item.hiddenByAncestor) hideBtn.classList.add('rc-ly-eye-inherited')
    hideBtn.title = item.ownHidden
      ? '显示该图层'
      : item.hiddenByAncestor
        ? '因上级群组隐藏而不可见（点击切换自身隐藏属性）'
        : (item.isGroup ? '隐藏该群组及内部卡片' : '隐藏该卡片')
    hideBtn.setAttribute('aria-label', hideBtn.title)
    glyph(hideBtn, item.effectiveHidden ? 'eyeOff' : 'eye', 14)
    hideBtn.onclick = e => {
      e.stopPropagation()
      onToggleHide?.(item)
    }
  }

  function renderWindow(force = false) {
    if (!open || !lastState || !cachedTree) return
    const { selected, selectedInk, palette } = lastState
    const total = flatRows.length
    if (total === 0) {
      virtualMode = false
      renderedStart = -1
      renderedEnd = -1
      body.classList?.remove?.('rc-ly-virtual')
      const emptyMsg = cachedTree.totalCount === 0
        ? '当前画布暂无图层，双击画布或拖入卡片开始创作'
        : filter === 'hidden'
          ? '当前没有已隐藏的图层'
          : '未找到匹配的图层'
      const frag = doc.createDocumentFragment()
      append(frag, 'rc-ly-empty', emptyMsg)
      body.replaceChildren(frag)
      return
    }

    if (total <= VIRTUAL_THRESHOLD) {
      virtualMode = false
      renderedStart = 0
      renderedEnd = total
      body.classList?.remove?.('rc-ly-virtual')
      const frag = doc.createDocumentFragment()
      for (let i = 0; i < total; i++) {
        createRowEl(frag, flatRows[i], selected, selectedInk, palette)
      }
      body.replaceChildren(frag)
      return
    }

    virtualMode = true
    body.classList?.add?.('rc-ly-virtual')
    const scrollTop = Math.max(0, Number(body.scrollTop) || 0)
    const viewportH = Number(body.clientHeight) > 0 ? Number(body.clientHeight) : 520
    const visStart = Math.floor(scrollTop / ROW_STRIDE)
    const visCount = Math.max(1, Math.ceil(viewportH / ROW_STRIDE))
    const visEnd = Math.min(total, visStart + visCount)
    if (!force && renderedStart >= 0 && visStart >= renderedStart + 3 && visEnd <= renderedEnd - 3) {
      return
    }
    const start = Math.max(0, visStart - OVERSCAN)
    const end = Math.min(total, visEnd + OVERSCAN)
    renderedStart = start
    renderedEnd = end

    const frag = doc.createDocumentFragment()
    if (start > 0) {
      const topPad = append(frag, 'rc-ly-pad')
      if (topPad.style) topPad.style.height = (start * ROW_STRIDE) + 'px'
    }
    for (let i = start; i < end; i++) {
      createRowEl(frag, flatRows[i], selected, selectedInk, palette)
    }
    if (end < total) {
      const bottomPad = append(frag, 'rc-ly-pad')
      if (bottomPad.style) bottomPad.style.height = Math.max(0, (total - end) * ROW_STRIDE - 2) + 'px'
    }
    body.replaceChildren(frag)
  }

  function renderList(rebuildTree = false) {
    if (!open || !lastState) return
    if (rebuildTree || treeDirty || !cachedTree) {
      const { nodes, strokes, getStrokeBounds } = lastState
      cachedTree = buildLayerTree(nodes, strokes, getStrokeBounds)
      treeDirty = false
    }
    stats.textContent = cachedTree.hiddenCount > 0
      ? `${cachedTree.totalCount} 项 · ${cachedTree.hiddenCount} 已隐藏`
      : `${cachedTree.totalCount} 项`
    showAllBtn.hidden = cachedTree.hiddenCount === 0
    flatRows = buildFlatRows(cachedTree)
    renderWindow(true)
  }

  return {
    element,
    isOpen: () => open,
    setOpen(next) {
      open = Boolean(next)
      element.hidden = !open
      if (open) renderList(false)
    },
    update(state) {
      lastState = state
      treeDirty = true
      if (open) renderList(true)
    },
    destroy() {
      element.remove()
    },
  }
}
