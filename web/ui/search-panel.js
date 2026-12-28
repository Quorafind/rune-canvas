import { delayCall, stopDelay } from '../timers.js'

function append(parent, cls, text, tag = 'div') {
  const el = parent.ownerDocument.createElement(tag)
  el.className = cls
  if (text != null) el.textContent = text
  parent.append(el)
  return el
}

/**
 * 画布内全文模糊搜索浮条（Search-In-Canvas），搜索评分引擎运行于 Rust/WASM `canvas-kit`。
 */
export function createSearchPanel(root, { icon, onQuery, onJump, onEdit, onClose }) {
  const doc = root.ownerDocument
  const panel = append(root, 'rc-chrome rc-search-panel rc-glass')
  panel.hidden = true
  panel.dataset.interactive = ''
  panel.setAttribute('role', 'search')
  panel.setAttribute('aria-label', '画布内搜索')

  const topRow = append(panel, 'rc-search-row')
  const iconWrap = append(topRow, 'rc-search-ico')
  iconWrap.append(icon(doc, 'search', 16))
  const input = append(topRow, 'rc-search-input', null, 'input')
  input.type = 'search'
  input.placeholder = '搜索卡片、笔记、分组或连线…'
  input.setAttribute('aria-label', '搜索画布内容')
  const counter = append(topRow, 'rc-search-count', '', 'span')
  counter.hidden = true

  const btn = (parent, name, glyphName, title, cls = '') => {
    const el = append(parent, 'rc-btn rc-search-btn ' + cls, null, 'button')
    el.type = 'button'
    el.dataset.action = 'search-' + name
    el.title = title
    el.setAttribute('aria-label', title)
    if (glyphName) el.append(icon(doc, glyphName, 15))
    return el
  }

  const prevBtn = btn(topRow, 'prev', 'left', '上一个匹配 · Shift+Enter')
  const nextBtn = btn(topRow, 'next', 'right', '下一个匹配 · Enter')
  const closeBtn = btn(topRow, 'close', 'close', '关闭搜索 · Esc')

  const filterRow = append(panel, 'rc-search-filters')
  const groupChip = append(filterRow, 'rc-btn rc-search-chip', '分组', 'button')
  groupChip.type = 'button'
  groupChip.dataset.action = 'search-filter-group'
  const edgeChip = append(filterRow, 'rc-btn rc-search-chip', '连线', 'button')
  edgeChip.type = 'button'
  edgeChip.dataset.action = 'search-filter-edge'
  const hint = append(filterRow, 'rc-search-hint', 'Enter 跳转 · Ctrl+Enter 编辑', 'span')

  let includeGroups = true
  let includeEdges = true
  let hits = []
  let index = -1
  let timer = null
  let open = false

  function syncChips() {
    groupChip.setAttribute('aria-pressed', String(includeGroups))
    edgeChip.setAttribute('aria-pressed', String(includeEdges))
  }
  syncChips()

  function syncCounter() {
    const hasQuery = Boolean(String(input.value || '').trim())
    counter.hidden = !hasQuery
    if (!hasQuery) {
      counter.textContent = ''
      prevBtn.disabled = nextBtn.disabled = true
      return
    }
    if (!hits.length) {
      counter.textContent = '0 匹配'
      prevBtn.disabled = nextBtn.disabled = true
    } else {
      counter.textContent = `${index + 1} / ${hits.length}`
      prevBtn.disabled = nextBtn.disabled = false
    }
  }

  async function runSearch(jumpFirst = true) {
    const q = String(input.value || '').trim()
    if (!q) {
      hits = []
      index = -1
      syncCounter()
      onJump?.([], -1)
      return
    }
    hits = (await onQuery?.(q, { includeGroups, includeEdges })) || []
    index = hits.length ? 0 : -1
    syncCounter()
    onJump?.(hits, jumpFirst ? index : -1)
  }

  function step(delta) {
    if (!hits.length) {
      void runSearch(true)
      return
    }
    index = (index + delta + hits.length) % hits.length
    syncCounter()
    onJump?.(hits, index)
  }

  function schedule() {
    stopDelay(doc, timer)
    timer = delayCall(doc, () => void runSearch(true), 140)
  }

  input.oninput = schedule
  input.onkeydown = event => {
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if ((event.ctrlKey || event.metaKey) && index >= 0 && hits[index]) {
        const hit = hits[index]
        close()
        onEdit?.(hit)
      } else {
        step(event.shiftKey ? -1 : 1)
      }
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      input.focus?.({ preventScroll: true })
      input.select?.()
    } else if (event.key === 'F3' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'g')) {
      event.preventDefault()
      step(event.shiftKey ? -1 : 1)
    }
  }
  panel.onkeydown = event => {
    event.stopPropagation()
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault()
      close()
    }
  }
  panel.onkeyup = panel.onpointerdown = panel.onwheel = event => event.stopPropagation()

  prevBtn.onclick = () => step(-1)
  nextBtn.onclick = () => step(1)
  closeBtn.onclick = () => close()
  groupChip.onclick = () => {
    includeGroups = !includeGroups
    syncChips()
    void runSearch(true)
  }
  edgeChip.onclick = () => {
    includeEdges = !includeEdges
    syncChips()
    void runSearch(true)
  }

  function show() {
    open = true
    panel.hidden = false
    syncCounter()
    input.focus?.({ preventScroll: true })
    input.select?.()
    if (String(input.value || '').trim()) void runSearch(true)
  }

  function close() {
    if (!open && panel.hidden) return
    stopDelay(doc, timer)
    open = false
    panel.hidden = true
    hits = []
    index = -1
    syncCounter()
    onJump?.([], -1)
    onClose?.()
  }

  return {
    element: panel,
    get isOpen() { return open },
    show,
    close,
    step,
    refresh() {
      if (open && input.value.trim()) void runSearch(false)
    },
    destroy() {
      stopDelay(doc, timer)
      panel.remove()
      void hint
    },
  }
}

