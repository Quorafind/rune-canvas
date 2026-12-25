import { detectMac, formatShortcut } from '../input/modifiers.js'

const controls = 'button,[role="button"],[role="switch"],[data-action],input[aria-label],input[title],[data-fold],[data-mm-collapse],.rc-knob,.rc-resize'
const shortcut = /^(?:(?:Ctrl|Control|Shift|Alt|Meta|Cmd|⌘|⌥|⇧)\+)*(?:[A-Z0-9?+/←↑→↓-]|F\d{1,2}|Enter|Escape|Esc|Space|Delete|Backspace|Tab)(?:\/[A-Z0-9?+-]+)*$/i
const clamp = (n, min, max) => Math.min(Math.max(n, min), Math.max(min, max))
let serial = 0

function readTitle(el) {
  return el.getAttribute?.('title') || (typeof el.title === 'string' ? el.title : '')
}

function description(el, saved, isMac = false) {
  const label = el.getAttribute('aria-label') || saved?.label
  let name = readTitle(el) || saved?.title || label || ''
  if (el.matches?.('[data-fold]')) name = '折叠或展开分组'
  if (el.matches?.('.rc-knob')) name = el.dataset.rewire == null ? '拖动创建连线' : '拖动重新连接'
  if (el.matches?.('.rc-resize')) name = '拖动调整大小'
  if (el.matches?.('.rc-md-box')) {
    name = el.getAttribute('aria-checked') === 'true' ? '标记为未完成' : '标记为已完成'
  }
  if (!name) name = el.textContent || ''
  name = name.trim()
  const split = name.match(/^(.+?)\s*·\s*(\S+)$/)
  let key = el.getAttribute('aria-keyshortcuts')?.split(/\s+/)[0] || el.querySelector?.('kbd')?.textContent?.trim()
  if (split && shortcut.test(split[2])) {
    name = split[1]
    key = split[2]
  }
  key = key && shortcut.test(key) ? formatShortcut(key, isMac) : ''
  return {name, key, extra:label && !label.includes(name)}
}

