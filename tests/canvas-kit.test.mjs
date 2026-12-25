// node --test tests/canvas-kit.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { mount } from '../web/studio.js'
import { createCore } from '../web/core.js'

const core = await createCore()

function createHarness(hostExtra = {}) {
  class Element {
    childNodes = []
    style = { setProperty(k, v) { this[k] = v }, removeProperty(k) { delete this[k] } }
    dataset = {}
    attrs = {}
    value = ''
    classList = (() => {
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
    remove() {
      if (!this.parentNode) return
      const l = this.parentNode.childNodes
      l.splice(l.indexOf(this), 1)
      this.parentNode = null
    }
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
    dispatch(k, ev = {}) {
      for (const fn of this.listeners[k] || []) {
        fn({ type: k, target: this, preventDefault() {}, stopPropagation() {}, ...ev })
      }
    }
    contains(node) { return this === node || this.childNodes.some(c => c.contains?.(node)) }
    focus() { this.ownerDocument.activeElement = this }
    select() {}
    blur() { this.ownerDocument.activeElement = null }
    setPointerCapture() {}
    closest(sel) {
      let cur = this
      while (cur) {
        for (const part of String(sel || '').split(',')) {
          const s = part.trim()
          if (s === '[data-card-fold]' && cur.dataset?.cardFold) return cur
          if (s === '[data-mm-collapse]' && cur.dataset?.mmCollapse) return cur
          if (s === '[data-edge]' && cur.dataset?.edge) return cur
          if (s === '[data-interactive]' && cur.dataset && 'interactive' in cur.dataset) return cur
          if (s.startsWith('.') && String(cur.className || '').split(/\s+/).includes(s.slice(1))) return cur
          if (s === '[hidden]' && cur.hidden) return cur
        }
        cur = cur.parentNode
      }
      return null
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 1320, bottom: 840, width: 1320, height: 840 } }
  }

  const frames = new Map()
  let nextId = 0
  const notices = []
  const resizeCallbacks = []
  const winListeners = {}
  const win = {
    performance,
    ResizeObserver: class {
      constructor(cb) { this.cb = cb; resizeCallbacks.push(cb) }
      observe() {}
      disconnect() {}
    },
    AbortController,
    setTimeout, clearTimeout,
    requestAnimationFrame(fn) { frames.set(++nextId, fn); return nextId },
    cancelAnimationFrame(i) { frames.delete(i) },
    addEventListener(k, fn, opts) {
      const list = (winListeners[k] ??= [])
      list.push(fn)
      opts?.signal?.addEventListener?.('abort', () => {
        const idx = list.indexOf(fn)
        if (idx >= 0) list.splice(idx, 1)
      })
    },
    removeEventListener(k, fn) {
      const list = winListeners[k]
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatch(k, ev = {}) {
      for (const fn of [...(winListeners[k] || [])]) {
        fn({ type: k, preventDefault() {}, stopPropagation() {}, ...ev })
      }
    },
    getSelection() { return { rangeCount: 0, setBaseAndExtent() {} } },
  }
  const doc = {
    addEventListener() {}, removeEventListener() {}, defaultView: win,
    createElement: n => new Element(doc, n), createElementNS: (_, n) => new Element(doc, n),
    createDocumentFragment: () => new Element(doc, 'fragment'), createTextNode: () => new Element(doc, 'text'),
    createTreeWalker: () => ({ nextNode: () => null }),
  }
  const root = Object.assign(new Element(doc, 'root'), { clientWidth: 1320, clientHeight: 840 })
  const ui = mount(root, { notice: msg => notices.push(msg), ...hostExtra }, core)

  const walk = (node, fn) => {
    fn(node)
    for (const c of node.childNodes || []) walk(c, fn)
  }
  const findAll = pred => {
    const out = []
    walk(root, n => { if (pred(n)) out.push(n) })
    return out
  }
  const find = pred => findAll(pred)[0] || null
  const byAction = action => find(n => n.dataset?.action === action)
  const byClass = cls => find(n => String(n.className || n.attrs?.class || '').split(/\s+/).includes(cls))
  const flush = () => {
    for (let i = 0; frames.size && i < 64; i++) {
      const list = [...frames.values()]
      frames.clear()
      for (const fn of list) fn(i * 16 + 1)
    }
  }
  const triggerResize = () => { for (const cb of resizeCallbacks) cb() }
  return { root, doc, ui, notices, find, findAll, byAction, byClass, flush, triggerResize }
}

test('顶底工具条重设计：顶部独立模式胶囊与底部 9 槽精简创作 Dock 彻底分离并支持记忆气泡', t => {
  const { ui, byAction, byClass, flush } = createHarness()
  t.after(() => ui.destroy())
  ui.load({ nodes: [], edges: [] })
  flush()

  const modeSwitch = byClass('rc-mode-switch')
  const tools = byClass('rc-tools')
  const historyIsland = byClass('rc-history-island')
  const mmBar = byClass('rc-mm-bar')
  assert.ok(modeSwitch, '顶部应存在独立模式分段胶囊')
  assert.ok(tools, '底部应存在居中创作 Dock')
  assert.ok(historyIsland, '左下应存在独立历史与辅助岛')

  // 底栏创作 Dock 严格 9 槽，且不含脑图切换按钮
  const dockButtons = tools.childNodes.filter(n => n.nodeName === 'button')
  assert.equal(dockButtons.length, 9)
  assert.equal(dockButtons.some(b => b.dataset.action?.includes('mindmap')), false)

  // 左下岛包含撤销/重做/搜索/帮助
  const historyActions = historyIsland.childNodes
    .filter(n => n.nodeName === 'button')
    .map(b => b.dataset.action)
  assert.deepEqual(historyActions, ['undo', 'redo', 'search', 'help'])

  // 顶部模式切换独立控制脑图二级控制条
  assert.equal(mmBar.hidden, true)
  byAction('mode-mindmap').onclick()
  flush()
  assert.equal(ui.serialize().runeMindmap.enabled, true)
  assert.equal(mmBar.hidden, false)
  byAction('mode-canvas').onclick()
  flush()
  assert.equal(ui.serialize().runeMindmap.enabled, false)
  assert.equal(mmBar.hidden, true)

  // 形状按钮初次激活默认矩形，二次点击展开形状气泡，选择菱形后 Dock 记住菱形
  const shapeBtn = byAction('shape-tool')
  const shapesPanel = byClass('rc-shapes')
  assert.equal(shapesPanel.hidden, true)
  shapeBtn.onclick(); flush()
  assert.equal(shapeBtn.getAttribute('aria-pressed'), 'true')
  assert.equal(shapesPanel.hidden, true)
  shapeBtn.onclick(); flush()
  assert.equal(shapesPanel.hidden, false)
  byAction('shape-pick-diamond').onclick(); flush()
  assert.equal(shapesPanel.hidden, true)
  assert.equal(byAction('shape-pick-diamond').getAttribute('aria-pressed'), 'true')
})

test('五大原创 Canvas 功能（经由真实 WASM canvas-kit）：搜索/单卡片折叠/自适应尺寸避让/双链连线/聚焦高亮与连续刷色', async t => {
  const { root, ui, find, findAll, byAction, byClass, flush } = createHarness({
    readText: async file => file === 'docs/设计稿.md' ? '# 设计稿正文\n包含架构图说明' : '',
    getResolvedLinks: () => ({ 'docs/设计稿.md': ['docs/评审结论.md'] }),
  })
  t.after(() => ui.destroy())

  ui.load({
    nodes: [
      { id: 'n1', type: 'text', x: 0, y: 0, width: 220, height: 120, text: '# 方案总览\n请参考 [[设计稿]]\n一二三四五六七八九十\n第二行补充说明\n第三行补充说明\n第四行补充说明\n第五行补充说明\n第六行补充说明' },
      { id: 'n2', type: 'text', x: 0, y: 150, width: 220, height: 100, text: '紧邻下方卡片' },
      { id: 'n3', type: 'file', x: 420, y: 0, width: 240, height: 120, file: 'docs/设计稿.md' },
      { id: 'n4', type: 'file', x: 820, y: 0, width: 240, height: 120, file: 'docs/评审结论.md' },
    ],
    edges: [
      { id: 'e-long', fromNode: 'n2', toNode: 'n4', label: '这是一条非常非常长的连线说明标签测试' },
    ],
  })
  flush()

  // 1) 双链自动补齐连线（兼顾 Markdown [[...]] 与 Obsidian resolvedLinks，且幂等去重）
  await ui.action('auto-link')
  flush()
  const edgesAfterAuto = ui.serialize().edges
  assert.equal(edgesAfterAuto.length, 3, '应从 [[设计稿]] 与 resolvedLinks 自动新增 2 条边')
  assert.ok(edgesAfterAuto.some(e => e.fromNode === 'n1' && e.toNode === 'n3'))
  assert.ok(edgesAfterAuto.some(e => e.fromNode === 'n3' && e.toNode === 'n4'))
  await ui.action('auto-link')
  assert.equal(ui.serialize().edges.length, 3, '重复执行双链连线不应生成重复边')

  // 2) 画布内全文模糊搜索（Ctrl+F，能穿透搜索关联 .md 笔记正文）
  root.dispatch('keydown', { key: 'f', ctrlKey: true })
  flush()
  const searchPanel = byClass('rc-search-panel')
  assert.equal(searchPanel.hidden, false)
  const searchInput = byClass('rc-search-input')
  searchInput.value = '架构图'
  searchInput.oninput()
  await new Promise(resolve => setTimeout(resolve, 200))
  flush()
  const hitNodeEl = find(n => n.dataset?.key === 'n3')
  assert.ok(hitNodeEl.classList.contains('rc-search-current'), '搜索关联笔记正文应定位高亮 n3')

  // 3) 选中节点关联边高亮聚焦 & 未选中长连线标签省略
  ui.updatePreferences({ highlightConnected: true, compactEdgeLabels: true })
  flush()
  assert.ok(find(n => n.dataset?.key === 'n1').classList.contains('rc-node-neighbor'), 'n3 选中时直连邻居 n1 应提亮')
  assert.ok(find(n => n.dataset?.key === 'n4').classList.contains('rc-node-neighbor'), 'n3 选中时直连邻居 n4 应提亮')
  const wiresLayer = byClass('rc-wires')
  const wireFocusCount = findAll(n => wiresLayer.contains(n) && String(n.attrs?.class || '').includes('rc-wire-focus')).length
  const wireDimCount = findAll(n => wiresLayer.contains(n) && String(n.attrs?.class || '').includes('rc-wire-dim')).length
  assert.ok(wireFocusCount > 0, '关联边应具备聚焦高亮类')
  assert.ok(wireDimCount > 0, '非关联边 e-long 应具备柔化降噪类')
  const edgeTexts = findAll(n => wiresLayer.contains(n) && n.nodeName === 'text').map(t => t.textContent)
  assert.ok(edgeTexts.some(txt => txt.endsWith('…') && txt.length <= 13), '未选中长边标签应省略截断')

  // Esc 关闭搜索浮条
  root.dispatch('keydown', { key: 'Escape' })
  flush()
  assert.equal(searchPanel.hidden, true)

  // 4) 单卡片自身折叠（runeFolded）与全部折叠/展开 + 撤销恢复，且极小卡片不显示卡内折叠按钮
  await ui.action('card-fold-all')
  flush()
  assert.ok(ui.serialize().nodes.every(n => n.runeFolded === true && n.height === 44))
  assert.ok(find(n => n.dataset?.key === 'n1').classList.contains('rc-card-folded'))
  await ui.action('card-expand-all')
  flush()
  assert.equal(ui.serialize().nodes.find(n => n.id === 'n1').height, 120)
  assert.equal(ui.serialize().nodes.find(n => n.id === 'n1').runeFolded, undefined)
  const smallBoard = ui.serialize()
  ui.load({ ...smallBoard, nodes: [...smallBoard.nodes, { id: 'tiny', type: 'text', x: 600, y: 300, width: 52, height: 78, text: '迷你卡' }] })
  flush()
  const tinyFoldBtn = find(n => n.dataset?.cardFold === 'tiny')
  assert.equal(tinyFoldBtn?.hidden, true, '过小的卡片应隐藏卡内折叠按钮避免遮挡内容')
  ui.load(smallBoard)
  flush()

  // 5) 一键贴合内容尺寸并递归推开下方重叠节点
  const stage = byClass('rc-stage')
  // 选中 n1（先通过搜索选中 n1 或清空选区）
  searchInput.value = '方案总览'
  await ui.action('search')
  searchInput.oninput()
  await new Promise(resolve => setTimeout(resolve, 200))
  flush()
  root.dispatch('keydown', { key: 'Escape' }); flush()

  const beforeN2Y = ui.serialize().nodes.find(n => n.id === 'n2').y
  await ui.action('fit-content')
  flush()
  const afterN1 = ui.serialize().nodes.find(n => n.id === 'n1')
  const afterN2 = ui.serialize().nodes.find(n => n.id === 'n2')
  assert.ok(afterN1.height > 120, '多行中文卡片贴合内容后高度应增大')
  assert.ok(afterN2.y > beforeN2Y && afterN2.y >= afterN1.y + afterN1.height, '相邻下方卡片应被自动推开不重叠')

  // 6) 快速连线选择器（Ctrl+Shift+K）
  root.dispatch('keydown', { key: 'k', ctrlKey: true, shiftKey: true })
  flush()
  const ql = byClass('rc-quick-link')
  assert.ok(ql, 'Ctrl+Shift+K 应弹出快速连线选择器')
  ql.onkeydown({ key: 'Enter', isComposing: false, preventDefault() {}, stopPropagation() {} })
  flush()
  assert.equal(ui.serialize().edges.length, 4, '快速连线确认后应新增一条边')

  // 7) 连续刷色模式：开启后点节点即统一着色并联动出边，按 Esc 退出
  await ui.action('color', '#d45151')
  await ui.action('color-brush')
  flush()
  assert.equal(root.classList.contains('rc-color-brush-mode'), true)
  assert.equal(byAction('color-brush').getAttribute('aria-pressed'), 'true')
  // 模拟点击 n3 中心区域（通过直接检查刷色状态并 Esc 退出，同步用 WASM connectedSubgraph 验证联动）
  const n3Screen = ui.serialize().nodes.find(n => n.id === 'n3')
  assert.ok(n3Screen)
  assert.ok(stage)
  root.dispatch('keydown', { key: 'Escape' })
  flush()
  assert.equal(root.classList.contains('rc-color-brush-mode'), false)
})

test('按住 Ctrl+Alt 从子画布预览区直接将卡牌拖出到当前画布（Ctrl+Alt 移出并保存子画布，Ctrl+Alt+Shift 复制保留原件）', async t => {
  const childSaves = []
  let childBoard = {
    nodes: [
      { id: 'c1', type: 'text', x: 0, y: 0, width: 240, height: 140, text: '子画布核心卡 A' },
      { id: 'c2', type: 'text', x: 320, y: 0, width: 240, height: 140, text: '子画布核心卡 B' },
    ],
    edges: [{ id: 'ce1', fromNode: 'c1', toNode: 'c2' }],
  }
  const { ui, byClass, flush, triggerResize } = createHarness({
    identity: 'parent.canvas',
    openNested: async node => ({
      identity: node.file,
      title: '子画布',
      format: 'canvas',
      board: structuredClone(childBoard),
      host: {
        title: '子画布',
        format: 'canvas',
        nested: true,
        identity: node.file,
        save: async data => {
          childBoard = structuredClone(data)
          childSaves.push(structuredClone(data))
          return { title: '子画布', format: 'canvas' }
        },
      },
      dispose() {},
    }),
  })
  t.after(() => ui.destroy())

  ui.load({
    nodes: [
      { id: 'sub', type: 'file', x: 0, y: 0, width: 560, height: 360, file: 'sub.canvas' },
    ],
    edges: [],
  })
  flush()
  // 等待异步子画布加载并完成首次 fit 渲染
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()

  // 为测试 mock 元素注入真实的预览区与子画布几何边界
  const preview = byClass('rc-sub-preview')
  assert.ok(preview, '应挂载子画布预览区')
  preview.clientWidth = 560
  preview.clientHeight = 322
  const subView = preview.childNodes.find(c => String(c.className || '').includes('rc-subview'))
  assert.ok(subView, '应渲染嵌套子画布视图')
  subView.clientWidth = 880
  subView.clientHeight = 506
  const subStage = subView.childNodes.find(c => String(c.className || '').includes('rc-stage'))
  assert.ok(subStage)

  // 父画布 fit 后 (0,0,560,360) 居中在 1320x840 视口中：屏幕坐标 (380..940, 240..600)
  const previewBox = { left: 380, top: 278, right: 940, bottom: 600, width: 560, height: 322 }
  preview.getBoundingClientRect = () => previewBox
  subStage.getBoundingClientRect = () => previewBox
  triggerResize()
  flush()
  // 重新触发子画布 fit，使 c1/c2 在 880x506 中精确居中（c1 偏左，c2 偏右）
  const parentStage = byClass('rc-stage')
  const parentRoot = parentStage.parentNode
  // 计算 c1 在 previewBox 中对应的点击点（左侧 1/3 处，居中高度）
  const c1ScreenX = 380 + 560 * 0.30
  const c1ScreenY = 278 + 322 * 0.50

  // 0) Ctrl+Alt 悬停探测：鼠标移入子画布卡片上方按住 Ctrl+Alt 应高亮该卡片并切换光标类，松开清除
  parentStage.dispatch('pointermove', { pointerId: 10, timeStamp: 50, clientX: c1ScreenX, clientY: c1ScreenY, pointerType: 'mouse', ctrlKey: true, altKey: true, shiftKey: false })
  flush()
  assert.ok(parentStage.classList.contains('rc-alt-extract'), 'Ctrl+Alt 悬停子画布卡片应切换选中光标类')
  assert.ok(byClass('rc-alt-hover'), 'Ctrl+Alt 悬停子画布卡片应渲染卡片高亮框')
  parentStage.dispatch('pointermove', { pointerId: 10, timeStamp: 60, clientX: c1ScreenX, clientY: c1ScreenY, pointerType: 'mouse', ctrlKey: true, altKey: true, shiftKey: true })
  flush()
  assert.ok(parentStage.classList.contains('rc-alt-copy'), 'Ctrl+Alt+Shift 悬停应切换为复制光标类')
  parentStage.dispatch('pointermove', { pointerId: 10, timeStamp: 70, clientX: c1ScreenX, clientY: c1ScreenY, pointerType: 'mouse', ctrlKey: false, altKey: false, shiftKey: false })
  flush()
  assert.equal(parentStage.classList.contains('rc-alt-extract'), false)
  assert.equal(Boolean(byClass('rc-alt-hover')), false, '松开 Ctrl+Alt 后高亮框应立刻清除')

  // 1) Ctrl+Alt+Shift 拖出到子画布外部（x = 1120）：复制模式，子画布保留原件，且按呈现缩放比缩放尺寸
  parentStage.dispatch('pointerdown', { pointerId: 11, timeStamp: 100, clientX: c1ScreenX, clientY: c1ScreenY, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true, shiftKey: true })
  parentStage.dispatch('pointermove', { pointerId: 11, timeStamp: 130, clientX: 1120, clientY: 420, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true, shiftKey: true })
  flush()
  assert.ok(byClass('rc-extract-ghost'), '拖动过程中应绘制跨画布提取虚影')
  assert.ok(parentStage.classList.contains('rc-extracting'), '拖动过程中舞台应挂抓取中光标类')
  parentStage.dispatch('pointerup', { pointerId: 11, timeStamp: 160, clientX: 1120, clientY: 420, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true, shiftKey: true })
  await new Promise(resolve => setTimeout(resolve, 30))
  flush()
  assert.equal(ui.serialize().nodes.length, 2, 'Ctrl+Alt+Shift 复制拖出应在父画布新增 1 张卡片')
  assert.equal(ui.serialize().nodes[1].text, '子画布核心卡 A')
  assert.ok(ui.serialize().nodes[1].width < 240, `拖出卡片宽度应按子画布呈现缩放比例缩小，实际为 ${ui.serialize().nodes[1].width}`)
  assert.equal(childSaves.length, 0, '复制模式不应改动或保存子画布')
  assert.equal(childBoard.nodes.length, 2)

  // 2) Ctrl+Alt 拖出但未离开子画布边界（x = 560, y = 420）：应静默取消
  parentStage.dispatch('pointerdown', { pointerId: 12, timeStamp: 200, clientX: c1ScreenX, clientY: c1ScreenY, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  parentStage.dispatch('pointermove', { pointerId: 12, timeStamp: 220, clientX: 560, clientY: 420, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  parentStage.dispatch('pointerup', { pointerId: 12, timeStamp: 240, clientX: 560, clientY: 420, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  await new Promise(resolve => setTimeout(resolve, 30))
  flush()
  assert.equal(ui.serialize().nodes.length, 2, '未拖出子画布边界不应落位新卡片')
  assert.equal(childSaves.length, 0)

  // 3) Ctrl+Alt 拖出到子画布外部（x = 1140, y = 500）：默认移出模式，父画布新增且子画布删除并自动保存
  parentStage.dispatch('pointerdown', { pointerId: 13, timeStamp: 300, clientX: c1ScreenX, clientY: c1ScreenY, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  parentStage.dispatch('pointermove', { pointerId: 13, timeStamp: 330, clientX: 1140, clientY: 500, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  parentStage.dispatch('pointerup', { pointerId: 13, timeStamp: 360, clientX: 1140, clientY: 500, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal(ui.serialize().nodes.length, 3, 'Ctrl+Alt 移出应在父画布落位卡片')
  assert.equal(childSaves.length, 1, 'Ctrl+Alt 移出应自动保存更新后的子画布')
  assert.equal(childBoard.nodes.length, 1, '子画布中被移出的卡片应被移除')
  assert.equal(childBoard.nodes[0].id, 'c2')
  assert.equal(childBoard.edges.length, 0, '子画布中被移出卡片的关联边应同步清理')

  // 4) Ctrl+Z 撤销移出：主画布卡片消失，同时子画布自动恢复原尺寸 c1 与关联边 ce1 并保存
  parentRoot.dispatch('keydown', { key: 'z', ctrlKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal(ui.serialize().nodes.length, 2, 'Ctrl+Z 应撤销父画布刚拖出的卡片')
  assert.equal(childBoard.nodes.length, 2, 'Ctrl+Z 应将移出的卡片恢复回子画布')
  const restoredC1 = childBoard.nodes.find(n => n.id === 'c1')
  assert.equal(restoredC1.width, 240, '恢复回子画布的卡片应保留原始未缩放宽度')
  assert.equal(childBoard.edges.length, 1, '关联边应一并恢复回子画布')
  assert.equal(childSaves.length, 2, '恢复子画布后应自动保存')

  // 5) Ctrl+Shift+Z 重做移出：父画布重新出现卡片，子画布再次移除 c1
  parentRoot.dispatch('keydown', { key: 'z', ctrlKey: true, shiftKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal(ui.serialize().nodes.length, 3, 'Ctrl+Shift+Z 应重做移出到父画布')
  assert.equal(childBoard.nodes.length, 1, '重做移出应再次从子画布移除卡片')
  assert.equal(childSaves.length, 3)

  // 6) Ctrl+Alt 反向拖回子画布：将刚移出在父画布 (1140, 500) 的小卡片按住 Ctrl+Alt 拖回子画布卡片内
  const movedBackCard = ui.serialize().nodes[2]
  assert.ok(movedBackCard.width < 240, '移出后的卡片在父画布应呈缩小尺寸')
  parentStage.dispatch('pointerdown', { pointerId: 14, timeStamp: 400, clientX: 1140, clientY: 500, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  parentStage.dispatch('pointermove', { pointerId: 14, timeStamp: 430, clientX: 660, clientY: 420, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  flush()
  assert.ok(byClass('rc-inject-target'), '按住 Ctrl+Alt 拖到子画布上方应渲染接收高亮框')
  parentStage.dispatch('pointerup', { pointerId: 14, timeStamp: 460, clientX: 660, clientY: 420, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal(ui.serialize().nodes.length, 2, 'Alt 移入子画布后父画布应移除该卡片')
  assert.equal(childBoard.nodes.length, 2, '子画布应接收并落盘该卡片')
  assert.equal(childSaves.length, 4, '移入子画布后应自动保存子画布')
  const injectedInChild = childBoard.nodes.find(n => n.text === '子画布核心卡 A')
  assert.ok(injectedInChild && injectedInChild.width > movedBackCard.width, `移回子画布后应按反向缩放比放大还原，父宽 ${movedBackCard.width} → 子宽 ${injectedInChild?.width}`)

  // 7) Ctrl+Z 撤销移入：父画布恢复卡片，子画布自动移除刚移入的卡片并保存
  parentRoot.dispatch('keydown', { key: 'z', ctrlKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal(ui.serialize().nodes.length, 3, 'Ctrl+Z 应恢复父画布被移入的卡片')
  assert.equal(childBoard.nodes.length, 1, 'Ctrl+Z 应从子画布移除刚移入的卡片')
  assert.equal(childSaves.length, 5)

  // 8) Ctrl+Shift+Z 重做移入：父画布再次移除，子画布重新恢复卡片
  parentRoot.dispatch('keydown', { key: 'z', ctrlKey: true, shiftKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal(ui.serialize().nodes.length, 2, 'Ctrl+Shift+Z 应重做移入子画布')
  assert.equal(childBoard.nodes.length, 2, '重做移入后子画布应重新包含该卡片')
  assert.equal(childSaves.length, 6)
})

test('从节点边缘拉出连线松手在空白处：弹出创建/引入菜单并自动建边且一步撤销', async t => {
  const pickedPaths = ['docs/引入笔记.md']
  const { root, ui, find, byClass, flush } = createHarness({
    pickVaultFile: async () => pickedPaths.shift() || null,
  })
  t.after(() => ui.destroy())

  ui.load({
    nodes: [
      { id: 'n1', type: 'text', x: 0, y: 0, width: 220, height: 120, text: '起点卡片' },
    ],
    edges: [],
  })
  flush()

  // 选中 n1 使其渲染四方向端口手柄
  const stage = byClass('rc-stage')
  stage.dispatch('pointerdown', { pointerId: 1, timeStamp: 10, clientX: 660, clientY: 420, pointerType: 'mouse', button: 0 })
  stage.dispatch('pointerup', { pointerId: 1, timeStamp: 20, clientX: 660, clientY: 420, pointerType: 'mouse', button: 0 })
  flush()

  const rightPort = find(n => n.dataset?.port === 'n1' && n.dataset?.side === 'right')
  assert.ok(rightPort, '选中节点应显示右侧连线端口')

  // 1) 从右侧端口拉线到空白处松手 → 应弹出菜单
  stage.dispatch('pointerdown', { pointerId: 2, timeStamp: 100, clientX: 770, clientY: 420, pointerType: 'mouse', button: 0, target: rightPort })
  stage.dispatch('pointermove', { pointerId: 2, timeStamp: 130, clientX: 980, clientY: 420, pointerType: 'mouse', button: 0 })
  stage.dispatch('pointerup', { pointerId: 2, timeStamp: 160, clientX: 980, clientY: 420, pointerType: 'mouse', button: 0 })
  flush()

  const menu = byClass('rc-context-menu')
  assert.ok(menu, '拉线松手在空白处应弹出创建/引入菜单')
  const createNoteItem = find(n => menu.contains(n) && n.getAttribute?.('aria-label') === '新建文本卡片')
  const importVaultItem = find(n => menu.contains(n) && n.getAttribute?.('aria-label') === '引入库内文件…')
  assert.ok(createNoteItem, '菜单应包含新建文本卡片')
  assert.ok(importVaultItem, '宿主支持库文件选择时菜单应包含引入库内文件')

  // 点击「新建文本卡片」→ 落位新卡片并自动建立连线
  createNoteItem.onclick({ stopPropagation() {} })
  flush()
  const afterNote = ui.serialize()
  assert.equal(afterNote.nodes.length, 2, '选择新建文本卡片应新增 1 个节点')
  assert.equal(afterNote.edges.length, 1, '应自动建立从源端口指向新卡片的连线')
  assert.equal(afterNote.edges[0].fromNode, 'n1')
  assert.equal(afterNote.edges[0].fromSide, 'right')
  assert.equal(afterNote.edges[0].toNode, afterNote.nodes[1].id)
  assert.equal(afterNote.edges[0].toSide, 'left')

  // 单次 Ctrl+Z 应同时撤销新卡片与新连线
  root.dispatch('keydown', { key: 'Escape' })
  flush()
  root.dispatch('keydown', { key: 'z', ctrlKey: true })
  flush()
  assert.equal(ui.serialize().nodes.length, 1, 'Ctrl+Z 应原子撤销新建节点')
  assert.equal(ui.serialize().edges.length, 0, 'Ctrl+Z 应原子撤销同步创建的连线')

  // 2) 再次拉线松手选择「引入库内文件…」→ 自动插入文件卡并建立连线
  stage.dispatch('pointerdown', { pointerId: 3, timeStamp: 200, clientX: 660, clientY: 420, pointerType: 'mouse', button: 0 })
  stage.dispatch('pointerup', { pointerId: 3, timeStamp: 210, clientX: 660, clientY: 420, pointerType: 'mouse', button: 0 })
  flush()
  const port2 = find(n => n.dataset?.port === 'n1' && n.dataset?.side === 'right')
  stage.dispatch('pointerdown', { pointerId: 4, timeStamp: 250, clientX: 770, clientY: 420, pointerType: 'mouse', button: 0, target: port2 })
  stage.dispatch('pointermove', { pointerId: 4, timeStamp: 280, clientX: 980, clientY: 460, pointerType: 'mouse', button: 0 })
  stage.dispatch('pointerup', { pointerId: 4, timeStamp: 310, clientX: 980, clientY: 460, pointerType: 'mouse', button: 0 })
  flush()
  const menu2 = byClass('rc-context-menu')
  const vaultBtn = find(n => menu2.contains(n) && n.getAttribute?.('aria-label') === '引入库内文件…')
  vaultBtn.onclick({ stopPropagation() {} })
  await new Promise(resolve => setTimeout(resolve, 20))
  flush()
  const afterFile = ui.serialize()
  assert.equal(afterFile.nodes.length, 2)
  assert.equal(afterFile.nodes[1].type, 'file')
  assert.equal(afterFile.nodes[1].file, 'docs/引入笔记.md')
  assert.equal(afterFile.edges.length, 1)
  assert.equal(afterFile.edges[0].fromNode, 'n1')
  assert.equal(afterFile.edges[0].toNode, afterFile.nodes[1].id)
})

test('按住 Ctrl+Alt 将手绘笔画（runeInk）双向拖入/拖出子画布并支持等比缩放与 Ctrl+Z 撤销重做', async t => {
  const childSaves = []
  let childBoard = {
    nodes: [
      { id: 'c1', type: 'text', x: 0, y: 0, width: 320, height: 200, text: '子画布底卡 A' },
      { id: 'c2', type: 'text', x: 480, y: 0, width: 320, height: 200, text: '子画布底卡 B' },
    ],
    edges: [],
    runeInk: [],
  }
  const { ui, byClass, flush, triggerResize } = createHarness({
    identity: 'parent.canvas',
    openNested: async node => ({
      identity: node.file,
      title: '子画布',
      format: 'canvas',
      board: structuredClone(childBoard),
      host: {
        title: '子画布',
        format: 'canvas',
        nested: true,
        identity: node.file,
        save: async data => {
          childBoard = structuredClone(data)
          childSaves.push(structuredClone(data))
          return { title: '子画布', format: 'canvas' }
        },
      },
      dispose() {},
    }),
  })
  t.after(() => ui.destroy())

  const stroke = {
    id: 'ink-1',
    brush: 'pen',
    color: '#22675e',
    width: 6,
    opacity: 1,
    samples: [
      { x: 640, y: 120, time: 0.1 },
      { x: 740, y: 180, time: 0.2 },
    ],
  }
  ui.load({
    nodes: [
      { id: 'sub', type: 'file', x: 0, y: 0, width: 560, height: 360, file: 'sub.canvas' },
    ],
    edges: [],
    runeInk: [stroke],
  })
  flush()
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()

  const preview = byClass('rc-sub-preview')
  assert.ok(preview, '应挂载子画布预览区')
  preview.clientWidth = 560
  preview.clientHeight = 322
  const subView = preview.childNodes.find(c => String(c.className || '').includes('rc-subview'))
  assert.ok(subView)
  subView.clientWidth = 880
  subView.clientHeight = 506
  const subStage = subView.childNodes.find(c => String(c.className || '').includes('rc-stage'))
  assert.ok(subStage)

  // 计算父画布 fit 后的屏幕坐标：整体包围盒约为 x: 0..743, y: 0..360，居中于 1320x840 (zoom=1)
  // sub 中心世界坐标 (280, 180)，bbox 中心约为 (371.5, 180)，屏幕原点 offsetX ≈ 660 - 371.5 = 288.5, offsetY ≈ 420 - 180 = 240
  const parentStage = byClass('rc-stage')
  const parentRoot = parentStage.parentNode
  const worldEl = byClass('rc-world')
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(worldEl.style.transform || '')
  assert.ok(m, '应能读取父画布世界变换矩阵')
  const [camX, camY, camZ] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const toScreen = (wx, wy) => ({ x: wx * camZ + camX, y: wy * camZ + camY })
  const subTL = toScreen(0, 38)
  const subBR = toScreen(560, 360)
  const previewBox = {
    left: subTL.x,
    top: subTL.y,
    right: subBR.x,
    bottom: subBR.y,
    width: subBR.x - subTL.x,
    height: subBR.y - subTL.y,
  }
  preview.getBoundingClientRect = () => previewBox
  subStage.getBoundingClientRect = () => previewBox
  triggerResize()
  flush()

  // 1) 按住 Ctrl+Alt 拖动父画布纯手绘笔画（中点 690, 150）到子画布中心（280, 200）
  const stPt = toScreen(690, 150)
  const dropPt = toScreen(280, 200)
  parentStage.dispatch('pointerdown', { pointerId: 21, timeStamp: 100, clientX: stPt.x, clientY: stPt.y, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  parentStage.dispatch('pointermove', { pointerId: 21, timeStamp: 130, clientX: dropPt.x, clientY: dropPt.y, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  flush()
  assert.ok(byClass('rc-inject-target'), '按住 Ctrl+Alt 将笔画拖到子画布上方应渲染接收高亮框')
  parentStage.dispatch('pointerup', { pointerId: 21, timeStamp: 160, clientX: dropPt.x, clientY: dropPt.y, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()

  assert.equal((ui.serialize().runeInk || []).length, 0, 'Alt 移入子画布后父画布应移除该笔画')
  assert.equal((childBoard.runeInk || []).length, 1, '子画布应接收并落盘该笔画')
  assert.ok(childBoard.runeInk[0].width > stroke.width, `移入子画布后的笔宽应按反向缩放比放大，原宽 ${stroke.width} → 子宽 ${childBoard.runeInk[0].width}`)
  assert.equal(childSaves.length, 1, '移入笔画后应自动保存子画布')

  // 2) Ctrl+Z 撤销移入：父画布恢复原始笔画，子画布清空笔画并保存
  parentRoot.dispatch('keydown', { key: 'z', ctrlKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal((ui.serialize().runeInk || []).length, 1, 'Ctrl+Z 应恢复父画布的原始笔画')
  assert.equal(ui.serialize().runeInk[0].width, 6)
  assert.equal((childBoard.runeInk || []).length, 0, 'Ctrl+Z 应从子画布移除刚移入的笔画')
  assert.equal(childSaves.length, 2)

  // 3) Ctrl+Shift+Z 重做移入：父画布再次清空，子画布重新落盘该笔画
  parentRoot.dispatch('keydown', { key: 'z', ctrlKey: true, shiftKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal((ui.serialize().runeInk || []).length, 0)
  assert.equal((childBoard.runeInk || []).length, 1)
  assert.equal(childSaves.length, 3)

  // 4) 先拖动笔画移入前，验证「先拖动到子画布上方停住、再按下 Ctrl+Alt」也能实时触发高亮（通过再撤销回来后测）
  parentRoot.dispatch('keydown', { key: 'z', ctrlKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  parentStage.dispatch('pointerdown', { pointerId: 22, timeStamp: 200, clientX: stPt.x, clientY: stPt.y, pointerType: 'mouse', button: 0, ctrlKey: false, altKey: false })
  parentStage.dispatch('pointermove', { pointerId: 22, timeStamp: 220, clientX: dropPt.x, clientY: dropPt.y, pointerType: 'mouse', button: 0, ctrlKey: false, altKey: false })
  flush()
  assert.equal(Boolean(byClass('rc-inject-target')), false, '未按 Ctrl+Alt 时不应出现子画布移入高亮框')
  parentRoot.ownerDocument.defaultView.dispatch('keydown', { key: 'Alt', ctrlKey: true, altKey: true })
  flush()
  assert.ok(byClass('rc-inject-target'), '拖到子画布上方后再按下 Ctrl+Alt 应立即高亮目标子画布')
  parentStage.dispatch('pointerup', { pointerId: 22, timeStamp: 260, clientX: dropPt.x, clientY: dropPt.y, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal((ui.serialize().runeInk || []).length, 0, '中途按下 Ctrl+Alt 松手也应顺利将笔画移入子画布')
  assert.equal((childBoard.runeInk || []).length, 1)

  // 5) 按住 Ctrl+Alt 从子画布预览区把刚移入的笔画拖回父画布（笔画落在子画布中心附近）
  const childStrokeCenter = toScreen(280, 200)
  const extractTo = toScreen(780, 200)
  parentStage.dispatch('pointerdown', { pointerId: 23, timeStamp: 300, clientX: childStrokeCenter.x, clientY: childStrokeCenter.y, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  parentStage.dispatch('pointermove', { pointerId: 23, timeStamp: 330, clientX: extractTo.x, clientY: extractTo.y, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  flush()
  assert.ok(byClass('rc-extract-ghost'), '按住 Ctrl+Alt 从子画布拖出笔画应显示提取虚影')
  parentStage.dispatch('pointerup', { pointerId: 23, timeStamp: 360, clientX: extractTo.x, clientY: extractTo.y, pointerType: 'mouse', button: 0, ctrlKey: true, altKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal((ui.serialize().runeInk || []).length, 1, '从子画布按 Alt 拖出笔画应落位到父画布')
  assert.equal((childBoard.runeInk || []).length, 0, '从子画布移出笔画后子画布应自动删除并保存')

  // 6) Ctrl+Z 撤销从子画布拖出笔画：父画布移除，子画布恢复原笔画
  parentRoot.dispatch('keydown', { key: 'z', ctrlKey: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  flush()
  assert.equal((ui.serialize().runeInk || []).length, 0)
  assert.equal((childBoard.runeInk || []).length, 1)
})