/**
 * 快速选节点建连线浮层（Link-Nodes-In-Canvas），输入关键词筛选当前画布内目标节点，回车即按 8 方位自动连线。
 */
export function openQuickLinkPicker(root, { icon, sourceId, candidates, onFilter, onPick }) {
  const doc = root.ownerDocument
  const cover = append(root, 'rc-dialog-cover')
  cover.dataset.interactive = ''
  const box = append(cover, 'rc-popup rc-glass rc-quick-link', null, 'div')
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-label', '快速连接到画布节点')

  const head = append(box, 'rc-panel-title', '连接到画布节点')
  const dismiss = append(head, 'rc-btn', null, 'button')
  dismiss.type = 'button'
  dismiss.setAttribute('aria-label', '关闭')
  dismiss.append(icon(doc, 'close', 16))

  const input = append(box, 'rc-prompt-input', null, 'input')
  input.type = 'search'
  input.placeholder = '输入关键词筛选目标卡片…'
  input.setAttribute('aria-label', '筛选目标卡片')

  const listEl = append(box, 'rc-ql-list')
  listEl.setAttribute('role', 'listbox')

  let filtered = candidates.filter(item => item.id !== sourceId)
  let active = 0
  let closed = false

  function finish(targetId = null) {
    if (closed) return
    closed = true
    cover.remove()
    if (targetId) onPick?.(targetId)
  }

  function render() {
    listEl.replaceChildren()
    if (!filtered.length) {
      append(listEl, 'rc-ql-empty', '没有可连接的目标节点')
      return
    }
    if (active >= filtered.length) active = 0
    for (let i = 0; i < Math.min(filtered.length, 30); i++) {
      const item = filtered[i]
      const row = append(listEl, 'rc-btn rc-ql-item' + (i === active ? ' rc-ql-active' : ''), null, 'button')
      row.type = 'button'
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(i === active))
      row.append(icon(doc, item.icon || 'file', 15))
      append(row, 'rc-ql-label', item.label, 'span')
      row.onclick = () => finish(item.id)
    }
  }

  input.oninput = async () => {
    const q = input.value.trim()
    if (!q) {
      filtered = candidates.filter(item => item.id !== sourceId)
    } else if (typeof onFilter === 'function') {
      const ids = await onFilter(q)
      const byId = new Map(candidates.map(c => [c.id, c]))
      filtered = ids.filter(id => id !== sourceId && byId.has(id)).map(id => byId.get(id))
    } else {
      const low = q.toLowerCase()
      filtered = candidates.filter(c => c.id !== sourceId && c.label.toLowerCase().includes(low))
    }
    active = 0
    render()
  }

  box.onkeydown = event => {
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      finish(null)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.length) { active = (active + 1) % filtered.length; render() }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length) { active = (active - 1 + filtered.length) % filtered.length; render() }
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (filtered[active]) finish(filtered[active].id)
    }
  }
  cover.onpointerdown = event => {
    if (event.target === cover) finish(null)
  }
  dismiss.onclick = () => finish(null)

  render()
  input.focus?.({ preventScroll: true })
  return () => finish(null)
}
