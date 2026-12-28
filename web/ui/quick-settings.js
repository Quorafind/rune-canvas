import { defaults, normalizePreferences } from '../preferences.js'
import { THEMES, normalizeTheme } from '../themes.js'
import { isDarkSurface } from './geometry.js'

const TABS = [
  { id: 'appearance', label: '外观与网格', icon: 'theme' },
  { id: 'interaction', label: '视图与交互', icon: 'zoom' },
  { id: 'guides', label: '对齐与连线', icon: 'guides' },
  { id: 'mindmap', label: '脑图模式', icon: 'mindmap' },
  { id: 'saving', label: '保存', icon: 'save' },
]

const glyphs = {
  theme: 'M12 3a9 9 0 0 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a2 2 0 0 1 0-4h4a5 5 0 0 0 0-10H12Z M7.5 10.5h.01 M9.5 7.5h.01 M14.5 7.5h.01',
  grid: 'M4 4H20V20H4Z M4 12H20 M12 4V20',
  guides: 'M3 4V20 M7 6H17V10H7Z M7 14H21V18H7Z',
  zoom: 'M17 10.5a6.5 6.5 0 1 1-13 0a6.5 6.5 0 1 1 13 0Z M15 15L21 21 M8 10.5H13 M10.5 8V13',
  mindmap: 'M4 12H9 M9 12C11 12 11 6 14 6H18 M9 12C11 12 11 18 14 18H18 M3 10.5A1.5 1.5 0 1 0 3 13.5A1.5 1.5 0 1 0 3 10.5 M19.5 4.5A1.5 1.5 0 1 0 19.5 7.5A1.5 1.5 0 1 0 19.5 4.5 M19.5 16.5A1.5 1.5 0 1 0 19.5 19.5A1.5 1.5 0 1 0 19.5 16.5',
  save: 'M5 3H16L21 8V20H4V3Z M8 3V9H16V3 M8 20V14H16V20',
  reset: 'M4 4V10H10 M4 10A8 8 0 1 1 5.5 17',
  open: 'M6 18L18 6 M7 6H18V17',
  close: 'M6 6L18 18 M18 6L6 18',
  less: 'M5 12H19',
  more: 'M5 12H19 M12 5V19',
}

function append(parent, cls, text, tag = 'div') {
  const el = parent.ownerDocument.createElement(tag)
  el.className = cls
  if (text != null) el.textContent = text
  parent.append(el)
  return el
}

