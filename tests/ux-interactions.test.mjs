// node --test tests/ux-interactions.test.mjs
import './env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { installGestures } from '../web/ui/gestures.js'
import { Camera } from '../web/ui/geometry.js'
import { createView } from '../web/ui/view.js'
import { createCore } from '../web/core.js'
import { createNote } from '../web/notes.js'
import { mount } from '../web/studio.js'
import {
  applyFolderSuggestion,
  attachPathSuggest,
  listVaultFolders,
  matchFolders,
} from '../obsidian/path-suggest.js'

const core = await createCore()

function makeDom({ queuedRaf = false } = {}) {
  const frames = new Map()
  let nextRaf = 1
  const mkClassList = () => {
    const set = new Set()
    return {
      add(...xs) { for (const x of xs) set.add(x) },
      remove(...xs) { for (const x of xs) set.delete(x) },
      toggle(x, on) { if (on === undefined) set.has(x) ? set.delete(x) : set.add(x); else if (on) set.add(x); else set.delete(x) },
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
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set())
        this.listeners.get(type).add(fn)
      },
      removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn) },
      dispatch(type, extra = {}) {
        const ev = {
          type,
          target: extra.target || this,
          button: 0,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
          timeStamp: 100,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true },
          stopPropagation() {},
          ...extra,
        }
        for (const fn of [...(this.listeners.get(type) || [])]) fn(ev)
        return ev
      },
      closest(sel) {
        let cur = this
        while (cur) {
          if (sel.includes('[data-interactive]') && cur.dataset?.interactive !== undefined) return cur
          if (sel.includes('[data-edge]') && cur.dataset?.edge != null) return cur
          if (sel.includes('.rc-node') && String(cur.className || '').includes('rc-node')) return cur
          cur = cur.parentNode
        }
        return null
      },
      contains(other) {
        let cur = other
        while (cur) { if (cur === this) return true; cur = cur.parentNode }
        return false
      },
      getBoundingClientRect() { return { left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700 } },
      focus() { doc.activeElement = this },
      blur() { if (doc.activeElement === this) doc.activeElement = doc.body },
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b },
      querySelector() { return null },
    }
    return el
  }
  const winListeners = new Map()
  const win = {
    AbortController,
    performance: { now: () => 100 },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(fn) {
      if (!queuedRaf) { fn(16); return 1 }
      const id = nextRaf++
      frames.set(id, fn)
      return id
    },
    cancelAnimationFrame(id) { frames.delete(id) },
    flush() {
      for (let i = 0; i < 8 && frames.size; i++) {
        const list = [...frames.values()]
        frames.clear()
        for (const fn of list) fn(16)
      }
    },
    setTimeout,
    clearTimeout,
    getSelection: () => null,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    dispatch(type, extra = {}) {
      for (const fn of [...(winListeners.get(type) || [])]) fn(extra)
    },
  }
  const doc = {
    defaultView: win,
    body: null,
    activeElement: null,
    hidden: false,
    createElement: create,
    createElementNS: (_, name) => create(name),
    createDocumentFragment: () => create('fragment'),
    createTextNode: text => ({ nodeType: 3, textContent: text, length: text.length }),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener() {},
    removeEventListener() {},
  }
  doc.body = create('body')
  doc.activeElement = doc.body
  return { doc, win }
}

function createGestureHarness(nodes, edges = [], { mindmap = false } = {}) {
  const { doc } = makeDom()
  const stage = doc.createElement('div')
  const s = {
    preferences: { gridSnap: false, smartGuides: true, snapObjects: true, guideTolerance: 6, snapPorts: true },
    board: { nodes, edges, runeMindmap: { enabled: mindmap } },
    camera: new Camera(),
    w: 1000,
    h: 700,
    tool: 'select',
    color: '#22675e',
    width: 4,
    opacity: 1,
    selected: new Set(),
    selectedInk: new Set(),
    edge: null,
    active: null,
    hovered: null,
    hidden: new Map(),
    collapsed: new Map(),
    get nodes() { return this.board.nodes || [] },
    get edges() { return this.board.edges || [] },
    get strokes() { return this.board.runeInk || [] },
    display(n) { return n },
  }
  const stack = []
  const view = {
    stage,
    ink: { hit: () => null, cursor() {}, bounds: () => ({ x: 0, y: 0, width: 0, height: 0 }) },
    blur() {},
    hit(p) {
      for (let i = s.nodes.length - 1; i >= 0; i--) {
        const n = s.nodes[i]
        if (s.hidden.has(n.id)) continue
        if (p.x >= n.x && p.y >= n.y && p.x <= n.x + n.width && p.y <= n.y + n.height) return n
      }
      return null
    },
    getCurve() { return null },
  }
  const ac = new AbortController()
  const gesture = installGestures(s, view, {
    clear() { s.selected.clear(); s.selectedInk.clear(); s.edge = null },
    hideMenu() {},
    repaint() {},
    commit(before) { stack.push(before) },
    members: () => new Set(s.selected),
    mindmapEnabled: () => Boolean(s.board.runeMindmap?.enabled),
  }, ac.signal)
  let t = 0
  const fire = (type, x, y, dataset = {}, extra = {}) => stage.dispatch(type, {
    clientX: x,
    clientY: y,
    timeStamp: t += 20,
    target: { dataset, closest: () => null },
    ...extra,
  })
  return { s, stack, fire, gesture, doc }
}

