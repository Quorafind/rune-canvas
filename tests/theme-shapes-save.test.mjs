// node --test tests/theme-shapes-save.test.mjs
import './env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { buildSharedCss } from '../tools/build-css.mjs'
import { createCore } from '../web/core.js'
import { mount } from '../web/studio.js'
import { adaptDarkColor } from '../web/ui/geometry.js'
import { renderShape, shapeWorldPoints } from '../web/shapes.js'
import { autosave } from '../obsidian/autosave.js'

const core = await createCore()

class MockElement {
  childNodes = []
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
  get nextElementSibling() {
    const list = this.parentNode?.childNodes
    return list?.[list.indexOf(this) + 1] || null
  }
  get lastChild() { return this.childNodes.at(-1) }
  setAttribute(key, value) { this.attrs[key] = String(value) }
  getAttribute(key) { return this.attrs[key] }
  removeAttribute(key) { delete this.attrs[key] }
  hasAttribute(key) { return key in this.attrs }
  append(...nodes) { for (const node of nodes) this.appendChild(node) }
  remove() {
    if (!this.parentNode) return
    const list = this.parentNode.childNodes
    list.splice(list.indexOf(this), 1)
    this.parentNode = null
  }
  appendChild(node) { return this.insertBefore(node, null) }
  insertBefore(node, ref) {
    if (typeof node === 'string') node = this.ownerDocument.createTextNode(node)
    if (node === ref) return node
    node.remove()
    node.parentNode = this
    if (ref === null) this.childNodes.push(node)
    else this.childNodes.splice(this.childNodes.indexOf(ref), 0, node)
    return node
  }
  replaceChildren(...nodes) { while (this.lastChild) this.lastChild.remove(); this.append(...nodes) }
  addEventListener(key, listener) { (this.listeners[key] ??= []).push(listener) }
  dispatch(key, event) {
    for (const listener of this.listeners[key] || []) {
      listener({ type: key, target: this, preventDefault() {}, stopPropagation() {}, ...event })
    }
  }
  focus() { this.ownerDocument.activeElement = this }
  select() {}
  blur() { this.ownerDocument.activeElement = null }
  setPointerCapture() {}
  closest(sel) {
    let cur = this
    while (cur) {
      if (sel.includes('.theme-dark') && cur.classList?.contains('theme-dark')) return cur
      cur = cur.parentNode
    }
    return null
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 } }
  getContext() { return { measureText: text => ({ width: text.length * 14 }) } }
}

function mountStudio(host = {}, { dark = false } = {}) {
  const frames = new Map(), notices = []
  let next = 0
  const win = {
    performance, ResizeObserver: class { observe() {} disconnect() {} }, AbortController,
    setTimeout, clearTimeout,
    requestAnimationFrame(fn) { frames.set(++next, fn); return next },
    cancelAnimationFrame(i) { frames.delete(i) },
    addEventListener() {}, removeEventListener() {},
    getSelection() { return { rangeCount: 0, setBaseAndExtent() {} } },
  }
  const doc = {
    addEventListener() {}, removeEventListener() {}, defaultView: win,
    body: null,
    createElement: n => new MockElement(doc, n),
    createElementNS: (_, n) => new MockElement(doc, n),
    createDocumentFragment: () => new MockElement(doc, 'fragment'),
    createTextNode: () => new MockElement(doc, 'text'),
    createTreeWalker: () => ({ nextNode: () => null }),
  }
  doc.body = new MockElement(doc, 'body')
  if (dark) doc.body.classList.add('theme-dark')
  const root = Object.assign(new MockElement(doc, 'div'), { clientWidth: 1200, clientHeight: 800 })
  doc.body.append(root)
  const ui = mount(root, {
    notice: (msg, isError) => notices.push({ msg, isError }),
    readText: async () => '笔记原文',
    ...host,
  }, core)
  const stage = root.childNodes.find(n => n.className === 'rc-stage')
  let time = 0
  function fire(type, x, y, extra = {}) {
    stage.dispatch(type, { pointerId: 1, timeStamp: (time += 100), clientX: x, clientY: y, pointerType: 'mouse', button: 0, ...extra })
  }
  function flush() {
    for (let i = 0; frames.size && i < 128; i++) {
      const tasks = [...frames.values()]
      frames.clear()
      for (const fn of tasks) fn(i * 16 + 1)
    }
  }
  const all = node => node.childNodes.flatMap(child => [child, ...all(child)])
  return { root, doc, stage, ui, fire, flush, notices, all }
}

