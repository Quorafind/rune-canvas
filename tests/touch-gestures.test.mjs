// node --test tests/touch-gestures.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { mount } from '../web/studio.js'
import { createCore } from '../web/core.js'

const core = await createCore()

function createTouchHarness(hostExtra = {}) {
  class Element {
    childNodes = []
    style = { setProperty(k, v) { this[k] = v }, removeProperty(k) { delete this[k] } }
    dataset = {}
    attrs = {}
    value = ''
    classList = (() => {
      const set = new Set()
      return {
        add(...xs) { for (const x of xs) set.add(x) },
        remove(...xs) { for (const x of xs) set.delete(x) },
        toggle(x, on) {
          if (on === undefined) set.has(x) ? set.delete(x) : set.add(x)
          else if (on) set.add(x)
          else set.delete(x)
        },
        contains(x) { return set.has(x) },
      }
    })()
    listeners = {}
    constructor(doc, nodeName) { Object.assign(this, { ownerDocument: doc, nodeName }) }
    get firstElementChild() { return this.childNodes[0] || null }
    get nextElementSibling() { const list = this.parentNode?.childNodes; return list?.[list.indexOf(this) + 1] || null }
    get lastChild() { return this.childNodes.at(-1) }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    getAttribute(k) { return this.attrs[k] }
    removeAttribute(k) { delete this.attrs[k] }
    hasAttribute(k) { return k in this.attrs }
    append(...nodes) { for (const n of nodes) this.appendChild(n) }
    remove() {
      if (!this.parentNode) return
      const l = this.parentNode.childNodes
      l.splice(l.indexOf(this), 1)
      this.parentNode = null
    }
    appendChild(n) { return this.insertBefore(n, null) }
    insertBefore(n, ref) {
      if (typeof n === 'string') n = this.ownerDocument.createTextNode(n)
      if (n === ref) return n
      n.remove(); n.parentNode = this
      if (ref === null) this.childNodes.push(n)
      else this.childNodes.splice(this.childNodes.indexOf(ref), 0, n)
      return n
    }
    replaceChildren(...nodes) { while (this.lastChild) this.lastChild.remove(); this.append(...nodes) }
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn) }
    dispatch(k, ev = {}) {
      for (const fn of this.listeners[k] || []) {
        fn({ type: k, target: this, preventDefault() {}, stopPropagation() {}, ...ev })
      }
    }
    contains(node) { return this === node || this.childNodes.some(c => c.contains?.(node)) }
    focus() { this.ownerDocument.activeElement = this }
    select() {}
    blur() { this.ownerDocument.activeElement = null }
    setPointerCapture() {}
    closest(sel) {
      let cur = this
      while (cur) {
        for (const part of String(sel || '').split(',')) {
          const s = part.trim()
          if (s === '[data-interactive]' && cur.dataset && 'interactive' in cur.dataset) return cur
          if (s === '[data-edge]' && cur.dataset?.edge) return cur
          if (s.startsWith('.') && String(cur.className || '').split(/\s+/).includes(s.slice(1))) return cur
          if (s === '[hidden]' && cur.hidden) return cur
        }
        cur = cur.parentNode
      }
      return null
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700 } }
  }

  const frames = new Map()
  const timers = new Map()
  const resizeCallbacks = []
  let nextId = 0, nextTimer = 0, now = 1000
  const notices = []
  const menus = []
  const vibrated = []

  const win = {
    performance: { now: () => now },
    navigator: { vibrate: ms => { vibrated.push(ms); return true } },
    ResizeObserver: class {
      constructor(cb) { resizeCallbacks.push(cb) }
      observe() {}
      disconnect() {}
    },
    AbortController,
    setTimeout(fn, delay) {
      const id = ++nextTimer
      timers.set(id, { fn, at: now + (delay || 0) })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    requestAnimationFrame(fn) { frames.set(++nextId, fn); return nextId },
    cancelAnimationFrame(i) { frames.delete(i) },
    addEventListener() {}, removeEventListener() {},
    getSelection() { return { rangeCount: 0, setBaseAndExtent() {} } },
  }
  const doc = {
    addEventListener() {}, removeEventListener() {}, defaultView: win,
    createElement: n => new Element(doc, n), createElementNS: (_, n) => new Element(doc, n),
    createDocumentFragment: () => new Element(doc, 'fragment'), createTextNode: () => new Element(doc, 'text'),
    createTreeWalker: () => ({ nextNode: () => null }),
  }
  const root = Object.assign(new Element(doc, 'root'), { clientWidth: 1000, clientHeight: 700 })
  const ui = mount(root, {
    notice: msg => notices.push(msg),
    contextMenu: (ev, items) => { menus.push({ ev, items }); return { hide() {} } },
    ...hostExtra,
  }, core)

  const walk = (node, fn) => {
    fn(node)
    for (const c of node.childNodes || []) walk(c, fn)
  }
  const findAll = pred => {
    const out = []
    walk(root, n => { if (pred(n)) out.push(n) })
    return out
  }
  const find = pred => findAll(pred)[0] || null
  const byClass = cls => find(n => String(n.className || n.attrs?.class || '').split(/\s+/).includes(cls))
  const flush = () => {
    for (let i = 0; frames.size && i < 64; i++) {
      const list = [...frames.values()]
      frames.clear()
      for (const fn of list) fn(now + i * 16)
    }
  }
  const advance = ms => {
    const target = now + ms
    while (true) {
      let earliest = null
      for (const [id, entry] of timers.entries()) {
        if (entry.at <= target && (!earliest || entry.at < earliest.entry.at)) {
          earliest = { id, entry }
        }
      }
      if (!earliest) break
      now = earliest.entry.at
      timers.delete(earliest.id)
      earliest.entry.fn()
    }
    now = target
    flush()
  }
  const triggerResize = () => { for (const cb of resizeCallbacks) cb() }
  return { root, ui, notices, menus, vibrated, find, findAll, byClass, flush, advance, triggerResize, getNow: () => now }
}

