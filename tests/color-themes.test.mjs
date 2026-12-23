// node --test tests/color-themes.test.mjs
import './env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCore } from '../web/core.js'
import { mount } from '../web/studio.js'
import {
  THEMES,
  THEME_IDS,
  applyThemeToRoot,
  normalizeTheme,
  resolveThemeId,
  themePalette,
  themeTokens,
} from '../web/themes.js'
import { createRuneFrame } from '../web/ui/rune-frame.js'

const core = await createCore()

function makeDom() {
  const mkClassList = () => {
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
  }
  const create = name => {
    const el = {
      ownerDocument: doc,
      nodeName: name,
      tagName: name.toUpperCase(),
      children: [],
      childNodes: [],
      attrs: {},
      dataset: {},
      style: {
        setProperty(k, v) { this[k] = v },
        removeProperty(k) { delete this[k] },
      },
      classList: mkClassList(),
      listeners: new Map(),
      hidden: false,
      value: '',
      textContent: '',
      tabIndex: 0,
      clientWidth: 1000,
      clientHeight: 700,
      offsetWidth: 260,
      offsetHeight: 320,
      get firstElementChild() { return this.children[0] || null },
      get nextElementSibling() {
        const list = this.parentNode?.children || []
        return list[list.indexOf(this) + 1] || null
      },
      get parentElement() { return this.parentNode || null },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v) },
      getAttribute(k) { return this.attrs[k] ?? null },
      removeAttribute(k) { delete this.attrs[k] },
      append(...items) {
        for (const item of items) {
          if (typeof item === 'string') { this.textContent += item; continue }
          if (item.nodeName === 'fragment') { this.append(...item.children); continue }
          item.parentNode = this
          this.children.push(item)
          this.childNodes.push(item)
        }
      },
      appendChild(item) { this.append(item); return item },
      insertBefore(item, before) {
        item.parentNode = this
        const idx = before ? this.children.indexOf(before) : -1
        if (idx >= 0) {
          this.children.splice(idx, 0, item)
          this.childNodes.splice(idx, 0, item)
        } else {
          this.children.push(item)
          this.childNodes.push(item)
        }
        return item
      },
      replaceChildren(...items) { this.children = []; this.childNodes = []; this.append(...items) },
      remove() {
        if (!this.parentNode) return
        const p = this.parentNode
        p.children = p.children.filter(c => c !== this)
        p.childNodes = p.childNodes.filter(c => c !== this)
        this.parentNode = null
      },
      contains(target) {
        for (let p = target; p; p = p.parentNode) if (p === this) return true
        return false
      },
      closest(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null
        const attr = sel.startsWith('[') ? sel.slice(1, -1) : null
        for (let p = this; p; p = p.parentNode) {
          if (cls && (p.classList?.contains(cls) || String(p.className || '').split(/\s+/).includes(cls))) return p
          if (attr === 'data-interactive' && p.dataset && 'interactive' in p.dataset) return p
        }
        return null
      },
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        list.push(fn)
        this.listeners.set(type, list)
      },
      removeEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        this.listeners.set(type, list.filter(x => x !== fn))
      },
      dispatch(type, ev = {}) {
        const event = { type, target: this, preventDefault() {}, stopPropagation() {}, ...ev }
        for (const fn of [...(this.listeners.get(type) || [])]) fn(event)
        return event
      },
      focus() { doc.activeElement = this },
      blur() { if (doc.activeElement === this) doc.activeElement = doc.body },
      getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 700, right: 1000, bottom: 700 } },
      querySelector() { return null },
      querySelectorAll() { return [] },
    }
    return el
  }
  const rafQueue = []
  let rafId = 0
  const win = {
    AbortController,
    ResizeObserver: class { observe() {} disconnect() {} },
    innerWidth: 1200,
    innerHeight: 800,
    devicePixelRatio: 1,
    performance: { now: () => 16 },
    requestAnimationFrame(fn) {
      const id = ++rafId
      rafQueue.push({ id, fn })
      return id
    },
    cancelAnimationFrame(id) {
      const i = rafQueue.findIndex(item => item.id === id)
      if (i >= 0) rafQueue.splice(i, 1)
    },
    flush() {
      let guard = 0
      while (rafQueue.length && guard++ < 8) {
        const batch = rafQueue.splice(0, rafQueue.length)
        for (const item of batch) item.fn(16 * guard)
      }
    },
    setTimeout: () => 1,
    clearTimeout() {},
    getSelection: () => null,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  }
  const doc = {
    defaultView: win,
    activeElement: null,
    createElement: tag => create(tag),
    createElementNS: (_, tag) => create(tag),
    createDocumentFragment: () => create('fragment'),
    createTextNode: text => ({ nodeType: 3, textContent: text }),
    addEventListener() {},
    removeEventListener() {},
  }
  doc.body = create('body')
  doc.documentElement = create('html')
  doc.activeElement = doc.body
  return { doc, win }
}

const walk = el => [el, ...(el.children || []).flatMap(walk)]