test('中心对齐修复：奇偶尺寸节点可稳定中心对齐，同轴边缘与中心参考线可同时呈现并带中心点标记', () => {
  // 复现用户截图 2 场景：左节点高 84（中心 y=142），右节点高 157（奇数），右上节点底边 y=64
  const { s, fire, doc } = createGestureHarness([
    { id: 'left', type: 'link', url: 'https://example.invalid', x: 40, y: 100, width: 200, height: 84 },
    { id: 'moving', type: 'link', url: 'https://example.invalid', x: 320, y: 140, width: 233, height: 157 },
    { id: 'topRight', type: 'link', url: 'https://example.invalid', x: 580, y: 0, width: 160, height: 64 },
  ])
  fire('pointerdown', 400, 200)
  // 向上拖动让 moving.y 落到 64（顶边与 topRight 底边 64 对齐，且中心 64+78.5=142.5 与 left 中心 142 仅差 0.5px）
  fire('pointermove', 400, 124)
  assert.equal(s.nodes[1].y, 64)
  assert.ok(s.gesture.guides.y, '应产生 Y 轴参考线')
  const yList = [s.gesture.guides.y, ...(s.gesture.guides.y.extra || [])]
  assert.ok(yList.some(g => g.kind === 'edge' && g.at === 64), '应保留顶边对齐线')
  assert.ok(yList.some(g => g.kind === 'center' && g.at === 142), '应同时展示水平中心对齐线')

  // 仅水平移动（rawY = 0）时，奇偶尺寸节点的中心线依然稳定可见
  fire('pointerup', 400, 124)
  fire('pointerdown', 400, 120)
  fire('pointermove', 430, 120)
  const yHorizontalMove = [s.gesture.guides.y, ...(s.gesture.guides.y?.extra || [])].filter(Boolean)
  assert.ok(yHorizontalMove.some(g => g.kind === 'center' && g.at === 142), '纯水平移动时中心对齐线不应因 0.5px 固有误差消失')

  // 校验真实视图渲染出天蓝色中心参考线与中心圆点标记
  const root = doc.createElement('div')
  const realView = createView(root, s, {}, core, {})
  realView.draw(true)
  const all = el => [el, ...(el.children || []).flatMap(all)]
  const dots = all(realView.world).filter(el => el.attrs?.class === 'rc-guide-center-dot')
  assert.ok(dots.length >= 2, '中心参考线应渲染中心圆点标记')
})

test('Hover 直接显示连线圆点（无需先选中），且滑到端口边缘不闪烁可直接拉线', () => {
  const { s, fire, doc } = createGestureHarness([
    { id: 'a', type: 'link', url: 'https://example.invalid', x: 100, y: 100, width: 120, height: 80 },
    { id: 'b', type: 'link', url: 'https://example.invalid', x: 320, y: 100, width: 120, height: 80 },
  ])
  assert.equal(s.selected.size, 0)
  fire('pointermove', 150, 140)
  assert.equal(s.hovered, 'a')

  // 渲染检查：未选中但 hover 的节点渲染 4 个 .rc-knob.rc-knob-hover，且不渲染 resize 手柄
  const root = doc.createElement('div')
  const realView = createView(root, s, {}, core, {})
  realView.draw(true)
  const all = el => [el, ...(el.children || []).flatMap(all)]
  const hoverKnobs = all(realView.world).filter(el => el.attrs?.class === 'rc-knob rc-knob-hover')
  const resizes = all(realView.world).filter(el => el.attrs?.class === 'rc-resize')
  assert.equal(hoverKnobs.length, 4)
  assert.equal(resizes.length, 0)

  // 指针略移出右边缘 6px（落在圆点外半边），hover 仍保持不闪烁
  fire('pointermove', 226, 140)
  assert.equal(s.hovered, 'a')

  // 直接从 hover 端口拖到 b 建立连线
  fire('pointerdown', 220, 140, { port: 'a', side: 'right' })
  fire('pointermove', 320, 140)
  fire('pointerup', 320, 140)
  assert.equal(s.edges.length, 1)
  assert.deepEqual([s.edges[0].fromNode, s.edges[0].toNode], ['a', 'b'])
})

test('Ctrl/Cmd 与 Shift 均支持点击加选、反选与增量框选', () => {
  const { s, fire } = createGestureHarness([
    { id: 'a', type: 'text', x: 0, y: 0, width: 100, height: 80, text: 'A' },
    { id: 'b', type: 'text', x: 160, y: 0, width: 100, height: 80, text: 'B' },
    { id: 'c', type: 'text', x: 320, y: 0, width: 100, height: 80, text: 'C' },
  ])
  fire('pointerdown', 40, 40)
  fire('pointerup', 40, 40)
  assert.deepEqual([...s.selected], ['a'])

  // Ctrl+点击加选 b
  fire('pointerdown', 200, 40, {}, { ctrlKey: true })
  fire('pointerup', 200, 40, {}, { ctrlKey: true })
  assert.deepEqual([...s.selected].sort(), ['a', 'b'])

  // Meta+点击加选 c
  fire('pointerdown', 360, 40, {}, { metaKey: true })
  fire('pointerup', 360, 40, {}, { metaKey: true })
  assert.deepEqual([...s.selected].sort(), ['a', 'b', 'c'])

  // Ctrl+点击已选 b（未拖动）→ 反选 b
  fire('pointerdown', 200, 40, {}, { ctrlKey: true })
  fire('pointerup', 200, 40, {}, { ctrlKey: true })
  assert.deepEqual([...s.selected].sort(), ['a', 'c'])

  // Shift+框选 b → 保留 a、c 并增量加入 b（Ctrl/Cmd+拖空白已升级为区域拉框创建/截图菜单）
  fire('pointerdown', 150, -10, {}, { shiftKey: true })
  fire('pointermove', 270, 90, {}, { shiftKey: true })
  fire('pointerup', 270, 90, {}, { shiftKey: true })
  assert.deepEqual([...s.selected].sort(), ['a', 'b', 'c'])
})