test('移动端防误拖：单指划空白/未选中卡片平移画布，短按选中，长按武装后可拖动或弹出菜单', t => {
  const { ui, menus, vibrated, byClass, flush, advance, getNow } = createTouchHarness()
  t.after(() => ui.destroy())

  ui.load({
    nodes: [
      { id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 120, text: '卡片 A' },
      { id: 'b', type: 'text', x: 300, y: 0, width: 200, height: 120, text: '卡片 B' },
    ],
    edges: [],
  })
  flush()

  const stage = byClass('rc-stage')
  const world = byClass('rc-world')
  const beforeTransform = world.style.transform

  // 1) 单指在空白处快速滑动 -> 平移画布（不拉框选）
  stage.dispatch('pointerdown', { pointerId: 1, timeStamp: getNow(), clientX: 80, clientY: 80, pointerType: 'touch', button: 0 })
  stage.dispatch('pointermove', { pointerId: 1, timeStamp: getNow() + 20, clientX: 160, clientY: 130, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 1, timeStamp: getNow() + 40, clientX: 160, clientY: 130, pointerType: 'touch', button: 0 })
  flush()
  assert.notEqual(world.style.transform, beforeTransform, '单指划空白应平移画布')

  // 复位视图使卡片居中在屏幕中心附近（500, 350）
  ui.fit(); flush()
  const aX0 = ui.serialize().nodes[0].x
  const cardScreenX = 350, cardScreenY = 350

  // 2) 未选中卡片快速划过（未等待长按）-> 防误拖转为平移画布，卡片位置不动
  stage.dispatch('pointerdown', { pointerId: 2, timeStamp: getNow(), clientX: cardScreenX, clientY: cardScreenY, pointerType: 'touch', button: 0 })
  stage.dispatch('pointermove', { pointerId: 2, timeStamp: getNow() + 25, clientX: cardScreenX + 80, clientY: cardScreenY + 40, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 2, timeStamp: getNow() + 50, clientX: cardScreenX + 80, clientY: cardScreenY + 40, pointerType: 'touch', button: 0 })
  flush()
  assert.equal(ui.serialize().nodes[0].x, aX0, '未选中卡片快速划过不应误拖卡片')

  // 复位后长按未选中卡片 280ms 进入武装态再拖动 -> 移动卡片位置
  ui.fit(); flush()
  stage.dispatch('pointerdown', { pointerId: 3, timeStamp: getNow(), clientX: cardScreenX, clientY: cardScreenY, pointerType: 'touch', button: 0 })
  advance(280)
  const ring = byClass('rc-touch-ring')
  assert.equal(ring.hidden, false, '长按武装时应显示视觉脉冲环')
  assert.ok(vibrated.length > 0, '长按武装时应触发轻震动反馈')
  stage.dispatch('pointermove', { pointerId: 3, timeStamp: getNow() + 20, clientX: cardScreenX + 60, clientY: cardScreenY + 40, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 3, timeStamp: getNow() + 40, clientX: cardScreenX + 60, clientY: cardScreenY + 40, pointerType: 'touch', button: 0 })
  flush()
  assert.notEqual(ui.serialize().nodes[0].x, aX0, '长按武装后拖动应移动该卡片')

  // 3) 原地长按空白 600ms -> 弹出空白上下文菜单
  const menuCountBefore = menus.length
  stage.dispatch('pointerdown', { pointerId: 4, timeStamp: getNow(), clientX: 40, clientY: 40, pointerType: 'touch', button: 0 })
  advance(600)
  stage.dispatch('pointerup', { pointerId: 4, timeStamp: getNow(), clientX: 40, clientY: 40, pointerType: 'touch', button: 0 })
  assert.equal(menus.length, menuCountBefore + 1, '原地长按空白应弹出上下文菜单')

  // 4) 长按空白 340ms 武装后拖动 -> 进入框选选中节点
  ui.fit(); flush()
  stage.dispatch('pointerdown', { pointerId: 5, timeStamp: getNow(), clientX: 120, clientY: 160, pointerType: 'touch', button: 0 })
  advance(340)
  stage.dispatch('pointermove', { pointerId: 5, timeStamp: getNow() + 20, clientX: 880, clientY: 560, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 5, timeStamp: getNow() + 40, clientX: 880, clientY: 560, pointerType: 'touch', button: 0 })
  flush()
  assert.ok(byClass('rc-count').textContent.includes('已选择 2 项'), '长按空白武装后拖动应框选区域内卡片')
})

