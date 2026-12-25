import test from 'node:test'
import assert from 'node:assert/strict'
import { createCore } from '../web/core.js'
import { mount } from '../web/studio.js'
import {
  DEFAULT_CSM_EDGE_CONFIG,
  applyEdgeStyleAttr,
  edgeAttrValue,
  edgeStyleClasses,
  parseCanvasStyleMenuConfig,
  resolveEdgeMenuConfig,
} from '../web/edge-style-menu.js'
import { edgeDashArray, edgeStyleOf, edgeWidthMultiplier } from '../web/ui/edge-path.js'
import { isTextBoxShape, shapeTextMetrics } from '../web/shapes.js'

const core = await createCore()
test.after(() => core.dispose())

function makeDom() {
  const frames = new Map()
  let nextFrame = 1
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
    addEventListener() {},
    removeEventListener() {},
  }
  const win = {
    document: doc,
    AbortController,
    ResizeObserver: class { observe() {} disconnect() {} },
    performance: { now: () => Date.now() },
    devicePixelRatio: 2,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    URL: {
      createObjectURL: () => 'blob:mock-png',
      revokeObjectURL() {},
    },
    Image: class {
      set src(_v) { queueMicrotask(() => this.onload?.()) }
    },
    XMLSerializer: class { serializeToString() { return '<svg></svg>' } },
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
    flush() {
      for (let i = 0; i < 6 && frames.size; i++) {
        const list = [...frames.values()]
        frames.clear()
        for (const fn of list) fn(performance.now())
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
      get childElementCount() { return this.children.length },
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
      scrollHeight: 28,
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
          timeStamp: Date.now(),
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
            if (p.toUpperCase() === cur.tagName) return cur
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
      hasPointerCapture() { return false },
      getContext() {
        return {
          font: '',
          measureText: s => ({ width: String(s).length * 10 }),
          save() {}, restore() {}, scale() {}, translate() {}, clip() {},
          beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arcTo() {}, arc() {},
          fill() {}, stroke() {}, fillRect() {}, fillText() {}, drawImage() {},
          setLineDash() {},
        }
      },
      toBlob(cb) {
        // 合法 8 字节 PNG 魔数头
        cb(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' }))
      },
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

test('Canvas Style Menu 配置解析：支持插件完整 data.json、自定义 edge 项、优先级覆盖与旧 runeStyle 平滑迁移', () => {
  const sampleDataJson = {
    currentConfig: 'custom',
    configs: {
      default: { menuItems: [], subMenuItems: {} },
      custom: {
        menuItems: [
          { class: 'cs-line-type', type: 'lineType', icon: 'cs-border-corner-pill', name: '线条形态', cat: 'edge', enable: true },
          { class: 'cs-line-glow', type: 'lineGlow', icon: 'edge-wavy', name: '霓虹发光', cat: 'edge', enable: true },
          { class: 'cs-node-only', type: 'borderStyle', icon: 'square', name: '仅节点', cat: 'node', enable: true },
          { class: 'cs-disabled', type: 'disabledEdge', icon: 'minus', name: '禁用项', cat: 'edge', enable: false },
        ],
        subMenuItems: {
          lineType: [
            { class: 'cs-line-straight', type: 'lineType', icon: 'minus', name: '直线', enable: true },
            { class: 'cs-line-elbow', type: 'lineType', icon: 'cs-elbow', name: '直角折线', enable: true },
          ],
          lineGlow: [
            { class: 'cs-glow-cyan', type: 'lineGlow', icon: 'edge-wavy', name: '青色霓虹', enable: true },
          ],
        },
      },
    },
  }

  const parsed = parseCanvasStyleMenuConfig(sampleDataJson)
  assert.ok(parsed)
  assert.deepEqual(parsed.menuItems.map(m => m.type), ['lineType', 'lineGlow'])
  assert.equal(parsed.subMenuItems.lineGlow[0].class, 'cs-glow-cyan')

  // 优先级：自定义 JSON > 宿主配置 > 默认配置
  const fromHost = resolveEdgeMenuConfig({ customJson: '', hostConfig: sampleDataJson, syncHost: true })
  assert.deepEqual(fromHost.menuItems.map(m => m.type), ['lineType', 'lineGlow'])

  const disabledSync = resolveEdgeMenuConfig({ customJson: '', hostConfig: sampleDataJson, syncHost: false })
  assert.deepEqual(disabledSync, DEFAULT_CSM_EDGE_CONFIG)

  const customOverride = resolveEdgeMenuConfig({
    customJson: JSON.stringify({
      menuItems: [{ class: 'cs-custom', type: 'lineAura', icon: 'edge-curve', name: '光环', cat: 'edge', enable: true }],
      subMenuItems: { lineAura: [] },
    }),
    hostConfig: sampleDataJson,
    syncHost: true,
  })
  assert.deepEqual(customOverride.menuItems.map(m => m.type), ['lineAura'])

  // 兼容读取旧版 runeStyle，修改任意字段时自动平滑迁移并清理 runeStyle
  const legacyEdge = { id: 'e1', fromNode: 'a', toNode: 'b', runeStyle: { shape: 'elbow', dash: 'dotted' } }
  assert.equal(edgeAttrValue(legacyEdge, 'lineType'), 'cs-line-elbow')
  assert.equal(edgeAttrValue(legacyEdge, 'lineStyle'), 'cs-line-dotted')
  assert.deepEqual(edgeStyleOf(legacyEdge), { shape: 'elbow', dash: 'dotted', thickness: 'normal' })

  const migrated = applyEdgeStyleAttr(legacyEdge, 'lineThickness', 'cs-line-thicker')
  assert.equal(migrated.runeStyle, undefined)
  assert.equal(migrated.lineType, 'cs-line-elbow')
  assert.equal(migrated.lineStyle, 'cs-line-dotted')
  assert.equal(migrated.lineThickness, 'cs-line-thicker')
  assert.deepEqual(edgeStyleClasses(migrated), ['cs-line-elbow', 'cs-line-dotted', 'cs-line-thicker'])

  assert.ok(edgeDashArray('dashed-round', 1))
  assert.ok(edgeDashArray('dotted-line', 1))
  assert.equal(edgeWidthMultiplier('thick'), 2.1)
  assert.equal(edgeWidthMultiplier('thicker'), 3.1)
})

test('连线双击焦点保护 + 刷色模式穿透双击 + CSM 宿主配置透传 SVG 类名', () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const hostCsmConfig = {
    menuItems: [
      ...DEFAULT_CSM_EDGE_CONFIG.menuItems,
      { class: 'cs-flow-anim', type: 'lineFlow', icon: 'edge-wavy', name: '流动效果', cat: 'edge', enable: true },
    ],
    subMenuItems: {
      ...DEFAULT_CSM_EDGE_CONFIG.subMenuItems,
      lineFlow: [],
    },
  }
  const studio = mount(root, {
    title: 'CSM连线.canvas',
    format: 'canvas',
    getEdgeStyleMenuConfig: () => hostCsmConfig,
  }, core)
  studio.load({
    nodes: [
      { id: 'a', type: 'text', x: 40, y: 100, width: 160, height: 90, text: '起点' },
      { id: 'b', type: 'text', x: 380, y: 160, width: 160, height: 90, text: '终点' },
    ],
    edges: [{ id: 'e1', fromNode: 'a', toNode: 'b', fromSide: 'right', toSide: 'left' }],
  }, 'CSM连线.canvas', 'canvas')
  win.flush()

  const all = () => walk(root)
  const stage = all().find(el => el.classList.contains('rc-stage'))
  assert.equal(stage.getAttribute('aria-label'), null, '画布舞台不应设置 aria-label 避免 Obsidian 底部常驻原生 tooltip')
  const choice = all().find(el => el.classList.contains('rc-choice'))
  const brushBanner = all().find(el => el.classList.contains('rc-brush-banner'))
  const findHit = () => all().find(el => el.dataset?.edge === 'e1' && el.classList.contains('rc-link-hit'))

  // 1) .rc-choice 的 pointerdown/mousedown 阻止默认获焦，不滞留焦点
  const pdEv = choice.dispatch('pointerdown', { target: choice })
  const mdEv = choice.dispatch('mousedown', { target: choice })
  assert.equal(pdEv.defaultPrevented, true)
  assert.equal(mdEv.defaultPrevented, true)

  // 2) 开启连续刷色模式：显示顶部提示条，且双击连线依然能进入原地标签编辑（不再被静默吞掉）
  studio.action('color-brush')
  win.flush()
  assert.equal(brushBanner.hidden, false, '刷色态应显示顶部提示条')

  const hit1 = findHit()
  stage.dispatch('pointerdown', { clientX: 280, clientY: 160, target: hit1, timeStamp: 1000 })
  stage.dispatch('pointerup', { clientX: 280, clientY: 160, target: hit1, timeStamp: 1020 })
  win.flush()

  const hit2 = findHit()
  stage.dispatch('pointerdown', { clientX: 280, clientY: 160, target: hit2, timeStamp: 1140 })
  stage.dispatch('pointerup', { clientX: 280, clientY: 160, target: hit2, timeStamp: 1160 })

  // 进入连线编辑态瞬间 .rc-choice 应已同步隐藏（不等待下一帧 rAF）
  assert.equal(choice.hidden, true, '双击进入连线编辑态应同步隐藏悬浮样式栏')
  const edgeInput = all().find(el => el.classList.contains('rc-edge-input'))
  assert.ok(edgeInput, '刷色模式下双击连线也应稳定弹出原地输入框')
  assert.equal(doc.activeElement, edgeInput)

  // 打开 160ms 内触发外部瞬时 blur（焦点落回 stage）不应误关闭输入框
  edgeInput.dispatch('blur', { relatedTarget: stage })
  assert.ok(all().find(el => el.classList.contains('rc-edge-input')), '首帧瞬时 blur 不应误关连线输入框')

  edgeInput.value = '刷色态编辑成功'
  edgeInput.dispatch('keydown', { key: 'Enter' })
  win.flush()
  assert.equal(studio.serialize().edges[0].label, '刷色态编辑成功')

  // 点击提示条退出按钮退出刷色态
  const exitBtn = all().find(el => el.dataset?.action === 'brush-banner-exit')
  exitBtn.onclick()
  win.flush()
  assert.equal(brushBanner.hidden, true)

  // 3) 选中连线后应用自定义 CSM 开关项（无子菜单直接 toggle），并检查 SVG 兼容类名透传
  const flowBtn = all().find(el => el.dataset?.csmType === 'lineFlow')
  assert.ok(flowBtn, '应动态渲染宿主 CSM 配置中的自定义分组按钮')
  flowBtn.onclick()
  win.flush()
  assert.equal(studio.serialize().edges[0].lineFlow, 'cs-flow-anim')

  const wires = all().find(el => el.classList.contains('rc-wires'))
  assert.equal(wires.classList.contains('canvas-edges'), true, '连线图层应带 canvas-edges 兼容类名')
  const edgeGroup = all().find(el => el.classList.contains('rc-edge-group'))
  assert.equal(edgeGroup.classList.contains('cs-flow-anim'), true, '连线 SVG <g> 应透传自定义 CSM CSS 类名')
  assert.ok(all().find(el => el.classList.contains('canvas-display-path')), '连线路径应带 canvas-display-path 类名')

  // 4) 保持连线选中态时，直接双击画布上的方框图形应打开图形编辑器而非被旧 s.edge 劫持
  const rect = core.makeShape('box-after-edge', 'rectangle', 40, 260, 200, 120, '#22675e')
  studio.load({
    nodes: [
      { id: 'a', type: 'text', x: 40, y: 80, width: 140, height: 80, text: '起点' },
      { id: 'b', type: 'text', x: 340, y: 80, width: 140, height: 80, text: '终点' },
      rect,
    ],
    edges: [{ id: 'e1', fromNode: 'a', toNode: 'b', fromSide: 'right', toSide: 'left' }],
  }, 'CSM连线.canvas', 'canvas')
  studio.action('one')
  win.flush()
  const hitAfter = findHit()
  stage.dispatch('pointerdown', { clientX: 260, clientY: 120, target: hitAfter, timeStamp: 5000 })
  stage.dispatch('pointerup', { clientX: 260, clientY: 120, target: hitAfter, timeStamp: 5010 })
  win.flush()
  // 直接在方框中心派发双击（模拟选完连线后立刻去双击方框）
  const rectEl = all().find(el => el.dataset?.key === 'box-after-edge')
  const rx = parseFloat(rectEl.style.left) + parseFloat(rectEl.style.width) / 2
  const ry = parseFloat(rectEl.style.top) + parseFloat(rectEl.style.height) / 2
  // 处于 100% 缩放，取 world->screen 位置（cam.x/y 居中偏移）
  const worldEl = all().find(el => el.classList.contains('rc-world'))
  const m = /translate\(([\d.-]+)px,([\d.-]+)px\)/.exec(worldEl.style.transform || '')
  const cx = (m ? Number(m[1]) : 0) + rx
  const cy = (m ? Number(m[2]) : 0) + ry
  stage.dispatch('dblclick', { clientX: cx, clientY: cy, target: stage, timeStamp: 6000 })
  win.flush()
  assert.ok(all().find(el => el.classList.contains('rc-shape-input')), '选中连线后直接双击方框应打开图形编辑器')
  assert.equal(all().find(el => el.classList.contains('rc-edge-input')), undefined, '不应误开连线编辑器')

  studio.destroy()
})

test('闭合图形（方框/椭圆/菱形）双击原地居中编辑、编辑期隐藏底层文字、Enter 键位与撤销', () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const studio = mount(root, { title: '图形编辑.canvas', format: 'canvas' }, core)
  const rectShape = core.makeShape('rect1', 'rectangle', 100, 100, 240, 140, '#22675e')
  rectShape.text = '初始居中'
  const diamondShape = core.makeShape('dia1', 'diamond', 420, 100, 200, 160, '#22675e')
  assert.equal(isTextBoxShape(rectShape), true)
  assert.equal(isTextBoxShape(diamondShape), true)
  const dm = shapeTextMetrics(diamondShape, core)
  assert.equal(dm.textAlign, 'center')
  assert.equal(dm.verticalAlign, 'middle')

  studio.load({ nodes: [rectShape, diamondShape], edges: [] }, '图形编辑.canvas', 'canvas')
  win.flush()

  const all = () => walk(root)
  const choice = all().find(el => el.classList.contains('rc-choice'))

  // 选中矩形并触发编辑（模拟双击/F2/Enter）
  studio.action('select-all')
  win.flush()
  const stage = all().find(el => el.classList.contains('rc-stage'))
  // 直接通过 studio 内部双击或单选编辑
  studio.load({ nodes: [rectShape], edges: [] }, '图形编辑.canvas', 'canvas')
  win.flush()
  studio.action('select-all')
  win.flush()
  studio.action('edit')
  win.flush()

  assert.equal(choice.hidden, true, '图形原地编辑时隐藏悬浮操作栏')
  const shapeEditor = all().find(el => el.classList.contains('rc-shape-editor'))
  const shapeInput = all().find(el => el.classList.contains('rc-shape-input'))
  assert.ok(shapeEditor && shapeInput, '应弹出居中图形编辑器')
  assert.equal(shapeInput.style.textAlign, 'center')
  assert.equal(shapeEditor.style.alignItems, 'center')

  // 编辑期间底层 SVG 不再绘制旧 <text> 防重影
  const shapeSvg = all().find(el => el.classList.contains('rc-shape-svg'))
  assert.equal(walk(shapeSvg).filter(el => el.tagName === 'TEXT').length, 0, '编辑期间应隐藏底层 SVG 文字防重影')

  // newline 模式下 Enter 不退出，Ctrl+Enter 提交
  shapeInput.value = '居中标题\n第二行'
  shapeInput.dispatch('keydown', { key: 'Enter' })
  assert.ok(all().find(el => el.classList.contains('rc-shape-input')), '默认 newline 模式下 Enter 不应退出编辑')
  shapeInput.dispatch('keydown', { key: 'Enter', ctrlKey: true })
  win.flush()
  assert.equal(studio.serialize().nodes[0].text, '居中标题\n第二行')

  // 退出编辑后底层 SVG 恢复渲染 <text>
  const shapeSvgAfter = all().find(el => el.classList.contains('rc-shape-svg'))
  assert.ok(walk(shapeSvgAfter).filter(el => el.tagName === 'TEXT').length > 0, '提交后应恢复底层 SVG 文字')

  // 切换为 finish 模式后，单按 Enter 直接提交，Shift+Enter 保持编辑
  studio.updatePreferences({ editEnterMode: 'finish' })
  studio.action('edit')
  win.flush()
  const input2 = all().find(el => el.classList.contains('rc-shape-input'))
  input2.value = '一键提交'
  input2.dispatch('keydown', { key: 'Enter', shiftKey: true })
  assert.ok(all().find(el => el.classList.contains('rc-shape-input')), 'Shift+Enter 应保持编辑态')
  input2.dispatch('keydown', { key: 'Enter' })
  win.flush()
  assert.equal(studio.serialize().nodes[0].text, '一键提交')

  // Ctrl+Z 撤销恢复上一次文字
  studio.action('undo')
  win.flush()
  assert.equal(studio.serialize().nodes[0].text, '居中标题\n第二行')

  // Excalidraw 双向转换校验：居中绑定文本与 CSM 连线样式完整往返
  const boardWithAll = {
    nodes: [studio.serialize().nodes[0], diamondShape],
    edges: [{
      id: 'e-csm',
      fromNode: 'rect1',
      toNode: 'dia1',
      lineType: 'cs-line-elbow',
      lineStyle: 'cs-line-dashed',
      lineThickness: 'cs-line-thick',
    }],
  }
  const ex = core.toExcalidraw(boardWithAll)
  const boundTextEl = ex.elements.find(e => e.type === 'text' && e.containerId === 'rect1')
  assert.ok(boundTextEl, '导出 Excalidraw 应生成绑定文本元素')
  assert.equal(boundTextEl.textAlign, 'center')
  assert.equal(boundTextEl.verticalAlign, 'middle')
  const arrowEl = ex.elements.find(e => e.type === 'arrow')
  assert.ok(arrowEl, '导出 Excalidraw 应生成连线箭头')
  assert.equal(arrowEl.elbowed, true)
  assert.equal(arrowEl.strokeStyle, 'dashed')
  assert.equal(arrowEl.strokeWidth, 3)
  const roundtripped = core.fromExcalidraw(ex)
  assert.equal(roundtripped.nodes[0].text, '居中标题\n第二行')
  assert.equal(roundtripped.edges[0].lineType, 'cs-line-elbow')
  assert.equal(roundtripped.edges[0].lineStyle, 'cs-line-dashed')
  assert.equal(roundtripped.edges[0].lineThickness, 'cs-line-thick')

  assert.ok(stage)
  studio.destroy()
})

test('Ctrl+拖动空白弹出区域创建菜单：支持按框尺寸新建卡片/分组与导出选中区域 PNG 截图', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const savedShots = []
  let lastMenu = null
  const studio = mount(root, {
    title: '区域拉框.canvas',
    format: 'canvas',
    pickVaultFile: async () => null,
    contextMenu(_ev, items, onClose) {
      lastMenu = { items, onClose }
      return { hide() { onClose?.() } }
    },
    saveScreenshot: async (blob, name) => {
      savedShots.push({ size: blob.size, type: blob.type, name })
      return 'Attachments/' + name
    },
  }, core)
  studio.load({
    nodes: [{ id: 'base', type: 'text', x: 50, y: 50, width: 160, height: 100, text: '已有卡片' }],
    edges: [],
  }, '区域拉框.canvas', 'canvas')
  await studio.action('one')
  win.flush()

  const all = () => walk(root)
  const stage = all().find(el => el.classList.contains('rc-stage'))

  // 1) Ctrl+拖动空白拉方框 -> 弹出区域菜单（含截图两项 + 创建节点项）
  stage.dispatch('pointerdown', { clientX: 600, clientY: 300, ctrlKey: true, target: stage })
  stage.dispatch('pointermove', { clientX: 920, clientY: 510, ctrlKey: true, target: stage })
  win.flush()
  assert.ok(all().find(el => el.classList.contains('rc-region-box')), '拖动过程应渲染区域虚线框')

  stage.dispatch('pointerup', { clientX: 920, clientY: 510, ctrlKey: true, target: stage })
  win.flush()
  assert.ok(lastMenu, 'Ctrl 拉框松手后应弹出区域操作菜单')
  const titles = lastMenu.items.filter(Boolean).map(i => i.title)
  assert.ok(titles.includes('复制选中区域截图 (PNG)'), '菜单顶部应提供复制区域截图')
  assert.ok(titles.includes('保存选中区域截图 (PNG)'), '菜单顶部应提供保存区域截图')
  assert.ok(titles.includes('新建文本卡片'), '菜单应保留新建文本卡片入口')
  assert.ok(titles.includes('新建分组'), '菜单应保留新建分组入口')

  // 选择「新建文本卡片」，创建的卡片尺寸应贴合所拉方框（320×210）
  const createNoteItem = lastMenu.items.find(i => i?.title === '新建文本卡片')
  createNoteItem.run()
  win.flush()
  const nodesAfter = studio.serialize().nodes
  assert.equal(nodesAfter.length, 2)
  assert.equal(nodesAfter[1].width, 320)
  assert.equal(nodesAfter[1].height, 210)

  // 2) 再次 Ctrl+拖动空白拉框并点击「保存选中区域截图 (PNG)」
  lastMenu = null
  stage.dispatch('pointerdown', { clientX: 520, clientY: 260, ctrlKey: true, target: stage })
  stage.dispatch('pointermove', { clientX: 880, clientY: 500, ctrlKey: true, target: stage })
  stage.dispatch('pointerup', { clientX: 880, clientY: 500, ctrlKey: true, target: stage })
  win.flush()
  const saveShotItem = lastMenu.items.find(i => i?.title === '保存选中区域截图 (PNG)')
  assert.ok(saveShotItem)
  saveShotItem.run()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(savedShots.length, 1, '应触发 host.saveScreenshot 保存区域 PNG')
  assert.equal(savedShots[0].type, 'image/png')
  assert.ok(savedShots[0].size >= 8, '导出的 PNG Blob 应包含合法内容')

  studio.destroy()
})

test('群组折叠展开后连线即时清晰呈现：无双重 dim 透明度、单次撤销且不被 Obsidian 原生样式覆写', () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  let changeCount = 0
  const studio = mount(root, {
    title: '群组折叠连线.canvas',
    format: 'canvas',
    onChange() { changeCount++ },
  }, core)
  studio.load({
    nodes: [
      { id: 'grp', type: 'group', x: 0, y: 0, width: 600, height: 340, label: '核心组' },
      { id: 'n1', type: 'text', x: 40, y: 80, width: 160, height: 100, text: '卡片 1' },
      { id: 'n2', type: 'text', x: 340, y: 80, width: 160, height: 100, text: '卡片 2' },
      { id: 'out', type: 'text', x: 760, y: 80, width: 160, height: 100, text: '外部卡片' },
    ],
    edges: [
      { id: 'e-in', fromNode: 'n1', fromSide: 'right', toNode: 'n2', toSide: 'left', color: '#ffcf45', label: '内部边' },
      { id: 'e-out', fromNode: 'grp', fromSide: 'right', toNode: 'out', toSide: 'left', color: '#ffcf45' },
    ],
  }, '群组折叠连线.canvas', 'canvas')
  win.flush()

  const all = () => walk(root)
  const stage = all().find(el => el.classList.contains('rc-stage'))
  const foldBtn = all().find(el => el.dataset?.fold === 'grp')
  assert.ok(foldBtn)

  // 1) 点击 [data-fold] 折叠群组：仅应触发 1 次 onChange / 1 条撤销记录
  changeCount = 0
  stage.dispatch('pointerdown', { clientX: 20, clientY: 20, target: foldBtn, timeStamp: 1000 })
  stage.dispatch('pointerup', { clientX: 20, clientY: 20, target: foldBtn, timeStamp: 1020 })
  win.flush()
  assert.equal(changeCount, 1, '点击群组折叠按钮不应在 pointerup 重复 commit')
  assert.equal(studio.serialize().nodes.find(n => n.id === 'grp').runeGroupFolded, true)

  // 2) 再次点击 [data-fold] 展开群组：所有 2 条边立刻以非弱化态呈现，且仅 1 次 onChange
  changeCount = 0
  const foldBtn2 = all().find(el => el.dataset?.fold === 'grp')
  stage.dispatch('pointerdown', { clientX: 20, clientY: 20, target: foldBtn2, timeStamp: 2000 })
  stage.dispatch('pointerup', { clientX: 20, clientY: 20, target: foldBtn2, timeStamp: 2020 })
  win.flush()
  assert.equal(changeCount, 1, '点击群组展开按钮不应重复 commit')
  assert.equal(studio.serialize().nodes.find(n => n.id === 'grp').runeGroupFolded, undefined)

  const groups = all().filter(el => el.classList.contains('rc-edge-group'))
  assert.equal(groups.length, 2, '展开后全部连线应立即呈现')
  assert.equal(groups.filter(g => g.classList.contains('rc-wire-dim')).length, 0, '展开群组后组内连线不应被压暗')

  // 3) 选中外部卡片导致内部边弱化时：rc-wire-dim 只应挂在 .rc-edge-group，不能重复挂在子 path/polygon/label 上
  const outEl = all().find(el => el.dataset?.key === 'out')
  assert.ok(outEl)
  const worldEl = all().find(el => el.classList.contains('rc-world'))
  const m = /translate\(([\d.-]+)px,([\d.-]+)px\)\s*scale\(([\d.-]+)\)/.exec(worldEl.style.transform || '')
  const tx = m ? Number(m[1]) : 0, ty = m ? Number(m[2]) : 0, sc = m ? Number(m[3]) : 1
  const ox = tx + (760 + 80) * sc
  const oy = ty + (80 + 50) * sc
  stage.dispatch('pointerdown', { clientX: ox, clientY: oy, target: outEl, timeStamp: 3000 })
  stage.dispatch('pointerup', { clientX: ox, clientY: oy, target: outEl, timeStamp: 3010 })
  win.flush()

  const dimmedGroups = all().filter(el => el.classList.contains('rc-edge-group') && el.classList.contains('rc-wire-dim'))
  assert.equal(dimmedGroups.length, 1, '选中外部卡片时无关的内部边应标为 rc-wire-dim')
  const dimmedChildren = walk(dimmedGroups[0]).slice(1).filter(el => el.classList?.contains?.('rc-wire-dim'))
  assert.equal(dimmedChildren.length, 0, 'rc-wire-dim 不应重复挂在子元素上避免双重透明度相乘')

  // 4) 每条连线都应写入 --rc-wire-stroke / --rc-wire-width 供样式规则对抗 Obsidian 原生覆写
  const displayPaths = all().filter(el => el.classList.contains('canvas-display-path'))
  assert.equal(displayPaths.length, 2)
  for (const p of displayPaths) {
    assert.ok(p.style['--rc-wire-stroke'], 'display path 应写入 --rc-wire-stroke')
    assert.ok(p.style['--rc-wire-width'], 'display path 应写入 --rc-wire-width')
  }

  // 5) 单次 undo 即可撤销最后一次展开（回到折叠态），验证无双倍历史记录
  studio.action('undo')
  win.flush()
  assert.equal(studio.serialize().nodes.find(n => n.id === 'grp').runeGroupFolded, true, '按一次 Ctrl+Z 应直接撤回展开操作')

  studio.destroy()
})

