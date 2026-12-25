// node --test tests/backlinks.test.mjs
import './env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCore } from '../web/core.js'
import { mount } from '../web/studio.js'
import { buildInternalLinks } from '../web/ui/backlinks-panel.js'

const core = await createCore()
const tick = () => new Promise(resolve => setImmediate(resolve))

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
  const doc = {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: tag => create(tag),
    createElementNS: (_ns, tag) => create(tag),
    createDocumentFragment: () => create('fragment'),
    createTextNode: text => ({ nodeType: 3, textContent: text }),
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
      disabled: false,
      value: '',
      textContent: '',
      tabIndex: 0,
      clientWidth: 1100,
      clientHeight: 740,
      offsetWidth: 264,
      offsetHeight: 360,
      get firstElementChild() { return this.children[0] || null },
      get firstChild() { return this.children[0] || null },
      get nextSibling() {
        const list = this.parentNode?.children || []
        return list[list.indexOf(this) + 1] || null
      },
      get nextElementSibling() { return this.nextSibling },
      get parentElement() { return this.parentNode || null },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v) },
      getAttribute(k) { return this.attrs[k] ?? null },
      hasAttribute(k) { return Object.hasOwn(this.attrs, k) },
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
        for (let p = this; p; p = p.parentNode) {
          if (cls && (p.classList?.contains(cls) || String(p.className || '').split(/\s+/).includes(cls))) return p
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
        const event = {
          type, target: this, button: 0, pointerId: 1, pointerType: 'mouse', timeStamp: 100,
          preventDefault() {}, stopPropagation() {}, ...ev,
        }
        for (const fn of [...(this.listeners.get(type) || [])]) fn(event)
        return event
      },
      focus() { doc.activeElement = this },
      blur() { if (doc.activeElement === this) doc.activeElement = doc.body },
      select() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 1100, height: 740, right: 1100, bottom: 740 } },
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
    innerWidth: 1200, innerHeight: 800, devicePixelRatio: 1,
    performance: { now: () => 16 },
    requestAnimationFrame(fn) { const id = ++rafId; rafQueue.push({ id, fn }); return id },
    cancelAnimationFrame(id) { const i = rafQueue.findIndex(item => item.id === id); if (i >= 0) rafQueue.splice(i, 1) },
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
  doc.defaultView = win
  doc.body = create('body')
  doc.documentElement = create('html')
  doc.activeElement = doc.body
  return { doc, win }
}

const walk = el => [el, ...(el.children || []).flatMap(walk)]
const texts = el => walk(el).map(node => node.textContent).filter(Boolean).join(' ')
const byAction = (root, action) => walk(root).find(el => el.dataset?.action === action)

test('buildInternalLinks 汇总出链/入链，双向引用合并为 both 并优先排序', () => {
  const nodes = [
    { id: 'a', type: 'text', text: '卡片 A' },
    { id: 'b', type: 'file', file: '笔记/乙.md' },
    { id: 'c', type: 'text', text: '卡片 C' },
    { id: 'd', type: 'file', file: '画板/图.canvas' },
  ]
  const edges = [
    { id: '1', fromNode: 'a', toNode: 'b' },
    { id: '2', fromNode: 'b', toNode: 'a' },
    { id: '3', fromNode: 'c', toNode: 'a' },
    { id: '4', fromNode: 'a', toNode: 'd' },
    { id: '5', fromNode: 'a', toNode: 'a' },
    { id: '6', fromNode: 'a', toNode: 'missing' },
  ]
  const list = buildInternalLinks(nodes, edges, 'a')
  assert.deepEqual(
    list.map(item => [item.id, item.direction, item.kind]),
    [['b', 'both', 'note'], ['d', 'out', 'canvas'], ['c', 'in', 'note']],
  )
  assert.deepEqual(buildInternalLinks(nodes, edges, null), [])
})