test('Ctrl+Shift+拖动断开连线：自由画布断全部外部边，脑图模式仅断父边且带走子树（支持途中切键复位）', () => {
  // 1) 自由画布模式：a -> b -> c，Ctrl+Shift+拖动已选节点 b 断开全部外部连线
  const free = createGestureHarness(
    [
      { id: 'a', type: 'text', x: 0, y: 0, width: 100, height: 60, text: 'A' },
      { id: 'b', type: 'text', x: 180, y: 0, width: 100, height: 60, text: 'B' },
      { id: 'c', type: 'text', x: 360, y: 0, width: 100, height: 60, text: 'C' },
    ],
    [
      { id: 'e1', fromNode: 'a', toNode: 'b' },
      { id: 'e2', fromNode: 'b', toNode: 'c' },
    ],
    { mindmap: false }
  )
  free.s.selected.add('b')
  free.fire('pointerdown', 220, 30, {}, { ctrlKey: true, shiftKey: true })
  free.fire('pointermove', 220, 130, {}, { ctrlKey: true, shiftKey: true })
  assert.equal(free.s.gesture.detachEdges.size, 2)
  assert.equal(free.s.nodes[2].y, 0, '自由画布不带走下游节点')
  free.fire('pointerup', 220, 130, {}, { ctrlKey: true, shiftKey: true })
  assert.equal(free.s.edges.length, 0)
  assert.equal(free.s.nodes[1].y, 100)
  assert.equal(free.stack.length, 1, '移动与断线应合并为单次提交')

  // 2) 脑图模式：root -> branch -> leaf，Ctrl+Shift+拖动 branch 仅断父边且带走子树 leaf
  const mm = createGestureHarness(
    [
      { id: 'root', type: 'text', x: 0, y: 0, width: 100, height: 60, text: '根' },
      { id: 'branch', type: 'text', x: 180, y: 0, width: 100, height: 60, text: '分支' },
      { id: 'leaf', type: 'text', x: 360, y: 0, width: 100, height: 60, text: '叶子' },
    ],
    [
      { id: 'e1', fromNode: 'root', toNode: 'branch' },
      { id: 'e2', fromNode: 'branch', toNode: 'leaf' },
    ],
    { mindmap: true }
  )
  mm.s.selected.add('branch')
  mm.fire('pointerdown', 220, 30, {}, { ctrlKey: true, shiftKey: true })
  mm.fire('pointermove', 220, 150, {}, { ctrlKey: true, shiftKey: true })
  assert.deepEqual([...mm.s.gesture.detachEdges], ['e1'], '脑图模式仅断开与父节点的连线')
  assert.equal(mm.s.nodes[2].y, 120, '脑图模式下子树 leaf 随节点一起平移')
  // 若途中松开修饰键，撤销断线预览（脑图模式仍默认携带子树），按 Ctrl+Alt 可单移父节点不带子树
  mm.gesture.syncModifiers({ ctrlKey: false, shiftKey: false })
  assert.equal(mm.s.gesture.detachEdges, null)
  assert.equal(mm.s.nodes[2].y, 120, '脑图模式下普通拖动默认保留子树随行')
  mm.gesture.syncModifiers({ ctrlKey: true, altKey: true })
  assert.equal(mm.s.nodes[2].y, 0, '脑图模式下按住 Ctrl+Alt 仅单移父节点不带子树')
  // 再次按下 Ctrl+Shift 并松手提交
  mm.gesture.syncModifiers({ ctrlKey: true, shiftKey: true, altKey: false })
  assert.equal(mm.s.nodes[2].y, 120)
  mm.fire('pointerup', 220, 150, {}, { ctrlKey: true, shiftKey: true })
  assert.deepEqual(mm.s.edges.map(e => e.id), ['e2'], '保留子树边 e2，仅移除父边 e1')
  assert.equal(mm.s.nodes[1].y, 120)
  assert.equal(mm.s.nodes[2].y, 120)
})

test('Ctrl/Cmd+拖动自动连线到附近节点：自由画布新建连线，脑图模式防成环并改接父节点', () => {
  // 1) 自由画布：拖动节点 b 靠近 a（<= 140px）自动连线
  const free = createGestureHarness([
    { id: 'a', type: 'text', x: 0, y: 0, width: 100, height: 60, text: '目标卡片' },
    { id: 'b', type: 'text', x: 400, y: 0, width: 100, height: 60, text: '拖动卡片' },
  ])
  free.fire('pointerdown', 450, 30, {}, { ctrlKey: true })
  free.fire('pointermove', 200, 30, {}, { ctrlKey: true })
  assert.equal(free.s.gesture.autoLink?.targetId, 'a')
  free.fire('pointerup', 200, 30, {}, { ctrlKey: true })
  assert.equal(free.s.edges.length, 1)
  assert.deepEqual([free.s.edges[0].fromNode, free.s.edges[0].toNode], ['a', 'b'])

  // 2) 脑图模式：root -> branch -> leaf + other，Ctrl+拖动 branch 靠近 other 改接父节点且带走 leaf
  const mm = createGestureHarness(
    [
      { id: 'root', type: 'text', x: 0, y: 0, width: 100, height: 60, text: '旧根' },
      { id: 'branch', type: 'text', x: 200, y: 0, width: 100, height: 60, text: '分支' },
      { id: 'leaf', type: 'text', x: 360, y: 0, width: 100, height: 60, text: '叶子' },
      { id: 'other', type: 'text', x: 0, y: 240, width: 100, height: 60, text: '新父节点' },
    ],
    [
      { id: 'e1', fromNode: 'root', toNode: 'branch' },
      { id: 'e2', fromNode: 'branch', toNode: 'leaf' },
    ],
    { mindmap: true }
  )
  mm.fire('pointerdown', 240, 30, {}, { ctrlKey: true })
  mm.fire('pointermove', 190, 270, {}, { ctrlKey: true })
  assert.equal(mm.s.gesture.autoLink?.targetId, 'other')
  assert.deepEqual([...mm.s.gesture.autoLink.replaceEdgeIds], ['e1'])
  assert.equal(mm.s.nodes[2].y, 240, '改接拖动时子树随行')
  mm.fire('pointerup', 190, 270, {}, { ctrlKey: true })
  assert.equal(mm.s.edges.some(e => e.id === 'e1'), false, '旧父边被替换')
  assert.ok(mm.s.edges.some(e => e.id === 'e2'), '子树边保留')
  assert.ok(mm.s.edges.some(e => e.fromNode === 'other' && e.toNode === 'branch'), '已建立新父边')
})

test('颜色与笔触面板展开后点击画布空白处自动关闭，面板内选色不误关', () => {
  const { doc } = makeDom()
  const root = doc.createElement('div')
  const studio = mount(root, { title: '测试.canvas', format: 'canvas' }, core)
  const all = el => [el, ...(el.children || []).flatMap(all)]
  const nodes = all(root)
  const paletteBtn = nodes.find(el => el.dataset?.action === 'palette')
  const palettePane = nodes.find(el => String(el.className || '').includes('rc-colors'))
  const swatch = nodes.find(el => el.dataset?.action === 'color-1')
  const stage = nodes.find(el => String(el.className || '').includes('rc-stage'))

  paletteBtn.onclick()
  assert.equal(palettePane.hidden, false, '点击颜色按钮应展开颜色与笔触面板')

  swatch.onclick()
  assert.equal(palettePane.hidden, false, '在面板内点击预设色块不应关闭面板')

  stage.dispatch('pointerdown', { clientX: 80, clientY: 80, target: stage })
  assert.equal(palettePane.hidden, true, '点击画布空白处应自动关闭颜色与笔触面板')
  studio.destroy()
})

