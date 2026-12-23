// node --test tests/layers-and-group-fold.test.mjs
import './env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCore } from '../web/core.js'
import { mount } from '../web/studio.js'
import { buildLayerTree } from '../web/ui/layers-panel.js'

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
        const attr = sel.startsWith('[') ? sel.slice(1, -1) : null
        for (let p = this; p; p = p.parentNode) {
          if (cls && (p.classList?.contains(cls) || String(p.className || '').split(/\s+/).includes(cls))) return p
          if (attr === 'data-interactive' && p.dataset && 'interactive' in p.dataset) return p
          if (attr === 'data-edge' && p.dataset && p.dataset.edge != null) return p
          if (attr === 'data-fold' && p.dataset && p.dataset.fold != null) return p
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
          type,
          target: this,
          button: 0,
          pointerId: 1,
          pointerType: 'mouse',
          timeStamp: 100,
          preventDefault() {},
          stopPropagation() {},
          ...ev,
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

function makeStroke(id, x0, y0, x1, y1, extra = {}) {
  return {
    id,
    brush: 'pen',
    color: '#22675e',
    width: 6,
    opacity: 1,
    samples: [
      { x: x0, y: y0, time: 0 },
      { x: (x0 + x1) / 2, y: (y0 + y1) / 2, time: 0.05 },
      { x: x1, y: y1, time: 0.1 },
    ],
    ...extra,
  }
}

function strokeBox(st) {
  const xs = st.samples.map(p => p.x)
  const ys = st.samples.map(p => p.y)
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Math.min(...ys), maxY = Math.max(...ys)
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) }
}

test('buildLayerTree 正确构建嵌套群组树、Z-order 倒序、逻辑笔迹聚合与继承隐藏', () => {
  const nodes = [
    { id: 'outer', type: 'group', label: '外层分组', x: 0, y: 0, width: 600, height: 420, runeHidden: true },
    { id: 'inner', type: 'group', label: '内层分组', x: 40, y: 60, width: 260, height: 220, runeGroupFolded: true },
    { id: 'c1', type: 'text', text: '# 子卡片一', x: 60, y: 90, width: 140, height: 80 },
    { id: 'c2', type: 'text', text: '外层直属卡片', x: 340, y: 90, width: 160, height: 80 },
    { id: 'alone', type: 'text', text: '独立卡片', x: 700, y: 40, width: 160, height: 80 },
  ]
  const strokes = [
    makeStroke('s1', 80, 190, 140, 190, { groupId: 'sketch-1' }),
    makeStroke('s2', 80, 220, 140, 220, { groupId: 'sketch-1' }),
    makeStroke('s3', 720, 160, 820, 160, { hidden: true }),
  ]
  const tree = buildLayerTree(nodes, strokes, strokeBox)
  assert.equal(tree.totalCount, 7, '两笔同 groupId 应聚合成 1 个手绘图形行')
  assert.equal(tree.hiddenCount, 2, '仅统计自身 ownHidden：outer 与 s3')

  // 顶层按 Z-order 自顶向下：s3 -> alone -> outer
  assert.deepEqual(tree.roots.map(r => r.id), ['s3', 'alone', 'outer'])
  assert.equal(tree.roots[0].canMoveUp, false)
  assert.equal(tree.roots[0].canMoveDown, true)

  const outer = tree.roots.find(r => r.id === 'outer')
  assert.equal(outer.ownHidden, true)
  assert.equal(outer.effectiveHidden, true)
  assert.equal(outer.descendantCount, 4, '包含 c2、inner、c1、sketch-1')
  assert.deepEqual(outer.children.map(c => c.id), ['c2', 'inner'])

  const inner = outer.children.find(c => c.id === 'inner')
  assert.equal(inner.folded, true)
  assert.equal(inner.ownHidden, false)
  assert.equal(inner.hiddenByAncestor, true)
  assert.equal(inner.effectiveHidden, true)
  assert.deepEqual(inner.children.map(c => c.id), ['sketch-1', 'c1'])
  const sketch = inner.children[0]
  assert.equal(sketch.kind, 'ink')
  assert.deepEqual(sketch.ids, ['s1', 's2'])
  assert.equal(sketch.hiddenByAncestor, true)
})

