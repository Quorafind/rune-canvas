// node --test tests/zoom-and-perf.test.mjs
import './env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCore } from '../web/core.js'
import { mount } from '../web/studio.js'
import { Camera, contains, visualBounds, marqueeHits } from '../web/ui/geometry.js'
import { createSpatialIndex } from '../web/ui/spatial-index.js'
import { createView } from '../web/ui/view.js'
import { layersPanel } from '../web/ui/layers-panel.js'
import { createEmbed } from '../web/embedded.js'
import { normalizePreferences } from '../web/preferences.js'
import { hitShape, isShape } from '../web/shapes.js'
import { specOf } from '../web/embedded.js'

const core = await createCore()
test.after(() => core.dispose())

function makeDom() {
  const frames = new Map()
  let nextFrame = 1
  let nowVal = 100
  class ClassList {
    constructor(el) { this.el = el }
    list() { return (this.el.className || '').split(/\s+/).filter(Boolean) }
    set(items) { this.el.className = [...new Set(items)].join(' ') }
    add(...names) { this.set([...this.list(), ...names]) }
    remove(...names) { this.set(this.list().filter(n => !names.includes(n))) }
    toggle(name, force) {
      const has = this.contains(name)
      const on = force === undefined ? !has : Boolean(force)
      if (on) this.add(name)
      else this.remove(name)
      return on
    }
    contains(name) { return this.list().includes(name) }
  }
  const doc = {
    activeElement: null,
    hidden: false,
    body: null,
    createElement(tag) { return makeEl(tag.toUpperCase()) },
    createElementNS(_ns, tag) { return makeEl(tag.toUpperCase()) },
    createDocumentFragment() { return makeEl('#FRAGMENT') },
    createTextNode(text) { return { nodeType: 3, textContent: String(text) } },
    createTreeWalker() { return { nextNode: () => null } },
    addEventListener() {},
    removeEventListener() {},
  }
  const win = {
    document: doc,
    AbortController,
    ResizeObserver: class { observe() {} disconnect() {} },
    performance: { now: () => nowVal },
    advanceNow(ms) { nowVal += ms },
    devicePixelRatio: 2,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    getSelection: () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {}, setBaseAndExtent() {} }),
    requestAnimationFrame(fn) {
      const id = nextFrame++
      frames.set(id, fn)
      return id
    },
    cancelAnimationFrame(id) { frames.delete(id) },
    setTimeout,
    clearTimeout,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    flush() {
      for (let i = 0; i < 12 && frames.size; i++) {
        const list = [...frames.values()]
        frames.clear()
        nowVal += 16
        for (const fn of list) fn(nowVal)
      }
    },
  }
  doc.defaultView = win
  function makeEl(tag) {
    const el = {
      tagName: tag,
      nodeName: tag.toLowerCase(),
      nodeType: 1,
      ownerDocument: doc,
      parentNode: null,
      children: [],
      get childNodes() { return this.children },
      get firstChild() { return this.children[0] || null },
      get firstElementChild() { return this.children[0] || null },
      get nextElementSibling() {
        const list = this.parentNode?.children
        if (!list) return null
        return list[list.indexOf(this) + 1] || null
      },
      get lastChild() { return this.children.at(-1) || null },
      dataset: {},
      attrs: {},
      style: {
        setProperty(k, v) { this[k] = v },
        removeProperty(k) { delete this[k] },
      },
      className: '',
      textContent: '',
      value: '',
      hidden: false,
      clientWidth: 1200,
      clientHeight: 800,
      offsetWidth: 200,
      offsetHeight: 36,
      listeners: new Map(),
      appendChild(child) {
        if (child.tagName === '#FRAGMENT') {
          for (const c of [...child.children]) this.appendChild(c)
          child.children.length = 0
          return child
        }
        if (child.parentNode) child.remove()
        child.parentNode = this
        this.children.push(child)
        return child
      },
      insertBefore(child, ref) {
        if (child.parentNode) child.remove()
        child.parentNode = this
        const idx = ref ? this.children.indexOf(ref) : -1
        if (idx < 0) this.children.push(child)
        else this.children.splice(idx, 0, child)
        return child
      },
      append(...nodes) { for (const n of nodes) if (n) this.appendChild(n) },
      replaceChildren(...nodes) {
        for (const c of this.children) c.parentNode = null
        this.children.length = 0
        this.append(...nodes)
      },
      remove() {
        if (!this.parentNode) return
        const idx = this.parentNode.children.indexOf(this)
        if (idx >= 0) this.parentNode.children.splice(idx, 1)
        this.parentNode = null
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v)
        if (k === 'class') this.className = String(v)
      },
      getAttribute(k) { return k === 'class' ? this.className : (this.attrs[k] ?? null) },
      removeAttribute(k) { delete this.attrs[k] },
      hasAttribute(k) { return k in this.attrs },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set())
        this.listeners.get(type).add(fn)
      },
      removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn) },
      dispatch(type, ev = {}) {
        let defaultPrevented = false
        const event = {
          type,
          button: 0,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: 0,
          clientY: 0,
          timeStamp: nowVal,
          target: this,
          get defaultPrevented() { return defaultPrevented },
          preventDefault() { defaultPrevented = true },
          stopPropagation() {},
          ...ev,
        }
        for (const fn of [...(this.listeners.get(type) || [])]) fn(event)
        return event
      },
      focus() { doc.activeElement = this },
      select() {},
      blur() { if (doc.activeElement === this) doc.activeElement = doc.body },
      contains(target) {
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentNode
        }
        return false
      },
      closest(sel) {
        const parts = sel.split(',').map(s => s.trim())
        let cur = this
        while (cur) {
          for (const p of parts) {
            if (p.startsWith('.') && cur.classList?.contains(p.slice(1))) return cur
            if (p.startsWith('[data-') && p.endsWith(']')) {
              const raw = p.slice(6, -1)
              const [k, v] = raw.split('=')
              const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
              if (v != null) {
                if (cur.dataset?.[camel] === v.replace(/^"|"$/g, '')) return cur
              } else if (cur.dataset && camel in cur.dataset) return cur
            }
          }
          cur = cur.parentNode
        }
        return null
      },
      querySelector(sel) { return walk(this).find(el => el !== this && el.closest(sel) === el) || null },
      querySelectorAll(sel) { return walk(this).filter(el => el !== this && el.closest(sel) === el) },
      getBoundingClientRect() { return { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 } },
      setPointerCapture() {},
      releasePointerCapture() {},
    }
    el.classList = new ClassList(el)
    return el
  }
  doc.body = makeEl('BODY')
  return { doc, win }
}