function glyph(parent, name, size = 16) {
  const doc = parent.ownerDocument, ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns, 'svg')
  for (const [key, value] of Object.entries({
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(key, String(value))
  const path = doc.createElementNS(ns, 'path')
  path.setAttribute('d', glyphs[name])
  svg.append(path)
  parent.append(svg)
}

function saveSummary(prefs, nested = false) {
  if (nested) return '子画布仅支持手动保存（Ctrl+S）'
  const base = prefs.saveMode === 'idle' ? '停止编辑 ' + prefs.saveDelay + ' 秒后保存'
    : prefs.saveMode === 'blur' ? '切换标签或分栏时保存' : '手动保存'
  return prefs.saveOnClose ? base + ' · 关闭时保存' : base
}

/** 居中分 Tab 模态快捷设置弹窗（Web 与 Morz 共用；Obsidian 通过宿主委托使用原生 Modal）。 */
export function quickSettings(root, { change, boardTheme, reset, global, close, nested = false } = {}) {
  const element = append(root, 'rc-chrome rc-quick-settings')
  element.hidden = true
  element.dataset.interactive = ''
  element.tabIndex = -1
  element.setAttribute('role', 'dialog')
  element.setAttribute('aria-modal', 'true')
  element.setAttribute('aria-label', '画布快速设置')

  const dialog = append(element, 'rc-qs-dialog')
  const fields = new Map()
  const themeCards = new Map()
  const tabButtons = new Map()
  const tabPanels = new Map()
  let activeTab = 'appearance'
  let prefs, summary, themeBadge, themeFollowBtn, destroyed = false
  let currentThemeId = 'default', currentBoardTheme = null

  function button(parent, key, label, cls, action) {
    const el = append(parent, 'rc-qs-button ' + cls, null, 'button')
    el.type = 'button'
    el.dataset.action = 'settings-' + key
    el.setAttribute('aria-label', label)
    el.onclick = () => { if (!destroyed && !element.hidden && !el.disabled) action() }
    return el
  }

  function selectTab(tabId) {
    if (!tabPanels.has(tabId)) return
    activeTab = tabId
    for (const [id, btn] of tabButtons) {
      const active = id === tabId
      btn.setAttribute('aria-selected', String(active))
      btn.classList?.toggle?.('is-active', active)
    }
    for (const [id, panel] of tabPanels) {
      panel.hidden = id !== tabId
    }
    body.scrollTop = 0
  }

  function syncThemeCards(themeId, boardThemeValue) {
    currentThemeId = normalizeTheme(themeId)
    currentBoardTheme = typeof boardThemeValue === 'string' ? normalizeTheme(boardThemeValue) : null
    const dark = isDarkSurface(root)
    if (themeBadge) {
      themeBadge.textContent = currentBoardTheme ? '当前画布专属' : '跟随全局默认'
    }
    if (themeFollowBtn) {
      themeFollowBtn.hidden = !currentBoardTheme
    }
    for (const theme of THEMES) {
      const card = themeCards.get(theme.id)
      if (!card) continue
      const tokens = dark ? theme.dark : theme.light
      card.el.setAttribute('aria-pressed', String(theme.id === currentThemeId))
      if (card.preview.style) {
        card.preview.style.backgroundColor = tokens.paper
        card.preview.style.borderColor = tokens.line
      }
      if (card.cardBar.style) {
        card.cardBar.style.backgroundColor = tokens.card
        card.cardBar.style.borderColor = tokens.line
      }
      if (card.accentDot.style) {
        card.accentDot.style.backgroundColor = tokens.accent
      }
    }
  }

  function update(value = defaults, themeMeta = null) {
    if (destroyed) return
    const next = normalizePreferences(value)
    // 画布还会因平移和选择变化而刷新。相同参数不重写输入框，保留尚未提交的草稿。
    for (const [key, show] of fields) {
      if (key === 'autoSave') {
        if (nested) show(false, true)
        else if (prefs?.saveMode !== next.saveMode) show(next.saveMode !== 'manual', false)
      } else if (key === 'saveDelay') {
        if (nested) show(next.saveDelay, true)
        else if (prefs?.saveDelay !== next.saveDelay || prefs?.saveMode !== next.saveMode) {
          show(next.saveDelay, next.saveMode !== 'idle')
        }
      } else if (key === 'saveOnClose' && nested) {
        show(false, true)
      } else if (key === 'gridStyle') {
        if (prefs?.gridStyle !== next.gridStyle || prefs?.gridVisible !== next.gridVisible) {
          show(next.gridStyle, !next.gridVisible)
        }
      } else if (next[key] !== prefs?.[key]) show(next[key])
    }
    if (summary && (nested || prefs?.saveMode !== next.saveMode || prefs?.saveDelay !== next.saveDelay || prefs?.saveOnClose !== next.saveOnClose)) {
      summary.textContent = saveSummary(next, nested)
    }
    if (themeMeta) {
      syncThemeCards(themeMeta.themeId ?? next.colorTheme, themeMeta.boardTheme)
    } else if (prefs?.colorTheme !== next.colorTheme && !currentBoardTheme) {
      syncThemeCards(next.colorTheme, null)
    }
    prefs = next
  }

  function publish(key, value) {
    if (destroyed || element.hidden) return
    if (key === 'autoSave') {
      const mode = value ? 'idle' : 'manual'
      if (prefs.saveMode === mode) return
      prefs = { ...prefs, saveMode: mode }
      fields.get('autoSave')(mode !== 'manual')
      fields.get('saveDelay')?.(prefs.saveDelay, mode !== 'idle')
      if (summary) summary.textContent = saveSummary(prefs)
      change?.({ saveMode: mode })
      return
    }
    const previous = prefs[key]
    const next = normalizePreferences({ ...prefs, [key]: value })[key]
    if (key === 'saveDelay') fields.get(key)(next, prefs.saveMode !== 'idle')
    else if (key === 'gridStyle') fields.get(key)(next, !prefs.gridVisible)
    else fields.get(key)(next)
    if (previous === next) return
    prefs[key] = next
    if (key === 'gridVisible') fields.get('gridStyle')?.(prefs.gridStyle, !next)
    if ((key === 'saveDelay' || key === 'saveOnClose') && summary) summary.textContent = saveSummary(prefs)
    change?.({ [key]: next })
  }

  function section(parent, icon, name) {
    const group = append(parent, 'rc-qs-group')
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', name)
    const heading = append(group, 'rc-qs-label')
    glyph(heading, icon)
    append(heading, '', name, 'span')
    return group
  }

  function toggle(group, key, label, tip) {
    const row = button(group, key, label, 'rc-qs-toggle', () =>
      publish(key, key === 'autoSave' ? prefs.saveMode === 'manual' : !prefs[key]))
    row.setAttribute('role', 'switch')
    row.dataset.pref = key
    row.title = tip
    const textWrap = append(row, 'rc-qs-item-text')
    append(textWrap, 'rc-qs-item-name', label, 'span')
    if (tip) append(textWrap, 'rc-qs-item-desc', tip, 'span')
    append(row, 'rc-qs-track', null, 'span').setAttribute('aria-hidden', 'true')
    fields.set(key, (value, disabled = false) => {
      row.setAttribute('aria-checked', String(value))
      row.disabled = disabled
    })
  }

  function stepper(group, key, label, min, max, unit, shortUnit = 'px', tip = '') {
    const row = append(group, 'rc-qs-row')
    const textWrap = append(row, 'rc-qs-item-text')
    append(textWrap, 'rc-qs-item-name', label, 'span')
    if (tip) append(textWrap, 'rc-qs-item-desc', tip, 'span')
    const box = append(row, 'rc-qs-stepper')
    const less = button(box, key + '-less', '减小' + label, 'rc-qs-step', () => publish(key, prefs[key] - 1))
    glyph(less, 'less', 14)
    const input = append(box, 'rc-qs-input', null, 'input')
    input.type = 'number'
    input.inputMode = 'numeric'
    input.min = min
    input.max = max
    input.step = 1
    input.dataset.pref = key
    input.dataset.action = 'settings-' + key
    input.title = label + '，' + min + '–' + max + ' ' + unit
    input.setAttribute('aria-label', label)
    append(box, 'rc-qs-unit', shortUnit, 'span').setAttribute('aria-hidden', 'true')
    const more = button(box, key + '-more', '增大' + label, 'rc-qs-step', () => publish(key, prefs[key] + 1))
    glyph(more, 'more', 14)
    fields.set(key, (value, disabled = false) => {
      input.value = String(value)
      input.setAttribute('aria-valuetext', value + ' ' + unit)
      input.disabled = disabled
      less.disabled = disabled || value <= min
      more.disabled = disabled || value >= max
    })
    function commit(delta = 0) {
      const value = input.value.trim() ? Number(input.value) : NaN
      publish(key, (Number.isFinite(value) ? value : prefs[key]) + delta)
    }
    input.onblur = input.onchange = () => commit()
    input.onkeydown = event => {
      if (event.isComposing) return
      if (event.key === 'Enter') {
        event.preventDefault()
        commit()
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        commit(event.key === 'ArrowUp' ? 1 : -1)
      }
    }
  }

  function selectField(group, key, label, choices, tip = '') {
    const row = append(group, 'rc-qs-row')
    const textWrap = append(row, 'rc-qs-item-text')
    append(textWrap, 'rc-qs-item-name', label, 'span')
    if (tip) append(textWrap, 'rc-qs-item-desc', tip, 'span')
    const sel = append(row, 'rc-qs-select', null, 'select')
    sel.dataset.pref = key
    sel.dataset.action = 'settings-' + key
    sel.setAttribute('aria-label', label)
    for (const [val, text] of choices) {
      const opt = append(sel, '', text, 'option')
      opt.value = val
    }
    sel.onchange = () => publish(key, sel.value)
    fields.set(key, (value, disabled = false) => {
      sel.value = String(value)
      sel.disabled = disabled
    })
  }

  const head = append(dialog, 'rc-qs-header')
  const heading = append(head, 'rc-qs-heading')
  append(heading, 'rc-qs-title', '画布快捷设置')
  append(
    heading,
    'rc-qs-subtitle',
    nested
      ? '当前为嵌套子画布 · 仅在本次打开期间生效，保存需按 Ctrl+S'
      : typeof global === 'function'
        ? '仅在当前画布打开期间生效（配色主题随画布文件保存）'
        : '偏好自动保存在当前浏览器（配色主题随画布文件保存）'
  )
  const dismiss = button(head, 'close', '关闭快速设置', 'rc-qs-close', () => close?.())
  glyph(dismiss, 'close', 17)

  const tabBar = append(dialog, 'rc-qs-tabs')
  tabBar.setAttribute('role', 'tablist')
  tabBar.setAttribute('aria-label', '画布快捷设置分组')
  for (const tab of TABS) {
    const tabBtn = button(tabBar, 'tab-' + tab.id, tab.label, 'rc-qs-tab', () => selectTab(tab.id))
    tabBtn.dataset.tab = tab.id
    tabBtn.setAttribute('role', 'tab')
    tabBtn.setAttribute('aria-selected', String(tab.id === activeTab))
    glyph(tabBtn, tab.icon, 14)
    append(tabBtn, '', tab.label, 'span')
    tabButtons.set(tab.id, tabBtn)
  }
  tabBar.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const idx = TABS.findIndex(t => t.id === activeTab)
    const next = (idx + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length
    const nextTab = TABS[next].id
    selectTab(nextTab)
    tabButtons.get(nextTab)?.focus?.({ preventScroll: true })
  }

  const body = append(dialog, 'rc-qs-body')
  for (const tab of TABS) {
    const panel = append(body, 'rc-qs-panel')
    panel.dataset.panel = tab.id
    panel.setAttribute('role', 'tabpanel')
    panel.hidden = tab.id !== activeTab
    tabPanels.set(tab.id, panel)
  }

  // 1) 外观与网格
  const appearancePanel = tabPanels.get('appearance')
  const themeSection = section(appearancePanel, 'theme', '配色主题')
  const themeMetaRow = append(themeSection, 'rc-qs-theme-meta')
  themeBadge = append(themeMetaRow, 'rc-qs-theme-badge', '跟随全局默认', 'span')
  themeFollowBtn = button(themeMetaRow, 'theme-follow', '恢复跟随全局主题', 'rc-qs-theme-follow', () => {
    if (typeof boardTheme === 'function') boardTheme('follow')
    else publish('colorTheme', 'default')
  })
  themeFollowBtn.textContent = '跟随全局'
  themeFollowBtn.hidden = true
  const themeGrid = append(themeSection, 'rc-qs-theme-grid')
  for (const theme of THEMES) {
    const cardBtn = button(themeGrid, 'theme-' + theme.id, '切换为' + theme.name + '配色主题', 'rc-qs-theme-card', () => {
      if (typeof boardTheme === 'function') boardTheme(theme.id)
      else publish('colorTheme', theme.id)
    })
    cardBtn.title = theme.name + ' · ' + theme.desc
    const preview = append(cardBtn, 'rc-qs-theme-preview')
    const cardBar = append(preview, 'rc-qs-theme-cardbar')
    const accentDot = append(cardBar, 'rc-qs-theme-accent', null, 'span')
    const dots = append(preview, 'rc-qs-theme-dots')
    for (const hex of theme.palette) {
      const d = append(dots, 'rc-qs-theme-dot', null, 'span')
      if (d.style) d.style.backgroundColor = hex
    }
    append(cardBtn, 'rc-qs-theme-name', theme.name, 'span')
    themeCards.set(theme.id, { el: cardBtn, preview, cardBar, accentDot })
  }
  syncThemeCards('default', null)

  const grid = section(appearancePanel, 'grid', '网格')
  toggle(grid, 'gridVisible', '显示网格', '显示或隐藏画布背景网格')
  selectField(grid, 'gridStyle', '背景纹理', [
    ['dots', '柔和点阵'],
    ['lines', '方格细线'],
    ['blueprint', '双级工程方格'],
    ['cross', '十字准星'],
    ['ruled', '横线信纸'],
  ], '与网格间距及吸附坐标严格对齐')
  toggle(grid, 'gridSnap', '吸附到网格', '移动对象时吸附到最近的网格点')
  stepper(grid, 'gridSize', '网格间距', 4, 160, '画布像素', 'px', '4 至 160 个画布像素')

  // 2) 视图与交互
  const interactionPanel = tabPanels.get('interaction')
  const view = section(interactionPanel, 'zoom', '视图与交互')
  toggle(view, 'zoomToPointer', '以指针为中心缩放', '关闭后以画布视口中心缩放')
  selectField(view, 'wheelMode', '鼠标滚轮行为', [
    ['pan', '上下滚动（Ctrl 缩放 / Shift 左右）'],
    ['zoom', '滚轮缩放（Shift 左右 / Alt 上下）'],
  ])
  stepper(view, 'wheelSpeed', '滚轮灵敏度', 40, 250, '百分比 (%)', '%', '40% 至 250%，默认 100%')
  toggle(view, 'highlightConnected', '高亮关联连线', '选中卡片时突出显示相连的边与邻居节点')
  toggle(view, 'autoResizeNodes', '输入时自动扩展卡片', '编辑文本卡片时自动按内容高度扩展并推开相邻卡片')
  toggle(view, 'compactEdgeLabels', '未选中时折叠长连线标签', '长连线标签仅在选中该连线时完整显示')
  toggle(view, 'deleteGroupContents', '删除分组时含组内内容', '关闭后删除分组仅移除外框；拆框保留内容也可按 Ctrl+Shift+G')
  selectField(view, 'marqueeMode', '框选命中方式', [
    ['contain', '全包围选中（按住 Alt 临时相交）'],
    ['intersect', '局部触碰选中（按住 Alt 临时全包围）'],
    ['direction', '智能方向（左→右全包围，右→左相交）'],
  ])
  selectField(view, 'resizeMode', '卡片缩放方式', [
    ['all', '四边与四角自由缩放'],
    ['corner', '仅右下角手柄'],
  ])
  selectField(view, 'editEnterMode', '编辑时 Enter 键', [
    ['newline', '换行（Esc/Ctrl+Enter 结束）'],
    ['mindmap-finish', '脑图模式结束（Shift+Enter 换行）'],
    ['finish', '始终结束（Shift+Enter 换行）'],
  ])

  // 3) 对齐与连线
  const guidesPanel = tabPanels.get('guides')
  const guides = section(guidesPanel, 'guides', '对齐与连线')
  toggle(guides, 'smartGuides', '智能辅助线', '对齐对象时显示边缘与中心辅助线')
  toggle(guides, 'snapObjects', '吸附到其他对象', '移动时对齐其他对象的边缘或中心')
  stepper(guides, 'guideTolerance', '对齐容差', 2, 24, '屏幕像素', 'px', '2 至 24 个屏幕像素')
  toggle(guides, 'snapPorts', '连线吸附到端口', '创建或调整连线时吸附到附近的连接点')

  // 4) 脑图模式
  const mindmapPanel = tabPanels.get('mindmap')
  const mm = section(mindmapPanel, 'mindmap', '脑图模式')
  toggle(mm, 'mindmapMode', '启用脑图模式', '开启后 Enter 建兄弟/子节点、拖动父节点默认携带子树')
  selectField(mm, 'mindmapDirection', '生长方向', [
    ['LR', '向右 (LR)'], ['RL', '向左 (RL)'], ['BI', '双向平衡 (BI)'], ['TB', '向下 (TB)'], ['BT', '向上 (BT)'],
  ])
  toggle(mm, 'mindmapAutoLayout', '自动整理树布局', '增删、折叠或跨侧拖动脑图节点时自动重新排版整棵树')
  toggle(mm, 'mindmapInheritColor', '分支继承配色', '新建子节点时自动继承父节点或轮换分支颜色')
  stepper(mm, 'mindmapHorizontalGap', '水平间距', 40, 480, '画布像素', 'px', '40 至 480 画布像素')
  stepper(mm, 'mindmapVerticalGap', '垂直间距', 12, 240, '画布像素', 'px', '12 至 240 画布像素')

  // 5) 保存
  const savingPanel = tabPanels.get('saving')
  if (typeof global === 'function') {
    const status = append(savingPanel, 'rc-qs-save')
    glyph(status, 'save', 15)
    append(status, '', '保存方式', 'span')
    summary = append(status, 'rc-qs-save-mode', '', 'span')
  }
  const saving = section(savingPanel, 'save', '保存')
  toggle(saving, 'autoSave', '自动保存', nested ? '子画布需使用 Ctrl+S 手动保存' : '停止编辑后按间隔自动保存当前画布')
  stepper(saving, 'saveDelay', '保存间隔', 2, 120, '秒', '秒', '2 至 120 秒')
  if (typeof global === 'function') {
    toggle(saving, 'saveOnClose', '关闭时自动保存', nested ? '子画布需先手动保存再关闭' : '关闭画布标签页前自动保存已有文件的修改')
  }

  const footer = append(dialog, 'rc-qs-footer')
  const revert = button(footer, 'reset', '恢复默认值', 'rc-qs-reset', () => reset?.())
  glyph(revert, 'reset', 15)
  append(revert, '', '恢复默认值', 'span')
  const footerActions = append(footer, 'rc-qs-footer-actions')
  if (typeof global === 'function') {
    const link = button(footerActions, 'global', '全局设置', 'rc-qs-global', global)
    append(link, '', '全局设置', 'span')
    glyph(link, 'open', 14)
  }
  const doneBtn = button(footerActions, 'done', '完成', 'rc-qs-done', () => close?.())
  append(doneBtn, '', '完成', 'span')

  function restoreInputs() {
    for (const [key, show] of fields) {
      if (key === 'saveDelay') show(prefs.saveDelay, prefs.saveMode !== 'idle')
      else if (typeof prefs[key] === 'number') show(prefs[key])
    }
  }
  element.onclick = event => {
    if (event.target === element && !destroyed && !element.hidden) {
      restoreInputs()
      close?.()
    }
  }
  element.onkeydown = event => {
    event.stopPropagation()
    if (event.key === 'Escape' && !event.isComposing && !destroyed) {
      event.preventDefault()
      restoreInputs()
      close?.()
    }
  }
  element.onkeyup = element.onkeypress = event => event.stopPropagation()

  update()
  return {
    element,
    update,
    selectTab,
    setOpen(open) {
      if (destroyed || element.hidden === !open) return
      element.hidden = !open
      if (open) {
        body.scrollTop = 0
        element.focus({ preventScroll: true })
      } else restoreInputs()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      fields.clear()
      themeCards.clear()
      tabButtons.clear()
      tabPanels.clear()
      element.remove()
    },
  }
}
