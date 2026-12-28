// node --test tests/mindmap.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeCollapsedState,
  createChildNode,
  createFloatingNode,
  createSiblingNode,
  deleteMindmapNode,
  exportMindmapToMarkdown,
  layoutMindmapTree,
  navigateMindmap,
  reorderSibling,
  splitMarkdownToMindmap,
  syncMindmapAfterDrag,
  toggleNodeCollapse,
} from '../web/mindmap.js'
import { mount } from '../web/studio.js'
import { createCore } from '../web/core.js'

const core = await createCore()

function overlaps(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

test('五向脑图布局（LR / RL / BI / TB / BT）均保持根节点不动、无重叠且修正边方向', () => {
  const base = {
    nodes: [
      { id: 'r', type: 'text', x: 500, y: 400, width: 200, height: 80, text: '中心主题' },
      { id: 'a', type: 'text', x: 500, y: 400, width: 220, height: 90, text: '分支 A' },
      { id: 'b', type: 'text', x: 500, y: 400, width: 180, height: 110, text: '分支 B' },
      { id: 'c', type: 'text', x: 500, y: 400, width: 210, height: 70, text: '分支 C' },
      { id: 'a1', type: 'text', x: 500, y: 400, width: 160, height: 60, text: 'A-1' },
      { id: 'a2', type: 'text', x: 500, y: 400, width: 160, height: 60, text: 'A-2' },
    ],
    edges: [
      { id: 'e1', fromNode: 'r', toNode: 'a' },
      { id: 'e2', fromNode: 'r', toNode: 'b' },
      { id: 'e3', fromNode: 'r', toNode: 'c' },
      { id: 'e4', fromNode: 'a', toNode: 'a1' },
      { id: 'e5', fromNode: 'a', toNode: 'a2' },
    ],
  }

  for (const direction of ['LR', 'RL', 'BI', 'TB', 'BT']) {
    const out = layoutMindmapTree(core, base, 'r', { direction, horizontalGap: 160, verticalGap: 32 })
    const byId = new Map(out.nodes.map(n => [n.id, n]))
    assert.equal(byId.get('r').x, 500, `${direction} 根节点 X 不变`)
    assert.equal(byId.get('r').y, 400, `${direction} 根节点 Y 不变`)

    // 任意两节点不能重叠
    for (let i = 0; i < out.nodes.length; i++) {
      for (let j = i + 1; j < out.nodes.length; j++) {
        assert.equal(overlaps(out.nodes[i], out.nodes[j]), false, `${direction}: ${out.nodes[i].id} 与 ${out.nodes[j].id} 不应重叠`)
      }
    }

    if (direction === 'LR') {
      assert.ok(byId.get('a').x > byId.get('r').x + byId.get('r').width)
      assert.ok(byId.get('a1').x > byId.get('a').x + byId.get('a').width)
      assert.equal(out.edges[0].fromSide, 'right')
      assert.equal(out.edges[0].toSide, 'left')
    } else if (direction === 'RL') {
      assert.ok(byId.get('a').x + byId.get('a').width < byId.get('r').x)
      assert.equal(out.edges[0].fromSide, 'left')
      assert.equal(out.edges[0].toSide, 'right')
    } else if (direction === 'TB') {
      assert.ok(byId.get('a').y > byId.get('r').y + byId.get('r').height)
      assert.equal(out.edges[0].fromSide, 'bottom')
      assert.equal(out.edges[0].toSide, 'top')
    } else if (direction === 'BT') {
      assert.ok(byId.get('a').y + byId.get('a').height < byId.get('r').y)
      assert.equal(out.edges[0].fromSide, 'top')
      assert.equal(out.edges[0].toSide, 'bottom')
    } else if (direction === 'BI') {
      const sides = new Set(out.edges.filter(e => e.fromNode === 'r').map(e => e.fromSide))
      assert.equal(sides.has('left'), true, '双向脑图应包含左侧分支')
      assert.equal(sides.has('right'), true, '双向脑图应包含右侧分支')
    }
  }
})

test('向下切换左右布局时，按旧轴保留不同高度兄弟卡片的顺序并重算间距', () => {
  const node = (id, x, height) => ({ id, type: 'text', x, y: 50, width: 120, height, text: id })
  const base = {
    nodes: [node('root', 0, 80), node('left', -180, 230), node('right', 180, 70)],
    edges: [
      { id: 'a', fromNode: 'root', toNode: 'left' },
      { id: 'b', fromNode: 'root', toNode: 'right' },
    ],
  }
  const layout = (board, direction) => layoutMindmapTree(core, board, 'root', {
    direction, horizontalGap: 145, verticalGap: 31,
  })
  const down = layout(base, 'TB')
  // 纵向拖动第一张卡后，旧 Y 轴不能取代原先的左右顺序。
  const nudged = { ...down, nodes: down.nodes.map(n => n.id === 'left' ? { ...n, y: n.y + 28 } : n) }
  for (const direction of ['LR', 'RL']) {
    const next = layout(nudged, direction)
    const [root, first, second] = next.nodes
    assert.equal(second.y - (first.y + first.height), 31)
    assert.equal(direction === 'LR' ? first.x - root.x - root.width : root.x - first.x - first.width, 145)
    assert.deepEqual(layout(next, 'TB').nodes, down.nodes)
  }
  const both = layout(down, 'BI')
  assert.deepEqual(both.edges.map(edge => edge.fromSide), ['right', 'left'])
})

test('环路安全、折叠隐藏与计数、兄弟重排与删除焦点交接', () => {
  const board = {
    nodes: [
      { id: 'r', type: 'text', x: 0, y: 0, width: 200, height: 80, text: '根' },
      { id: 'c1', type: 'text', x: 380, y: -60, width: 200, height: 80, text: '子1' },
      { id: 'c2', type: 'text', x: 380, y: 60, width: 200, height: 80, text: '子2' },
      { id: 'g1', type: 'text', x: 760, y: -60, width: 200, height: 80, text: '孙1' },
    ],
    edges: [
      { id: 'e1', fromNode: 'r', fromSide: 'right', toNode: 'c1', toSide: 'left' },
      { id: 'e2', fromNode: 'r', fromSide: 'right', toNode: 'c2', toSide: 'left' },
      { id: 'e3', fromNode: 'c1', fromSide: 'right', toNode: 'g1', toSide: 'left' },
      { id: 'cycle', fromNode: 'g1', toNode: 'r' }, // 故意引入环路测试免疫能力
    ],
  }

  const collapsed = toggleNodeCollapse(core, board, 'c1', { direction: 'LR', autoLayout: true })
  assert.equal(collapsed.collapsed, true)
  const state = computeCollapsedState(core, collapsed.board)
  assert.equal(state.hidden.get('g1'), 'c1')
  assert.equal(state.counts.get('c1'), 1)
  assert.equal(state.hidden.has('c2'), false)

  // 交换兄弟顺序：将 c2 上移至 c1 之前
  const reordered = reorderSibling(core, board, 'c2', -1, { direction: 'LR', autoLayout: true })
  assert.ok(reordered)
  const c1 = reordered.nodes.find(n => n.id === 'c1')
  const c2 = reordered.nodes.find(n => n.id === 'c2')
  assert.ok(c2.y < c1.y, '上移后 c2 应在 c1 之上')

  // 删除 c1 应自动将焦点交回相邻兄弟 c2
  const deleted = deleteMindmapNode(core, board, 'c1', { direction: 'LR', autoLayout: true })
  assert.equal(deleted.nextFocus, 'c2')
  assert.equal(deleted.board.nodes.some(n => n.id === 'c1'), false)
})

test('多级 Markdown 标题拆分脑图（忽略代码块）与 Markdown 大纲导出', () => {
  const md = [
    '# 第一章 背景',
    '核心上下文说明',
    '```python',
    '# 这不是标题，只是注释',
    'print(1)',
    '```',
    '## 1.1 现状',
    '### 细节 A',
    '## 1.2 目标',
    '# 第二章 方案',
  ].join('\n')

  const board = { nodes: [{ id: 'src', type: 'text', x: 0, y: 0, width: 240, height: 100, text: md }], edges: [] }
  const split = splitMarkdownToMindmap(core, board, 'src', md, { enabled: true, direction: 'LR' })
  assert.equal(split.addedIds.length, 5)
  assert.equal(split.board.edges.length, 5)
  assert.ok(split.board.nodes.every(n => !String(n.text || '').startsWith('# 这不是标题')))

  const outline = exportMindmapToMarkdown(core, split.board, 'src')
  assert.ok(outline.includes('第一章 背景'))
  assert.ok(outline.includes('  - 1.1 现状'))
  assert.ok(outline.includes('    - 细节 A'))
  assert.ok(outline.includes('- 第二章 方案'))
})

test('树内与空间方向导航、浮动节点及四向覆盖子节点', () => {
  const base = { nodes: [{ id: 'root', type: 'text', x: 0, y: 0, width: 220, height: 80, text: 'Root' }], edges: [] }
  const r1 = createChildNode(core, base, 'root', { enabled: true, direction: 'LR' })
  const r2 = createSiblingNode(core, r1.board, r1.createdId, { enabled: true, direction: 'LR' })
  const r3 = createFloatingNode(core, r2.board, 'root', 'left', { direction: 'LR' })
  assert.equal(r2.board.nodes.length, 3)
  assert.equal(r3.board.nodes.length, 4)
  assert.equal(r3.board.edges.length, 2, '浮动节点不应生成连线')

  assert.equal(navigateMindmap(core, r2.board, 'root', 'right'), r1.createdId)
  assert.equal(navigateMindmap(core, r2.board, r1.createdId, 'left'), 'root')
  assert.equal(navigateMindmap(core, r2.board, r1.createdId, 'down'), r2.createdId)
  assert.equal(navigateMindmap(core, r2.board, r2.createdId, 'up'), r1.createdId)
  assert.equal(navigateMindmap(core, r3.board, 'root', 'left'), r3.createdId)
})

test('studio 集成：Tab/Enter/短按Space/Alt+方向/Ctrl+方向/Ctrl+Shift+方向/Ctrl+//Alt+M 全链路与可撤销', async t => {
  class Element {
    childNodes = []
    value = ''
    style = { setProperty(k, v) { this[k] = v }, removeProperty(k) { delete this[k] } }
    dataset = {}
    attrs = {}
    classList = (() => {
      const set = new Set()
      return {
        add(...xs) { for (const x of xs) set.add(x) },
        remove(...xs) { for (const x of xs) set.delete(x) },
        toggle(x, on) { if (on === undefined) set.has(x) ? set.delete(x) : set.add(x); else if (on) set.add(x); else set.delete(x) },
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
    remove() { if (!this.parentNode) return; const l = this.parentNode.childNodes; l.splice(l.indexOf(this), 1); this.parentNode = null }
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
    dispatch(k, ev = {}) { for (const fn of this.listeners[k] || []) fn({ type: k, target: this, preventDefault() {}, stopPropagation() {}, ...ev }) }
    contains(node) { return this === node || this.childNodes.some(c => c.contains?.(node)) }
    focus() { this.ownerDocument.activeElement = this }
    select() {}
    blur() { this.ownerDocument.activeElement = null }
    setPointerCapture() {}
    closest(sel) {
      if (sel?.includes('data-mm-collapse') && this.dataset?.mmCollapse) return this
      return null
    }
    getBoundingClientRect() { return { left: 0, top: 0, width: 1320, height: 840 } }
  }

  const frames = new Map()
  let nextId = 0
  const copied = []
  const win = {
    performance, ResizeObserver: class { observe() {} disconnect() {} }, AbortController,
    setTimeout, clearTimeout,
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
  const root = Object.assign(new Element(doc, 'root'), { clientWidth: 1320, clientHeight: 840 })
  const ui = mount(root, { copyText: async text => { copied.push(text) } }, core)
  t.after(() => ui.destroy())
  const stage = root.childNodes.find(n => n.className === 'rc-stage')
  const flush = () => {
    for (let i = 0; frames.size && i < 64; i++) {
      const list = [...frames.values()]
      frames.clear()
      for (const fn of list) fn(i * 16 + 1)
    }
  }
  const fireKey = (type, ev) => { root.dispatch(type, ev); flush() }

  ui.load({ nodes: [{ id: 'root', type: 'text', x: 0, y: 0, width: 240, height: 84, text: '中心' }], edges: [] })
  flush()

  // 点击选中根节点
  stage.dispatch('pointerdown', { pointerId: 1, timeStamp: 10, clientX: 660, clientY: 420, pointerType: 'mouse', button: 0 })
  stage.dispatch('pointerup', { pointerId: 1, timeStamp: 20, clientX: 660, clientY: 420, pointerType: 'mouse', button: 0 })
  flush()

  // Alt+M 开启脑图模式
  fireKey('keydown', { key: 'm', altKey: true })
  assert.equal(ui.serialize().runeMindmap.enabled, true)

  // Tab 创建子节点并立即进入编辑态
  fireKey('keydown', { key: 'Tab' })
  assert.equal(ui.serialize().nodes.length, 2)
  assert.equal(ui.serialize().edges.length, 1)
  assert.equal(doc.activeElement?.className, 'rc-note', '按 Tab 建子节点后应自动进入文本编辑')

  // 退出编辑后，按 Enter 在有父节点时直接建兄弟节点
  ui.flushEdit(); flush()
  fireKey('keydown', { key: 'Enter' })
  assert.equal(ui.serialize().nodes.length, 3)
  assert.equal(ui.serialize().edges.length, 2)
  assert.equal(doc.activeElement?.className, 'rc-note', '按 Enter 建兄弟节点后应自动进入文本编辑')

  // 退出编辑，Alt+Left 导航回根节点，短按 Space 进入编辑
  ui.flushEdit(); flush()
  fireKey('keydown', { key: 'ArrowLeft', altKey: true })
  fireKey('keydown', { key: ' ' })
  fireKey('keyup', { key: ' ' })
  assert.equal(doc.activeElement?.className, 'rc-note', '短按 Space 应进入编辑态')

  // 退出编辑，Ctrl+/ 折叠根节点子树，验证 JSON Canvas 序列化保留 collapsed: true 且往返合法
  ui.flushEdit(); flush()
  fireKey('keydown', { key: '/', ctrlKey: true })
  const folded = ui.serialize()
  assert.equal(folded.nodes.find(n => n.id === 'root').collapsed, true)
  const roundtrip = JSON.parse(core.stringifyCanvas(folded))
  assert.equal(roundtrip.nodes.find(n => n.id === 'root').collapsed, true)

  // 再按 Ctrl+/ 展开，按 Ctrl+Shift+ArrowUp 在上方创建子节点
  fireKey('keydown', { key: '/', ctrlKey: true })
  assert.equal(ui.serialize().nodes.find(n => n.id === 'root').collapsed, undefined)
  fireKey('keydown', { key: 'ArrowUp', ctrlKey: true, shiftKey: true })
  assert.equal(ui.serialize().nodes.length, 4)
  assert.equal(ui.serialize().edges.at(-1).fromSide, 'top')

  // 退出编辑，Ctrl+ArrowLeft 创建浮动节点
  ui.flushEdit(); flush()
  fireKey('keydown', { key: 'ArrowLeft', ctrlKey: true })
  assert.equal(ui.serialize().nodes.length, 5)
  assert.equal(ui.serialize().edges.length, 3)

  // 导出脑图 Markdown 大纲
  ui.flushEdit(); flush()
  await ui.action('mindmap-export-md')
  assert.equal(copied.length, 1)
  assert.ok(copied[0].includes('# 中心'))

  // Undo 可完整回退
  await ui.action('undo'); flush()
  assert.equal(ui.serialize().nodes.length, 4)

  // Ctrl+\ 隐藏界面（支持反斜杠及中文输入法 `、` / code: Backslash），右下角恢复按钮显现并可点击恢复
  assert.equal(root.classList.contains('rc-ui-hidden'), false)
  fireKey('keydown', { key: '\\', ctrlKey: true, code: 'Backslash' })
  assert.equal(root.classList.contains('rc-ui-hidden'), true)
  const restoreBtn = root.childNodes.find(n => String(n.className || '').includes('rc-ui-restore'))
  assert.ok(restoreBtn && !restoreBtn.hidden, '隐藏界面后应显示角落恢复按钮')
  restoreBtn.onclick?.()
  flush()
  assert.equal(root.classList.contains('rc-ui-hidden'), false)
  assert.equal(restoreBtn.hidden, true)

  // 中文键位（`、` + Backslash）同样生效，且隐藏态按 Ctrl+F 搜索时自动恢复界面
  fireKey('keydown', { key: '、', ctrlKey: true, code: 'Backslash' })
  assert.equal(root.classList.contains('rc-ui-hidden'), true)
  fireKey('keydown', { key: 'f', ctrlKey: true })
  assert.equal(root.classList.contains('rc-ui-hidden'), false)
})

test('双向脑图拖动卡片跨过中心后自动翻边与子树翻转，并保留整理后的左右归属', () => {
  const board = {
    nodes: [
      { id: 'root', type: 'text', x: 400, y: 300, width: 200, height: 80, text: '中心' },
      { id: 'b1', type: 'text', x: 80, y: 300, width: 180, height: 72, text: '拖到左侧的右分支' },
      { id: 'g1', type: 'text', x: 340, y: 300, width: 160, height: 64, text: '孙节点' },
    ],
    edges: [
      { id: 'e1', fromNode: 'root', fromSide: 'right', toNode: 'b1', toSide: 'left' },
      { id: 'e2', fromNode: 'b1', fromSide: 'right', toNode: 'g1', toSide: 'left' },
    ],
  }
  const cfg = { enabled: true, direction: 'BI', autoLayout: true }
  const next = syncMindmapAfterDrag(core, board, ['b1', 'g1'], cfg, { reparented: false })
  assert.notEqual(next, board)
  const e1 = next.edges.find(e => e.id === 'e1')
  const e2 = next.edges.find(e => e.id === 'e2')
  assert.equal(e1.fromSide, 'left')
  assert.equal(e1.toSide, 'right')
  assert.equal(e2.fromSide, 'left')
  assert.equal(e2.toSide, 'right')
  const b1 = next.nodes.find(n => n.id === 'b1')
  const g1 = next.nodes.find(n => n.id === 'g1')
  assert.ok(g1.x + g1.width <= b1.x, '孙节点应同步展开到左侧')

  // 保留侧别整理后不弹回右侧
  const laid = layoutMindmapTree(core, next, 'root', cfg, { preserveSides: true })
  assert.equal(laid.edges.find(e => e.id === 'e1').fromSide, 'left')
})