function walk(el, out = []) {
  out.push(el)
  for (const c of el.children || []) walk(c, out)
  return out
}

test('Camera.tick 缩放弹簧快速收敛且整个过程保持指针锚点零漂移', () => {
  const cam = new Camera()
  const anchor = { x: 412, y: 268 }
  const worldBefore = cam.world(anchor)
  cam.zoom(anchor, 2.4)
  let steps = 0
  while (cam.tick(1 / 60) && steps < 120) {
    steps++
    const pinned = cam.screen(worldBefore)
    assert.ok(Math.hypot(pinned.x - anchor.x, pinned.y - anchor.y) < 1e-6)
  }
  assert.equal(cam.z, cam.target)
  assert.ok(steps <= 22, `缩放弹簧应在 22 帧内完成亚像素收敛，实际 ${steps} 帧`)
})

test('createEmbed 对 PDF 在放大时按目标倍率一步锁定高清像素档位', async () => {
  const { doc } = makeDom()
  const parent = doc.createElement('div')
  const requestedSides = []
  let resolveRender
  const host = {
    pdfPath: p => p,
    readBinary: async () => {
      requestedSides.push('readBinary')
      return new Promise(resolve => { resolveRender = resolve })
    },
  }
  // 使用无 pdf 文件时也会按 side 进入排队；直接检验通过 targetSide 传入更高档位时仅发起最终高档位请求
  const embed = createEmbed(parent, host)
  embed.set({ type: 'pdf', file: 'doc.pdf', page: 1, rect: null })
  // 首次当前帧 side=400（dpr=2 => 800 -> 1280 档），但 camera.target 对应的 targetSide=1200（dpr=2 => 2400 -> 2560 档）
  embed.update(true, 400, 1200)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(requestedSides.length, 1, '首帧应仅发起一次按目标档位的请求')
  // 弹簧中间帧 side 从 400 渐增到 900、1150，targetSide 始终为 1200：不应触发重复重启请求
  embed.update(true, 700, 1200)
  embed.update(true, 1150, 1200)
  await new Promise(resolve => setTimeout(resolve, 90))
  assert.equal(requestedSides.length, 1, '弹簧中间帧逼近同一目标档位时不应重复取消重启 PDF 渲染')
  resolveRender?.(new ArrayBuffer(0))
  embed.destroy()
})