test('反向链接面板列出画板内关联与库内反链，支持定位、打开、插入与快捷键开关', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const calls = [], opened = []
  const studio = mount(root, {
    title: '反向链接.canvas',
    format: 'canvas',
    getBacklinks: async ({ path, board }) => {
      calls.push({ path, board })
      if (path === '笔记/乙.md') {
        return {
          incoming: [{ path: '笔记/丙.md', title: '丙', kind: 'note' }],
          outgoing: [{ path: '画板/总览.canvas', title: '总览', kind: 'canvas' }],
        }
      }
      if (board) return { incoming: [{ path: '笔记/画板说明.md', title: '画板说明', kind: 'note' }], outgoing: [] }
      return { incoming: [], outgoing: [] }
    },
    openVaultPath: async path => opened.push(path),
  }, core)
  studio.load({
    nodes: [
      { id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 90, text: '卡片 A' },
      { id: 'b', type: 'file', x: 320, y: 0, width: 220, height: 120, file: '笔记/乙.md' },
      { id: 'c', type: 'text', x: 0, y: 180, width: 200, height: 90, text: '卡片 C' },
    ],
    edges: [
      { id: 'e1', fromNode: 'a', toNode: 'b' },
      { id: 'e2', fromNode: 'c', toNode: 'a' },
    ],
  }, '反向链接.canvas', 'canvas')
  win.flush()
  const all = () => walk(root)
  const panel = all().find(el => String(el.className || '').includes('rc-backlinks'))
  assert.ok(panel)
  assert.equal(panel.hidden, true, '默认收起')

  // 1) 未选中卡片：按 Alt+B 打开，展示引用本画板的库内文件
  root.dispatch('keydown', { key: 'b', altKey: true })
  win.flush()
  await tick()
  assert.equal(panel.hidden, false, 'Alt+B 应打开反向链接面板')
  assert.deepEqual(calls.at(-1), { path: null, board: true })
  const boardRow = all().find(el => el.dataset?.backlinkPath === '笔记/画板说明.md')
  assert.ok(boardRow, '面板应列出引用本画板的笔记')
  assert.ok(texts(panel).includes('引用本画板'))
  byAction(panel, 'backlinks-open')?.onclick({ stopPropagation() {} })
  await tick()
  assert.deepEqual(opened, ['笔记/画板说明.md'])
  byAction(panel, 'backlinks-insert')?.onclick({ stopPropagation() {} })
  win.flush()
  assert.equal(studio.serialize().nodes.some(node => node.file === '笔记/画板说明.md'), true, '反链可插入为画布卡片')

  // 2) 选中卡片 A：展示画板内出/入链与库内反链
  const ctx = studio.captureContext()
  ctx.s.selected.clear()
  ctx.s.selected.add('a')
  const callsBeforeCard = calls.length
  await studio.action('backlinks') // 先关闭
  root.dispatch('keydown', { key: 'b', altKey: true })
  win.flush()
  await tick()
  assert.equal(panel.hidden, false)
  assert.equal(calls.length, callsBeforeCard, '文本卡片没有库内文件时不查询反链')
  const bRow = all().find(el => el.dataset?.backlinkNode === 'b')
  const cRow = all().find(el => el.dataset?.backlinkNode === 'c')
  assert.ok(bRow && cRow)
  assert.equal(bRow.children.find(child => child.dataset?.direction)?.dataset.direction, 'out')
  assert.equal(cRow.children.find(child => child.dataset?.direction)?.dataset.direction, 'in')
  assert.ok(texts(panel).includes('卡片 A'), '标题应显示当前卡片')
  assert.ok(texts(panel).includes('画板内关联'))

  // 3) 点击画板内关联卡片 -> 选中并切换为查询该卡片的库内反链
  bRow.children.find(child => child.dataset?.action === 'backlinks-select')?.onclick({ stopPropagation() {} })
  win.flush()
  await tick()
  assert.deepEqual([...ctx.s.selected], ['b'])
  assert.deepEqual(calls.at(-1), { path: '笔记/乙.md', board: false })
  assert.ok(all().some(el => el.dataset?.backlinkPath === '笔记/丙.md'), '应列出链接到该笔记的反链')
  assert.ok(all().some(el => el.dataset?.backlinkPath === '画板/总览.canvas'), '应列出该笔记链接到的文件')

  // 4) Escape 收起；再次 Alt+B 打开
  root.dispatch('keydown', { key: 'Escape' })
  win.flush()
  assert.equal(panel.hidden, true, 'Escape 应收起面板')
  root.dispatch('keydown', { key: 'b', altKey: true })
  win.flush()
  await tick()
  assert.equal(panel.hidden, false)
  studio.action('backlinks')
  studio.destroy()
})

