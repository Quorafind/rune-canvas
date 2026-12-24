// node --test tests/notes.test.mjs
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createCore} from '../web/core.js'
import {createNote} from '../web/notes.js'

const core = await createCore()
const tick = () => new Promise(resolve => setImmediate(resolve))

// 模拟文本节点、选区与输入事件，解析和任务切换使用正式 WASM。
// 此测试不模拟实际字体布局或操作系统的候选窗口。
class HostNode {
  children = []
  attrs = {}
  dataset = {}
  style = {}
  events = {}
  classes = new Set()
  classList = {
    add: name => this.classes.add(name),
    remove: name => this.classes.delete(name),
    toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name),
  }
  constructor(doc, tag, nodeType = 1) {
    Object.assign(this, {ownerDocument:doc, tag, nodeType})
  }
  set className(name) { this.classes = new Set(name.split(' ')) }
  get childNodes() { return this.children }
  get lastChild() { return this.children.at(-1) }
  get textContent() { return this.value ?? this.children.map(n => n.textContent).join('') }
  set textContent(text) {
    if (this.nodeType === 3) {
      this.value = text
      this.length = text.length
    } else {
      this.replaceChildren()
      if (text) this.append(this.ownerDocument.createTextNode(text))
    }
  }
  get texts() { return this.nodeType === 3 ? [this] : this.children.flatMap(n => n.texts) }
  find(name) {
    if (this.classes.has(name) || this.tag === name) return this
    for (const child of this.children) {
      const found = child.find(name)
      if (found) return found
    }
  }
  closest(selector) {
    if (selector === '[data-rc-line]' && this.dataset.rcLine != null) return this
    if (selector.startsWith('.') && this.classes.has(selector.slice(1))) return this
    return this.parentElement?.closest(selector)
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null) }
  insertBefore(node, ref) {
    if (node.nodeType === 11) return this.append(...node.children)
    node.remove()
    node.parentElement = this
    this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, node)
  }
  replaceChildren(...nodes) {
    for (const node of this.children) node.parentElement = null
    this.children.length = 0
    this.append(...nodes)
  }
  remove() {
    if (!this.parentElement) return
    const siblings = this.parentElement.children
    siblings.splice(siblings.indexOf(this), 1)
    this.parentElement = null
  }
  setAttribute(key, value) { this.attrs[key] = value }
  removeAttribute(key) {
    delete this.attrs[key]
    if (key.startsWith('data-')) delete this.dataset[key.slice(5)]
  }
  focus() {}
  blur() {}
  addEventListener(type, fn) { (this.events[type] ??= new Set()).add(fn) }
  removeEventListener(type, fn) { this.events[type]?.delete(fn) }
  send(type, options = {}) {
    const event = {type, target:this, cancelable:true, ...options,
      stopPropagation() { this.stopped = true }, preventDefault() { this.defaultPrevented = true }}
    for (const fn of this.events[type] || []) fn(event)
    return event
  }
}

function setup(source, options = {}) {
  const doc = new HostNode(null, 'document')
  const sel = {
    rangeCount:0,
    setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset) {
      Object.assign(this, {anchorNode, anchorOffset, focusNode, focusOffset, rangeCount:1,
        isCollapsed:anchorNode === focusNode && anchorOffset === focusOffset})
    },
  }
  doc.defaultView = {getSelection:() => sel, performance}
  doc.createElement = name => new HostNode(doc, name)
  doc.createDocumentFragment = () => new HostNode(doc, 'fragment', 11)
  doc.createTextNode = text => {
    const node = new HostNode(doc, '#text', 3)
    node.textContent = text
    return node
  }
  doc.createTreeWalker = node => {
    const texts = node.texts
    return {nextNode:() => texts.shift()}
  }
  doc.createRange = () => ({
    selectNodeContents(el) { this.el = el },
    setEnd(end, offset) { Object.assign(this, {end, offset}) },
    toString() {
      if (this.el === this.end) return this.el.children.slice(0, this.offset).map(n => n.textContent).join('')
      const texts = this.el.texts
      return texts.slice(0, texts.indexOf(this.end)).map(n => n.textContent).join('')
        + this.end.textContent.slice(0, this.offset)
    },
  })
  const parent = doc.createElement('section'), changes = []
  const note = createNote(parent, source, {core, onChange:value => changes.push(value), ...options})
  const root = parent.lastChild
  const input = (inputType, data) => root.send('beforeinput', {inputType, data})
  const key = (key, mods = {}) => root.send('keydown', {key, ...mods})
  return {parent, root, doc, sel, note, changes, input, key}
}