test('右键卡片复制为图片：长文按全文展开写入剪贴板，剪贴板受限时回退保存', async () => {
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)
  const written = [], saved = []
  win.ClipboardItem = class { constructor(map) { this.map = map } }
  win.navigator = { clipboard: { async write(items) { written.push(...items) } } }
  let menu = null
  const studio = mount(root, {
    title: '长文卡片.canvas',
    format: 'canvas',
    contextMenu(_event, items) {
      menu = items
      return { hide() {} }
    },
    saveScreenshot: async (blob, name) => {
      saved.push({ blob, name })
      return '附件/' + name
    },
  }, core)
  const long = Array.from({ length: 80 }, (_, i) => '第 ' + i + ' 行正文').join('\n')
  studio.load({ nodes: [{ id: 'long', type: 'text', x: 0, y: 0, width: 300, height: 160, text: long }], edges: [] }, '长文卡片.canvas', 'canvas')
  win.flush()

  const stage = walk(root).find(el => el.classList.contains('rc-stage'))
  const cardEl = walk(root).find(el => el.dataset?.key === 'long')
  const worldEl = walk(root).find(el => el.classList.contains('rc-world'))
  const transform = /translate\(([\d.-]+)px,([\d.-]+)px\)\s*scale\(([\d.-]+)\)/.exec(worldEl.style.transform || '')
  const ox = Number(transform?.[1] || 0) + 150 * Number(transform?.[3] || 1)
  const oy = Number(transform?.[2] || 0) + 80 * Number(transform?.[3] || 1)
  stage.dispatch('pointerdown', { clientX: ox, clientY: oy, target: cardEl, pointerId: 1, button: 2, timeStamp: 1 })
  stage.dispatch('pointerup', { clientX: ox, clientY: oy, target: cardEl, pointerId: 1, button: 2, timeStamp: 2 })
  cardEl.dispatch('contextmenu', { clientX: ox, clientY: oy, target: cardEl })
  win.flush()
  assert.ok(menu?.some(item => item?.title === '复制为图片 (PNG)'), '单张卡片右键应提供复制为图片')

  const item = menu.find(entry => entry?.title === '复制为图片 (PNG)')
  item.run()
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(written.length, 1, '应通过剪贴板写入卡片 PNG')
  assert.ok(written[0].map['image/png'].size >= 8, '剪贴板应收到合法 PNG Blob')
  assert.equal(menu.some(entry => entry?.title === '复制卡片引用'), false, '无宿主引用能力时不显示跨画布引用')

  // 剪贴板抛错时回退为库内/下载 PNG，而不是静默丢失。
  win.navigator = { clipboard: { async write() { throw new Error('Document is not focused.') } } }
  studio.action('card-copy-png')
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(saved.length, 1, '剪贴板受限时应回退保存卡片图片')
  assert.match(saved[0].name, /长文卡片-card-\d+\.png$/)

  studio.destroy()
})