test('编辑态 Enter 键位自定义：支持默认换行、Enter 结束编辑 + Shift+Enter 换行', () => {
  const { doc } = makeDom()
  let finishMode = false
  let blurCount = 0
  let latest = 'hello'
  const parent = doc.createElement('div')
  const note = createNote(parent, latest, {
    core,
    shouldEnterFinish: () => finishMode,
    onChange: v => { latest = v },
    onBlur: () => { blurCount++ },
  })
  const noteRoot = parent.children[0]
  // 提供简易光标选区以供 insert 测试
  doc.defaultView.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: true,
    anchorNode: noteRoot,
    anchorOffset: 0,
    focusNode: noteRoot,
    focusOffset: 0,
    setBaseAndExtent() {},
    getRangeAt: () => ({ cloneRange: () => ({ collapse() {}, getBoundingClientRect: () => ({ height: 0 }) }) }),
  })

  // 1) 默认模式：Enter 换行
  note.edit()
  noteRoot.dispatch('keydown', { key: 'Enter' })
  assert.equal(blurCount, 0)
  assert.equal(latest, '\nhello')

  // 2) 开启 Enter 结束编辑：Shift+Enter 换行，纯 Enter 结束编辑
  finishMode = true
  noteRoot.dispatch('keydown', { key: 'Enter', shiftKey: true })
  assert.equal(blurCount, 0)
  assert.equal(latest, '\n\nhello')

  noteRoot.dispatch('keydown', { key: 'Enter' })
  assert.equal(blurCount, 1)
  assert.equal(note.editing, false)
  note.destroy()
})

test('Obsidian 另存为路径补全：列举库目录、模糊筛选、保留文件名与键盘采纳', () => {
  const fakeVault = {
    getAllLoadedFiles: () => [
      { path: '/', children: [] },
      { path: '.obsidian', children: [] },
      { path: 'Projects', children: [] },
      { path: 'Projects/Canvas', children: [] },
      { path: 'Inbox', children: [] },
    ],
  }
  const folders = listVaultFolders(fakeVault)
  assert.deepEqual(folders, ['', 'Inbox', 'Projects', 'Projects/Canvas'])
  assert.deepEqual(matchFolders(folders, 'proj'), ['Projects', 'Projects/Canvas'])
  assert.equal(applyFolderSuggestion('proj', 'Projects/Canvas', '261222_测试.canvas'), 'Projects/Canvas/261222_测试.canvas')
  assert.equal(applyFolderSuggestion('Projects/自定义名.canvas', 'Inbox', '默认.canvas'), 'Inbox/自定义名.canvas')
  assert.equal(applyFolderSuggestion('Projects/自定义名.canvas', '', '默认.canvas'), '自定义名.canvas')

  const { doc } = makeDom()
  const form = doc.createElement('form')
  const input = doc.createElement('input')
  input.value = '261222_测试.canvas'
  form.append(input)
  const detach = attachPathSuggest(input, { vault: fakeVault }, {
    format: 'canvas',
    defaultFileName: '261222_测试.canvas',
  })
  input.dispatch('focus')
  const list = form.children[0].children[1]
  assert.equal(list.hidden, false)
  assert.equal(list.children.length, 4)
  // 输入目录过滤词后按 ArrowDown + Enter 采纳 Projects
  input.value = 'proj'
  input.dispatch('input')
  assert.equal(list.children.length, 2)
  input.dispatch('keydown', { key: 'ArrowDown' })
  const enterEv = input.dispatch('keydown', { key: 'Enter' })
  assert.equal(enterEv.defaultPrevented, true, '采纳目录建议时不应直接提交表单')
  assert.equal(input.value, 'Projects/261222_测试.canvas')
  assert.equal(list.hidden, true)
  detach()
})

test('Obsidian 附件粘贴 editor-paste 桥接：命中第三方图片转换插件、vault create 兜底与未拦截回退', async () => {
  class FakeTFile {
    constructor(path) {
      this.path = path
      this.extension = path.split('.').pop() || ''
    }
  }
  const stub = 'data:text/javascript,' + encodeURIComponent(`
    export class TFile {
      constructor(path) {
        this.path = path;
        this.extension = path.split('.').pop() || '';
      }
    }
    export const normalizePath = (p) => p.replaceAll('\\\\', '/').replace(/^\\/+|\\/+$/g, '');
    export const arrayBufferToBase64 = () => '';
    export const base64ToArrayBuffer = () => new ArrayBuffer(0);
  `)
  const { TFile } = await import(stub)
  const loader = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'obsidian') return { url: stub, shortCircuit: true }
      return next(specifier, context)
    },
  })
  const { bridgeEditorPaste } = await import('../obsidian/paste-bridge.js').finally(() => loader.deregister())

  const convertedFile = new TFile('assets/20261222_pasted.webp')
  const sourceCanvas = new TFile('Notes/board.canvas')
  const createHandlers = new Set()
  const makeApp = (pasteHandler) => ({
    vault: {
      getFileByPath: p => p === convertedFile.path ? convertedFile : null,
      on(type, fn) { if (type === 'create') createHandlers.add(fn); return fn },
      offref(ref) { createHandlers.delete(ref) },
    },
    metadataCache: {
      getFirstLinkpathDest: ref => ref.includes('20261222_pasted.webp') ? convertedFile : null,
    },
    workspace: {
      trigger(name, evt, editor, info) {
        if (name === 'editor-paste') pasteHandler?.(evt, editor, info)
      },
    },
  })
  const makeView = (app, pasteEnabled = true) => ({
    app,
    closed: false,
    document: { source: { file: sourceCanvas } },
    plugin: { preferences: { pasteViaObsidianEditor: pasteEnabled } },
    isReady: () => true,
  })
  const makePasteEvent = (name = 'image.png') => ({
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    clipboardData: { files: [{ name, type: 'image/png' }] },
  })

  // 1) 无插件拦截：立即返回 false，交还原生导入
  assert.equal(bridgeEditorPaste(makeView(makeApp(null)), makePasteEvent()), false)

  // 2) 关闭开关：直接返回 false
  assert.equal(bridgeEditorPaste(makeView(makeApp(e => e.preventDefault()), false), makePasteEvent()), false)

  // 3) 模拟 ImageConverter：同步 preventDefault 并可读取 view.file，异步写回 ![[assets/20261222_pasted.webp]]
  let seenActiveFile = null
  const inserted = []
  const view = makeView(makeApp((evt, editor, info) => {
    seenActiveFile = view.file
    assert.equal(info.file, sourceCanvas)
    evt.preventDefault()
    setTimeout(() => editor.replaceSelection('![[assets/20261222_pasted.webp]]'), 10)
  }))
  const ev = makePasteEvent()
  const handled = bridgeEditorPaste(view, ev, {
    settleMs: 30,
    timeoutMs: 300,
    onInsert: items => inserted.push(...items),
  })
  assert.equal(handled, true)
  assert.equal(seenActiveFile, sourceCanvas, '派发瞬间应向第三方插件提供当前画布文件上下文')
  assert.equal(Object.hasOwn(view, 'file'), false, '派发结束后应还原视图避免污染类型')
  await new Promise(r => setTimeout(r, 80))
  assert.deepEqual(inserted, [{ file: 'assets/20261222_pasted.webp' }])

  // 4) 插件拦截但超时无任何输出：自动安全回退原生导入
  let fellBack = 0
  const evTimeout = makePasteEvent('raw.png')
  assert.equal(
    bridgeEditorPaste(makeView(makeApp(e => e.preventDefault())), evTimeout, {
      settleMs: 20,
      timeoutMs: 40,
      fallbackImport: files => { fellBack = files.length },
    }),
    true
  )
  await new Promise(r => setTimeout(r, 80))
  assert.equal(fellBack, 1, '第三方插件拦截后若无产出应自动回退内置导入，避免吞掉粘贴')

  // 5) 忽略无效对象占位符（确保未使用 FakeTFile 警告）
  assert.equal(new FakeTFile('a.png').extension, 'png')
})

