// node --test tests/ink-group-and-edge-styles.test.mjs
import './env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCore } from '../web/core.js'
import { mount } from '../web/studio.js'
import { curve } from '../web/ui/geometry.js'
import { buildEdgeGeometry, hasCustomEdgeStyle } from '../web/ui/edge-path.js'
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

function makeStroke(id, x0, y0, x1, y1, groupId = undefined) {
  const s = {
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
  }
  if (groupId) s.groupId = groupId
  return s
}

test('画笔逻辑编组、整图点选、副本独立分组、拆散再重新组合与画布混合编组', () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const studio = mount(root, { title: '笔迹编组.canvas', format: 'canvas' }, core)
  studio.load({
    nodes: [
      { id: 'n1', type: 'text', x: 500, y: 100, width: 160, height: 100, text: '旁白' },
    ],
    edges: [],
    runeInk: [
      makeStroke('s1', 40, 60, 120, 60),
      makeStroke('s2', 40, 110, 120, 110),
      makeStroke('s3', 200, 60, 280, 60),
    ],
  }, '笔迹编组.canvas', 'canvas')
  studio.action('one')
  win.flush()

  const all = () => walk(root)
  const stage = all().find(el => String(el.className || '').includes('rc-stage'))
  const world = all().find(el => String(el.className || '').includes('rc-world'))
  const toScreen = (wx, wy) => {
    const m = /translate\(([-\d.]+)px,([-\d.]+)px\) scale\(([-\d.]+)\)/.exec(world.style.transform || '')
    const ox = m ? Number(m[1]) : 0
    const oy = m ? Number(m[2]) : 0
    const z = m ? Number(m[3]) : 1
    return { x: wx * z + ox, y: wy * z + oy }
  }
  const clickAt = (wx, wy, extra = {}) => {
    const p = toScreen(wx, wy)
    stage.dispatch('pointerdown', { clientX: p.x, clientY: p.y, target: stage, ...extra })
    stage.dispatch('pointerup', { clientX: p.x, clientY: p.y, target: stage, ...extra })
    win.flush()
  }

  // 1) 选 s1 后 Shift 加选 s2，再点击组合按钮 -> 逻辑编组为一幅无边框图
  clickAt(80, 60)
  clickAt(80, 110, { shiftKey: true })
  const groupBtn = all().find(el => el.dataset?.action === 'group-selection')
  const ungroupBtn = all().find(el => el.dataset?.action === 'ungroup')
  assert.equal(groupBtn.hidden, false, '选中多笔画笔应显示组合按钮')
  assert.equal(ungroupBtn.hidden, true)
  groupBtn.onclick()
  win.flush()

  let saved = studio.serialize()
  assert.equal(saved.nodes.length, 1, '纯画笔逻辑组合不应创建多余的 Group 边框节点')
  const g1 = saved.runeInk.find(st => st.id === 's1').groupId
  assert.ok(g1 && typeof g1 === 'string', 's1 应写入 groupId')
  assert.equal(saved.runeInk.find(st => st.id === 's2').groupId, g1, 's2 应与 s1 共享同一 groupId')
  assert.equal(saved.runeInk.find(st => st.id === 's3').groupId, undefined, '未选中的 s3 不受影响')

  // 2) 点击空白清除选区后，仅单击 s1 -> 自动整幅图（s1 + s2）一起选中
  clickAt(400, 400)
  clickAt(80, 60)
  assert.equal(ungroupBtn.hidden, false, '选中已编组笔迹后应显示取消组合按钮')

  // 3) 创建副本 -> 副本应获得新的独立 groupId，不与原图串组
  studio.action('duplicate')
  win.flush()
  saved = studio.serialize()
  assert.equal(saved.runeInk.length, 5)
  const copyStrokes = saved.runeInk.slice(3)
  assert.ok(copyStrokes[0].groupId && copyStrokes[0].groupId !== g1)
  assert.equal(copyStrokes[0].groupId, copyStrokes[1].groupId)

  // 撤销副本，回到 3 条笔迹
  studio.action('undo')
  win.flush()

  // 4) 单击 s1 选中整组后拆散，再连同 s3 重新组合回一幅包含 3 笔的图
  clickAt(80, 60)
  ungroupBtn.onclick()
  win.flush()
  saved = studio.serialize()
  assert.equal(saved.runeInk.find(st => st.id === 's1').groupId, undefined)
  assert.equal(saved.runeInk.find(st => st.id === 's2').groupId, undefined)

  // 加选 s3 并重新 group 回一张图
  clickAt(240, 60, { shiftKey: true })
  assert.equal(groupBtn.hidden, false)
  groupBtn.onclick()
  win.flush()
  saved = studio.serialize()
  const g2 = saved.runeInk.find(st => st.id === 's1').groupId
  assert.ok(g2)
  assert.equal(saved.runeInk.find(st => st.id === 's2').groupId, g2)
  assert.equal(saved.runeInk.find(st => st.id === 's3').groupId, g2)

  // 5) 节点 + 笔迹混合选中 -> 按 Ctrl+G / group-selection 生成画布 Group 容器
  clickAt(550, 140)
  clickAt(80, 60, { shiftKey: true })
  studio.action('group-selection')
  win.flush()
  saved = studio.serialize()
  const groupNode = saved.nodes.find(n => n.type === 'group')
  assert.ok(groupNode, '节点与画笔混合编组应创建画布分组节点')
  assert.ok(groupNode.x < 40 && groupNode.x + groupNode.width > 660, '混合分组应完整包住节点与画笔联合包围盒')

  studio.destroy()
})

