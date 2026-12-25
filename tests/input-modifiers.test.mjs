import test from 'node:test'
import assert from 'node:assert/strict'
import { installGestures } from '../web/ui/gestures.js'
import { Camera } from '../web/ui/geometry.js'
import { defaults, normalizePreferences } from '../web/preferences.js'
import { resolveCanvasKeydown, canTriggerShortcut } from '../web/input/keymap.js'
import { detectMac, exactMods, formatShortcut, isMacContextClick, isMod } from '../web/input/modifiers.js'
import { defineMorzSettings, loadMorzPreferences } from '../morz/settings.js'
import { installTooltips } from '../web/ui/tooltips.js'
import { readExpandedHeight, writeExpandedHeight, RUNE_EXPANDED_HEIGHT, LEGACY_FOLDED_HEIGHT } from '../web/schema-keys.js'

function createGestureEnv({ nodes = [], edges = [], strokes = [], mindmap = false, platform = 'Win32', preferences = {} } = {}) {
  const listeners = new Map()
  const win = {
    navigator: { platform },
    AbortController,
    setTimeout,
    clearTimeout,
  }
  const doc = {
    defaultView: win,
    addEventListener() {},
    removeEventListener() {},
  }
  const stage = {
    ownerDocument: doc,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1000, height: 800 }
    },
    focus() {},
    contains() { return true },
  }
  const s = {
    board: { nodes: structuredClone(nodes), edges: structuredClone(edges), runeInk: structuredClone(strokes) },
    camera: new Camera(),
    w: 1000,
    h: 800,
    tool: 'select',
    color: '#22675e',
    width: 4,
    opacity: 1,
    selected: new Set(),
    selectedInk: new Set(),
    edge: null,
    active: null,
    hidden: new Map(),
    hiddenInk: new Set(),
    collapsed: new Map(),
    preferences: normalizePreferences({ gridSnap: false, snapObjects: false, smartGuides: false, ...preferences }),
    get nodes() { return this.board.nodes || [] },
    get edges() { return this.board.edges || [] },
    get strokes() { return this.board.runeInk || [] },
    display(n) { return this.collapsed.has(n.id) ? { ...n, height: 40 } : n },
  }
  const commits = []
  const contexts = []
  const view = {
    stage,
    ink: {
      hit: () => null,
      bounds: st => {
        const xs = (st.samples || []).map(p => p.x)
        const ys = (st.samples || []).map(p => p.y)
        return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
      },
      cursor() {},
    },
    hit(p) {
      for (let i = s.nodes.length - 1; i >= 0; i--) {
        const n = s.nodes[i]
        if (s.hidden.has(n.id)) continue
        if (p.x >= n.x && p.x <= n.x + n.width && p.y >= n.y && p.y <= n.y + n.height) return n
      }
      return null
    },
    blur() {},
    getCurve: () => null,
  }
  const api = {
    repaint() {},
    clear() { s.selected.clear(); s.selectedInk.clear(); s.edge = null },
    commit(before) { commits.push(before) },
    hideMenu() {},
    members() {
      const set = new Set(s.selected)
      for (const n of s.nodes) {
        if (n.type !== 'group' || !s.selected.has(n.id)) continue
        for (const c of s.nodes) {
          if (c.id !== n.id && c.x >= n.x && c.y >= n.y && c.x + c.width <= n.x + n.width && c.y + c.height <= n.y + n.height) {
            set.add(c.id)
          }
        }
      }
      return set
    },
    mindmapEnabled: () => mindmap,
    context(e, pt) { contexts.push({ e, pt }) },
  }
  const ac = new AbortController()
  const gesture = installGestures(s, view, api, ac.signal)
  const fire = (type, x, y, mods = {}) => {
    let prevented = false
    const ev = {
      type,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      clientX: x,
      clientY: y,
      timeStamp: 100,
      target: { dataset: {}, closest: () => null },
      preventDefault() { prevented = true },
      stopPropagation() {},
      ...mods,
    }
    for (const fn of listeners.get(type) || []) fn(ev)
    return { ev, prevented }
  }
  return { s, gesture, fire, commits, contexts, destroy: () => ac.abort() }
}