test('卡片复制链路：文件卡片跨画板成为引用，文本卡片成为独立副本，纯文本粘贴建卡', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const files = { '笔记/乙.md': '乙正文', '笔记/丙.md': '丙正文' }
  const written = []
  let clipboardPayload = null
  const host = {
    title: '复制链路.canvas',
    format: 'canvas',
    cardReference: node => `![[${node.file}${node.subpath || ''}]]`,
    parseCardReference(text) {
      const raw = /^!?\[\[([^\]]+)\]\]$/.exec(String(text).trim())?.[1].split('|')[0]
      if (!raw) return null
      const hash = raw.indexOf('#')
      const file = hash === -1 ? raw : raw.slice(0, hash)
      if (!Object.hasOwn(files, file)) return null
      return { file, ...(hash === -1 ? {} : { subpath: raw.slice(hash) }) }
    },
    writeCardClipboard: async (payload, text) => {
      clipboardPayload = payload
      written.push(text)
      return true
    },
    readCardClipboard: () => clipboardPayload,
    async createCardNote(text) {
      const path = '笔记/共享卡片.md'
      files[path] = text
      return { path }
    },
    async readText(file, subpath) {
      if (subpath) return '本地优先'
      return files[file] ?? ''
    },
  }
  const studio = mount(root, host, core)
  studio.load({
    nodes: [
      { id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 90, text: '卡片 A' },
      { id: 'b', type: 'file', x: 320, y: 0, width: 220, height: 120, file: '笔记/乙.md' },
      { id: 'cut', type: 'file', x: 620, y: 0, width: 220, height: 120, file: '笔记/乙.md', subpath: '#^设计' },
    ],
    edges: [{ id: 'e1', fromNode: 'a', toNode: 'b' }],
  }, '复制链路.canvas', 'canvas')
  win.flush()
  const ctx = studio.captureContext()
  const select = id => { ctx.s.selected.clear(); if (id) ctx.s.selected.add(id) }

  // 1) 复制文件卡片：宿主载荷保留文件引用，系统文本是可直接粘贴的双链
  select('b')
  await studio.action('copy')
  assert.equal(written.at(-1), '![[笔记/乙.md]]')
  assert.equal(clipboardPayload.nodes.length, 1)
  assert.equal(clipboardPayload.nodes[0].file, '笔记/乙.md')
  assert.ok(clipboardPayload.id)

  // 2) 在另一张画板粘贴同一载荷：生成引用卡片（同文件，不同节点）
  const root2 = doc.createElement('div')
  doc.body.append(root2)
  const other = mount(root2, host, core)
  other.load({ nodes: [], edges: [] }, '另一画板.canvas', 'canvas')
  win.flush()
  root2.dispatch('paste', { clipboardData: { files: [], getData: () => '![[笔记/乙.md]]' } })
  win.flush()
  const mirrored = other.serialize().nodes
  assert.equal(mirrored.length, 1)
  assert.equal(mirrored[0].file, '笔记/乙.md')

  // 3) 复制文本卡片：跨画板粘贴为独立文本卡片
  select('a')
  await studio.action('copy')
  assert.equal(written.at(-1), '卡片 A')
  root2.dispatch('paste', { clipboardData: { files: [], getData: () => '卡片 A' } })
  win.flush()
  const texts = other.serialize().nodes.filter(n => n.type === 'text').map(n => n.text)
  assert.deepEqual(texts, ['卡片 A'])

  // 4) 外部纯文本粘贴：生成新文本卡片
  root2.dispatch('paste', { clipboardData: { files: [], getData: () => '来自其它应用\n第二行' } })
  win.flush()
  assert.ok(other.serialize().nodes.some(n => n.text === '来自其它应用\n第二行'))

  // 5) 多行双链一次粘贴为多张引用卡片
  root2.dispatch('paste', { clipboardData: { files: [], getData: () => '![[笔记/乙.md]]\n![[笔记/丙.md]]' } })
  win.flush()
  const refs = other.serialize().nodes.filter(n => n.type === 'file').map(n => n.file)
  assert.deepEqual(refs, ['笔记/乙.md', '笔记/乙.md', '笔记/丙.md'])

  // 6) 文件卡片“添加卡片引用”生成同文件镜像，且一步撤销可移除
  select('b')
  await studio.action('duplicate')
  win.flush()
  const fullCard = () => studio.serialize().nodes.filter(n => n.type === 'file' && n.file === '笔记/乙.md' && !n.subpath)
  assert.equal(fullCard().length, 2)
  studio.action('undo')
  win.flush()
  assert.equal(fullCard().length, 1)

  // 7) 文本卡片转为共享笔记并立即添加引用卡片
  select('a')
  await studio.action('card-share-mirror')
  win.flush()
  const shared = studio.serialize().nodes.filter(n => n.file === '笔记/共享卡片.md')
  assert.equal(shared.length, 2, '共享笔记与引用卡片应同时存在')

  // 8) 引用片段转为独立卡片：去掉 subpath，改为可直接编辑的新笔记
  select('cut')
  await studio.action('excerpt-to-note')
  win.flush()
  const standalone = studio.serialize().nodes.find(n => n.id === 'cut')
  assert.equal(standalone.file, '笔记/共享卡片.md')
  assert.equal(standalone.subpath, undefined)

  other.destroy()
  studio.destroy()
})