test('左侧图层面板开关、单卡片隐藏持久化、一键全部显示与撤销恢复', () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const studio = mount(root, { title: '图层隐藏.canvas', format: 'canvas' }, core)
  studio.load({
    nodes: [
      { id: 'n1', type: 'text', text: '卡片甲', x: 0, y: 0, width: 200, height: 120 },
      { id: 'n2', type: 'text', text: '卡片乙', x: 320, y: 0, width: 200, height: 120 },
    ],
    edges: [
      { id: 'e1', fromNode: 'n1', toNode: 'n2' },
    ],
    runeInk: [
      makeStroke('sk1', 20, 180, 120, 180),
    ],
  }, '图层隐藏.canvas', 'canvas')
  win.flush()

  const all = () => walk(root)
  const byAction = action => all().find(el => el.dataset?.action === action)
  const panel = all().find(el => String(el.className || '').includes('rc-layers'))
  const nodeEl = id => all().find(el => el.dataset?.key === id)
  const edgeEls = () => all().filter(el => el.dataset?.edge)

  // 1. 默认收起，点击左上角 layers 按钮展开，再按 Alt+L 收起并重新打开
  assert.equal(panel.hidden, true, '左侧图层面板默认收起')
  byAction('layers').onclick?.()
  win.flush()
  assert.equal(panel.hidden, false, '点击图层按钮应展开面板')

  root.dispatch('keydown', { key: 'l', altKey: true })
  win.flush()
  assert.equal(panel.hidden, true, 'Alt+L 应收起面板')

  root.dispatch('keydown', { key: 'l', altKey: true })
  win.flush()
  assert.equal(panel.hidden, false, '再次 Alt+L 应展开面板')

  // 2. 点击卡片甲的眼睛按钮 -> 持久化写入 runeHidden，节点与关联连线隐藏
  const hideN1 = byAction('layer-hide-n1')
  assert.ok(hideN1, '面板内应渲染 n1 眼睛按钮')
  hideN1.onclick({ stopPropagation() {} })
  win.flush()

  let saved = studio.serialize()
  assert.equal(saved.nodes.find(n => n.id === 'n1').runeHidden, true)
  assert.equal(nodeEl('n1')?.hidden, true, '隐藏后的卡片应标记 hidden = true')
  assert.equal(edgeEls().length, 0, '连向显式隐藏卡片的连线应一并隐藏')
  assert.equal(byAction('layers-show-all').hidden, false, '有隐藏图层时应展示「全部显示」按钮')

  // 3. 隐藏自由笔迹 sk1 -> stroke.hidden = true
  byAction('layer-hide-sk1').onclick({ stopPropagation() {} })
  win.flush()
  saved = studio.serialize()
  assert.equal(saved.runeInk[0].hidden, true)

  // 4. 筛选胶囊切换「已隐藏」仅显示隐藏项
  byAction('layers-filter-hidden').onclick()
  win.flush()
  const hiddenRows = all().filter(el => el.dataset?.layerId)
  assert.deepEqual(hiddenRows.map(r => r.dataset.layerId), ['sk1', 'n1'])

  // 5. 点击「全部显示」恢复所有节点与笔迹，且支持 Ctrl+Z 撤销
  byAction('layers-show-all').onclick()
  win.flush()
  saved = studio.serialize()
  assert.equal(saved.nodes.find(n => n.id === 'n1').runeHidden, undefined)
  assert.equal(saved.runeInk[0].hidden, undefined)
  assert.equal(nodeEl('n1')?.hidden, false, '恢复后卡片应重新显示')
  assert.equal(edgeEls().length, 1, '恢复后关联连线应重新显示')

  studio.action('undo')
  win.flush()
  saved = studio.serialize()
  assert.equal(saved.nodes.find(n => n.id === 'n1').runeHidden, true)
  assert.equal(saved.runeInk[0].hidden, true)
  studio.destroy()
})