test('缩放过程中可见连线 SVG 节点持久复用不重建，同时线宽、虚线与箭头顶点精确更新', () => {
  const { doc } = makeDom()
  const root = doc.createElement('div')
  const s = {
    camera: new Camera(),
    board: {
      nodes: [
        { id: 'n1', type: 'link', url: 'https://example.invalid/1', x: 100, y: 120, width: 220, height: 100 },
        { id: 'n2', type: 'link', url: 'https://example.invalid/2', x: 520, y: 240, width: 220, height: 100 },
      ],
      edges: [
        { id: 'e1', fromNode: 'n1', fromSide: 'right', toNode: 'n2', toSide: 'left', lineStyle: 'cs-line-dashed', label: '连接' },
      ],
    },
    w: 1200,
    h: 800,
    gesture: null,
    preferences: normalizePreferences(),
    selected: new Set(),
    selectedInk: new Set(),
    hidden: new Map(),
    collapsed: new Map(),
    originals: new Map(),
    drafts: new Map(),
    display: n => n,
    get nodes() { return this.board.nodes },
    get edges() { return this.board.edges },
    get strokes() { return this.board.runeInk || [] },
  }
  const view = createView(root, s, {}, core, {})
  view.draw(true, false)

  const wires = walk(view.world).find(el => String(el.className || '').includes('rc-wires'))
  assert.equal(wires.children.length, 1)
  const group1 = wires.children[0]
  const hit1 = group1.children.find(el => el.classList.contains('rc-link-hit'))
  const display1 = group1.children.find(el => el.classList.contains('canvas-display-path'))
  const arrow1 = group1.children.find(el => el.nodeName === 'polygon')
  const label1 = group1.children.find(el => el.nodeName === 'g')
  const wAt1 = display1.getAttribute('stroke-width')
  const dashAt1 = display1.getAttribute('stroke-dasharray')
  const ptsAt1 = arrow1.getAttribute('points')

  // 连续放大多帧（非 full 增量渲染）
  for (const nextZ of [1.4, 2.2, 3.5]) {
    s.camera.z = nextZ
    s.camera.target = nextZ
    view.draw(false, true)
    assert.equal(wires.children.length, 1)
    assert.equal(wires.children[0], group1, `缩放至 ${nextZ} 时 <g> 必须复用原实例`)
    assert.equal(group1.children.find(el => el.classList.contains('rc-link-hit')), hit1)
    assert.equal(group1.children.find(el => el.classList.contains('canvas-display-path')), display1)
    assert.equal(group1.children.find(el => el.nodeName === 'polygon'), arrow1)
    assert.equal(group1.children.find(el => el.nodeName === 'g'), label1)
  }
  assert.notEqual(display1.getAttribute('stroke-width'), wAt1, '缩放后线宽应原地更新')
  assert.notEqual(display1.getAttribute('stroke-dasharray'), dashAt1, '缩放后虚线周期应原地更新')
  assert.notEqual(arrow1.getAttribute('points'), ptsAt1, '缩放后箭头顶点应原地更新')
  view.destroy()
})

