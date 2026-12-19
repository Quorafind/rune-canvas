import { formatHistoryTime, formatSummary, sourceLabel } from '../history.js'

const glyphs = {
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8 M3 3v5h5 M12 7v5l3.2 2',
  checkpoint: 'M12 5V19 M5 12H19',
  restore: 'M4 4V10H10 M4 10A8 8 0 1 1 5.5 17',
  trash: 'M3 6H21 M9 6V3H15V6 M5 6L6 21H18L19 6',
  close: 'M6 6L18 18 M18 6L6 18',
}

function append(parent, cls, text, tag = 'div') {
  const el = parent.ownerDocument.createElement(tag)
  el.className = cls
  if (text != null) el.textContent = text
  parent.append(el)
  return el
}

function glyph(parent, name, size = 15) {
  const doc = parent.ownerDocument
  const ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns, 'svg')
  for (const [key, value] of Object.entries({
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(key, String(value))
  const path = doc.createElementNS(ns, 'path')
  path.setAttribute('d', glyphs[name])
  svg.append(path)
  parent.append(svg)
}

/** 画布历史版本浮层：支持手动快照、版本回档、单条删除与清空。 */
export function historyPanel(root, { checkpoint, restore, remove, clear, close } = {}) {
  const element = append(root, 'rc-chrome rc-history')
  element.hidden = true
  element.dataset.interactive = ''
  element.tabIndex = -1
  element.setAttribute('role', 'dialog')
  element.setAttribute('aria-label', '画布历史记录')

  let entries = []
  let loading = false
  let busy = false
  let destroyed = false

  function button(parent, key, label, cls, action) {
    const el = append(parent, 'rc-hs-button ' + cls, null, 'button')
    el.type = 'button'
    el.dataset.action = 'history-' + key
    el.setAttribute('aria-label', label)
    el.onclick = () => { if (!destroyed && !element.hidden && !el.disabled && !busy) action() }
    return el
  }

  const head = append(element, 'rc-hs-header')
  const heading = append(head, 'rc-hs-heading')
  append(heading, 'rc-hs-title', '历史记录')
  const subtitle = append(heading, 'rc-hs-subtitle', '最多保留最近 30 个版本，回档前自动备份')
  const headActions = append(head, 'rc-hs-head-actions')
  const saveBtn = button(headActions, 'checkpoint', '保存当前快照', 'rc-hs-checkpoint', () => checkpoint?.())
  glyph(saveBtn, 'checkpoint', 14)
  append(saveBtn, '', '快照', 'span')
  const closeBtn = button(headActions, 'close', '关闭历史记录', 'rc-hs-close', () => close?.())
  glyph(closeBtn, 'close', 17)

  const body = append(element, 'rc-hs-body')
  const footer = append(element, 'rc-hs-footer')
  const countEl = append(footer, 'rc-hs-count', '0 个版本', 'span')
  const clearBtn = button(footer, 'clear', '清空历史记录', 'rc-hs-clear', () => clear?.())
  glyph(clearBtn, 'trash', 14)
  append(clearBtn, '', '清空历史', 'span')

  function render() {
    if (destroyed) return
    if (typeof body.replaceChildren === 'function') body.replaceChildren()
    else body.children.length = 0
    saveBtn.disabled = busy || loading
    clearBtn.disabled = busy || loading || entries.length === 0
    countEl.textContent = entries.length ? `共 ${entries.length} 个版本` : '暂无版本'

    if (loading) {
      append(body, 'rc-hs-empty', '正在读取历史记录…')
      return
    }
    if (!entries.length) {
      append(body, 'rc-hs-empty', '暂无历史记录。保存画布、自动保存或点击右上角“快照”都会记录版本。')
      return
    }
    const now = Date.now()
    for (const item of entries) {
      const card = append(body, 'rc-hs-item')
      card.dataset.historyId = item.id
      const meta = append(card, 'rc-hs-meta')
      const top = append(meta, 'rc-hs-top')
      const badge = append(top, 'rc-hs-badge rc-hs-badge-' + item.source, sourceLabel(item.source), 'span')
      badge.dataset.source = item.source
      append(top, 'rc-hs-time', formatHistoryTime(item.savedAt, now), 'span')
      append(meta, 'rc-hs-summary', formatSummary(item.summary))

      const actions = append(card, 'rc-hs-actions')
      const restoreBtn = button(actions, 'restore-' + item.id, '回档到此版本', 'rc-hs-restore', () => restore?.(item))
      restoreBtn.dataset.restoreId = item.id
      restoreBtn.disabled = busy
      glyph(restoreBtn, 'restore', 14)
      append(restoreBtn, '', '回档', 'span')

      const delBtn = button(actions, 'delete-' + item.id, '删除此历史版本', 'rc-hs-delete', () => remove?.(item.id))
      delBtn.dataset.deleteId = item.id
      delBtn.disabled = busy
      glyph(delBtn, 'trash', 14)
    }
  }

  element.onkeydown = event => {
    event.stopPropagation()
    if (event.key === 'Escape' && !event.isComposing && !destroyed) {
      event.preventDefault()
      close?.()
    }
  }
  element.onkeyup = element.onkeypress = event => event.stopPropagation()

  render()

  return {
    element,
    subtitle,
    setEntries(next = []) {
      entries = Array.isArray(next) ? next : []
      loading = false
      render()
    },
    setLoading(next) {
      loading = Boolean(next)
      render()
    },
    setBusy(next) {
      busy = Boolean(next)
      render()
    },
    setOpen(open) {
      if (destroyed || element.hidden === !open) return
      element.hidden = !open
      if (open) {
        body.scrollTop = 0
        render()
        element.focus?.({ preventScroll: true })
      }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      entries = []
      element.remove()
    },
  }
}