test('群组折叠持久化（顺带隐藏组内卡片与笔迹、代理外部连线、重加载保留、双击定位自动展开与层级调整）', () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const studio = mount(root, { title: '群组折叠.canvas', format: 'canvas' }, core)
  studio.load({
    nodes: [
      { id: 'g1', type: 'group', label: '核心模块', x: 0, y: 0, width: 420, height: 300 },
      { id: 'a', type: 'text', text: '组内甲', x: 24, y: 60, width: 150, height: 90 },
      { id: 'b', type: 'text', text: '组内乙', x: 220, y: 60, width: 150, height: 90 },
      { id: 'ext', type: 'text', text: '外部节点', x: 560, y: 80, width: 160, height: 90 },
    ],
    edges: [
      { id: 'e-in', fromNode: 'a', toNode: 'b' },
      { id: 'e-out', fromNode: 'ext', toNode: 'a' },
    ],
    runeInk: [
      makeStroke('ink-in', 40, 200, 180, 200),
      makeStroke('ink-out', 580, 220, 680, 220),
    ],
  }, '群组折叠.canvas', 'canvas')
  win.flush()

  const all = () => walk(root)
  const byAction = action => all().find(el => el.dataset?.action === action)
  const nodeEl = id => all().find(el => el.dataset?.key === id)
  const edgeIds = () => all().filter(el => el.dataset?.edge).map(el => el.dataset.edge)

  // 打开图层面板并点击 g1 折叠三角
  studio.action('layers')
  win.flush()
  byAction('layer-fold-g1').onclick({ stopPropagation() {} })
  win.flush()

  // 1. 持久化写入 runeGroupFolded: true，收起为 40px 标题条，组内卡片隐藏，跨组连线保留代理，组内连线隐藏
  const savedFolded = studio.serialize()
  assert.equal(savedFolded.nodes.find(n => n.id === 'g1').runeGroupFolded, true)
  assert.equal(nodeEl('a')?.hidden, true, '折叠群组应顺带隐藏组内子卡片 a')
  assert.equal(nodeEl('b')?.hidden, true, '折叠群组应顺带隐藏组内子卡片 b')
  assert.equal(nodeEl('g1')?.hidden, false, '群组标题条本身保持可见')
  assert.equal(nodeEl('g1').style.height, '40px', '折叠后的群组应收缩为 40px 标题条')
  assert.ok(all().some(el => String(el.className || '').includes('rc-fold-count') && el.textContent.includes('3')), '标题栏应显示隐藏项数量徽章（2 卡片 + 1 笔迹）')
  assert.deepEqual(edgeIds(), ['e-out'], '组内连线隐藏，跨组外部连线代理到折叠群组保持可见')

  // 2. 重新加载保存后的 JSON，群组折叠态自动恢复生效
  studio.load(savedFolded, '群组折叠.canvas', 'canvas')
  win.flush()
  assert.equal(nodeEl('a')?.hidden, true, '重载文档后折叠群组内部卡片仍保持隐藏')
  assert.equal(nodeEl('g1').style.height, '40px')
  assert.deepEqual(edgeIds(), ['e-out'])

  // 3. 在图层面板搜索组内卡片 a 并双击定位 -> 自动展开外层折叠群组
  const input = all().find(el => String(el.className || '').includes('rc-ly-input'))
  input.value = '组内甲'
  input.oninput()
  win.flush()
  const selA = byAction('layer-select-a')
  assert.ok(selA, '搜索过滤时应能检索并展示折叠群组内的匹配子卡片')
  selA.ondblclick({ stopPropagation() {} })
  win.flush()
  assert.equal(studio.serialize().nodes.find(n => n.id === 'g1').runeGroupFolded, undefined, '双击定位折叠组内子卡片应自动展开群组')
  assert.equal(nodeEl('a')?.hidden, false, '展开后组内子卡片恢复可见')
  assert.equal(edgeIds().length, 2, '展开后组内与跨组连线均恢复')

  // 清空搜索词
  input.value = ''
  input.oninput()
  win.flush()

  // 4. 点击群组眼睛按钮隐藏整个群组 -> 群组、子卡片与所有关联连线均隐藏
  byAction('layer-hide-g1').onclick({ stopPropagation() {} })
  win.flush()
  assert.equal(nodeEl('g1')?.hidden, true)
  assert.equal(nodeEl('a')?.hidden, true)
  assert.equal(nodeEl('b')?.hidden, true)
  assert.equal(edgeIds().length, 0, '群组显式隐藏时，连向组内卡片的外部连线也应一并隐藏')

  // 撤销隐藏群组
  studio.action('undo')
  win.flush()
  assert.equal(nodeEl('g1')?.hidden, false)
  assert.equal(nodeEl('a')?.hidden, false)

  // 5. 图层面板调整卡片层级（把 a 上移到 b 之上）并验证可撤销
  const orderBefore = studio.serialize().nodes.map(n => n.id)
  assert.ok(orderBefore.indexOf('a') < orderBefore.indexOf('b'))
  byAction('layer-up-a').onclick({ stopPropagation() {} })
  win.flush()
  const orderAfter = studio.serialize().nodes.map(n => n.id)
  assert.ok(orderAfter.indexOf('a') > orderAfter.indexOf('b'), '上移一层应把 a 移至 b 之后（更上层）')

  studio.action('undo')
  win.flush()
  assert.deepEqual(studio.serialize().nodes.map(n => n.id), orderBefore)
  studio.destroy()
})