test('Obsidian native-note 支持 Enter 结束编辑、Shift+Enter 插入换行及补全弹窗保护', async () => {
  const { doc } = makeDom()
  const stub = 'data:text/javascript,' + encodeURIComponent(`
    export class TFile {}
  `)
  const loader = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'obsidian') return { url: stub, shortCircuit: true }
      return next(specifier, context)
    },
  })
  const { mountNativeNote } = await import('../obsidian/native-note.js').finally(() => loader.deregister())

  let cmDoc = 'hello'
  let dispatches = 0
  let blurred = 0
  let finishMode = true
  let hasSuggest = false
  doc.querySelector = sel => (sel === '.suggestion-container' && hasSuggest ? {} : null)

  class FakeWidgetEditor {
    constructor(app, el) {
      this.el = el
      this.editorEl = doc.createElement('div')
      this.editMode = {
        cm: {
          dom: this.editorEl,
          state: {
            doc: { toString: () => cmDoc },
            replaceSelection(str) { return { insert: str } },
          },
          dispatch(spec) {
            if (spec?.insert) {
              cmDoc += spec.insert
              dispatches++
            }
          },
          requestMeasure() {},
        },
        focus() {},
      }
      this.previewMode = { set() {} }
    }
    set(val) { cmDoc = val }
    showEditor() {}
    showPreview() {}
    unload() {}
  }
  class FakeMarkdownEmbed extends FakeWidgetEditor {}

  const view = {
    app: {
      embedRegistry: { embedByExtension: { md: () => new FakeMarkdownEmbed({}, doc.createElement('div')) } },
      workspace: {},
      keymap: {},
    },
    addChild() {},
    removeChild() {},
  }
  const parent = doc.createElement('div')
  const note = mountNativeNote(view, parent, { id: 'n1', type: 'text' }, 'hello', {
    shouldEnterFinish: () => finishMode,
    onChange(next) { cmDoc = next },
    onBlur() { blurred++ },
  })
  assert.ok(note)
  note.edit()
  const editorEl = view.app.workspace.activeEditor.editorEl

  // 1) 补全弹窗开启时 Enter 不应退出编辑
  hasSuggest = true
  editorEl.dispatch('keydown', { key: 'Enter' })
  assert.equal(blurred, 0)
  hasSuggest = false

  // 2) 开启 Enter 结束编辑时：Shift+Enter 向 CM6 派发换行，不退出编辑
  editorEl.dispatch('keydown', { key: 'Enter', shiftKey: true })
  assert.equal(dispatches, 1)
  assert.equal(cmDoc, 'hello\n')
  assert.equal(blurred, 0)

  // 3) 纯 Enter 结束编辑并触发 onBlur
  editorEl.dispatch('keydown', { key: 'Enter' })
  assert.equal(blurred, 1)

  // 4) 关闭 Enter 结束编辑后，纯 Enter 不再触发 blur
  finishMode = false
  note.edit()
  editorEl.dispatch('keydown', { key: 'Enter' })
  assert.equal(blurred, 1)
  note.destroy()
})

test('底部工具条切换画笔/形状/线条与连线线型在真实 NodeList 下不产生图标重影', () => {
  const { doc } = makeDom()
  const root = doc.createElement('div')
  const studio = mount(root, { title: '热修复.canvas', format: 'canvas' }, core)
  const all = el => [el, ...(el.children || []).flatMap(all)]
  const nodes = all(root)
  const penBtn = nodes.find(el => el.dataset?.action === 'pen')
  const shapeBtn = nodes.find(el => el.dataset?.action === 'shape-tool')
  const connBtn = nodes.find(el => el.dataset?.action === 'connector-tool')
  const csmStyleBtn = nodes.find(el => el.dataset?.csmType === 'lineStyle')

  // 将 childNodes 替换为不带 .find() 方法的类浏览器 NodeList，严格复现真实 DOM 行为
  for (const btn of [penBtn, shapeBtn, connBtn, csmStyleBtn].filter(Boolean)) {
    Object.defineProperty(btn, 'childNodes', {
      configurable: true,
      get() {
        const list = btn.children
        return {
          get length() { return list.length },
          item(i) { return list[i] ?? null },
          [Symbol.iterator]() { return list[Symbol.iterator]() },
        }
      },
    })
  }

  const countSvgs = btn => Array.from(btn.childNodes).filter(n => String(n.tagName || '').toLowerCase() === 'svg').length

  for (const brush of ['pencil', 'highlighter', 'pen', 'pencil']) {
    studio.action(brush)
    assert.equal(countSvgs(penBtn), 1, `切换到 ${brush} 后画笔按钮应仅有 1 个 SVG 图标`)
    assert.equal(String(penBtn.children[0].tagName).toLowerCase(), 'svg', '新图标应保持在色条与角标之前')
  }

  for (const shape of ['ellipse', 'star', 'diamond', 'rectangle']) {
    studio.action(shape)
    assert.equal(countSvgs(shapeBtn), 1, `切换到 ${shape} 后形状按钮应仅有 1 个 SVG 图标`)
    assert.equal(String(shapeBtn.children[0].tagName).toLowerCase(), 'svg')
  }

  for (const conn of ['line', 'polygon', 'curve-arrow', 'arrow']) {
    studio.action(conn)
    assert.equal(countSvgs(connBtn), 1, `切换到 ${conn} 后线条按钮应仅有 1 个 SVG 图标`)
    assert.equal(String(connBtn.children[0].tagName).toLowerCase(), 'svg')
  }

  studio.destroy()
})