test('空间网格索引与 view.hit / 框选在重叠图层、分组优先、旋转图形和跨桶边界下与线性扫描 100% 一致', () => {
  const { doc } = makeDom()
  const root = doc.createElement('div')
  const lineShape = core.makeShape('sh-line', 'arrow', 490, 490, 140, 40, '#22675e')
  const rotated = { id: 'rot', type: 'link', url: 'https://example.invalid/r', x: 460, y: 120, width: 160, height: 40, excalidraw: { angle: Math.PI / 2 } }
  const nodes = [
    { id: 'grp', type: 'group', x: 0, y: 0, width: 1200, height: 900, label: '大组' },
    { id: 'n1', type: 'link', url: 'https://example.invalid/1', x: 40, y: 40, width: 200, height: 120 },
    { id: 'n2', type: 'link', url: 'https://example.invalid/2', x: 120, y: 80, width: 200, height: 120 },
    rotated,
    lineShape,
    { id: 'far', type: 'link', url: 'https://example.invalid/far', x: 3200, y: 2400, width: 180, height: 100 },
  ]
  const s = {
    camera: new Camera(),
    board: { nodes, edges: [] },
    w: 1200,
    h: 800,
    gesture: null,
    preferences: normalizePreferences(),
    selected: new Set(),
    selectedInk: new Set(),
    hidden: new Map(),
    collapsed: new Map(),
    originals: new Map(),
    drafts: new Map(),
    foldVersion: 0,
    display: n => n,
    get nodes() { return this.board.nodes },
    get edges() { return this.board.edges },
    get strokes() { return this.board.runeInk || [] },
  }
  const view = createView(root, s, {}, core, {})
  s.camera.z = 0.25
  view.draw(true, false)

  const bruteHit = (p, preferNodes) => {
    let group
    const pad = 6 / s.camera.z
    for (let i = s.nodes.length - 1; i >= 0; i--) {
      const n = s.nodes[i]
      if (s.hidden.has(n.id)) continue
      if (!specOf(n) && isShape(n) ? hitShape(n, p, pad) : contains(s.display(n), p)) {
        if (preferNodes && n.type === 'group') group ??= n
        else return n
      }
    }
    return group
  }

  const probes = [
    { x: 150, y: 100 }, // 重叠区：应命中顶层 n2
    { x: 50, y: 50 }, // 仅 n1 + grp
    { x: 900, y: 700 }, // 仅 grp
    { x: 520, y: 505 }, // 跨 512 网格边界的矢量箭头线附近（带 24px 容差）
    { x: 540, y: 140 }, // 旋转节点
    { x: 3250, y: 2450 }, // 远处桶
    { x: 9999, y: 9999 }, // 空白
  ]
  for (const pt of probes) {
    for (const preferNodes of [false, true]) {
      assert.equal(view.hit(pt, preferNodes)?.id, bruteHit(pt, preferNodes)?.id, `点 (${pt.x},${pt.y}) preferNodes=${preferNodes}`)
    }
  }

  // 验证空间索引矩形查询与暴力框选一致
  const idx = createSpatialIndex(512)
  idx.build(nodes, n => visualBounds(n))
  const boxes = [
    { x: 20, y: 20, width: 320, height: 220 },
    { x: 450, y: 450, width: 220, height: 160 },
    { x: 3100, y: 2300, width: 400, height: 300 },
  ]
  for (const box of boxes) {
    for (const mode of ['contain', 'intersect']) {
      const fast = new Set()
      idx.queryRect(box, (i, r) => {
        if (marqueeHits(box, r, mode, false, false)) fast.add(nodes[i].id)
      })
      const slow = new Set(nodes.filter(n => marqueeHits(box, visualBounds(n), mode, false, false)).map(n => n.id))
      assert.deepEqual([...fast].sort(), [...slow].sort(), `框选 ${mode} 结果应一致`)
    }
  }
  view.destroy()
})