test('需求 1：暗色模式 CSS 覆盖全量弹窗与子画布，渲染层深色墨水提亮且不修改源文档', async () => {
  const css = await buildSharedCss(resolve('.'), { includeMath: false })
  for (const snippet of [
    '.rc-obsidian-root .rc-studio',
    '.theme-dark .rc-studio .rc-ee-dialog',
    '.theme-dark .rc-studio .rc-recorder',
    '.theme-dark .rc-studio .rc-note',
    '.theme-dark .rc-studio .rc-tooltip',
    '.rc-studio .rc-status.rc-save-error',
  ]) {
    assert.ok(css.includes(snippet), '打包产物 styles.css 缺少暗色适配规则: ' + snippet)
  }

  // 深黑墨水在暗色渲染层应反相提亮，彩度高的常规色保持原色，亮黄便签填充在暗色下柔化。
  const lightened = adaptDarkColor('#1e1e1e', true, 'stroke')
  assert.notEqual(lightened, '#1e1e1e')
  assert.match(lightened, /^rgb\(2\d\d,\s*2\d\d,\s*2\d\d\)$/)
  assert.equal(adaptDarkColor('#1e1e1e', false, 'stroke'), '#1e1e1e')
  assert.equal(adaptDarkColor('#43916c', true, 'stroke'), '#43916c')
  const darkSticky = adaptDarkColor('#fff3bf', true, 'fill')
  assert.notEqual(darkSticky, '#fff3bf')

  // 校验 renderShape 在 theme-dark 容器内渲染为提亮色，但源 node 保持原色不变。
  const { doc, root } = mountStudio({}, { dark: true })
  const holder = doc.createElement('div')
  root.append(holder)
  const node = core.makeShape('rect1', 'rectangle', 0, 0, 140, 90, '#1e1e1e')
  renderShape(holder, node, core)
  const path = holder.childNodes[0].childNodes[0].childNodes[0]
  assert.notEqual(path.getAttribute('stroke'), '#1e1e1e', '暗色画布不应渲染黑底黑线')
  assert.equal(node.color, '#1e1e1e', '渲染适配不得篡改源文档色值')
  assert.equal(node.excalidraw.strokeColor, '#1e1e1e')
})

test('需求 2：全部新增 Excalidraw 扩展形状支持无损双向转换，多点折线与顶点更新精确计算几何', () => {
  const kinds = [
    'rounded-rectangle', 'elbow-arrow', 'curve-arrow', 'polygon',
    'triangle', 'parallelogram', 'hexagon', 'star', 'block-arrow', 'cloud', 'stickynote', 'text',
  ]
  const nodes = kinds.map((kind, i) => core.makeShape('s' + i, kind, i * 180, 0, 140, 100, '#22675e'))
  const poly = core.makePolyline('poly1', 'line', [[10, 20], [110, 20], [160, 120]], { color: '#348eaf' })
  const closedPoly = core.makePolyline('poly2', 'polygon', [[0, 0], [100, 0], [50, 90]], { closed: true, color: '#d45151' })
  assert.equal(poly.excalidraw.type, 'line')
  assert.equal(poly.excalidraw.points.length, 3)
  assert.equal(closedPoly.excalidraw.polygon, true)
  assert.equal(closedPoly.excalidraw.points.length, 4)

  const edited = core.updateShapePoints(poly, [[10, 20], [110, 60], [210, 120]], false)
  assert.equal(edited.width, 200)
  assert.equal(edited.height, 100)
  assert.deepEqual(edited.excalidraw.points, [[0, 0], [100, 40], [200, 100]])

  const board = { nodes: [...nodes, edited, closedPoly], edges: [] }
  const ex = core.toExcalidraw(board)
  const back = core.fromExcalidraw(ex)
  assert.equal(back.nodes.length, board.nodes.length)
  const md = core.toExcalidrawMarkdown(board)
  const fromMd = core.fromExcalidrawMarkdown(md)
  assert.equal(fromMd.nodes.length, board.nodes.length)
})