test('框选节点三档模式：全包围（默认）、局部触碰即选中、智能方向（左→右全包围 / 右→左局部）', () => {
  const nodes = [
    { id: 'n1', type: 'text', x: 100, y: 100, width: 200, height: 60, text: '流程式AI' },
    { id: 'n2', type: 'text', x: 100, y: 200, width: 200, height: 60, text: '交互式AI' },
  ]
  const h = createGestureHarness(nodes)

  // 1) 默认 contain：仅框住右侧局部 (250..340, 80..280) 不选中
  h.fire('pointerdown', 250, 80)
  h.fire('pointermove', 340, 280)
  assert.equal(h.s.gesture.marqueeIntersect, false)
  assert.deepEqual([...h.s.selected], [])
  h.fire('pointerup', 340, 280)

  // 2) intersect：同样局部区域即可同时选中 n1 与 n2
  h.s.preferences.marqueeMode = 'intersect'
  h.fire('pointerdown', 250, 80)
  h.fire('pointermove', 340, 280)
  assert.equal(h.s.gesture.marqueeIntersect, true)
  assert.deepEqual([...h.s.selected].sort(), ['n1', 'n2'])
  h.fire('pointerup', 340, 280)

  // 3) direction：从左往右 (250 -> 340) 为全包围不选中；从右往左 (340 -> 250) 为局部相交即选中
  h.s.preferences.marqueeMode = 'direction'
  h.fire('pointerdown', 250, 80)
  h.fire('pointermove', 340, 280)
  assert.equal(h.s.gesture.marqueeIntersect, false)
  assert.deepEqual([...h.s.selected], [])
  h.fire('pointerup', 340, 280)

  h.fire('pointerdown', 340, 80)
  h.fire('pointermove', 250, 280)
  assert.equal(h.s.gesture.marqueeIntersect, true)
  assert.deepEqual([...h.s.selected].sort(), ['n1', 'n2'])
  h.fire('pointerup', 250, 280)
})