test('嵌套子画布预览无内层降采样 scale，滚轮推进先提示再进入，带草稿退回不阻断且父画布可级联保存', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const childSaves = []
  const parentSaves = []

  const host = {
    title: '主画布',
    format: 'canvas',
    save(board) {
      parentSaves.push(board)
      return { title: '主画布', format: 'canvas' }
    },
    async openNested(node) {
      const childBoard = {
        nodes: [{ id: 'c1', type: 'text', x: 0, y: 0, width: 240, height: 140, text: '子画布原文' }],
        edges: [],
      }
      return {
        identity: node.file,
        title: '子画布',
        format: 'canvas',
        board: childBoard,
        host: {
          title: '子画布',
          format: 'canvas',
          nested: true,
          save(board) {
            childSaves.push(board)
            return { title: '子画布', format: 'canvas', nested: true }
          },
        },
        dispose() {},
      }
    },
  }

  const studio = mount(root, host, core)
  studio.load({
    nodes: [{ id: 'sub1', type: 'file', file: 'sub.canvas', x: 100, y: 100, width: 480, height: 320 }],
    edges: [],
  }, '主画布', 'canvas')
  win.flush()
  await new Promise(resolve => setTimeout(resolve, 10))
  win.flush()

  // 1) 预览态：.rc-subview 挂载且没有任何内联缩小 transform: scale(<1)
  const subNodeEl = walk(root).find(el => el.dataset?.key === 'sub1')
  const subViewEl = walk(subNodeEl).find(el => el.classList.contains('rc-subview'))
  assert.ok(subViewEl, '子画布预览实例应已挂载')
  assert.equal(subViewEl.style.transform || '', '', '未展开预览态不应施加内层缩小 transform')

  // 2) 滚轮渐进推进：先出现预告提示 .rc-sub-portal-arm，继续放大后才真正展开进入
  const stage = walk(root).find(el => el.classList.contains('rc-stage'))
  // 先缩放到 1.5x 令卡片覆盖率接近 0.6（width=480, s.w=1200 => ratio=0.4; 0.4 * 1.5 = 0.6 >= 0.56）
  await studio.action('plus')
  await studio.action('plus')
  win.flush()
  const world = walk(stage).find(el => el.classList.contains('rc-world'))
  const m = /translate\(([-\d.]+)px,([-\d.]+)px\) scale\(([-\d.]+)\)/.exec(world.style.transform || '')
  const ox = m ? Number(m[1]) : 0
  const oy = m ? Number(m[2]) : 0
  const z = m ? Number(m[3]) : 1
  const sx = (100 + 240) * z + ox
  const sy = (100 + 200) * z + oy

  // 第一次放大：落在 [0.56, 0.88) 预告区，应挂上 .rc-sub-portal-arm 而不立即吸进
  stage.dispatch('wheel', { clientX: sx, clientY: sy, ctrlKey: true, deltaY: -120, deltaX: 0, deltaMode: 0 })
  win.flush()
  assert.equal(studio.activeChild(), false, '仅达预告区时不应突兀吸进子画布')
  assert.equal(subNodeEl.classList.contains('rc-sub-portal-arm'), true, '临近钻入区应点亮预告高光')

  // 持续放大推进跨越 cover >= 0.88 && gain >= 1.16 阈值，平滑进入子画布
  for (let i = 0; i < 6 && !studio.activeChild(); i++) {
    win.advanceNow(40)
    stage.dispatch('wheel', { clientX: sx, clientY: sy, ctrlKey: true, deltaY: -180, deltaX: 0, deltaMode: 0 })
    await new Promise(resolve => setImmediate(resolve))
    win.flush()
  }
  assert.equal(studio.activeChild(), true, '持续放大推进后应平滑进入子画布')
  assert.equal(subNodeEl.classList.contains('rc-sub-portal-arm'), false, '进入子画布后预告高光应自动清除')

  // 3) 在子画布中产生未保存修改后，不保存直接 leaveChild() 退回父画布：不得阻断！
  await studio.action('note')
  win.flush()
  assert.equal(studio.isDirty(), true, '子画布新增卡片后应为脏状态')
  const left = studio.leaveChild()
  win.flush()
  assert.equal(left, true, '子画布含未保存草稿时仍应平滑退回父画布')
  assert.equal(studio.activeChild(), false, '退回后应回到父画布')

  // 4) 退回后子画布标题栏显示未保存圆点，且父画布 isDirty() 为 true，saveAll() 级联保存子画布草稿
  const dirtyDot = walk(subNodeEl).find(el => el.classList.contains('rc-sub-dirty'))
  assert.ok(dirtyDot, '子画布标题栏应存在未保存状态圆点')
  assert.equal(dirtyDot.hidden, false, '有未保存草稿时圆点应可见')
  assert.equal(studio.isDirty(), true, '父画布应感知未展开子画布的脏草稿状态')

  const savedAll = await studio.saveAll()
  assert.equal(savedAll, true, '父画布 saveAll() 应级联保存脏子画布')
  assert.equal(childSaves.length, 1, '脏子画布应被级联保存一次')
  assert.equal(dirtyDot.hidden, true, '保存完成后子画布未保存圆点应自动隐藏')
  assert.equal(studio.isDirty(), false, '全部保存后父画布应恢复干净')
  assert.equal(parentSaves.length, 0, '父画布自身无改动时无需多余写盘')

  studio.destroy()
})