test('反链面板可直接把库内反链关联到当前卡片：缺卡片时插入并连线，重复关联不叠加', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const backlinks = { incoming: [{ path: '笔记/关联.md', title: '关联', kind: 'note' }], outgoing: [] }
  const studio = mount(root, {
    title: '关联链路.canvas',
    format: 'canvas',
    getBacklinks: async ({ path }) => path === '笔记/源.md' ? backlinks : { incoming: [], outgoing: [] },
    openVaultPath: async () => {},
  }, core)
  studio.load({
    nodes: [{ id: 'src', type: 'file', x: 0, y: 0, width: 200, height: 90, file: '笔记/源.md' }],
    edges: [],
  }, '关联链路.canvas', 'canvas')
  win.flush()
  const ctx = studio.captureContext()
  ctx.s.selected.add('src')
  await studio.action('backlinks')
  win.flush()
  const panel = walk(root).find(el => String(el.className || '').includes('rc-backlinks'))
  const link = walk(panel).find(el => el.dataset?.action === 'backlinks-link')
  assert.ok(link, '选中卡片时反链行应提供关联按钮')
  link.onclick({ stopPropagation() {} })
  win.flush()
  await tick()
  let saved = studio.serialize()
  const target = saved.nodes.find(n => n.type === 'file' && n.file === '笔记/关联.md')
  assert.ok(target, '关联时缺少的卡片应自动插入')
  assert.equal(saved.edges.length, 1, '应建立一条关联连线')
  assert.ok(saved.edges.some(e =>
    (e.fromNode === 'src' && e.toNode === target.id) || (e.fromNode === target.id && e.toNode === 'src')))

  // 再次点击关联：卡片已存在且已有连线，不再叠加节点或连线
  ctx.s.selected.clear()
  ctx.s.selected.add('src')
  await studio.action('backlinks')
  await studio.action('backlinks')
  win.flush()
  await tick()
  const again = walk(panel).find(el => el.dataset?.action === 'backlinks-link')
  again?.onclick({ stopPropagation() {} })
  win.flush()
  await tick()
  saved = studio.serialize()
  assert.equal(saved.edges.length, 1)
  assert.equal(saved.nodes.filter(n => n.file === '笔记/关联.md').length, 1)
  studio.destroy()
})

test('无库内反链数据源的宿主持平显示画板内关联并提示', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const studio = mount(root, { title: '独立网页.canvas', format: 'canvas' }, core)
  studio.load({
    nodes: [{ id: 'solo', type: 'text', x: 0, y: 0, width: 180, height: 80, text: '孤立卡片' }],
    edges: [],
  }, '独立网页.canvas', 'canvas')
  win.flush()
  const ctx = studio.captureContext()
  ctx.s.selected.add('solo')
  await studio.action('backlinks')
  win.flush()
  const panel = walk(root).find(el => String(el.className || '').includes('rc-backlinks'))
  assert.equal(panel.hidden, false)
  const content = texts(panel)
  assert.ok(content.includes('没有找到反向链接'), '无关联时显示空状态')
  assert.ok(content.includes('独立网页版无法读取库内反向链接'), '网页版应说明反链数据来源限制')
  assert.ok(content.includes('Alt+B'), '面板保留快捷键说明')
  studio.destroy()
})
