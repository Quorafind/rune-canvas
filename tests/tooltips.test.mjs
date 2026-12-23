// node --test tests/tooltips.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {installTooltips} from '../web/ui/tooltips.js'

class Events {
  listeners = new Map()
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(handler)
  }
  removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler) }
  emit(type, target = this, options = {}) {
    const event = {type, target, pointerType:'mouse', ...options,
      preventDefault() { assert.fail('不应阻止默认操作') },
      stopPropagation() { assert.fail('不应截获事件') }}
    for (const handler of this.listeners.get(type) || []) handler(event)
  }
  get active() { return [...this.listeners.values()].some(group => group.size > 0) }
}

class Element extends Events {
  children = []
  dataset = {}
  attrs = {}
  style = {setProperty(key, value) { this[key] = value }}
  rect = {left:120, top:44, width:32, height:32}
  constructor(doc, tag) { super(); this.ownerDocument = doc; this.tag = tag }
  append(...children) {
    for (const child of children) { child.parentElement = this; this.children.push(child) }
  }
  remove() {
    const list = this.parentElement.children
    list.splice(list.indexOf(this), 1)
    this.parentElement = null
  }
  setAttribute(key, value) { this.attrs[key] = String(value) }
  hasAttribute(key) { return key in this.attrs }
  getAttribute(key) { return this.attrs[key] ?? null }
  removeAttribute(key) { delete this.attrs[key] }
  get title() { return this.getAttribute('title') || '' }
  set title(value) { this.setAttribute('title', value) }
  contains(el) { return el === this || this.children.some(child => child.contains(el)) }
  matches(selector) {
    if (selector === '[hidden]') return this.hidden
    if (selector.startsWith('.')) return this.className === selector.slice(1)
    return selector === this.tag
  }
  closest(query) {
    for (let el = this; el; el = el.parentElement) {
      if (query.split(',').some(part => el.matches(part))) return el
    }
  }
  querySelector(tag) { return this.children.find(el => el.tag === tag) }
  getBoundingClientRect() {
    if (this.className !== 'rc-tooltip') return this.rect
    const scale = this.parentElement.rect.width / this.parentElement.offsetWidth
    return {width:Math.min(136, parseFloat(this.style.maxWidth)) * scale, height:32 * scale}
  }
}

function setup(obsidian = false) {
  const doc = new Events(), win = new Events()
  let time = 0, id = 0
  const timers = new Map()
  const controller = new AbortController()
  doc.defaultView = win
  doc.createElement = tag => new Element(doc, tag)
  win.setTimeout = (fn, delay) => { timers.set(++id, {time:time + delay, fn}); return id }
  win.clearTimeout = key => timers.delete(key)
  win.MutationObserver = class {
    constructor(fn) { this.fn = fn }
    observe() { win.mutated = this.fn }
    disconnect() { win.mutated = null }
  }
  function tick(ms) {
    time += ms
    for (const [key, entry] of timers) {
      if (entry.time <= time) { timers.delete(key); entry.fn() }
    }
  }
  const root = doc.createElement('section')
  root.rect = {left:80, top:36, width:600, height:420}
  root.offsetWidth = 600
  root.offsetHeight = 420
  if (obsidian) root.setCssStyles = () => {}
  const dispose = installTooltips(root, controller.signal)
  const tip = root.children.find(el => el.attrs.role === 'tooltip')
  function add(label, title = label) {
    const button = doc.createElement('button')
    if (title) button.title = title
    if (label) button.setAttribute('aria-label', label)
    root.append(button)
    return button
  }
  return {root, doc, win, tip, tick, timers, controller, dispose, add}
}

test('动态按钮与内部 SVG 共享一次悬停，分离快捷键并屏蔽原生 title', () => {
  const {root, doc, tip, tick, add, timers} = setup()
  const b = add('左对齐', '左对齐 · Ctrl+Shift+←')
  const icon = doc.createElement('svg'), path = doc.createElement('path')
  b.append(icon)
  icon.append(path)
  root.emit('pointerover', icon)
  assert.equal(b.title, '')
  assert.equal(b.attrs['aria-label'], '左对齐')
  tick(240)
  root.emit('pointerout', icon, {relatedTarget:path})
  root.emit('pointerover', path)
  assert.equal(timers.size, 1)
  tick(59)
  assert.ok(tip.hidden)
  tick(1)
  assert.equal(tip.hidden, false)
  assert.equal(tip.children[0].textContent, '左对齐')
  assert.equal(tip.children[1].textContent, 'Ctrl+Shift+←')
  assert.equal(tip.dataset.side, 'bottom')
  assert.equal(tip.style.left, '7px')
  assert.equal(tip.style.top, '49px')
  root.emit('pointerout', path)
  assert.ok(tip.hidden)
  assert.equal(b.title, '左对齐 · Ctrl+Shift+←')
})