test('右下角最左侧 Minimap 按钮常驻开启、点击直接收起/展开，且支持点击拖拽导航与滚轮缩放', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const studio = mount(root, { title: '小地图测试', format: 'canvas' }, core)
  studio.load({
    nodes: [
      { id: 'n1', type: 'text', x: -600, y: -400, width: 220, height: 140, text: '左上' },
      { id: 'n2', type: 'text', x: 1400, y: 900, width: 240, height: 150, text: '右下' },
    ],
    edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2' }],
  }, '小地图测试', 'canvas')
  win.flush()

  const all = () => walk(root)
  const zoomBar = all().find(el => el.classList.contains('rc-zoom'))
  const minimapEl = all().find(el => el.classList.contains('rc-minimap'))
  const minimapStage = all().find(el => el.classList.contains('rc-minimap-stage'))
  const minimapViewport = all().find(el => el.classList.contains('rc-minimap-viewport'))
  assert.ok(zoomBar && minimapEl && minimapStage && minimapViewport)

  // 1) 右下角最左侧为 minimap 按钮，其后是分隔竖线与缩放按钮
  const firstChild = zoomBar.children[0]
  assert.equal(firstChild.dataset?.action, 'minimap', '右下角缩放栏最左侧应为 Minimap 按钮')
  assert.equal(zoomBar.children[1].classList.contains('rc-divider'), true, 'Minimap 按钮与缩放区之间应有竖线分隔')
  assert.equal(zoomBar.children[2].dataset?.action, 'minus')

  // 2) 默认常驻开启；按 Esc、点空白或切工具不会关闭小地图
  assert.equal(minimapEl.hidden, false, '小地图默认应常驻开启')
  assert.equal(firstChild.getAttribute('aria-pressed'), 'true')
  assert.equal(firstChild.getAttribute('aria-expanded'), 'true')
  assert.ok(minimapViewport.style.transform, '小地图视口框首屏应已完成定位')

  root.dispatch('keydown', { key: 'Escape' })
  await studio.action('hand')
  await studio.action('select')
  win.flush()
  assert.equal(minimapEl.hidden, false, '按 Esc 或切换工具时常驻小地图不应自动收起')

  // 3) 点击 Minimap 按钮直接收起，再次点击重新展开
  firstChild.onclick()
  win.flush()
  assert.equal(minimapEl.hidden, true, '点击 Minimap 按钮后应直接收起')
  assert.equal(firstChild.getAttribute('aria-pressed'), 'false')
  assert.equal(firstChild.getAttribute('aria-expanded'), 'false')

  firstChild.onclick()
  win.flush()
  assert.equal(minimapEl.hidden, false, '再次点击 Minimap 按钮应重新展开')
  assert.equal(firstChild.getAttribute('aria-pressed'), 'true')

  // 4) 在小地图上点击与拖拽可导航主画布，滚轮可缩放，且不污染脏状态
  const world = all().find(el => el.classList.contains('rc-world'))
  const parseTransform = () => {
    const m = /translate\(([-\d.]+)px,([-\d.]+)px\) scale\(([-\d.]+)\)/.exec(world.style.transform || '')
    return m ? { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) } : null
  }
  await studio.action('plus')
  await studio.action('plus')
  win.flush()
  const beforeCam = parseTransform()
  minimapStage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 172, height: 112, right: 172, bottom: 112 })
  minimapStage.dispatch('pointerdown', { clientX: 150, clientY: 95, button: 0, pointerId: 7 })
  win.flush()
  const afterClickCam = parseTransform()
  assert.ok(afterClickCam.x !== beforeCam.x || afterClickCam.y !== beforeCam.y, '点击小地图应移动主画布相机')

  minimapStage.dispatch('pointermove', { clientX: 40, clientY: 30, button: 0, pointerId: 7 })
  minimapStage.dispatch('pointerup', { clientX: 40, clientY: 30, button: 0, pointerId: 7 })
  win.flush()
  const afterDragCam = parseTransform()
  assert.ok(afterDragCam.x > afterClickCam.x && afterDragCam.y > afterClickCam.y, '向小地图左上拖动应平移主画布向左上看')

  minimapStage.dispatch('wheel', { deltaY: -120 })
  win.flush()
  const afterWheelCam = parseTransform()
  assert.ok(afterWheelCam.z > afterDragCam.z, '在小地图上滚轮向上滚动应放大主画布')
  assert.equal(studio.isDirty(), false, '小地图开关与导航不应标脏画布文档')

  studio.destroy()
})