// 浏览器会沿祖先链查找 title。Obsidian 还会读取 aria-label，悬停时用同名
// aria-labelledby 暂代，朗读名称保持不变。离开时只恢复未被业务代码改写的属性。
function guardLabels(root, obsidian, isMac = false) {
  const saved = new Map()
  function mask(node) {
    const title = readTitle(node)
    const label = obsidian && node.getAttribute?.('aria-label')
    if (!title && !label) return
    const record = saved.get(node) || {}
    saved.set(node, record)
    if (title) {
      record.title = title
      node.removeAttribute('title')
      if (typeof node.title === 'string' && node.title) node.title = ''
    }
    if (label) {
      record.label = label
      if (!node.getAttribute('aria-labelledby')) {
        const alias = root.ownerDocument.createElement('span')
        alias.id = 'rc-tip-name-' + ++serial
        alias.hidden = true
        root.append(alias)
        record.alias = alias
        node.setAttribute('aria-labelledby', alias.id)
      }
      if (record.alias) record.alias.textContent = label
      node.removeAttribute('aria-label')
    }
  }
  return {
    read: el => description(el, saved.get(el), isMac),
    cover(target) {
      for (let el = target; el && el !== root; el = el.parentElement) mask(el)
    },
    restore() {
      for (const [el, record] of saved) {
        if (record.title && !readTitle(el)) {
          if (typeof el.title === 'string') el.title = record.title
          else el.setAttribute('title', record.title)
        }
        if (record.label && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', record.label)
        if (record.alias) {
          if (el.getAttribute('aria-labelledby') === record.alias.id) el.removeAttribute('aria-labelledby')
          record.alias.remove()
        }
      }
      saved.clear()
    },
  }
}

// 浮层直接挂在画布上，不受工具栏、色盘和对话框各自的 overflow 限制。
// 使用画布与可视窗口的交集，并从客户区坐标还原为局部 CSS 坐标。
function position(root, el, tip) {
  const win = root.ownerDocument.defaultView
  const host = root.getBoundingClientRect()
  const anchor = el.getBoundingClientRect()
  if (!host.width || !host.height || !anchor.width || !anchor.height) return false
  const sx = host.width / (root.offsetWidth || root.clientWidth || host.width)
  const sy = host.height / (root.offsetHeight || root.clientHeight || host.height)
  const view = win.visualViewport
  const vx = view?.offsetLeft || 0, vy = view?.offsetTop || 0
  const left = Math.max(0, (vx - host.left) / sx) + 7
  const top = Math.max(0, (vy - host.top) / sy) + 7
  const right = Math.min(host.width, vx + (view?.width || win.innerWidth || Infinity) - host.left) / sx - 7
  const bottom = Math.min(host.height, vy + (view?.height || win.innerHeight || Infinity) - host.top) / sy - 7
  const ax = (anchor.left - host.left) / sx
  const ay = (anchor.top - host.top) / sy
  const aw = anchor.width / sx, ah = anchor.height / sy
  if (ax >= right || ay >= bottom || ax + aw <= left || ay + ah <= top || right <= left || bottom <= top) return false

  tip.style.maxWidth = Math.min(300, right - left) + 'px'
  tip.hidden = false
  const size = tip.getBoundingClientRect()
  const width = size.width / sx, height = size.height / sy
  const above = ay - top, below = bottom - (ay + ah)
  const side = above > below ? 'top' : 'bottom'
  const center = ax + aw / 2
  const x = clamp(center - width / 2, left, right - width)
  const y = clamp(side === 'top' ? ay - height - 9 : ay + ah + 9, top, bottom - height)
  tip.style.left = Math.round(x) + 'px'
  tip.style.top = Math.round(y) + 'px'
  tip.style.setProperty('--rc-tip-arrow', clamp(center - x, 12, width - 12) + 'px')
  tip.dataset.side = side
  return true
}

/** 全画布共享一个提示层。只有停留满 300 ms 的控件触发布局读取。 */
export function installTooltips(root, signal) {
  if (signal?.aborted) return () => {}
  const doc = root.ownerDocument, win = doc.defaultView
  const schedule = win.setTimeout?.bind(win) ?? setTimeout
  const cancel = win.clearTimeout?.bind(win) ?? clearTimeout
  const obsidian = typeof root.setCssStyles === 'function' || !!root.closest?.('.workspace-leaf')
  const isMac = detectMac(win)
  const labels = guardLabels(root, obsidian, isMac)
  const tip = doc.createElement('div')
  tip.className = 'rc-tooltip'
  tip.id = 'rc-tooltip-' + ++serial
  tip.hidden = true
  tip.setAttribute('role', 'tooltip')
  const title = doc.createElement('span'), key = doc.createElement('kbd')
  title.className = 'rc-tooltip-label'
  tip.append(title, key)
  root.append(tip)
  let hover = null, timer = null, disposed = false
  const cleanups = []
  const observe = win.MutationObserver && new win.MutationObserver(changes => {
    if (!hover) return
    const el = hover.el
    if (!root.contains(el) || el.closest('[hidden],[inert]')) return leave()
    for (const change of changes) {
      if ((change.attributeName === 'title' || change.attributeName === 'aria-label') && root.contains(change.target)) {
        labels.cover(change.target)
      }
    }
    if (!tip.hidden) show()
  })

  function hide() {
    if (!hover) return
    if (timer !== null) cancel(timer)
    timer = null
    tip.hidden = true
    if (hover.el.getAttribute('aria-describedby') === tip.id) hover.el.removeAttribute('aria-describedby')
  }
  function leave() {
    if (hover) {
      hide()
      hover = null
      observe?.disconnect()
    }
    labels.restore()
  }
  function show() {
    timer = null
    if (!hover || disposed) return
    const {el, x, y} = hover
    if (doc.hidden || root.isConnected === false || !root.contains(el) || el.closest('[hidden],[inert]')) return leave()
    if (doc.elementFromPoint && Number.isFinite(x) && Number.isFinite(y) &&
        !el.contains(doc.elementFromPoint(x, y))) return leave()
    const text = labels.read(el)
    if (!text.name) return leave()
    title.textContent = text.name
    key.hidden = !text.key
    key.textContent = text.key
    if (!position(root, el, tip)) return leave()
    // 大多数按钮的名称已经含快捷键，只把额外说明关联给读屏器。
    if (text.extra && !el.hasAttribute('aria-describedby')) el.setAttribute('aria-describedby', tip.id)
  }
  function enter(event) {
    if (disposed) return
    if (event.pointerType === 'touch' || event.buttons) return leave()
    const el = event.target?.closest?.(controls)
    if (!el || !root.contains(el)) {
      leave()
      if (obsidian && event.target && root.contains(event.target)) labels.cover(event.target)
      return
    }
    if (hover?.el === el) {
      labels.cover(event.target)
      return
    }
    leave()
    hover = {el, x:event.clientX, y:event.clientY}
    labels.cover(event.target)
    // 只观察当前控件与直系祖先，避开视频帧和整幅画布的高频 DOM 变更。
    for (let node = el; observe && node; node = node.parentElement) {
      observe.observe(node, {
        childList:true, attributes:true, subtree:node === el,
        attributeFilter:['title','aria-label','hidden','inert','aria-checked'],
      })
      if (node === root) break
    }
    timer = schedule(show, 300)
  }
  function move(event) {
    if (event.buttons || event.pointerType === 'touch') return
    // 部分宿主不向禁用的按钮派发完整鼠标序列，仍可从捕获阶段的指针移动识别。
    if (!hover) {
      if (event.target?.disabled) enter(event)
      return
    }
    if (!hover.el.contains(event.target)) return leave()
    hover.x = event.clientX
    hover.y = event.clientY
    if (tip.hidden && timer === null) timer = schedule(show, 300)
  }
  function out(event) {
    if (hover && (!event.relatedTarget || !hover.el.contains(event.relatedTarget))) leave()
  }
  function on(target, type, handler, capture = true) {
    if (!target?.addEventListener) return
    target.addEventListener(type, handler, {capture, passive:true})
    cleanups.push(() => target.removeEventListener?.(type, handler, capture))
  }
  // 使用捕获阶段的 PointerEvent，原生 disabled 按钮也能触发，不接管任何点击。
  on(root, 'pointerover', enter)
  on(root, 'pointermove', move)
  on(root, 'pointerout', out)
  on(root, 'pointerleave', leave, false)
  if (!win.PointerEvent) {
    on(root, 'mouseover', enter)
    on(root, 'mouseout', out)
    on(root, 'mouseleave', leave, false)
  }
  // 点击后鼠标可能仍在原按钮上。继续屏蔽其原生 title，直到真正移出。
  for (const type of ['pointerdown','wheel','keydown','scroll','dragstart']) on(root, type, hide)
  on(root, 'pointercancel', leave)
  on(root, 'focusout', event => {
    if (!event.relatedTarget || !root.contains(event.relatedTarget)) leave()
  })
  for (const type of ['blur','pagehide','resize']) on(win, type, leave, false)
  on(doc, 'visibilitychange', leave)
  on(doc, 'keydown', hide)
  on(doc, 'scroll', hide)
  const size = win.ResizeObserver && new win.ResizeObserver(() => {
    if (hover && (!tip.hidden || !root.clientWidth || !root.clientHeight)) leave()
  })
  size?.observe(root)

  function dispose() {
    if (disposed) return
    disposed = true
    signal?.removeEventListener('abort', dispose)
    for (const off of cleanups) off()
    leave()
    size?.disconnect()
    tip.remove()
  }
  signal?.addEventListener('abort', dispose, {once:true})
  return dispose
}