test('多指触控：双指捏合缩放无缝衔接单指平移、双指轻点撤销、三指轻点重做与手写笔防误触', async t => {
  const { ui, byClass, flush, getNow } = createTouchHarness()
  t.after(() => ui.destroy())

  ui.load({ nodes: [{ id: 'n1', type: 'text', x: 0, y: 0, width: 200, height: 120, text: '初始' }], edges: [] })
  flush()
  await ui.action('note')
  ui.flushEdit(); flush()
  assert.equal(ui.serialize().nodes.length, 2)

  const stage = byClass('rc-stage')
  const world = byClass('rc-world')

  // 1) 双指轻点 -> 撤销（Undo）
  const t0 = getNow()
  stage.dispatch('pointerdown', { pointerId: 10, timeStamp: t0, clientX: 300, clientY: 300, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerdown', { pointerId: 11, timeStamp: t0 + 20, clientX: 400, clientY: 300, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 10, timeStamp: t0 + 90, clientX: 302, clientY: 301, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 11, timeStamp: t0 + 110, clientX: 398, clientY: 301, pointerType: 'touch', button: 0 })
  flush()
  assert.equal(ui.serialize().nodes.length, 1, '双指轻点应撤销上一步')
  assert.ok(byClass('rc-notice').textContent.includes('已撤销'))

  // 2) 三指轻点 -> 重做（Redo）
  const t1 = t0 + 400
  stage.dispatch('pointerdown', { pointerId: 20, timeStamp: t1, clientX: 250, clientY: 300, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerdown', { pointerId: 21, timeStamp: t1 + 15, clientX: 350, clientY: 300, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerdown', { pointerId: 22, timeStamp: t1 + 30, clientX: 450, clientY: 300, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 20, timeStamp: t1 + 100, clientX: 251, clientY: 301, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 21, timeStamp: t1 + 110, clientX: 350, clientY: 301, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerup', { pointerId: 22, timeStamp: t1 + 120, clientX: 449, clientY: 301, pointerType: 'touch', button: 0 })
  flush()
  assert.equal(ui.serialize().nodes.length, 2, '三指轻点应重做')
  assert.ok(byClass('rc-notice').textContent.includes('已重做'))

  // 3) 双指捏合缩放后松开一根手指，另一根手指继续滑动应无缝衔接平移
  const t2 = t1 + 500
  const beforePinch = world.style.transform
  stage.dispatch('pointerdown', { pointerId: 30, timeStamp: t2, clientX: 300, clientY: 300, pointerType: 'touch', button: 0 })
  stage.dispatch('pointerdown', { pointerId: 31, timeStamp: t2 + 10, clientX: 500, clientY: 300, pointerType: 'touch', button: 0 })
  stage.dispatch('pointermove', { pointerId: 31, timeStamp: t2 + 40, clientX: 620, clientY: 300, pointerType: 'touch', button: 0 })
  flush()
  const afterPinch = world.style.transform
  assert.notEqual(afterPinch, beforePinch, '双指捏合应缩放画布')
  // 松开 pointer 31，仅保留 pointer 30 继续滑行
  stage.dispatch('pointerup', { pointerId: 31, timeStamp: t2 + 60, clientX: 620, clientY: 300, pointerType: 'touch', button: 0 })
  stage.dispatch('pointermove', { pointerId: 30, timeStamp: t2 + 90, clientX: 390, clientY: 360, pointerType: 'touch', button: 0 })
  flush()
  assert.notEqual(world.style.transform, afterPinch, '双指松开一指后剩余单指应无缝继续平移')
  stage.dispatch('pointerup', { pointerId: 30, timeStamp: t2 + 110, clientX: 390, clientY: 360, pointerType: 'touch', button: 0 })

  // 4) 手写笔防误触（Palm Rejection）：钢笔书写期间落下的 touch 手掌事件不应打断笔画
  await ui.action('pen')
  flush()
  const t3 = t2 + 600
  stage.dispatch('pointerdown', { pointerId: 40, timeStamp: t3, clientX: 200, clientY: 200, pointerType: 'pen', pressure: 0.6, button: 0 })
  // 手掌 touch 落下与移动应被直接拦截
  stage.dispatch('pointerdown', { pointerId: 41, timeStamp: t3 + 15, clientX: 500, clientY: 500, pointerType: 'touch', button: 0 })
  stage.dispatch('pointermove', { pointerId: 41, timeStamp: t3 + 30, clientX: 620, clientY: 550, pointerType: 'touch', button: 0 })
  stage.dispatch('pointermove', { pointerId: 40, timeStamp: t3 + 45, clientX: 320, clientY: 240, pointerType: 'pen', pressure: 0.7, button: 0 })
  stage.dispatch('pointerup', { pointerId: 40, timeStamp: t3 + 60, clientX: 320, clientY: 240, pointerType: 'pen', pressure: 0.5, button: 0 })
  flush()
  assert.equal(ui.serialize().runeInk.length, 1, '手写笔书写期间手掌触控不应打断笔画生成')
})

test('移动端无 Alt 键：长按子画布内卡牌武装后可直接拖出到当前画布并保存子画布', async t => {
  const childSaves = []
  let childBoard = {
    nodes: [
      { id: 'c1', type: 'text', x: 0, y: 0, width: 240, height: 140, text: '触控拖出卡 A' },
      { id: 'c2', type: 'text', x: 320, y: 0, width: 240, height: 140, text: '触控保留卡 B' },
    ],
    edges: [{ id: 'ce1', fromNode: 'c1', toNode: 'c2' }],
  }
  const { ui, byClass, flush, advance, triggerResize, getNow } = createTouchHarness({
    identity: 'parent.canvas',
    openNested: async node => ({
      identity: node.file,
      title: '子画布',
      format: 'canvas',
      board: structuredClone(childBoard),
      host: {
        title: '子画布',
        format: 'canvas',
        nested: true,
        identity: node.file,
        save: async data => {
          childBoard = structuredClone(data)
          childSaves.push(structuredClone(data))
          return { title: '子画布', format: 'canvas' }
        },
      },
      dispose() {},
    }),
  })
  t.after(() => ui.destroy())

  ui.load({
    nodes: [{ id: 'sub', type: 'file', x: 0, y: 0, width: 560, height: 360, file: 'sub.canvas' }],
    edges: [],
  })
  flush()
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()

  const preview = byClass('rc-sub-preview')
  preview.clientWidth = 560
  preview.clientHeight = 322
  const subView = preview.childNodes.find(c => String(c.className || '').includes('rc-subview'))
  subView.clientWidth = 880
  subView.clientHeight = 506
  const subStage = subView.childNodes.find(c => String(c.className || '').includes('rc-stage'))
  const previewBox = { left: 220, top: 208, right: 780, bottom: 530, width: 560, height: 322 }
  preview.getBoundingClientRect = () => previewBox
  subStage.getBoundingClientRect = () => previewBox
  triggerResize()
  flush()

  const parentStage = byClass('rc-stage')
  const c1X = 220 + 560 * 0.30
  const c1Y = 208 + 322 * 0.50

  // 触控单指长按子画布内 c1 卡牌 280ms 武装 -> 拖出子画布边界外松手
  parentStage.dispatch('pointerdown', { pointerId: 50, timeStamp: getNow(), clientX: c1X, clientY: c1Y, pointerType: 'touch', button: 0 })
  advance(280)
  parentStage.dispatch('pointermove', { pointerId: 50, timeStamp: getNow() + 30, clientX: 920, clientY: 350, pointerType: 'touch', button: 0 })
  flush()
  assert.ok(byClass('rc-extract-ghost'), '移动端长按子画布卡片拖出应显示跨画布虚影')
  parentStage.dispatch('pointerup', { pointerId: 50, timeStamp: getNow() + 60, clientX: 920, clientY: 350, pointerType: 'touch', button: 0 })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()

  assert.equal(ui.serialize().nodes.length, 2, '触控长按拖出后应在父画布落位卡片')
  assert.equal(ui.serialize().nodes[1].text, '触控拖出卡 A')
  assert.equal(childSaves.length, 1, '触控移出应自动保存子画布')
  assert.equal(childBoard.nodes.length, 1)
  assert.equal(childBoard.nodes[0].id, 'c2')
})
