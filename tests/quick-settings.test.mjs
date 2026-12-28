// node --test tests/quick-settings.test.mjs
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {defaults} from '../web/preferences.js'
import {quickSettings} from '../web/ui/quick-settings.js'

class Element {
  dataset = {}
  attrs = {}
  children = []
  constructor(doc, tag) { this.ownerDocument = doc; this.tag = tag }
  append(node) { this.children.push(node); node.parent = this }
  setAttribute(key, value) { this.attrs[key] = String(value) }
  focus() { this.ownerDocument.activeElement = this }
  remove() { this.parent.children = this.parent.children.filter(node => node !== this) }
  find(query) {
    if (this.attrs['aria-label'] === query || this.dataset.action === query ||
        this.className?.split(' ').includes(query)) return this
    for (const child of this.children) {
      const node = child.find(query)
      if (node) return node
    }
  }
}

function setup(plugin = false) {
  const doc = {
    createElement:tag => new Element(doc, tag),
    createElementNS:(_,tag) => new Element(doc, tag),
  }
  const root = doc.createElement('div'), events = []
  const ui = quickSettings(root, {
    change:patch => events.push(patch),
    reset:() => events.push('reset'),
    global:plugin ? () => events.push('global') : null,
    close:() => { events.push('close'); ui.setOpen(false) },
  })
  return {root, doc, ui, events, find:query => root.find(query)}
}

test('默认隐藏，仅创建画布设置弹层，Web 不出现插件专属保存选项', () => {
  const {ui, root, doc, find, events} = setup()
  assert.equal(root.children.length, 1)
  assert.equal(ui.element, find('rc-quick-settings'))
  assert.equal(ui.element.hidden, true)
  assert.equal(ui.element.dataset.interactive, '')
  assert.equal(ui.element.attrs.role, 'dialog')
  ui.setOpen(true)
  assert.equal(doc.activeElement, ui.element)
  assert.equal(find('settings-global'), undefined)
  assert.equal(find('settings-saveOnClose'), undefined)
  assert.equal(find('rc-qs-save-mode'), undefined)
  assert.equal(find('settings'), undefined)
  assert.deepEqual(events, [])
})

test('所有开关独立，点击只发单键补丁，外部更新无副作用', () => {
  const {ui, find, events} = setup()
  ui.setOpen(true)
  for (const key of ['gridVisible','gridSnap','smartGuides','snapObjects','snapPorts','zoomToPointer']) {
    const button = find('settings-' + key)
    assert.equal(button.attrs.role, 'switch')
    assert.equal(button.attrs['aria-checked'], 'true')
    button.onclick()
    assert.equal(button.attrs['aria-checked'], 'false')
    assert.deepEqual(events.at(-1), {[key]:false})
  }
  ui.update({...defaults, gridVisible:false})
  assert.equal(find('settings-gridVisible').attrs['aria-checked'], 'false')
  assert.equal(find('settings-gridSnap').attrs['aria-checked'], 'true')
  assert.equal(events.length, 6)
})

test('微调、键盘和直接输入共用上下限，空值恢复、重复提交无额外写入', () => {
  const {ui, find, events} = setup()
  ui.setOpen(true)
  for (const [key, min, max] of [['gridSize',4,160], ['guideTolerance',2,24]]) {
    const input = find('settings-' + key)
    const smaller = find('settings-' + key + '-less')
    const larger = find('settings-' + key + '-more')
    assert.equal(input.value, String(defaults[key]))
    larger.onclick()
    assert.deepEqual(events.at(-1), {[key]:defaults[key] + 1})
    input.value = '999'
    input.onchange()
    assert.equal(larger.disabled, true)
    assert.equal(input.value, String(max))
    input.value = '-9'
    input.onkeydown({key:'Enter',preventDefault(){}})
    assert.equal(smaller.disabled, true)
    assert.deepEqual(events.at(-1), {[key]:min})
    input.onkeydown({key:'ArrowUp',preventDefault(){}})
    assert.deepEqual(events.at(-1), {[key]:min+1})
    const n = events.length
    input.value = ''
    input.onblur()
    assert.equal(input.value, String(min+1))
    input.onchange()
    assert.equal(events.length, n)
  }
})

test('切换其他设置时保留数值草稿，Esc 不提交，输入法候选期间不关闭', () => {
  const {ui, find, events} = setup()
  ui.setOpen(true)
  const field = find('settings-gridSize')
  field.focus()
  field.value = '12'
  ui.update({...defaults, snapPorts:false})
  assert.equal(field.value, '12')
  let stopped = 0
  const key = isComposing => ui.element.onkeydown({
    key:'Escape', isComposing, preventDefault(){}, stopPropagation() { stopped++ },
  })
  key(true)
  assert.equal(ui.element.hidden, false)
  key(false)
  assert.equal(stopped, 2)
  assert.deepEqual(events, ['close'])
  assert.equal(field.value, '20')
  assert.equal(ui.element.hidden, true)
})

