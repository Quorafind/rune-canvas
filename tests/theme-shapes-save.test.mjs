// node --test tests/theme-shapes-save.test.mjs
import './env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { buildSharedCss } from '../tools/build-css.mjs'
import { createCore } from '../web/core.js'
import { adaptDarkColor } from '../web/ui/geometry.js'
import { renderShape } from '../web/shapes.js'
import { autosave } from '../obsidian/autosave.js'

const core = await createCore()

class MockElement {
  childNodes = []
  attrs = {}
  classList = (() => {
    const set = new Set()
    return {
      add(...xs) { for (const x of xs) set.add(x) },
      contains(x) { return set.has(x) },
    }
  })()
  constructor(doc, nodeName) { Object.assign(this, { ownerDocument: doc, nodeName }) }
  setAttribute(key, value) { this.attrs[key] = String(value) }
  getAttribute(key) { return this.attrs[key] }
  appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node }
  append(...nodes) { for (const node of nodes) this.appendChild(node) }
  replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes) }
  closest(sel) {
    let cur = this
    while (cur) {
      if (sel.includes('.theme-dark') && cur.classList?.contains('theme-dark')) return cur
      cur = cur.parentNode
    }
    return null
  }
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
    assert.ok(css.includes(snippet), '共享样式缺少暗色适配规则: ' + snippet)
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
  const doc = {
    body: null,
    createElement: n => new MockElement(doc, n),
    createElementNS: (_, n) => new MockElement(doc, n),
  }
  doc.body = new MockElement(doc, 'body')
  doc.body.classList.add('theme-dark')
  const holder = doc.createElement('div')
  doc.body.append(holder)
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

test('需求 3：自动保存遇到瞬时忙态不永久停摆，PDF 括号、大写 .SVG 与外层 $$ LaTeX 均可无错保存', async t => {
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