test('区域截图防跨域污染（Tainted Canvas）与剪贴板受限平滑降级', async () => {
  const { captureRegionPng, copyRegionPngToClipboard } = await import('../web/region-capture.js')
  const { doc, win } = makeDom()
  const root = doc.createElement('div')
  doc.body.append(root)

  // 模拟一个跨域污染探针：只要某张 img 未净化就抛 SecurityError
  const taintedImg = doc.createElement('img')
  taintedImg.complete = true
  taintedImg.naturalWidth = 200
  taintedImg.naturalHeight = 120
  taintedImg.src = 'app://vault-hash/photo.png'
  taintedImg._tainted = true

  const origCreate = doc.createElement.bind(doc)
  doc.createElement = tag => {
    const el = origCreate(tag)
    if (String(tag).toLowerCase() === 'canvas') {
      let canvasTainted = false
      el.getContext = () => ({
        save() {}, restore() {}, scale() {}, translate() {}, clearRect() {},
        beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arcTo() {}, arc() {},
        fill() {}, stroke() {}, fillRect() {}, clip() {}, setLineDash() {}, fillText() {},
        measureText: t => ({ width: String(t || '').length * 8 }),
        drawImage(src) {
          if (src?._tainted) canvasTainted = true
        },
        getImageData() {
          if (canvasTainted) throw new Error("Failed to execute 'getImageData': Tainted canvases may not be exported.")
          return { data: new Uint8ClampedArray(4) }
        },
      })
      el.toBlob = cb => {
        if (canvasTainted) throw new Error("Failed to execute 'toBlob' on 'HTMLCanvasElement': Tainted canvases may not be exported.")
        cb(new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }))
      }
    }
    return el
  }

  // 构建带有跨域图片节点 + 嵌套子画布节点（内部也塞入跨域 img）的 DOM
  const nodeImg = doc.createElement('div')
  nodeImg.className = 'rc-node rc-file'
  nodeImg.dataset.key = 'img-1'
  const bodyImg = doc.createElement('div')
  bodyImg.className = 'rc-node-body'
  bodyImg.append(taintedImg)
  nodeImg.append(bodyImg)

  const nodeNested = doc.createElement('div')
  nodeNested.className = 'rc-node rc-embed'
  nodeNested.dataset.key = 'sub-1'
  const bodyNested = doc.createElement('div')
  bodyNested.className = 'rc-node-body'
  bodyNested.append(Object.assign(doc.createElement('img'), { complete: true, naturalWidth: 100, naturalHeight: 100, _tainted: true }))
  nodeNested.append(bodyNested)
  root.append(nodeImg, nodeNested)

  // fetch 不可用时，探针应拦截 taintedImg 并回退占位，绝不污染主导出画布
  const res = await captureRegionPng({
    s: {
      nodes: [
        { id: 'img-1', type: 'file', file: 'photo.png', x: 0, y: 0, width: 200, height: 120 },
        { id: 'sub-1', type: 'file', file: 'sub/child.canvas', x: 240, y: 0, width: 260, height: 180 },
      ],
      edges: [],
      strokes: [],
      hidden: new Map(),
      hiddenInk: new Set(),
      drafts: new Map(),
      originals: new Map(),
      palette: null,
      preferences: { gridVisible: true },
      display: n => n,
    },
    root,
    view: null,
    core,
    rect: { x: -20, y: -20, width: 540, height: 240 },
  })
  assert.equal(res.blob.type, 'image/png')
  assert.ok(res.blob.size >= 8, '包含跨源图片与嵌套子画布时也应成功导出无污染 PNG')

  // 剪贴板写入抛出 NotAllowedError 时应返回 false 而不抛异常中断降级保存
  const ok = await copyRegionPngToClipboard(res.blob, {
    ClipboardItem: class { constructor(map) { this.map = map } },
    navigator: {
      clipboard: {
        async write() { throw new Error('Document is not focused.') },
      },
    },
  })
  assert.equal(ok, false, '剪贴板写入抛错应平滑返回 false 以触发保存降级')
})