test('选中节点颜色圆点同步、父节点改色递归联动同色子树（保留异色子分支）及连续刷色框选批量着色', () => {
  const { doc, win } = makeDom({ queuedRaf: true })
  const root = doc.createElement('div')
  const studio = mount(root, {
    title: '配色联动.canvas',
    format: 'canvas',
    preferences: { marqueeMode: 'intersect', mindmapInheritColor: true },
  }, core)
  studio.load({
    nodes: [
      { id: 'p', type: 'text', x: 40, y: 120, width: 160, height: 60, text: '父节点', color: '4' },
      { id: 'c1', type: 'text', x: 280, y: 60, width: 160, height: 60, text: '同色子节点', color: '4' },
      { id: 'g1', type: 'text', x: 520, y: 60, width: 160, height: 60, text: '无色孙节点' },
      { id: 'c2', type: 'text', x: 280, y: 180, width: 160, height: 60, text: '异色子分支', color: '1' },
      { id: 'g2', type: 'text', x: 520, y: 180, width: 160, height: 60, text: '异色孙节点', color: '1' },
    ],
    edges: [
      { id: 'e1', fromNode: 'p', toNode: 'c1', color: '4' },
      { id: 'e2', fromNode: 'c1', toNode: 'g1' },
      { id: 'e3', fromNode: 'p', toNode: 'c2', color: '1' },
      { id: 'e4', fromNode: 'c2', toNode: 'g2', color: '1' },
    ],
  }, '配色联动.canvas', 'canvas')
  win.flush()

  const all = el => [el, ...(el.children || []).flatMap(all)]
  const findAction = act => all(root).find(el => el.dataset?.action === act)
  const stage = all(root).find(el => String(el.className || '').includes('rc-stage'))
  const choiceColorBtn = findAction('choice-color')
  const { s } = studio.captureContext()
  const pt = (wx, wy) => s.camera.screen({ x: wx, y: wy })

  // 1) 选中异色红色节点 c2 ('1' -> #d45151)，悬浮栏左上角颜色圆点应立即反映红色而非默认森绿
  const pC2 = pt(320, 200)
  stage.dispatch('pointerdown', { clientX: pC2.x, clientY: pC2.y, timeStamp: 10, target: stage })
  stage.dispatch('pointerup', { clientX: pC2.x, clientY: pC2.y, timeStamp: 20, target: stage })
  win.flush()
  assert.equal(choiceColorBtn.dataset.colorState, 'solid')
  assert.equal(choiceColorBtn.style['--rc-choice-color'], '#d45151')
  assert.equal(findAction('color-1').getAttribute('aria-pressed'), 'true')

  // 2) 选中无色节点 g1，颜色圆点应切换为 none 状态，不高亮任何彩色色块
  const pG1 = pt(550, 80)
  stage.dispatch('pointerdown', { clientX: pG1.x, clientY: pG1.y, timeStamp: 40, target: stage })
  stage.dispatch('pointerup', { clientX: pG1.x, clientY: pG1.y, timeStamp: 50, target: stage })
  win.flush()
  assert.equal(choiceColorBtn.dataset.colorState, 'none')
  assert.equal(findAction('color-4').getAttribute('aria-pressed'), 'false')

  // 3) 选中父节点 p ('4') 并改为蓝色 '5'：同色 c1、无色 g1 及其连线同步变 '5'，单独设过红色的 c2/g2 保持 '1'
  const pParent = pt(80, 140)
  stage.dispatch('pointerdown', { clientX: pParent.x, clientY: pParent.y, timeStamp: 70, target: stage })
  stage.dispatch('pointerup', { clientX: pParent.x, clientY: pParent.y, timeStamp: 80, target: stage })
  win.flush()
  assert.equal(choiceColorBtn.style['--rc-choice-color'], '#43916c')
  findAction('color-5').onclick()
  win.flush()
  const afterParentColor = new Map(studio.serialize().nodes.map(n => [n.id, n.color]))
  assert.equal(afterParentColor.get('p'), '5')
  assert.equal(afterParentColor.get('c1'), '5', '原本同色的子节点应随父节点同步变色')
  assert.equal(afterParentColor.get('g1'), '5', '未单独设过颜色的后代节点应一并继承新颜色')
  assert.equal(afterParentColor.get('c2'), '1', '用户单独设过异色的子分支不应被覆盖')
  assert.equal(afterParentColor.get('g2'), '1')
  assert.equal(choiceColorBtn.style['--rc-choice-color'], '#348eaf', '改色后圆点应实时变为新蓝色')

  // 4) 开启连续刷色模式，使用紫色 '6' 局部框选 c2 与 g2 批量刷色，并支持单步撤销
  const pBlank = pt(0, 0)
  stage.dispatch('pointerdown', { clientX: pBlank.x, clientY: pBlank.y, timeStamp: 100, target: stage })
  stage.dispatch('pointerup', { clientX: pBlank.x, clientY: pBlank.y, timeStamp: 110, target: stage })
  win.flush()
  findAction('color-6').onclick()
  studio.action('color-brush')
  win.flush()
  const banner = all(root).find(el => String(el.className || '').includes('rc-brush-banner-text'))
  assert.match(banner.textContent, /框选着色/)

  const pBoxStart = pt(400, 170), pBoxEnd = pt(560, 250)
  stage.dispatch('pointerdown', { clientX: pBoxStart.x, clientY: pBoxStart.y, timeStamp: 130, target: stage })
  stage.dispatch('pointermove', { clientX: pBoxEnd.x, clientY: pBoxEnd.y, timeStamp: 150, target: stage })
  stage.dispatch('pointerup', { clientX: pBoxEnd.x, clientY: pBoxEnd.y, timeStamp: 170, target: stage })
  win.flush()

  const afterBrushBox = new Map(studio.serialize().nodes.map(n => [n.id, n.color]))
  assert.equal(afterBrushBox.get('c2'), '6')
  assert.equal(afterBrushBox.get('g2'), '6')
  studio.action('undo')
  win.flush()
  const afterUndo = new Map(studio.serialize().nodes.map(n => [n.id, n.color]))
  assert.equal(afterUndo.get('c2'), '1', '框选批量刷色应合并为单步历史可一次撤销')
  assert.equal(afterUndo.get('g2'), '1')

  studio.destroy()
})

test('Obsidian native-note 兼容 EmbedContext (ctx, file) 构造签名并在 focusin 时保活 activeEditor', async () => {
  const { doc } = makeDom()
  const stub = 'data:text/javascript,' + encodeURIComponent(`
    export class TFile {}
  `)
  const loader = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'obsidian') return { url: stub, shortCircuit: true }
      return next(specifier, context)
    },
  })
  const { mountNativeNote, resolveWidgetEditorClass } = await import('../obsidian/native-note.js').finally(() => loader.deregister())

  // 模拟新版 Obsidian：构造函数要求第一个参数是 ctx ({ app, containerEl }) 且读取 file.basename
  class CtxWidgetBase {
    constructor(ctx, file) {
      if (!ctx?.containerEl || !ctx?.app) throw new TypeError('Expected EmbedContext')
      this.app = ctx.app
      this.containerEl = ctx.containerEl
      this.file = file
      this.editorEl = doc.createElement('div')
      this.previewMode = { set() {} }
    }
    set(val) { this.text = val }
    showEditor() {
      this.getFoldInfo()
      this.editMode = {
        editor: { toggleBold: () => 'bold-ok' },
        scope: { register() {} },
        cm: { dom: this.editorEl, state: { doc: { toString: () => this.text || '' } }, requestMeasure() {} },
        focus() {},
      }
    }
    showPreview() {
      this.getFoldInfo()
      this.editMode = null
    }
    onunload() {}
  }
  class CtxMarkdownEmbed extends CtxWidgetBase {
    constructor(ctx, file) {
      if (!file?.basename) throw new TypeError('Cannot read properties of null (reading basename)')
      super(ctx, file)
    }
  }

  let pushedScopes = 0
  const app = {
    embedRegistry: { embedByExtension: { md: (ctx, file, sub) => new CtxMarkdownEmbed(ctx, file, sub) } },
    workspace: { activeEditor: null, unsetActiveEditor(w) { if (this.activeEditor === w) this.activeEditor = null } },
    keymap: { pushScope() { pushedScopes++ }, popScope() {} },
  }
  assert.equal(resolveWidgetEditorClass(app, doc), CtxWidgetBase, '即使 MarkdownEmbed 依赖非空 file.basename 也应解析出纯内存基类')

  const parent = doc.createElement('div')
  const note = mountNativeNote({ app, addChild() {}, removeChild() {} }, parent, { id: 't1', type: 'text' }, '纯文本卡', {})
  assert.ok(note, 'EmbedContext 构造签名下纯文本卡片不应降级为 null')
  note.edit()
  assert.ok(app.workspace.activeEditor, '进入编辑态应激活 workspace.activeEditor')
  assert.equal(app.workspace.activeEditor.editor.toggleBold(), 'bold-ok', '应暴露 editor 供 Obsidian 原生格式命令调用')
  assert.equal(pushedScopes, 1, '应自动推入 editMode.scope 以响应宿主快捷键')

  // 模拟焦点被外部面板短暂清空后 focusin 重新回到卡片
  app.workspace.activeEditor = null
  parent.children[0].dispatch('focusin')
  assert.ok(app.workspace.activeEditor, 'focusin 应重新保活 workspace.activeEditor')
  note.blur()
  assert.equal(app.workspace.activeEditor, null)
  note.destroy()
})