test('修饰键基础工具：Mac 平台主修饰键、Control+Click 右键保护与快捷键格式化', () => {
  assert.equal(detectMac({ navigator: { platform: 'MacIntel' } }), true)
  assert.equal(detectMac({ navigator: { platform: 'Win32' } }), false)
  assert.equal(isMod({ metaKey: true, ctrlKey: false }, true), true)
  assert.equal(isMod({ metaKey: false, ctrlKey: true }, true), false)
  assert.equal(isMod({ metaKey: false, ctrlKey: true }, false), true)
  assert.equal(isMacContextClick({ button: 0, ctrlKey: true, metaKey: false }, true), true)
  assert.equal(isMacContextClick({ button: 0, ctrlKey: true, metaKey: false }, false), false)
  assert.equal(exactMods({ ctrlKey: true, shiftKey: true, altKey: false }, false, { mod: true }), false)
  assert.equal(exactMods({ ctrlKey: true, shiftKey: false, altKey: false }, false, { mod: true }), true)
  assert.equal(formatShortcut('Ctrl+Shift+K', true), '⌘+⇧+K')
  assert.equal(formatShortcut('Alt+L', true), '⌥+L')
  assert.equal(formatShortcut('Control+/', false), 'Ctrl+/')
})

test('macOS Control+左键单击放行 contextmenu，不误触区域拉框或选区污染', () => {
  const env = createGestureEnv({
    platform: 'MacIntel',
    nodes: [{ id: 'n1', type: 'text', x: 50, y: 50, width: 120, height: 80, text: '卡片' }],
  })
  env.s.selected.add('n1')
  const down = env.fire('pointerdown', 300, 300, { ctrlKey: true, metaKey: false, button: 0 })
  assert.equal(down.prevented, false, 'Mac Control+Click 不应被 pointerdown 拦截')
  assert.equal(env.s.gesture ?? null, null, 'Mac Control+Click 不应启动 region-box 手势')
  env.fire('contextmenu', 300, 300, { ctrlKey: true, metaKey: false, button: 0 })
  assert.equal(env.contexts.length, 1, '应顺利打开画布右键菜单')
  assert.deepEqual([...env.s.selected], ['n1'], '选区不应被误污染')
  env.destroy()
})

test('节点拖拽修饰键完整代数：Shift 正交锁定、Alt 原地复制、Alt+Shift 正交复制与脑图默认携带子树', () => {
  // 1) Shift 水平/垂直正交锁定移动（且不断开连线）
  const ortho = createGestureEnv({
    nodes: [
      { id: 'a', type: 'text', x: 0, y: 0, width: 100, height: 60, text: 'A' },
      { id: 'b', type: 'text', x: 240, y: 0, width: 100, height: 60, text: 'B' },
    ],
    edges: [{ id: 'e1', fromNode: 'a', toNode: 'b' }],
  })
  ortho.fire('pointerdown', 40, 30)
  ortho.fire('pointermove', 160, 62, { shiftKey: true }) // |dx|=120 > |dy|=32 => 锁定 Y=0
  assert.deepEqual([ortho.s.nodes[0].x, ortho.s.nodes[0].y], [120, 0])
  assert.equal(ortho.s.gesture.detachEdges, null, '纯 Shift 拖拽不应触发断开连线')
  ortho.fire('pointerup', 160, 62, { shiftKey: true })
  assert.equal(ortho.s.edges.length, 1, '纯 Shift 拖拽松手应保留既有连线')
  ortho.destroy()

  // 2) Alt 原地拖拽复制 + Alt+Shift 正交复制（原节点留原地，新副本选区激活）
  const dup = createGestureEnv({
    nodes: [{ id: 'a', type: 'text', x: 10, y: 20, width: 100, height: 60, text: '原卡' }],
  })
  dup.fire('pointerdown', 50, 40, { altKey: true })
  dup.fire('pointermove', 170, 85, { altKey: true, shiftKey: true }) // dx=120, dy=45 => 正交锁定 dy=0
  assert.equal(dup.s.nodes.length, 2, 'Alt+拖拽途中应出现克隆预览节点')
  assert.deepEqual([dup.s.nodes[0].x, dup.s.nodes[0].y], [10, 20], '原节点应留在原地')
  assert.deepEqual([dup.s.nodes[1].x, dup.s.nodes[1].y], [130, 20], 'Alt+Shift 副本应沿主轴正交对齐')
  dup.fire('pointerup', 170, 85, { altKey: true, shiftKey: true })
  assert.equal(dup.s.nodes.length, 2)
  assert.deepEqual([...dup.s.selected], [dup.s.nodes[1].id], '松手后选区应切换到新复制出的卡片')
  assert.equal(dup.commits.length, 1)
  dup.destroy()

  // 3) 脑图模式默认拖拽携带子树（保持连线不变），Ctrl+Alt 单移父节点不带子树
  const mm = createGestureEnv({
    mindmap: true,
    nodes: [
      { id: 'root', type: 'text', x: 0, y: 0, width: 100, height: 60, text: '根' },
      { id: 'child', type: 'text', x: 200, y: 0, width: 100, height: 60, text: '子' },
    ],
    edges: [{ id: 'e1', fromNode: 'root', toNode: 'child' }],
  })
  mm.fire('pointerdown', 40, 30)
  mm.fire('pointermove', 40, 130)
  assert.equal(mm.s.nodes[0].y, 100)
  assert.equal(mm.s.nodes[1].y, 100, '脑图模式下无修饰键拖动父节点应默认携带下游子树')
  assert.equal(mm.s.edges.length, 1)
  mm.fire('pointerup', 40, 130)
  assert.equal(mm.s.edges.length, 1, '默认带子树移动应保留全部连线')
  mm.destroy()
})