test('UTF-8 区间对应完整原文，标题、内联、列表和代码保持安全可编辑', async () => {
  const raw = '# 🐉星夜 **笔记**\r\n- _清单_ &amp;\r\n~~~\r\n- [ ] 代码\r\n~~~\r\n<img src=x onerror=alert(1)>'
  const {root, note} = setup(raw)
  await tick()
  assert.equal(root.children.map(n => n.textContent).join('\r\n'), raw)
  assert.deepEqual(root.children.map(n => n.dataset.kind), ['heading', 'list', 'fence', 'code', 'fence', 'paragraph'])
  assert.equal(root.children[0].dataset.level, '1')
  assert.equal(root.find('rc-md-italic').textContent, '清单')
  assert.equal(root.find('rc-md-mono').textContent, '- [ ] 代码')
  assert.equal(root.find('rc-md-box'), undefined)
  assert.equal(root.find('img'), undefined)
  note.destroy()
})

test('只切换任务框的源码字符，不触发节点拖动，保留其他行与行尾', async () => {
  const raw = '准备\r\n- [X] 星夜\n'
  const {root, changes, note} = setup(raw)
  await tick()
  const target = root.find('rc-md-box')
  assert.equal(target.attrs['aria-checked'], 'true')
  assert.ok(root.send('pointerdown', {target}).stopped)
  assert.ok(!root.send('pointerdown').stopped)
  root.send('click', {target})
  await tick()
  assert.deepEqual(changes, [raw.replace('[X]', '[ ]')])
  assert.equal(root.find('rc-md-box').attrs['aria-checked'], 'false')
  note.destroy()
})

test('光标行展开、字素簇删除、CRLF 回车、分组撤销与重做', async () => {
  const source = '# 星夜\r\n'
  const {root, changes, note, key, input, doc, sel} = setup(source)
  await tick()
  note.edit()
  assert.equal(root.find('rc-md-source'), root.lastChild)
  assert.ok(input('insertText', '👩‍💻').defaultPrevented)
  input('deleteContentBackward')
  assert.equal(changes.at(-1), source)
  input('insertText', '星')
  input('insertText', '光')
  key('Enter')
  assert.equal(changes.at(-1), source + '星光\r\n')
  key('z', {ctrlKey:true})
  key('z', {ctrlKey:true})
  assert.equal(changes.at(-1), source)
  key('z', {metaKey:true, shiftKey:true})
  assert.equal(changes.at(-1), source + '星光')
  await tick()
  const text = root.children[0].texts.at(-1)
  sel.setBaseAndExtent(text, 1, text, 1)
  doc.send('selectionchange')
  assert.equal(root.find('rc-md-source'), root.children[0])
  key('Escape')
  assert.equal(note.editing, false)
  assert.equal(root.find('rc-md-source'), undefined)
  assert.equal(doc.events.selectionchange.size, 0)
  note.destroy()
})

test('输入法合成只提交一次，粘贴只接收纯文本', async () => {
  const {root, changes, note, sel} = setup('原文')
  await tick()
  note.edit()
  root.send('compositionstart')
  root.lastChild.textContent = '原文汉字'
  const node = root.lastChild.lastChild
  sel.setBaseAndExtent(node, node.length, node, node.length)
  root.send('input', {isComposing:true})
  assert.deepEqual(changes, [])
  root.send('compositionend')
  root.send('input')
  assert.deepEqual(changes, ['原文汉字'])
  root.send('paste', {clipboardData:{getData:format => format === 'text/plain' ? '\n<b>纯文本</b>' : ''}})
  await tick()
  assert.equal(changes.at(-1), '原文汉字\n<b>纯文本</b>')
  assert.equal(root.find('b'), undefined)
  note.destroy()
})

test('旧预览与中间版本不会覆盖最后一次更新，只读笔记不接受输入', async () => {
  const waiting = Promise.withResolvers()
  const seen = []
  const delayed = {parseMarkdown(text) {
    seen.push(text)
    return seen.length === 1 ? waiting.promise : core.parseMarkdown(text)
  }}
  const {parent, root, changes, note} = setup('# 旧文稿', {core:delayed, editable:false})
  note.edit()
  note.setText('中间版本')
  note.setText('- [ ] 只读')
  waiting.resolve(await core.parseMarkdown('# 旧文稿'))
  await tick()
  assert.deepEqual(seen, ['# 旧文稿', '- [ ] 只读'])
  assert.equal(root.find('rc-md-box').disabled, true)
  assert.equal(note.editing, false)
  assert.deepEqual(changes, [])
  note.destroy()
  assert.equal(parent.children.length, 0)
})