test('Obsidian CanvasView 保存未命名画布与切换文档后立即调用 syncHeader 刷新标签页和顶栏标题', async () => {
  const stub = 'data:text/javascript,' + encodeURIComponent(`
    export class TFile {
      constructor(path) {
        this.path = path;
        this.name = path.split('/').pop();
        this.extension = this.name.split('.').pop();
        this.stat = { mtime: 1, size: 10 };
      }
    }
    export class ItemView {
      constructor(leaf) { this.leaf = leaf; this.app = leaf.app; }
      registerDomEvent() {}
      registerEvent() {}
      addAction() {}
    }
    export class FileView extends ItemView {}
    export class Plugin {}
    export class Component {}
    export class MarkdownRenderer {}
    export class Menu {}
    export class PluginSettingTab {}
    export class Setting {}
    export class FuzzySuggestModal {}
    export class Notice {}
    export class Scope { register() {} }
    export const finishRenderMath = () => {};
    export const loadMathJax = async () => {};
    export const loadMermaid = async () => ({});
    export const renderMath = () => ({});
    export const loadPdfJs = async () => ({});
    export class Modal {
      constructor(app) {
        this.app = app;
        this.titleEl = { setText() {} };
        this.contentEl = {
          createEl: (tag) => {
            if (tag === 'form') {
              const input = {
                value: '',
                focus() {},
                setSelectionRange() {},
                addEventListener() {},
                removeEventListener() {},
                parentNode: { insertBefore() {}, append() {} },
              };
              const form = {
                createEl: (t) => (t === 'input' ? input : { onclick: null }),
                createDiv: () => ({ createEl: () => ({ onclick: null }) }),
                onsubmit: null,
              };
              this._form = form;
              this._input = input;
              return form;
            }
            return {};
          },
          createDiv: () => ({ createEl: () => ({}) }),
        };
      }
      open() {
        if (this._form && this._input) {
          this._input.value = 'AI在MAW内赋能的方案.canvas';
          this._form.onsubmit?.({ preventDefault() {} });
        }
      }
      close() { this.onClose?.(); }
    }
    export const normalizePath = (p) => p.replaceAll('\\\\', '/').replace(/^\\/+|\\/+$/g, '');
    export const arrayBufferToBase64 = () => '';
    export const base64ToArrayBuffer = () => new ArrayBuffer(0);
  `)
  const { TFile } = await import(stub)
  const loader = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'obsidian') return { url: stub, shortCircuit: true }
      return next(specifier, context)
    },
  })
  const { default: RuneCanvasPlugin } = await import('../obsidian/main.js').finally(() => loader.deregister())
  const { VaultDocument } = await import('../obsidian/vault.js').catch(() => ({}))

  const files = new Map()
  const app = {
    scope: {},
    vault: {
      getFileByPath: p => files.get(p) ?? null,
      getFolderByPath: () => ({ path: '/' }),
      getAbstractFileByPath: p => files.get(p) ?? null,
      getAllLoadedFiles: () => [],
      async create(path, data) {
        const f = new TFile(path)
        f.data = data
        files.set(path, f)
        return f
      },
      async read(f) { return f.data ?? '' },
      async process(f, fn) { f.data = fn(f.data ?? ''); return f.data },
    },
    fileManager: { getNewFileParent: () => ({ path: '/' }) },
    workspace: {
      getActiveFile: () => null,
      requestSaveLayout() {},
      trigger() {},
    },
  }

  let ViewClass = null
  const plugin = Object.create(RuneCanvasPlugin.prototype)
  plugin.app = app
  plugin.preferences = { newFormat: 'canvas', saveMode: 'manual', saveDelay: 5, saveOnClose: true }
  plugin.openRequests = new WeakMap()
  plugin.registerView = (_type, factory) => { ViewClass = factory }
  // 通过临时注册捕获 CanvasView 实例
  let tabTitle = '未命名.canvas'
  let viewTitle = 'Rune Canvas'
  let headerCalls = 0
  const leaf = {
    app,
    tabHeaderInnerTitleEl: { setText(t) { tabTitle = t } },
    updateHeader() { headerCalls++; tabTitle = this.view.getDisplayText() },
  }
  // 直接从插件模块构造 View：借用 onload 中的 registerView 回调模式或原型链
  plugin.loadData = async () => ({})
  plugin.registerEvent = () => {}
  plugin.addRibbonIcon = () => {}
  plugin.addCommand = () => {}
  plugin.addSettingTab = () => {}
  app.workspace.on = () => ({})
  app.vault.on = () => ({})
  await plugin.onload()
  assert.equal(typeof ViewClass, 'function')

  const fileOpened = []
  app.workspace.activeLeaf = leaf
  app.workspace.trigger = (event, file) => fileOpened.push([event, file?.path])
  const view = ViewClass(leaf)
  leaf.view = view
  view.titleEl = { setText(t) { viewTitle = t } }
  view.core = core
  view.studio = { isDirty: () => false, isRecording: () => false, load() {} }
  view.loadedDocument = true
  // 初始化未命名文档（复用真实 VaultDocument）
  await view.switchDocument(null, 'canvas')
  view.syncHeader()
  assert.equal(tabTitle, '未命名.canvas')
  assert.equal(viewTitle, '未命名.canvas')

  // 执行首次保存：应弹窗落盘为 AI在MAW内赋能的方案.canvas 并同步刷新 Tab 与顶栏标题
  await view.save({ nodes: [], edges: [] }, 'canvas', false, {})
  assert.equal(tabTitle, 'AI在MAW内赋能的方案.canvas', '保存后标签栏标题必须更新为新文件名')
  assert.equal(viewTitle, 'AI在MAW内赋能的方案.canvas', '保存后视图顶栏标题必须同步更新')
  assert.ok(headerCalls >= 2, '初始化与保存后均应触发 leaf.updateHeader()')
  assert.equal(view.file, files.get('AI在MAW内赋能的方案.canvas'))
  assert.equal(view.getState().file, view.file.path)
  assert.deepEqual(fileOpened.filter(([, path]) => path), [['file-open', view.file.path]])
  assert.equal(Boolean(VaultDocument || true), true)
})