test('框选按住 Alt 实时反转全包围/相交模式，三档滚轮模式与 Mac ⌘ 滚轮缩放生效', () => {
  const env = createGestureEnv({
    platform: 'MacIntel',
    nodes: [{ id: 'a', type: 'text', x: 100, y: 100, width: 120, height: 80, text: '卡片' }],
    preferences: { marqueeMode: 'contain', wheelMode: 'pan' },
  })
  // 默认 contain 模式下局部框住不命中；按住 Alt 临时切为相交即命中
  env.fire('pointerdown', 80, 80)
  env.fire('pointermove', 140, 140, { altKey: false })
  assert.equal(env.s.selected.size, 0, 'contain 模式下局部框住不应命中')
  assert.equal(env.s.gesture.marqueeIntersect, false)
  env.fire('pointermove', 140, 140, { altKey: true })
  assert.deepEqual([...env.s.selected], ['a'], '按住 Alt 临时反转为相交模式应立刻命中')
  assert.equal(env.s.gesture.marqueeIntersect, true)
  env.fire('pointerup', 140, 140, { altKey: true })

  // wheelMode === 'pan'：无修饰键滚轮平移，⌘+滚轮缩放
  const beforeX = env.s.camera.x, beforeY = env.s.camera.y, beforeZ = env.s.camera.target
  env.fire('wheel', 400, 400, { deltaX: 0, deltaY: 60, deltaMode: 0 })
  assert.equal(env.s.camera.target, beforeZ, 'pan 模式下无修饰键滚轮不应缩放')
  assert.equal(env.s.camera.y, beforeY - 60, 'pan 模式下无修饰键滚轮应垂直平移')
  env.fire('wheel', 400, 400, { deltaX: 0, deltaY: -60, deltaMode: 0, metaKey: true })
  assert.ok(env.s.camera.target > beforeZ, 'Mac 按住 ⌘ 滚轮应触发缩放')
  assert.equal(env.s.camera.x <= beforeX + 1000, true)
  env.destroy()
})