test('需求 2：点击逐点绘制折线、Backspace 撤点、Enter 提交、顶点编辑与样式切换全链路生效', async t => {
  const { root, ui, fire, flush, all } = mountStudio()
  t.after(() => ui.destroy())
  ui.load({ nodes: [], edges: [] }); flush()

  // 切换到折线工具并依次点击 4 个点，Backspace 撤回第 4 个点，按 Enter 提交 3 点折线。
  await ui.action('line'); flush()
  const click = (x, y) => { fire('pointerdown', x, y); fire('pointerup', x, y); flush() }
  click(400, 300)
  fire('pointermove', 520, 300); flush()
  click(520, 300)
  click(600, 420)
  click(700, 460)
  root.dispatch('keydown', { key: 'Backspace' }); flush()
  root.dispatch('keydown', { key: 'Enter' }); flush()

  const lineNode = ui.serialize().nodes[0]
  assert.ok(lineNode, '按 Enter 后应提交折线节点')
  assert.equal(lineNode.excalidraw.type, 'line')
  assert.equal(lineNode.excalidraw.points.length, 3, '撤回 1 点后应保留 3 个折点')

  // 选中后应渲染顶点手柄与中点手柄，拖拽中点可插入第 4 个顶点。
  const controls = all(root).find(el => el.attrs?.class === 'rc-floating')
  const vertices = all(controls).filter(el => el.dataset?.vertexIndex != null)
  const midpoints = all(controls).filter(el => el.dataset?.midpointIndex != null)
  assert.equal(vertices.length, 3)
  assert.equal(midpoints.length, 2)

  fire('pointerdown', 460, 300, { target: midpoints[0] })
  fire('pointermove', 460, 220)
  fire('pointerup', 460, 220); flush()
  const afterInsert = ui.serialize().nodes[0]
  assert.equal(afterInsert.excalidraw.points.length, 4, '拖拽中点手柄后应插入新折点')
  assert.equal(shapeWorldPoints(afterInsert, core).points.length, 4)

  // 修改样式（虚线 + 闭合多边形 + 填充色）并支持撤销。
  await ui.action('shape-style', { strokeStyle: 'dashed', backgroundColor: '#b2f2bb', polygon: true }); flush()
  const styled = ui.serialize().nodes[0]
  assert.equal(styled.excalidraw.strokeStyle, 'dashed')
  assert.equal(styled.excalidraw.backgroundColor, '#b2f2bb')
  assert.equal(styled.excalidraw.polygon, true)
  await ui.action('undo'); flush()
  assert.equal(ui.serialize().nodes[0].excalidraw.strokeStyle, 'solid')
})