test('连线上直接双击原地编辑标签，并可切换曲线/直线/折线/波浪线与实线/虚线/点线', () => {
  // 1) 纯几何测试：4 种连线形状路径校验
  const a = { id: 'a', x: 0, y: 0, width: 120, height: 80 }
  const b = { id: 'b', x: 320, y: 140, width: 120, height: 80 }
  const base = curve(a, b, 'right', 'left')
  const straight = buildEdgeGeometry(base, { id: 'e1', runeStyle: { shape: 'straight' } })
  assert.match(straight.d, /^M[\d.-]+ [\d.-]+ L[\d.-]+ [\d.-]+$/)
  const elbow = buildEdgeGeometry(base, { id: 'e1', runeStyle: { shape: 'elbow' } })
  assert.ok(elbow.d.includes('Q'), '折线应包含圆角过渡指令 Q')
  const wavy = buildEdgeGeometry(base, { id: 'e1', runeStyle: { shape: 'wavy' } })
  assert.ok(wavy.d.split(' L').length > 20, '波浪线应生成多段平滑波峰采样')
  assert.equal(hasCustomEdgeStyle({ id: 'e1', runeStyle: { shape: 'wavy' } }), true)
  assert.equal(hasCustomEdgeStyle({ id: 'e1' }), false)

  // 2) 真实 studio 全链路：连线双击（即使两次点击间重建 SVG <path>）弹出原地内联编辑器
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const studio = mount(root, { title: '连线测试.canvas', format: 'canvas' }, core)
  studio.load({
    nodes: [
      { id: 'a', type: 'text', x: 40, y: 80, width: 160, height: 90, text: '起点' },
      { id: 'b', type: 'text', x: 380, y: 160, width: 160, height: 90, text: '终点' },
    ],
    edges: [
      { id: 'e1', fromNode: 'a', toNode: 'b', fromSide: 'right', toSide: 'left' },
    ],
  }, '连线测试.canvas', 'canvas')
  win.flush()

  const all = () => walk(root)
  const stage = all().find(el => String(el.className || '').includes('rc-stage'))
  const findEdgeHit = () => all().find(el => el.dataset?.edge === 'e1' && el.className === 'rc-link-hit')

  // 第 1 次点击选中连线（连线 SVG 池化原地更新样式，不销毁重建旧 path）
  const hit1 = findEdgeHit()
  assert.ok(hit1)
  stage.dispatch('pointerdown', { clientX: 280, clientY: 160, target: hit1, timeStamp: 1000 })
  stage.dispatch('pointerup', { clientX: 280, clientY: 160, target: hit1, timeStamp: 1020 })
  win.flush()

  // 第 2 次快速点击同一复用 <path>（即使不派发原生 dblclick），也直接打开原地标签编辑器
  const hit2 = findEdgeHit()
  assert.ok(hit2 && hit2 === hit1, '重绘后应持久复用同一 <path> 元素')
  stage.dispatch('pointerdown', { clientX: 280, clientY: 160, target: hit2, timeStamp: 1180 })
  stage.dispatch('pointerup', { clientX: 280, clientY: 160, target: hit2, timeStamp: 1200 })
  win.flush()

  const inlineInput = all().find(el => String(el.className || '').includes('rc-edge-input'))
  assert.ok(inlineInput, '连线上直接双击应原地弹出内联标签输入框')
  inlineInput.value = '核心依赖'
  inlineInput.dispatch('keydown', { key: 'Enter' })
  win.flush()
  assert.equal(studio.serialize().edges[0].label, '核心依赖')
  assert.equal(all().find(el => String(el.className || '').includes('rc-edge-input')), undefined)

  // 再次双击输入并按 Esc 取消 -> 保持原标签不变
  const hit3 = findEdgeHit()
  stage.dispatch('pointerdown', { clientX: 280, clientY: 160, target: hit3, timeStamp: 2000 })
  stage.dispatch('pointerup', { clientX: 280, clientY: 160, target: hit3, timeStamp: 2020 })
  win.flush()
  const hit4 = findEdgeHit()
  stage.dispatch('pointerdown', { clientX: 280, clientY: 160, target: hit4, timeStamp: 2150 })
  stage.dispatch('pointerup', { clientX: 280, clientY: 160, target: hit4, timeStamp: 2170 })
  win.flush()
  const inlineInput2 = all().find(el => String(el.className || '').includes('rc-edge-input'))
  assert.ok(inlineInput2)
  inlineInput2.value = '被取消的文字'
  inlineInput2.dispatch('keydown', { key: 'Escape' })
  win.flush()
  assert.equal(studio.serialize().edges[0].label, '核心依赖')

  // 3) 选中连线后通过 CSM 动态分组下拉菜单切换折线、波浪线、直线与虚线/点线/粗细
  const typeBtn = all().find(el => el.dataset?.csmType === 'lineType')
  const styleBtn = all().find(el => el.dataset?.csmType === 'lineStyle')
  const thickBtn = all().find(el => el.dataset?.csmType === 'lineThickness')
  assert.ok(typeBtn && styleBtn && thickBtn, '应渲染 Canvas Style Menu 三个连线分组按钮')

  const pickCsmOption = (groupBtn, label) => {
    groupBtn.onclick()
    win.flush()
    const opt = all().find(el =>
      String(el.className || '').split(/\s+/).includes('rc-csm-option') &&
      (el.textContent === label || (el.children || []).some(c => c.textContent === label))
    )
    assert.ok(opt, `应找到 CSM 子项：${label}`)
    opt.onclick()
    win.flush()
  }

  pickCsmOption(typeBtn, '折线')
  assert.equal(studio.serialize().edges[0].lineType, 'cs-line-elbow')
  assert.equal(studio.serialize().edges[0].runeStyle, undefined)

  pickCsmOption(typeBtn, '波浪线')
  assert.equal(studio.serialize().edges[0].lineType, 'cs-line-wavy')

  pickCsmOption(styleBtn, '虚线')
  assert.equal(studio.serialize().edges[0].lineStyle, 'cs-line-dashed')
  const wirePath = all().find(el => el.tagName === 'PATH' && String(el.attrs?.class || '').includes('canvas-display-path'))
  assert.ok(wirePath?.attrs?.['stroke-dasharray'], '虚线应输出 stroke-dasharray')

  pickCsmOption(thickBtn, '特粗')
  assert.equal(studio.serialize().edges[0].lineThickness, 'cs-line-thicker')

  // createRuneFrame 对带 CSM 自定义样式的连线应跳过底层贝塞尔绘制，防止与 SVG 叠影
  const frame = createRuneFrame({
    w: 1000,
    h: 600,
    camera: { x: 0, y: 0, z: 1 },
    nodes: studio.serialize().nodes,
    edges: studio.serialize().edges,
    selected: new Set(),
    hidden: new Map(),
    display: n => n,
  }, { getCurve: () => base })
  assert.equal(frame.edges.length, 0, '自定义形状/线型连线不应提交到 Rune 贝塞尔底层')

  // 右键各分组按钮可一键清除恢复默认
  typeBtn.oncontextmenu({ preventDefault() {}, stopPropagation() {} })
  styleBtn.oncontextmenu({ preventDefault() {}, stopPropagation() {} })
  thickBtn.oncontextmenu({ preventDefault() {}, stopPropagation() {} })
  win.flush()
  assert.equal(studio.serialize().edges[0].lineType, undefined)
  assert.equal(studio.serialize().edges[0].lineStyle, undefined)
  assert.equal(studio.serialize().edges[0].lineThickness, undefined)

  // Ctrl+Z 撤销一步应回到特粗
  studio.action('undo')
  win.flush()
  assert.equal(studio.serialize().edges[0].lineThickness, 'cs-line-thicker')

  studio.destroy()
})