test('禁用按钮可提示，靠近右下角翻转，上层缩放和可见窗口裁剪参与计算', () => {
  const {root, win, tip, tick, add} = setup()
  root.rect = {left:80, top:36, width:1200, height:840}
  win.innerWidth = 1000
  win.innerHeight = 800
  const b = add('撤销 · Ctrl+Z', '')
  b.disabled = true
  b.rect = {left:916, top:720, width:64, height:64}
  root.emit('pointermove', b)
  tick(300)
  assert.equal(tip.hidden, false)
  assert.equal(tip.children[0].textContent, '撤销')
  assert.equal(tip.dataset.side, 'top')
  assert.equal(tip.style.left, '317px')
  assert.equal(tip.style.top, '301px')
  assert.equal(tip.style['--rc-tip-arrow'], '117px')
})

test('快捷键只使用真实按键，菜单的格式标记不当作快捷键，内容不作为 HTML', () => {
  const {root, doc, tip, tick, add} = setup()
  const b = add('新建画布')
  const key = doc.createElement('kbd')
  key.textContent = 'Ctrl+N'
  b.append(key)
  root.emit('pointerover', b)
  tick(300)
  assert.equal(tip.children[1].textContent, 'Ctrl+N')
  const other = add('插入 PDF 页面')
  const format = doc.createElement('kbd')
  format.textContent = '.pdf'
  other.append(format)
  root.emit('pointerover', other)
  tick(300)
  assert.ok(tip.children[1].hidden)
  const field = add('智能辅助线', '<b>对齐对象时显示辅助线</b>')
  root.emit('pointerover', field)
  tick(300)
  assert.equal(tip.children[0].textContent, '<b>对齐对象时显示辅助线</b>')
  assert.equal(field.attrs['aria-describedby'], tip.id)
  root.emit('pointerout', field)
  assert.ok(!field.hasAttribute('aria-describedby'))
})

test('移动、切页、按键、滚轮、失焦和触屏不会留下悬浮层', () => {
  const {root, doc, win, tip, tick, add, timers} = setup()
  const b = add('钢笔 · P')
  root.emit('pointerover', b, {pointerType:'touch'})
  root.emit('pointerover', b, {buttons:1})
  assert.equal(timers.size, 0)
  for (const [target, type] of [[root,'pointerdown'],[root,'pointercancel'],[root,'pointerleave'],
    [root,'wheel'],[root,'focusout'],[doc,'scroll'],[doc,'keydown'],[doc,'visibilitychange'],
    [win,'pagehide'],[win,'blur'],[win,'resize']]) {
    root.emit('pointerover', b)
    tick(300)
    assert.equal(tip.hidden, false, type)
    target.emit(type, b)
    assert.ok(tip.hidden, type)
    root.emit('pointerout', b)
    assert.equal(timers.size, 0)
  }
  root.emit('pointerover', b)
  tick(100)
  root.emit('wheel', b)
  tick(500)
  assert.ok(tip.hidden)
  root.emit('pointermove', b)
  tick(300)
  assert.equal(tip.hidden, false)
})

test('Obsidian 保留辅助名称，播放按钮改变标签时不恢复过期文字', () => {
  const {root, doc, win, tip, tick, add} = setup(true)
  const b = add('播放')
  root.emit('pointerover', b)
  tick(300)
  assert.ok(!b.hasAttribute('aria-label'))
  const alias = root.children.find(el => el.id === b.attrs['aria-labelledby'])
  assert.ok(alias.hidden)
  assert.equal(alias.textContent, '播放')
  b.title = '暂停'
  b.setAttribute('aria-label', '暂停')
  win.mutated([{target:b, attributeName:'title'}])
  assert.equal(alias.textContent, '暂停')
  assert.equal(tip.children[0].textContent, '暂停')
  root.emit('pointerout', b)
  assert.equal(b.title, '暂停')
  assert.equal(b.attrs['aria-label'], '暂停')
  assert.ok(!b.hasAttribute('aria-labelledby'))
  assert.ok(!root.contains(alias))

  // Obsidian 下悬停在带 aria-label 的非控件容器空白处也应暂转 aria-labelledby，避免弹出原生 tooltip
  const toolbar = doc.createElement('div')
  toolbar.setAttribute('aria-label', '画布创作工具')
  root.append(toolbar)
  root.emit('pointerover', toolbar)
  assert.ok(!toolbar.hasAttribute('aria-label'))
  assert.ok(toolbar.hasAttribute('aria-labelledby'))
  root.emit('pointerleave', root)
  assert.equal(toolbar.attrs['aria-label'], '画布创作工具')
  assert.ok(!toolbar.hasAttribute('aria-labelledby'))
})

test('隐藏或移除目标取消提示，销毁时还原控件并释放所有监听器和定时器', () => {
  const {root, doc, win, tip, tick, add, timers, controller, dispose} = setup(true)
  const b = add('恢复默认值')
  root.emit('pointerover', b)
  b.hidden = true
  tick(300)
  assert.ok(tip.hidden)
  b.hidden = false
  root.emit('pointerover', b)
  tick(300)
  b.remove()
  win.mutated([])
  assert.ok(tip.hidden)
  const other = add('排列')
  root.emit('pointerover', other)
  controller.abort()
  dispose()
  assert.equal(other.title, '排列')
  assert.equal(other.attrs['aria-label'], '排列')
  assert.equal(root.contains(tip), false)
  assert.equal(timers.size, 0)
  assert.ok(!root.active && !doc.active && !win.active)
  assert.equal(win.mutated, null)
})