test('需求 3 & 4：保存失败即时反馈原因、顶栏持久化异常状态、冲突弹窗自动闭环重试，自动保存遇瞬时态不永久停摆', async t => {
  let attempt = 0
  let conflictResolved = 0
  const { root, ui, flush, notices, all } = mountStudio({
    async save(_board, _format, _as, _files, _automatic, options) {
      attempt++
      if (attempt === 1) {
        const err = new Error('test.canvas 已被修改、移动或删除。为保护原件，未覆盖此文件。')
        err.code = 'FILE_CONFLICT'
        throw err
      }
      if (attempt === 2 && options?.forceOverwrite) {
        return { title: 'test.canvas', format: 'canvas' }
      }
      throw new Error('EACCES: permission denied')
    },
    async resolveSaveConflict(err) {
      conflictResolved++
      assert.equal(err.code, 'FILE_CONFLICT')
      return { action: 'retry', options: { forceOverwrite: true } }
    },
  })
  t.after(() => ui.destroy())
  ui.load({ nodes: [{ id: 'n1', type: 'text', x: 0, y: 0, width: 180, height: 100, text: 'hi' }], edges: [] })
  flush()

  // 1) 第一次保存遇到 FILE_CONFLICT，自动经 resolveSaveConflict 覆盖重试成功。
  const firstOk = await ui.save()
  flush()
  assert.equal(firstOk, true)
  assert.equal(conflictResolved, 1)
  assert.equal(ui.lastSaveError(), null)

  // 2) 下次遇到权限不足（不可解决冲突），应立刻反馈清晰原因并在顶栏持久展示“保存失败”。
  const secondOk = await ui.save()
  flush()
  assert.equal(secondOk, false)
  assert.ok(ui.lastSaveError()?.message.includes('权限不足') || ui.lastSaveError()?.message.includes('EACCES'))
  assert.ok(notices.some(n => n.isError && n.msg.startsWith('保存失败：')))
  const statusEl = all(root).find(el => el.dataset?.action === 'save-status')
  assert.equal(statusEl.textContent, '保存失败')
  assert.equal(statusEl.classList.contains('rc-save-error'), true)
  assert.ok(statusEl.title.includes('EACCES'))

  // 3) 验证 autosave 遇到瞬时忙态（例如正在绘制折线）时退避重试而不永久暂停。
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let busy = true, autoCalls = 0
  const fakeStudio = {
    revision: 1, disk: 0,
    isDirty() { return this.revision !== this.disk },
    isRecording: () => false,
    isBusy: () => busy,
    canAutoSave: () => true,
    lastSaveError: () => null,
    async saveAuto() {
      autoCalls++
      if (busy) return false
      this.disk = this.revision
      return true
    },
  }
  const fakeView = {
    plugin: { preferences: { saveMode: 'idle', saveDelay: 2 } },
    document: { source: { file: { path: 'a.canvas' } } },
    studio: fakeStudio,
    isReady: () => true,
  }
  const auto = autosave(fakeView)
  t.after(() => auto.destroy())
  auto.changed()
  t.mock.timers.tick(2000)
  await new Promise(r => setImmediate(r))
  assert.equal(auto.isPaused(), false, '瞬时忙态不应导致自动保存永久暂停')
  busy = false
  t.mock.timers.tick(500)
  await new Promise(r => setImmediate(r))
  assert.equal(fakeStudio.isDirty(), false, '瞬时忙态解除后应自动重试并保存成功')
  assert.ok(autoCalls >= 2)
})

test('需求 3：PDF 括号文件名、大写 .SVG 笔迹后缀与含外层 $$ 的旧 LaTeX 节点均可无错保存', () => {
  // 大写 .SVG 后缀
  const inkBoard = {
    nodes: [],
    runeInk: [{ id: 's1', brush: 'pen', color: '#22675e', opacity: 1, width: 3, samples: [{ x: 0, y: 0, time: 0 }, { x: 20, y: 10, time: 0.1 }] }],
  }
  const svgOut = core.makeSvg(inkBoard, 'preview.SVG')
  assert.ok(svgOut.svg.startsWith('<svg'))

  // PDF 含单括号文件名 + 旧版带 $$ 的 LaTeX 节点导出 Excalidraw Markdown
  const embedBoard = {
    nodes: [
      { id: 'eq1', type: 'text', x: 0, y: 0, width: 220, height: 100, text: '$$a^2 + b^2 = c^2$$', runeEmbed: { type: 'latex', source: '$$a^2 + b^2 = c^2$$' } },
      { id: 'pdf1', type: 'file', x: 260, y: 0, width: 320, height: 420, file: '资料[2026].pdf', subpath: '#page=2', runeEmbed: { type: 'pdf', file: '资料[2026].pdf', page: 2, rect: null } },
    ],
    edges: [],
  }
  const md = core.toExcalidrawMarkdown(embedBoard)
  assert.ok(md.includes('$$a^2 + b^2 = c^2$$'))
  assert.ok(md.includes('[[资料[2026].pdf#page=2]]'))
  const parsed = core.fromExcalidrawMarkdown(md)
  assert.equal(parsed.nodes[0].runeEmbed.source, 'a^2 + b^2 = c^2')
  assert.equal(parsed.nodes[1].runeEmbed.file, '资料[2026].pdf')
})