test('独立 Web 端完整渲染 Obsidian Live Preview：Frontmatter、Callout、表格、高亮、双链、标签、公式与扩展任务', async () => {
  const raw = [
    '---',
    'title: 架构笔记',
    '---',
    '> [!warning] 注意事项',
    '> 请检查 ==核心路径==、[[规范文档|规范]]、#设计/核心 %%内部注释%% 与 $a+b$[^1]',
    '',
    '| 名称 | 值 |',
    '| :--- | ---: |',
    '| 甲 | 100 |',
    '',
    '- [-] 已取消项',
    '',
    '[^1]: 注释正文',
  ].join('\n')
  const {root, note} = setup(raw)
  await tick()
  assert.equal(root.children.map(n => n.textContent).join('\n'), raw)
  assert.equal(root.children[0].dataset.kind, 'frontmatter-fence')
  assert.equal(root.children[1].dataset.kind, 'frontmatter-prop')
  assert.equal(root.children[3].dataset.kind, 'callout-header')
  assert.equal(root.children[3].dataset.callout, 'warning')
  assert.equal(root.children[4].dataset.kind, 'callout-body')
  assert.equal(root.children[6].dataset.kind, 'table-header')
  assert.equal(root.children[7].dataset.kind, 'table-delimiter')
  assert.equal(root.children[8].dataset.kind, 'table-row')
  assert.equal(root.children[10].dataset.kind, 'task')
  assert.equal(root.children[12].dataset.kind, 'footnote-def')
  assert.equal(root.find('rc-md-highlight').textContent, '核心路径')
  assert.equal(root.find('rc-md-wikilink').textContent, '规范')
  assert.equal(root.find('rc-md-tag').textContent, '#设计/核心')
  assert.equal(root.find('rc-md-math').textContent, 'a+b')
  assert.equal(root.find('rc-md-box').dataset.status, '-')
  assert.equal(root.attrs['aria-label'], undefined, '非编辑态不应设置 aria-label 避免触发宿主悬浮气泡')
  note.destroy()
})

test('通用 Markdown 编辑器支持 Ctrl/Cmd+B/I/E/K 及删除线、高亮格式切换快捷键与撤销', async () => {
  const {root, sel, note, changes, key} = setup('流程式AI: 说明')
  await tick()
  note.edit()
  const lineTextNode = () => root.children[0].texts[0]

  // 选中 "流程式AI"（0..5）按 Ctrl+B 加粗，再按 Ctrl+B 取消加粗，再按 Ctrl+B + Ctrl+I 叠加粗斜体
  sel.setBaseAndExtent(lineTextNode(), 0, lineTextNode(), 5)
  key('b', {ctrlKey: true})
  assert.equal(changes.at(-1), '**流程式AI**: 说明')

  key('b', {ctrlKey: true})
  assert.equal(changes.at(-1), '流程式AI: 说明')

  key('b', {ctrlKey: true})
  assert.equal(changes.at(-1), '**流程式AI**: 说明')
  key('i', {ctrlKey: true})
  assert.equal(changes.at(-1), '***流程式AI***: 说明')

  // Ctrl+Z 撤销两步回到原文
  key('z', {ctrlKey: true})
  key('z', {ctrlKey: true})
  assert.equal(changes.at(-1), '流程式AI: 说明')

  // 选中 "说明"（7..9）测试行内代码 Ctrl+E、删除线 Ctrl+Shift+X、高亮 Ctrl+Shift+H、链接 Ctrl+K
  sel.setBaseAndExtent(lineTextNode(), 7, lineTextNode(), 9)
  key('e', {ctrlKey: true})
  assert.equal(changes.at(-1), '流程式AI: `说明`')
  key('e', {ctrlKey: true})
  assert.equal(changes.at(-1), '流程式AI: 说明')

  key('x', {ctrlKey: true, shiftKey: true})
  assert.equal(changes.at(-1), '流程式AI: ~~说明~~')
  key('x', {ctrlKey: true, shiftKey: true})
  assert.equal(changes.at(-1), '流程式AI: 说明')

  key('h', {ctrlKey: true, shiftKey: true})
  assert.equal(changes.at(-1), '流程式AI: ==说明==')
  key('h', {ctrlKey: true, shiftKey: true})
  assert.equal(changes.at(-1), '流程式AI: 说明')

  key('k', {ctrlKey: true})
  assert.equal(changes.at(-1), '流程式AI: [说明](url)')
  note.destroy()
})