test('单选/多选/拖拽与 Alt 复制拖拽的光标状态类严格区分，避免多选悬浮编辑器误显文本光标', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const studio = mount(root, { title: '光标测试', format: 'canvas' }, core)
  studio.load({
    nodes: [
      { id: 't1', type: 'text', x: 100, y: 100, width: 220, height: 140, text: '第一张文本卡片' },
      { id: 't2', type: 'text', x: 420, y: 100, width: 220, height: 140, text: '第二张文本卡片' },
      { id: 'ro', type: 'file', file: 'note.md', subpath: '#sec', x: 100, y: 320, width: 220, height: 140 },
    ],
    edges: [],
  }, '光标测试', 'canvas')
  win.flush()

  const all = () => walk(root)
  const stage = all().find(el => el.classList.contains('rc-stage'))
  const nodeEls = () => all().filter(el => el.classList.contains('rc-node'))
  assert.ok(stage)
  const t1El = nodeEls().find(el => el.dataset?.key === 't1')
  const roEl = nodeEls().find(el => el.dataset?.key === 'ro')
  assert.equal(t1El.classList.contains('rc-editable-card'), true, '普通文本卡片应标记可编辑能力类')
  assert.equal(roEl.classList.contains('rc-editable-card'), false, '只读 subpath 卡片不应标记可编辑能力类')

  const screenOf = (wx, wy) => {
    const world = all().find(el => el.classList.contains('rc-world'))
    const m = /translate\(([-\d.]+)px,([-\d.]+)px\) scale\(([-\d.]+)\)/.exec(world.style.transform || '')
    return { x: wx * Number(m[3]) + Number(m[1]), y: wy * Number(m[3]) + Number(m[2]) }
  }

  // 1) 单选一张文本卡片：stage 具有 rc-sole-select，无 rc-multi-selected
  const p1 = screenOf(210, 170)
  stage.dispatch('pointerdown', { clientX: p1.x, clientY: p1.y, button: 0, pointerId: 1 })
  stage.dispatch('pointerup', { clientX: p1.x, clientY: p1.y, button: 0, pointerId: 1 })
  win.flush()
  assert.equal(stage.classList.contains('rc-sole-select'), true, '单选可编辑卡片应允许正文区显示文本光标')
  assert.equal(stage.classList.contains('rc-multi-selected'), false)

  // 2) Shift 加选第二张卡片（多选）：必须关闭 rc-sole-select 并开启 rc-multi-selected，悬浮编辑器退回手套光标
  const p2 = screenOf(530, 170)
  stage.dispatch('pointerdown', { clientX: p2.x, clientY: p2.y, button: 0, shiftKey: true, pointerId: 2 })
  stage.dispatch('pointerup', { clientX: p2.x, clientY: p2.y, button: 0, shiftKey: true, pointerId: 2 })
  win.flush()
  assert.equal(stage.classList.contains('rc-multi-selected'), true, '多选态应标记 rc-multi-selected')
  assert.equal(stage.classList.contains('rc-sole-select'), false, '多选态绝不可标记 rc-sole-select')

  // 3) 拖动多选卡片：移动期间 stage 应标记 rc-dragging（手套 grabbing），松手后清除
  stage.dispatch('pointerdown', { clientX: p1.x, clientY: p1.y, button: 0, pointerId: 3 })
  stage.dispatch('pointermove', { clientX: p1.x + 60, clientY: p1.y + 20, button: 0, pointerId: 3 })
  win.flush()
  assert.equal(stage.classList.contains('rc-dragging'), true, '拖动卡片期间应标记 rc-dragging')
  assert.equal(stage.classList.contains('rc-copy-dragging'), false)

  // 途中按住 Alt 切为复制拖动：stage 应切为 rc-copy-dragging
  stage.dispatch('pointermove', { clientX: p1.x + 80, clientY: p1.y + 30, button: 0, altKey: true, pointerId: 3 })
  win.flush()
  assert.equal(stage.classList.contains('rc-copy-dragging'), true, 'Alt 复制拖动期间应标记 rc-copy-dragging')
  assert.equal(stage.classList.contains('rc-dragging'), false)

  stage.dispatch('pointerup', { clientX: p1.x + 80, clientY: p1.y + 30, button: 0, altKey: true, pointerId: 3 })
  win.flush()
  assert.equal(stage.classList.contains('rc-dragging'), false)
  assert.equal(stage.classList.contains('rc-copy-dragging'), false)

  studio.destroy()
})