test('配色主题注册表包含 8 套完整双态主题并正确解析优先级', () => {
  assert.equal(THEMES.length, 8)
  assert.deepEqual(THEME_IDS, [
    'default', 'parchment', 'morandi', 'nord', 'blueprint', 'botanical', 'sakura', 'minimal',
  ])
  for (const theme of THEMES) {
    assert.equal(theme.palette.length, 6, `${theme.id} 应有 6 个预设色`)
    for (const mode of ['light', 'dark']) {
      for (const key of ['paper', 'card', 'ink', 'dim', 'accent', 'accentHover', 'line', 'hover', 'dot']) {
        assert.match(theme[mode][key], /^#[0-9a-f]{6}$/i, `${theme.id}.${mode}.${key}`)
      }
    }
  }
  assert.equal(normalizeTheme('blueprint'), 'blueprint')
  assert.equal(normalizeTheme('unknown', 'nord'), 'nord')
  assert.equal(resolveThemeId('sakura', 'nord'), 'sakura')
  assert.equal(resolveThemeId(undefined, 'nord'), 'nord')
  assert.equal(resolveThemeId('invalid', 'botanical'), 'botanical')

  const { doc } = makeDom()
  const root = doc.createElement('div')
  applyThemeToRoot(root, 'blueprint', true)
  assert.equal(root.getAttribute('data-rc-theme'), 'blueprint')
  assert.equal(root.style['--rc-paper'], themeTokens('blueprint', true).paper)
  applyThemeToRoot(root, 'default', false)
  assert.equal(root.getAttribute('data-rc-theme'), null)
  assert.equal(root.style['--rc-paper'], undefined)
})

test('画布级主题切换无损换装 1-6 预设色板、支持撤销/重做、跟随全局与亮暗双态联动', () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)

  const studio = mount(root, {
    title: '主题测试.canvas',
    format: 'canvas',
    preferences: { colorTheme: 'nord' },
  }, core)
  studio.load({
    nodes: [{ id: 'n1', type: 'text', x: 40, y: 40, width: 220, height: 120, text: '卡片', color: '1' }],
    edges: [],
  }, '主题测试.canvas', 'canvas')
  win.flush()

  // 1) 初始继承全局默认主题 nord
  assert.equal(root.getAttribute('data-rc-theme'), 'nord')
  assert.equal(root.style['--rc-paper'], themeTokens('nord', false).paper)
  assert.equal(studio.serialize().runeTheme, undefined)

  const all = () => walk(root)
  const settingsBtn = all().find(el => el.dataset?.action === 'settings')
  const swatch1 = all().find(el => el.dataset?.action === 'color-1')
  assert.equal(swatch1.style['--swatch'], themePalette('nord')[0])

  // 2) 打开快捷设置，点击「羊皮暖纸」色卡写入当前画布专属 runeTheme
  settingsBtn.onclick()
  const parchmentBtn = all().find(el => el.dataset?.action === 'settings-theme-parchment')
  const followBtn = all().find(el => el.dataset?.action === 'settings-theme-follow')
  assert.equal(followBtn.hidden, true)
  parchmentBtn.onclick()
  win.flush()

  const saved = studio.serialize()
  assert.equal(saved.runeTheme, 'parchment')
  assert.equal(saved.nodes[0].color, '1', '换肤绝不改写源文件中的预设色号 "1"')
  assert.equal(root.getAttribute('data-rc-theme'), 'parchment')
  assert.equal(root.style['--rc-paper'], themeTokens('parchment', false).paper)
  assert.equal(swatch1.style['--swatch'], themePalette('parchment')[0])
  assert.equal(followBtn.hidden, false, '有画布专属主题时应显示「跟随全局」按钮')

  // 3) 撤销恢复为跟随全局（nord），重做回到羊皮暖纸
  studio.action('undo')
  win.flush()
  assert.equal(studio.serialize().runeTheme, undefined)
  assert.equal(root.getAttribute('data-rc-theme'), 'nord')
  assert.equal(swatch1.style['--swatch'], themePalette('nord')[0])

  studio.action('redo')
  win.flush()
  assert.equal(studio.serialize().runeTheme, 'parchment')
  assert.equal(root.getAttribute('data-rc-theme'), 'parchment')

  // 4) 宿主切换暗色模式 -> refreshTheme 自动切换至羊皮暖纸暗色表面变量
  doc.body.classList.add('theme-dark')
  studio.refreshTheme()
  win.flush()
  assert.equal(root.style['--rc-paper'], themeTokens('parchment', true).paper)
  assert.equal(root.style['--rc-accent'], themeTokens('parchment', true).accent)

  // 5) 重新打开快捷设置并点击「跟随全局」移除 runeTheme，并跟随全局默认主题（nord 暗色）
  settingsBtn.onclick()
  followBtn.onclick()
  win.flush()
  assert.equal(studio.serialize().runeTheme, undefined)
  assert.equal(root.getAttribute('data-rc-theme'), 'nord')
  assert.equal(root.style['--rc-paper'], themeTokens('nord', true).paper)

  // 6) 全局默认改回 default 时，清除行内覆盖以 100% 回归宿主主题
  studio.updatePreferences({ colorTheme: 'default' })
  win.flush()
  assert.equal(root.getAttribute('data-rc-theme'), null)
  assert.equal(root.style['--rc-paper'], undefined)

  // 7) createRuneFrame 在自定义主题与暗色模式下同步输出主题色板与卡片底色
  const frame = createRuneFrame({
    w: 1000,
    h: 600,
    camera: { x: 0, y: 0, z: 1 },
    themeId: 'blueprint',
    dark: true,
    palette: themePalette('blueprint'),
    nodes: [
      { id: 'a', type: 'text', x: 10, y: 20, width: 100, height: 60, text: 'A' },
      { id: 'b', type: 'text', x: 140, y: 20, width: 100, height: 60, text: 'B', color: '1' },
    ],
    edges: [],
    selected: new Set(),
    hidden: new Map(),
    display: n => n,
  }, { getCurve: () => null })
  assert.equal(frame.nodes[5], 0x182b47, '暗色工程蓝图无色卡片应使用暗色卡片底色')
  assert.equal(frame.nodes[8 + 4], 0xe05263, '预设色 "1" 应解析为工程蓝图 1 号色')

  studio.destroy()
})