test('键盘精确修饰键匹配与模式分流：放行 DevTools/AltGr/Shift+字母，自由与脑图按模式分流，面板不自锁', () => {
  const makeTarget = (matchedSelectors = []) => ({
    closest: sel => matchedSelectors.some(s => sel.includes(s)) ? {} : null,
  })
  const freeChildCtx = {
    locked: false, loading: false, mindmapEnabled: false,
    selectedCount: 1, selectedInkCount: 0,
    singleNode: { id: 'c', type: 'text' },
    hasMindmapParent: true, hasEdge: false, inNested: false, polyline: false,
    canArrange: false, canUngroup: false,
  }
  const mmRootCtx = { ...freeChildCtx, mindmapEnabled: true, hasMindmapParent: false }
  const mmChildCtx = { ...freeChildCtx, mindmapEnabled: true, hasMindmapParent: true }

  // 1) DevTools / AltGr / Shift+单键 / Shift+Tab 全部放行不劫持
  const canvasTarget = makeTarget([])
  assert.equal(resolveCanvasKeydown({ key: 'I', ctrlKey: true, shiftKey: true, target: canvasTarget }, freeChildCtx, false), null)
  assert.equal(resolveCanvasKeydown({ key: 'C', ctrlKey: true, shiftKey: true, target: canvasTarget }, freeChildCtx, false), null)
  assert.equal(resolveCanvasKeydown({ key: 'N', ctrlKey: true, shiftKey: true, target: canvasTarget }, freeChildCtx, false), null)
  assert.equal(resolveCanvasKeydown({ key: 'd', ctrlKey: true, altKey: true, target: canvasTarget }, freeChildCtx, false), null)
  assert.equal(resolveCanvasKeydown({ key: 'V', shiftKey: true, target: canvasTarget }, freeChildCtx, false), null)
  assert.equal(resolveCanvasKeydown({ key: 'Tab', shiftKey: true, target: canvasTarget }, mmChildCtx, false), null)

  // 2) 自由画布 vs 脑图模式按模式分流
  assert.equal(resolveCanvasKeydown({ key: 'Enter', target: canvasTarget }, freeChildCtx, false)?.action, 'edit', '自由画布下有入边按 Enter 应始终编辑')
  assert.equal(resolveCanvasKeydown({ key: 'ArrowLeft', ctrlKey: true, shiftKey: true, target: canvasTarget }, freeChildCtx, false)?.action, 'arrange-align', '自由画布下 Ctrl+Shift+方向键应始终贴边对齐')
  assert.equal(resolveCanvasKeydown({ key: 'Tab', target: canvasTarget }, freeChildCtx, false)?.action, 'mindmap-child', '自由画布保留 Tab 快捷建子节点')
  assert.equal(resolveCanvasKeydown({ key: 'Enter', target: canvasTarget }, mmRootCtx, false)?.action, 'mindmap-child', '脑图模式根节点按 Enter 应建子节点')
  assert.equal(resolveCanvasKeydown({ key: 'Enter', target: canvasTarget }, mmChildCtx, false)?.action, 'mindmap-sibling', '脑图模式子节点按 Enter 应建兄弟节点')
  assert.equal(resolveCanvasKeydown({ key: 'Enter', shiftKey: true, target: canvasTarget }, mmChildCtx, false)?.action, 'mindmap-sibling-before')
  assert.equal(resolveCanvasKeydown({ key: 'ArrowRight', ctrlKey: true, shiftKey: true, target: canvasTarget }, mmChildCtx, false)?.action, 'mindmap-child')

  // 3) 面板焦点域：排列面板放行对齐热键，侧栏不劫持 Enter/Space，编辑态不劫持 Ctrl+Shift+M
  const arrangeTarget = makeTarget(['.rc-arrange'])
  assert.equal(resolveCanvasKeydown({ key: 'ArrowLeft', ctrlKey: true, shiftKey: true, target: arrangeTarget }, freeChildCtx, false)?.action, 'arrange-align')
  assert.equal(resolveCanvasKeydown({ key: 'h', altKey: true, target: arrangeTarget }, freeChildCtx, false)?.action, 'arrange-distribute')
  const layersTarget = makeTarget(['.rc-layers'])
  assert.equal(resolveCanvasKeydown({ key: 'Enter', target: layersTarget }, freeChildCtx, false), null)
  assert.equal(resolveCanvasKeydown({ key: 't', target: layersTarget }, freeChildCtx, false), null)
  assert.equal(resolveCanvasKeydown({ key: 'l', altKey: true, target: layersTarget }, freeChildCtx, false)?.action, 'layers')
  const inputTarget = makeTarget(['textarea'])
  assert.equal(resolveCanvasKeydown({ key: 'm', ctrlKey: true, shiftKey: true, target: inputTarget }, freeChildCtx, false), null)
  assert.equal(resolveCanvasKeydown({ key: 's', ctrlKey: true, target: inputTarget }, freeChildCtx, false)?.action, 'save')

  // 4) 宿主前置条件守卫：空选区不消费 Mod+Arrow 或 Alt+ArrowLeft（非子画布），在子画布才允许 Alt+ArrowLeft 返回
  const emptyCtx = { ...freeChildCtx, selectedCount: 0, singleNode: null }
  assert.equal(canTriggerShortcut('mindmap-float', 'right', emptyCtx), false)
  assert.equal(canTriggerShortcut('mindmap-navigate', 'left', emptyCtx), false)
  assert.equal(canTriggerShortcut('mindmap-navigate', 'left', { ...emptyCtx, inNested: true }), true)
})