test('子画布携带草稿退回父画布后，save / saveAuto / package 均自动级联保存子画布', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  let childSaveCount = 0
  let parentSaveCount = 0
  let packageCount = 0
  let parentChangeNotified = 0
  const host = {
    title: 'Web主画布',
    format: 'canvas',
    onChange() { parentChangeNotified++ },
    async save() {
      parentSaveCount++
      return { title: 'Web主画布', format: 'canvas' }
    },
    async package() {
      packageCount++
    },
    async openNested() {
      return {
        identity: 'sub.canvas',
        title: '子画布',
        format: 'canvas',
        board: {
          nodes: [{ id: 'c1', type: 'text', x: 0, y: 0, width: 200, height: 120, text: '子卡' }],
          edges: [],
        },
        host: {
          title: '子画布',
          format: 'canvas',
          async save() {
            childSaveCount++
            return { title: '子画布', format: 'canvas', nested: true }
          },
        },
        dispose() {},
      }
    },
  }
  const studio = mount(root, host, core)
  studio.load({
    nodes: [{ id: 'sub', type: 'file', file: 'sub.canvas', x: 0, y: 0, width: 420, height: 300 }],
    edges: [],
  }, 'Web主画布', 'canvas')
  win.flush()
  await new Promise(resolve => setImmediate(resolve))
  win.flush()

  // 进入子画布，新增节点并携带草稿退回
  const enterBtn = walk(root).find(el => el.classList.contains('rc-sub-enter'))
  assert.ok(enterBtn)
  enterBtn.onclick()
  await new Promise(resolve => setImmediate(resolve))
  win.flush()
  await studio.action('note')
  win.flush()
  const backBtn = walk(root).find(el => el.classList.contains('rc-sub-back'))
  assert.ok(backBtn)
  await backBtn.onclick()
  win.flush()
  assert.ok(parentChangeNotified > 0, '子画布携带草稿退回后应触发父宿主 onChange 以便自动保存')

  // 1) 父画布 saveAuto 应级联保存脏子画布且不重复保存未改动的父画布
  const autoOk = await studio.saveAuto()
  assert.equal(autoOk, true, 'saveAuto 应级联保存脏子画布')
  assert.equal(childSaveCount, 1)
  assert.equal(parentSaveCount, 0)

  // 2) 再次弄脏子画布后调用 Web 端 package 导出 ZIP，应先自动级联保存子画布
  enterBtn.onclick()
  await new Promise(resolve => setImmediate(resolve))
  win.flush()
  await studio.action('note')
  win.flush()
  const backBtn2 = walk(root).find(el => el.classList.contains('rc-sub-back'))
  await backBtn2.onclick()
  win.flush()
  assert.equal(studio.isDirty(), true)

  await studio.action('package')
  assert.equal(childSaveCount, 2, '导出 ZIP 前应先级联保存脏子画布草稿')
  assert.equal(packageCount, 1)
  assert.equal(studio.isDirty(), false)

  studio.destroy()
})

test('layersPanel 在大量节点下启用固定行高虚拟滚动，滚动与搜索均保持极少 DOM 挂载', () => {
  const { doc } = makeDom()
  const root = doc.createElement('div')
  const panel = layersPanel(root, {})
  const nodes = Array.from({ length: 1200 }, (_, i) => ({
    id: `card-${i}`,
    type: 'text',
    x: (i % 40) * 300,
    y: Math.floor(i / 40) * 200,
    width: 240,
    height: 140,
    text: `卡片标题 #${i}`,
  }))
  panel.update({ nodes, strokes: [], selected: new Set(), selectedInk: new Set(), palette: null })
  panel.setOpen(true)

  const body = walk(root).find(el => el.classList.contains('rc-ly-body'))
  assert.ok(body)
  assert.equal(body.classList.contains('rc-ly-virtual'), true, '超过阈值应自动启用虚拟滚动模式')
  const rowsTop = walk(body).filter(el => el.classList.contains('rc-ly-row'))
  assert.ok(rowsTop.length > 15 && rowsTop.length < 60, `首屏仅应挂载视口与缓冲行，实际 ${rowsTop.length}`)
  const padsTop = walk(body).filter(el => el.classList.contains('rc-ly-pad'))
  assert.equal(padsTop.length, 1, '滚动在顶部时仅需底部垫片')
  assert.equal(rowsTop[0].dataset.layerId, 'card-1199', 'Z-order 最顶层节点应排首位')

  // 向下滚动 500 行后，窗口切片跟随移动且上下双垫片维持总滚动高度
  body.clientHeight = 512
  body.scrollTop = 500 * 32
  body.dispatch('scroll')
  const rowsMid = walk(body).filter(el => el.classList.contains('rc-ly-row'))
  const padsMid = walk(body).filter(el => el.classList.contains('rc-ly-pad'))
  assert.equal(padsMid.length, 2, '滚至中部时应有上下双垫片')
  assert.ok(rowsMid.some(r => r.dataset.layerId === 'card-699'), '滚动至第 500 行应渲染对应中段节点')

  // 输入精确搜索关键词后退回普通少量列表并精准命中
  const input = walk(root).find(el => el.classList.contains('rc-ly-input'))
  input.value = '#1188'
  input.oninput()
  const rowsFiltered = walk(body).filter(el => el.classList.contains('rc-ly-row'))
  assert.equal(rowsFiltered.length, 1)
  assert.equal(rowsFiltered[0].dataset.layerId, 'card-1188')
  assert.equal(body.classList.contains('rc-ly-virtual'), false, '筛选后少量结果应退出虚拟模式')

  panel.destroy()
})