test('Obsidian 保存摘要随偏好更新，支持关闭时自动保存开关，恢复和全局按钮只通知宿主', () => {
  const {ui, find, events} = setup(true)
  ui.setOpen(true)
  const status = find('rc-qs-save-mode')
  const onClose = find('settings-saveOnClose')
  assert.equal(onClose.attrs['aria-checked'], 'true')
  assert.equal(status.textContent, '停止编辑 2 秒后保存 · 关闭时保存')
  onClose.onclick()
  assert.equal(onClose.attrs['aria-checked'], 'false')
  assert.equal(status.textContent, '停止编辑 2 秒后保存')
  assert.deepEqual(events.at(-1), {saveOnClose:false})
  ui.update({...defaults,saveMode:'idle',saveDelay:8,saveOnClose:true})
  assert.match(status.textContent, /8 秒.*关闭时保存/)
  ui.update({...defaults,saveMode:'blur',saveOnClose:false})
  assert.equal(status.textContent, '切换标签或分栏时保存')
  find('settings-reset').onclick()
  find('settings-global').onclick()
  find('settings-close').onclick()
  assert.deepEqual(events, [{saveOnClose:false},'reset','global','close'])
})

test('实例互相隔离，销毁后停止响应，不影响其他画布', () => {
  const a = setup(), b = setup()
  a.ui.setOpen(true)
  b.ui.setOpen(true)
  const first = a.find('settings-gridSnap')
  first.onclick()
  assert.equal(b.find('settings-gridSnap').attrs['aria-checked'], 'true')
  a.ui.destroy()
  a.ui.destroy()
  a.ui.setOpen(true)
  first.onclick()
  assert.equal(a.root.children.length, 0)
  assert.equal(a.events.length, 1)
  assert.equal(b.ui.element.hidden, false)
})

test('自动保存开关与间隔在 Web 和 Obsidian 均可用，关闭时禁用间隔，开启后按 2 至 120 秒提交', () => {
  const web = setup(false)
  web.ui.setOpen(true)
  const toggle = web.find('settings-autoSave')
  const delay = web.find('settings-saveDelay')
  const less = web.find('settings-saveDelay-less')
  const more = web.find('settings-saveDelay-more')
  assert.equal(toggle.attrs.role, 'switch')
  assert.equal(toggle.attrs['aria-checked'], 'true')
  assert.equal(delay.value, '2')
  assert.equal(delay.disabled, false)
  assert.equal(less.disabled, true)
  assert.equal(more.disabled, false)
  more.onclick()
  assert.deepEqual(web.events.at(-1), {saveDelay:3})
  delay.value = '999'
  delay.onchange()
  assert.equal(delay.value, '120')
  assert.equal(more.disabled, true)
  delay.value = '1'
  delay.onchange()
  assert.equal(delay.value, '2')
  assert.equal(less.disabled, true)
  toggle.onclick()
  assert.equal(toggle.attrs['aria-checked'], 'false')
  assert.equal(delay.disabled, true)
  assert.deepEqual(web.events.at(-1), {saveMode:'manual'})
  toggle.onclick()
  assert.equal(toggle.attrs['aria-checked'], 'true')
  assert.equal(delay.disabled, false)
  assert.deepEqual(web.events.at(-1), {saveMode:'idle'})

  const ob = setup(true)
  ob.ui.setOpen(true)
  const status = ob.find('rc-qs-save-mode')
  assert.match(status.textContent, /2 秒/)
  ob.find('settings-saveDelay-more').onclick()
  assert.match(status.textContent, /3 秒/)
  ob.ui.update({...defaults, saveMode:'blur', saveDelay:6})
  assert.equal(ob.find('settings-autoSave').attrs['aria-checked'], 'true')
  assert.equal(ob.find('settings-saveDelay').disabled, true)
  assert.match(status.textContent, /切换标签或分栏/)
})

test('居中模态弹窗支持 5 大分 Tab、键盘左右切 Tab、gridStyle 联动禁用及点击遮罩/完成按钮关闭', () => {
  const { ui, find, events } = setup(false)
  assert.equal(ui.element.attrs['aria-modal'], 'true')
  assert.ok(find('rc-qs-dialog'))
  ui.setOpen(true)

  // 1) 5 个 Tab 切换与面板可见性
  const appearanceTab = find('settings-tab-appearance')
  const mindmapTab = find('settings-tab-mindmap')
  assert.equal(appearanceTab.attrs['aria-selected'], 'true')
  assert.equal(mindmapTab.attrs['aria-selected'], 'false')
  mindmapTab.onclick()
  assert.equal(appearanceTab.attrs['aria-selected'], 'false')
  assert.equal(mindmapTab.attrs['aria-selected'], 'true')

  // 2) Tab 栏支持左右方向键切换
  const tabBar = find('rc-qs-tabs')
  tabBar.onkeydown({ key: 'ArrowRight', preventDefault() {} })
  assert.equal(find('settings-tab-saving').attrs['aria-selected'], 'true')

  // 3) 隐藏网格时背景纹理下拉联动禁用
  const gridStyle = find('settings-gridStyle')
  assert.equal(gridStyle.disabled, false)
  find('settings-gridVisible').onclick()
  assert.equal(gridStyle.disabled, true)

  // 4) 点击对话框内部不关闭，点击外层遮罩背景触发关闭
  ui.element.onclick({ target: find('rc-qs-dialog') })
  assert.equal(ui.element.hidden, false)
  ui.element.onclick({ target: ui.element })
  assert.equal(ui.element.hidden, true)
  assert.equal(events.at(-1), 'close')

  // 5) 底部「完成」按钮触发关闭
  ui.setOpen(true)
  find('settings-done').onclick()
  assert.equal(ui.element.hidden, true)
})