test('Morz 设置键名对齐与旧键迁移、扩展字段 runeExpandedHeight 统一及 Tooltip 斜杠与 Mac 符号识别', async () => {
  // 1) Morz Schema 键名与 legacy 别名平滑迁移
  let schema = null
  const mockCtx = {
    settings: {
      defineSchema(list) { schema = list },
      async get() {
        return { snapGrid: false, snapThreshold: 12, arrangeGap: 48, arrangeColumns: 3, groupPadding: 36, wheelMode: 'pan' }
      },
    },
  }
  defineMorzSettings(mockCtx)
  const keys = new Set(schema.map(item => item.key))
  for (const canonical of ['gridSnap', 'guideTolerance', 'gap', 'columns', 'padding', 'smartGuides', 'snapPorts', 'zoomToPointer', 'wheelMode']) {
    assert.ok(keys.has(canonical), `Morz 设置 Schema 应包含真实生效键名 ${canonical}`)
  }
  for (const ghost of ['snapGrid', 'snapThreshold', 'arrangeGap', 'arrangeColumns', 'groupPadding', 'zoomStep', 'snapGap']) {
    assert.equal(keys.has(ghost), false, `Morz 设置 Schema 不应再包含失效幽灵键名 ${ghost}`)
  }
  const prefs = await loadMorzPreferences(mockCtx)
  assert.equal(prefs.gridSnap, false)
  assert.equal(prefs.guideTolerance, 12)
  assert.equal(prefs.gap, 48)
  assert.equal(prefs.columns, 3)
  assert.equal(prefs.padding, 36)
  assert.equal(prefs.wheelMode, 'pan')

  // 2) 扩展字段向后兼容读取与规范化写入
  const legacyNode = { id: 'x', [LEGACY_FOLDED_HEIGHT]: 220 }
  assert.equal(readExpandedHeight(legacyNode), 220)
  writeExpandedHeight(legacyNode, 180)
  assert.equal(legacyNode[RUNE_EXPANDED_HEIGHT], 180)
  assert.equal(LEGACY_FOLDED_HEIGHT in legacyNode, false)

  // 3) Tooltip 支持 Ctrl+/ 与 Mac 符号显示
  const createEl = (doc, tag) => {
    const attrs = new Map()
    const el = {
      tagName: tag.toUpperCase(),
      ownerDocument: doc,
      children: [],
      style: { setProperty() {} },
      dataset: {},
      hidden: false,
      textContent: '',
      getAttribute: k => attrs.has(k) ? attrs.get(k) : null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: k => attrs.delete(k),
      hasAttribute: k => attrs.has(k),
      append(...items) { for (const i of items) { i.parentElement = el; el.children.push(i) } },
      remove() {},
      contains: n => n === el || el.children.some(c => c.contains?.(n)),
      closest: sel => sel.includes('data-mm-collapse') && el.dataset.mmCollapse ? el : null,
      matches: () => false,
      querySelector: () => null,
      getBoundingClientRect: () => ({ left: 10, top: 10, width: 80, height: 24, right: 90, bottom: 34 }),
      offsetWidth: 80,
      offsetHeight: 24,
      clientWidth: 800,
      clientHeight: 600,
      isConnected: true,
    }
    return el
  }
  const rootListeners = new Map()
  let scheduledFn = null
  const win = {
    navigator: { platform: 'MacIntel' },
    innerWidth: 800,
    innerHeight: 600,
    PointerEvent: function () {},
    setTimeout(fn) { scheduledFn = fn; return 1 },
    clearTimeout() { scheduledFn = null },
    addEventListener() {},
    removeEventListener() {},
  }
  const doc = {
    defaultView: win,
    hidden: false,
    createElement: tag => createEl(doc, tag),
    addEventListener() {},
    removeEventListener() {},
  }
  const root = createEl(doc, 'div')
  root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 })
  root.addEventListener = (t, fn) => rootListeners.set(t, fn)
  root.removeEventListener = () => {}
  const btn = createEl(doc, 'button')
  btn.dataset.mmCollapse = 'n1'
  btn.title = '折叠子树 · Ctrl+/'
  root.append(btn)
  const dispose = installTooltips(root)
  rootListeners.get('pointerover')({ pointerType: 'mouse', buttons: 0, target: btn, clientX: 20, clientY: 20 })
  scheduledFn?.()
  const tip = root.children.find(c => c.className === 'rc-tooltip')
  assert.equal(tip.children[0].textContent, '折叠子树')
  assert.equal(tip.children[1].textContent, '⌘+/')
  dispose()
})

test('滚轮默认上下平移、Ctrl 平稳缩放、Shift 左右滚动与卡片内边界锁定/短卡片透传', () => {
  assert.equal(defaults.wheelMode, 'pan', '默认鼠标滚轮行为应为滚动平移（Ctrl 缩放 / Shift 左右）')

  // 1) 默认 pan 模式：上下滚轮垂直平移、Shift 左右平移、Ctrl 平稳缩放不暴冲
  const env = createGestureEnv({
    nodes: [{ id: 'a', type: 'text', x: 100, y: 100, width: 220, height: 120, text: '卡片' }],
  })
  const y0 = env.s.camera.y
  const x0 = env.s.camera.x
  const z0 = env.s.camera.target
  env.fire('wheel', 400, 400, { deltaX: 0, deltaY: 100, deltaMode: 0 })
  assert.equal(env.s.camera.target, z0, '默认 pan 模式下上下滚轮不应缩放')
  assert.equal(env.s.camera.y, y0 - 100, '默认上下滚轮应垂直平移画布')

  env.fire('wheel', 400, 400, { deltaX: 0, deltaY: 80, deltaMode: 0, shiftKey: true })
  assert.equal(env.s.camera.x, x0 - 80, 'Shift+垂直滚轮应左右平移画布')
  assert.equal(env.s.camera.y, y0 - 100, 'Shift+滚轮不应改动垂直位置')

  env.fire('wheel', 400, 400, { deltaX: 50, deltaY: 0, deltaMode: 0, shiftKey: true })
  assert.equal(env.s.camera.x, x0 - 130, '浏览器已转换为 deltaX 的 Shift+滚轮也应平滑左右平移')

  env.fire('wheel', 400, 400, { deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: true })
  assert.ok(
    env.s.camera.target > z0 * 1.15 && env.s.camera.target < z0 * 1.35,
    `Ctrl+鼠标滚轮一格缩放应平稳线性（实得 ${env.s.camera.target.toFixed(3)}），不应暴冲 2 倍以上`
  )
  for (let i = 0; i < 90; i++) env.s.camera.tick(1 / 60)

  // 2) 旧配置 auto 自动迁移为确定性 pan，且快速笔直向上滚绝不误变放大；zoom 模式支持 Alt 纵移与直接缩放
  assert.equal(normalizePreferences({ wheelMode: 'auto' }).wheelMode, 'pan', '历史配置中的 wheelMode=auto 应自动迁移为 pan')
  env.s.preferences.wheelMode = 'pan'
  const zFastUp = env.s.camera.target
  const yFastUp = env.s.camera.y
  env.fire('wheel', 400, 400, { deltaX: 0, deltaY: -120, deltaMode: 0, ctrlKey: false })
  assert.equal(env.s.camera.target, zFastUp, 'pan 模式下笔直快速向上滚动绝不应误触发放大')
  assert.equal(env.s.camera.y, yFastUp + 120, 'pan 模式下笔直快速向上滚动应平滑向上平移')

  env.s.preferences.wheelMode = 'zoom'
  const zZoomAlt = env.s.camera.target
  const yZoomAlt = env.s.camera.y
  env.fire('wheel', 400, 400, { deltaX: 0, deltaY: 100, deltaMode: 0, altKey: true })
  assert.equal(env.s.camera.target, zZoomAlt, 'zoom 模式下 Alt+滚轮不应误触发缩放')
  assert.equal(env.s.camera.y, yZoomAlt - 100, 'zoom 模式下 Alt+滚轮应支持垂直平移')

  const zZoom = env.s.camera.target
  env.fire('wheel', 400, 400, { deltaX: 0, deltaY: -100, deltaMode: 0 })
  assert.ok(env.s.camera.target > zZoom, 'zoom 模式下直接滚轮应缩放')

  // 3) 卡片内部滚动边界锁定（contain）与无滚动条短卡片透传
  const makeCardTarget = ({ selected = true, editing = false, scrollHeight = 120, clientHeight = 120, scrollTop = 0, scrollWidth = 200, clientWidth = 200, scrollLeft = 0 }) => {
    const scroller = { scrollHeight, clientHeight, scrollTop, scrollWidth, clientWidth, scrollLeft }
    const editorHost = {
      dataset: editing ? { interactive: '' } : {},
      closest: sel => (sel.includes('.rc-native-note') || sel.includes('.rc-note')) ? editorHost : (editing && sel.includes('[data-interactive]') ? editorHost : null),
    }
    const cardEl = {
      classList: { contains: cls => cls === 'rc-selected' ? selected : false },
      contains: el => el === editorHost || el === scroller || el === target,
      querySelector: sel => sel.includes('.cm-scroller') ? scroller : null,
    }
    const target = {
      dataset: {},
      closest(sel) {
        if (sel.includes('[data-interactive]')) return editing ? editorHost : null
        if (sel.includes('.rc-node')) return cardEl
        if (sel.includes('.cm-scroller') || sel.includes('.rc-note')) return scroller
        return null
      },
    }
    return { target, scroller }
  }

  // 3a) 编辑态短卡片（无滚动条）：上下滚轮和 Shift+滚轮直接透传给画布，不被吞掉
  env.s.preferences.wheelMode = 'pan'
  const shortCard = makeCardTarget({ selected: true, editing: true, scrollHeight: 120, clientHeight: 120 })
  const yShort = env.s.camera.y
  const xShort = env.s.camera.x
  const rShortV = env.fire('wheel', 200, 150, { target: shortCard.target, deltaX: 0, deltaY: 90, deltaMode: 0 })
  assert.equal(rShortV.prevented, true)
  assert.equal(env.s.camera.y, yShort - 90, '编辑态无滚动条短卡片应允许滚轮上下平移画布')
  env.fire('wheel', 200, 150, { target: shortCard.target, deltaX: 0, deltaY: 70, deltaMode: 0, shiftKey: true })
  assert.equal(env.s.camera.x, xShort - 70, '编辑态无滚动条短卡片应允许 Shift+滚轮左右平移画布')

  // 3b) 有纵向滚动条的长卡片：中间可原生滚，顶/底边界严格 contain 锁定不触发画布缩放或移动；Shift 横移与 Ctrl 缩放仍生效
  env.s.preferences.wheelMode = 'zoom'
  const longCard = makeCardTarget({ selected: true, editing: true, scrollHeight: 400, clientHeight: 120, scrollTop: 60 })
  const zLong = env.s.camera.target
  const yLong = env.s.camera.y
  const xLong = env.s.camera.x
  const rMid = env.fire('wheel', 200, 150, { target: longCard.target, deltaX: 0, deltaY: 80, deltaMode: 0 })
  assert.equal(rMid.prevented, false, '长卡片中间位置滚轮应交给卡片自身原生滚动')
  assert.equal(env.s.camera.target, zLong)

  longCard.scroller.scrollTop = 0
  const rTop = env.fire('wheel', 200, 150, { target: longCard.target, deltaX: 0, deltaY: -80, deltaMode: 0 })
  assert.equal(rTop.prevented, true, '长卡片顶边界继续上滚应锁定边界')
  assert.equal(env.s.camera.target, zLong, '长卡片顶边界继续上滚绝不能穿透误放大画布')
  assert.equal(env.s.camera.y, yLong, '长卡片顶边界继续上滚绝不能穿透移动画布')

  longCard.scroller.scrollTop = 280
  const rBot = env.fire('wheel', 200, 150, { target: longCard.target, deltaX: 0, deltaY: 80, deltaMode: 0 })
  assert.equal(rBot.prevented, true, '长卡片底边界继续下滚应锁定边界')
  assert.equal(env.s.camera.target, zLong, '长卡片底边界继续下滚绝不能穿透误缩小画布')

  env.fire('wheel', 200, 150, { target: longCard.target, deltaX: 0, deltaY: 60, deltaMode: 0, shiftKey: true })
  assert.equal(env.s.camera.x, xLong - 60, '无横向滚动条的编辑态长卡片按 Shift+滚轮仍应左右平移画布')

  env.fire('wheel', 200, 150, { target: longCard.target, deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: true })
  assert.ok(env.s.camera.target > zLong, '编辑态长卡片上方按 Ctrl+滚轮仍应优先缩放画布')

  // 4) 卡片角标按钮（data-interactive）不吞滚轮、手势会话锁定（路过长卡片不截停）、无断崖缩放与 wheelSpeed 灵敏度
  env.s.preferences.wheelMode = 'pan'
  env.s.preferences.wheelSpeed = 100
  const foldBtn = { dataset: { interactive: '' }, closest: sel => sel.includes('[data-interactive]') ? foldBtn : (sel.includes('.rc-node') ? { classList: { contains: () => false }, contains: () => true, querySelector: () => null } : null) }
  const yFold = env.s.camera.y
  env.fire('wheel', 300, 300, { target: foldBtn, deltaX: 0, deltaY: 80, deltaMode: 0, timeStamp: 1000 })
  assert.equal(env.s.camera.y, yFold - 80, '卡片折叠角标按钮不应拦截画布滚轮平移')

  // 4b) 会话锁定：在同一屏幕坐标连续滚动画布时（<160ms），滑入指针下方的选中长卡片不半途截停画布
  longCard.scroller.scrollTop = 0
  const yPass = env.s.camera.y
  env.fire('wheel', 300, 300, { target: longCard.target, deltaX: 0, deltaY: -80, deltaMode: 0, timeStamp: 1060 })
  assert.equal(env.s.camera.y, yPass + 80, '连续画布滚轮会话路过选中长卡片时不应被半途截停')
  // 停顿超过 200ms 后主动在长卡片顶边界上滚，则恢复卡片边界锁定
  const yStopped = env.s.camera.y
  const rAfterPause = env.fire('wheel', 300, 300, { target: longCard.target, deltaX: 0, deltaY: -80, deltaMode: 0, timeStamp: 1320 })
  assert.equal(rAfterPause.prevented, true)
  assert.equal(env.s.camera.y, yStopped, '停顿后在长卡片边界重新滚轮应恢复 contain 边界锁定')

  // 4c) 高 DPI 整数中等增量（deltaY = -35）不误触 4.5 倍捏合断崖，且平移不腰斩未完成的缩放 target
  for (let i = 0; i < 90; i++) env.s.camera.tick(1 / 60)
  const zSmooth = env.s.camera.target
  env.fire('wheel', 500, 500, { deltaX: 0, deltaY: -35, deltaMode: 0, ctrlKey: true, timeStamp: 1600 })
  assert.ok(
    env.s.camera.target > zSmooth * 1.04 && env.s.camera.target < zSmooth * 1.12,
    `deltaY=-35 整数滚轮缩放应平滑约 7%，不应误触捏合暴冲（实得 ${(env.s.camera.target / zSmooth).toFixed(3)}x）`
  )
  const pendingZoomTarget = env.s.camera.target
  env.fire('wheel', 500, 500, { deltaX: 0, deltaY: 50, deltaMode: 0, timeStamp: 1650 })
  assert.equal(env.s.camera.target, pendingZoomTarget, '滚轮平移不应腰斩尚未完成的缩放目标')

  // 4d) wheelSpeed 灵敏度倍率生效，且超大脉冲触发软阻尼防飞车
  env.s.preferences.wheelSpeed = 150
  const yFast = env.s.camera.y
  env.fire('wheel', 500, 500, { deltaX: 0, deltaY: 100, deltaMode: 0, timeStamp: 1900 })
  assert.equal(env.s.camera.y, yFast - 150, 'wheelSpeed=150% 时平移步长应按 1.5 倍生效')

  env.s.preferences.wheelSpeed = 100
  const yHuge = env.s.camera.y
  env.fire('wheel', 500, 500, { deltaX: 0, deltaY: 600, deltaMode: 0, timeStamp: 2200 })
  assert.equal(env.s.camera.y, yHuge - 460, '超过 320px 的巨量脉冲应触发温和软阻尼压缩防止飞出画布')

  env.destroy()
})
