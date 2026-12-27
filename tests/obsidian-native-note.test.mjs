import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { createNote } from '../web/notes.js'

const obsidianStub = 'data:text/javascript,' + encodeURIComponent('export class TFile {}')
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'obsidian') return { url: obsidianStub, shortCircuit: true }
    return next(specifier, context)
  },
})
const { hasCachedNativeNote, mountNativeNote } = await import('../obsidian/native-note.js').finally(() => hook.deregister())

function makeMiniEl(doc, tag = 'div') {
  const classes = new Set()
  const listeners = new Map()
  const el = {
    ownerDocument: doc,
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    childNodes: [],
    attrs: {},
    dataset: {},
    style: {},
    scrollTop: 0,
    clientHeight: 180,
    offsetHeight: 180,
    parentNode: null,
    get parentElement() { return this.parentNode },
    get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null },
    get firstChild() { return this.childNodes[0] ?? null },
    get className() { return [...classes].join(' ') },
    set className(val) {
      classes.clear()
      for (const name of String(val || '').split(/\s+/).filter(Boolean)) classes.add(name)
    },
    classList: {
      add: (...xs) => xs.forEach(x => classes.add(x)),
      remove: (...xs) => xs.forEach(x => classes.delete(x)),
      toggle: (x, f) => {
        const next = f === undefined ? !classes.has(x) : Boolean(f)
        if (next) classes.add(x)
        else classes.delete(x)
        return next
      },
      contains: x => classes.has(x),
    },
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'contenteditable') this.isContentEditable = true },
    removeAttribute(k) { delete this.attrs[k]; if (k === 'contenteditable') this.isContentEditable = false },
    append(...items) {
      for (const item of items) {
        if (item.localName === '#fragment') { this.append(...item.childNodes); continue }
        item.parentNode = this
        this.childNodes.push(item)
      }
    },
    insertBefore(item, ref) {
      item.parentNode = this
      const idx = ref ? this.childNodes.indexOf(ref) : -1
      if (idx >= 0) this.childNodes.splice(idx, 0, item)
      else this.childNodes.push(item)
      return item
    },
    replaceChildren(...items) { this.childNodes = []; this.append(...items) },
    remove() {
      if (!this.parentNode) return
      const idx = this.parentNode.childNodes.indexOf(this)
      if (idx >= 0) this.parentNode.childNodes.splice(idx, 1)
      this.parentNode = null
    },
    addEventListener(type, fn) { (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn) },
    removeEventListener(type, fn) {
      const list = listeners.get(type)
      if (!list) return
      const i = list.indexOf(fn)
      if (i >= 0) list.splice(i, 1)
    },
    querySelector(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null
      for (const child of this.childNodes) {
        if (cls && child.classList?.contains?.(cls)) return child
        const hit = child.querySelector?.(sel)
        if (hit) return hit
      }
      return null
    },
    focus() {},
    blur() {},
    getBoundingClientRect() { return { top: 0, bottom: 180, left: 0, right: 300, width: 300, height: 180 } },
  }
  return el
}

function makeMiniDoc() {
  const rafQueue = []
  const win = {
    performance,
    AbortController,
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length },
    getSelection() {
      return {
        rangeCount: 0,
        setBaseAndExtent() {},
        getRangeAt() { return { cloneRange: () => ({ collapse() {}, getBoundingClientRect: () => ({ top: 0, bottom: 20, height: 20 }) }) } },
      }
    },
  }
  const doc = {
    defaultView: win,
    createElement: tag => makeMiniEl(doc, tag),
    createDocumentFragment: () => makeMiniEl(doc, '#fragment'),
    createTextNode: text => Object.assign(makeMiniEl(doc, '#text'), { textContent: String(text ?? ''), length: String(text ?? '').length }),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
  }
  return { doc, flushRaf() { while (rafQueue.length) rafQueue.shift()() } }
}

test('Obsidian native-note 源码严格满足无 iframe、CM6 缩放检测与草稿托管约束', async () => {
  const src = await readFile(new URL('../obsidian/native-note.js', import.meta.url), 'utf8')
  assert.match(src, /this\.useIframe\s*=\s*false/, '必须显式禁用 iframe')
  assert.match(src, /scaleX/, '必须检测 CodeMirror scaleX 缩放支持')
  assert.match(src, /requestMeasure/, '缩放变化时必须调用 CM6 requestMeasure')
  assert.match(src, /readOnly/, '必须支持笔记嵌入只读模式')
  assert.doesNotMatch(src, /vault\.modify|vault\.process/, '草稿托管模式绝不可直接写盘')

  const previewSrc = await readFile(new URL('../obsidian/note-preview.js', import.meta.url), 'utf8')
  assert.match(previewSrc, /mountNativeNote/, '笔记内画布只读预览应接入原生 Markdown 渲染')

  const notesCss = await readFile(new URL('../web/notes.css', import.meta.url), 'utf8')
  assert.match(notesCss, /--font-text-size/, '原生 Live Preview 必须对齐宿主字号变量')
  assert.match(notesCss, /is-readable-line-width/, '原生卡片必须解除 readable-line-width 居中限宽避免跳动')
  assert.match(notesCss, /\.cm-scroller/, '编辑态必须由 CM6 原生 .cm-scroller 承担内边距与滚动')
  assert.match(notesCss, /--file-folding-offset\s*:\s*0px/, '必须归零折叠偏移避免编辑态右移')
  assert.match(notesCss, /--editor-bottom-space\s*:\s*0px/, '必须归零编辑器半屏底部留白避免未超高卡片弹出滚动条')
  assert.match(notesCss, /\.cm-sizer\s*>\s*\.cm-contentContainer\s*>\s*\.cm-content/, '必须以高特异性归零 .cm-content 内边距压过 Obsidian app.css')
  assert.match(notesCss, /scrollbar-gutter\s*:\s*auto/, '预览态与编辑态必须统一 scrollbar-gutter 消除宽度挤压')
  assert.match(notesCss, /\.rc-scrolling::-webkit-scrollbar-thumb/, '卡片滚动条必须默认透明，仅在滚动（.rc-scrolling）或悬停滑块时显现')
  assert.match(notesCss, /@supports\s+not\s+selector\(::-webkit-scrollbar\)/, '标准 scrollbar-width:thin 仅限非 WebKit/Chromium 环境，避免覆盖 Obsidian 透明滚动条')
  assert.match(notesCss, /\.task-list-item-checkbox\s*\{[^}]*vertical-align\s*:\s*middle/, '预览态任务复选框必须与编辑态垂直对齐方式一致避免行高跳变')
  assert.match(notesCss, /\.cm-gutters\s*\{[^}]*display\s*:\s*none/, '卡片内必须隐藏行号与装订线栏避免编辑态右移')
  assert.match(notesCss, /--checkbox-margin-inline-start/, '任务复选框与列表缩进必须在预览态与编辑态零偏移对齐')
  assert.doesNotMatch(notesCss, /!important\b/, 'CSS 不得包含 !important')

  const studioCss = await readFile(new URL('../web/studio.css', import.meta.url), 'utf8')
  assert.match(studioCss, /--rc-card\s*:\s*var\(--background-primary/, 'Obsidian 宿主下卡片背景必须跟随主题变量')
})

test('mountNativeNote 在预览态与编辑态切换时双向像素级继承 scrollTop 且退出编辑不重置滚动', async () => {
  const { doc, flushRaf } = makeMiniDoc()
  const parent = doc.createElement('div')
  let clearSetCallsAfterBlur = 0
  let inBlurPhase = false
  let renderedCb = null

  class FakeWidgetEditorView {
    constructor(app, containerEl) {
      this.app = app
      this.containerEl = containerEl
      this.text = ''
      this.previewEl = doc.createElement('div')
      this.previewEl.className = 'markdown-preview-view'
      this.editorEl = doc.createElement('div')
      this.editorEl.className = 'markdown-source-view mod-cm6'
      this.containerEl.append(this.previewEl, this.editorEl)
      this.previewMode = {
        containerEl: this.previewEl,
        shown: '',
        set: (val) => { this.previewMode.shown = val },
        renderer: {
          onRendered(cb) { renderedCb = cb },
        },
      }
      this.editMode = null
    }
    set(val, clear) {
      this.text = val
      this.previewMode.shown = val
      if (clear) {
        if (inBlurPhase) clearSetCallsAfterBlur++
        this.previewEl.scrollTop = 0
      }
    }
    showEditor() {
      const scroller = doc.createElement('div')
      scroller.className = 'cm-scroller'
      scroller.scrollTop = 0
      this.editorEl.replaceChildren(scroller)
      this.editMode = {
        cm: {
          scrollDOM: scroller,
          dom: this.editorEl,
          scaleX: 1,
          state: { doc: { toString: () => this.text } },
          requestMeasure() {},
        },
        focus() {},
      }
    }
    showPreview() {
      // 模拟 Obsidian showPreview 内部异步滚动估算偏差（归零或偏离），验证原生挂载器能精确恢复像素 scrollTop。
      this.previewEl.scrollTop = 0
      this.editMode = null
    }
    onunload() {}
  }

  let widgetInstance = null
  const app = {
    workspace: { activeEditor: null, unsetActiveEditor(w) { if (this.activeEditor === w) this.activeEditor = null } },
    keymap: { pushScope() {}, popScope() {} },
    embedRegistry: {
      embedByExtension: {
        md: (ctx) => new FakeWidgetEditorView(ctx.app, ctx.containerEl),
      },
    },
  }
  const view = {
    app,
    addChild(child) { widgetInstance = child },
    removeChild() {},
  }
  const changes = []
  let blurred = false
  const note = mountNativeNote(view, parent, { id: 'n1', type: 'text' }, '- [ ] A\n- [ ] B', {
    onChange(next) { changes.push(next) },
    onBlur() { blurred = true },
  })
  assert.ok(note && widgetInstance)

  // 1) 预览态向下滚动到 64px，进入编辑态后 .cm-scroller 必须精确继承 64px
  widgetInstance.previewEl.scrollTop = 64
  note.edit({ clientX: 100, clientY: 120 })
  assert.equal(widgetInstance.editMode.cm.scrollDOM.scrollTop, 64)
  await Promise.resolve()
  assert.equal(widgetInstance.editMode.cm.scrollDOM.scrollTop, 64)

  // 2) 编辑态滚动到 108px 并修改文本，退出编辑后预览态必须更新文本且保留 108px 不被 clear 重置
  widgetInstance.editMode.cm.scrollDOM.scrollTop = 108
  widgetInstance.editMode.cm.state.doc.toString = () => '- [x] A\n- [ ] B\n- [ ] C'
  inBlurPhase = true
  note.blur()
  assert.equal(blurred, true)
  assert.equal(clearSetCallsAfterBlur, 0, 'blur 退出编辑时不应调用 widget.set(text, true) 清空重置滚动')
  assert.deepEqual(changes, ['- [x] A\n- [ ] B\n- [ ] C'])
  assert.equal(widgetInstance.previewMode.shown, '- [x] A\n- [ ] B\n- [ ] C')
  assert.equal(widgetInstance.previewEl.scrollTop, 108)
  renderedCb?.()
  flushRaf()
  await Promise.resolve()
  assert.equal(widgetInstance.previewEl.scrollTop, 108)

  note.destroy()
})

test('createNote 退出编辑 blur() 后保留 scrollTop 不跳回顶部，并支持读取/设置滚动位置', () => {
  const { doc } = makeMiniDoc()
  const parent = doc.createElement('div')
  const note = createNote(parent, 'line 1\nline 2\nline 3', { editable: true })
  note.edit()
  note.setScrollTop(52)
  assert.equal(note.getScrollTop(), 52)
  note.blur()
  assert.equal(note.getScrollTop(), 52, '退出编辑态不应把 scrollTop 强制归零')
  note.destroy()
})

test('宿主持有 @codemirror/state Compartment 时单实例常驻 Live Preview，双态原地切换且零重构', async () => {
  class FakeCompartment {
    of(ext) { return { kind: 'comp-of', comp: this, ext } }
    reconfigure(ext) { return { kind: 'comp-reconf', comp: this, ext } }
    get(state) { return state._compartments.get(this) }
  }
  const fakeCmModules = {
    Compartment: FakeCompartment,
    StateEffect: {
      appendConfig: { of: (ext) => ({ kind: 'appendConfig', ext }) },
    },
    EditorState: {
      readOnly: { of: (v) => ({ kind: 'readOnly', value: v }) },
    },
    EditorSelection: {
      cursor: (pos) => ({ anchor: pos, head: pos, empty: true }),
    },
    Prec: {
      highest: (ext) => ({ kind: 'prec-highest', ext }),
    },
    EditorView: {
      prototype: { scaleX: 1, scaleY: 1 },
      editable: { of: (v) => ({ kind: 'editable', value: v }) },
      contentAttributes: { of: (attrs) => ({ kind: 'contentAttributes', value: attrs }) },
      updateListener: { of: (fn) => ({ kind: 'updateListener', fn }) },
    },
  }

  const { doc } = makeMiniDoc()
    const parent = doc.createElement('div')
    let createEditorCount = 0
    let destroyEditorCount = 0
    let focusCalls = 0
    let contentFocusCalls = 0
    let contentBlurCalls = 0
    let ctxMenuCalls = 0
    let posAtCoordsCalls = 0
    const pushedScopes = []
    const poppedScopes = []
    const setCalls = []

    class FakeLiveWidgetEditorView {
      constructor(app, containerEl) {
        this.app = app
        this.containerEl = containerEl
        this.text = ''
        this.previewEl = Object.assign(doc.createElement('div'), {
          className: 'markdown-preview-view',
          hidden: false,
          hide() { this.hidden = true },
          show() { this.hidden = false },
        })
        this.editorEl = Object.assign(doc.createElement('div'), {
          className: 'markdown-source-view mod-cm6',
          hidden: true,
          hide() { this.hidden = true },
          show() { this.hidden = false },
        })
        this.containerEl.append(this.previewEl, this.editorEl)
        this.previewMode = {
          containerEl: this.previewEl,
          shown: '',
          set: (val) => { this.previewMode.shown = val },
        }
        this.editMode = null
      }
      addChild(child) { return child }
      set(val) { this.text = val; this.previewMode.shown = val }
      showEditor() {
        createEditorCount++
        this.previewEl.hide()
        this.editorEl.show()
        const scroller = doc.createElement('div')
        scroller.className = 'cm-scroller'
        const contentDOM = Object.assign(doc.createElement('div'), {
          className: 'cm-content',
          focus() { contentFocusCalls++; cm.hasFocus = true },
          blur() { contentBlurCalls++; cm.hasFocus = false },
        })
        scroller.append(contentDOM)
        this.editorEl.replaceChildren(scroller)

        let docText = this.text
        const state = {
          _compartments: new Map(),
          _listeners: [],
          doc: { toString: () => docText },
          selection: { main: { anchor: 0, head: 0, empty: true } },
        }
        const applyEffect = (eff) => {
          if (!eff) return
          if (eff.kind === 'appendConfig') {
            if (eff.ext?.kind === 'comp-of') state._compartments.set(eff.ext.comp, eff.ext.ext)
            if (eff.ext?.kind === 'updateListener') state._listeners.push(eff.ext.fn)
          } else if (eff.kind === 'comp-reconf') {
            state._compartments.set(eff.comp, eff.ext)
          }
        }
        const cm = {
          dom: this.editorEl,
          scrollDOM: scroller,
          contentDOM,
          scaleX: 1,
          hasFocus: false,
          state,
          requestMeasure() {},
          posAtCoords() { posAtCoordsCalls++; return 11 },
          dispatch(tr) {
            if (Array.isArray(tr.effects)) tr.effects.forEach(applyEffect)
            else if (tr.effects) applyEffect(tr.effects)
            if (tr.selection) state.selection = { main: tr.selection }
          },
        }
        const em = {
          cm,
          editorEl: this.editorEl,
          scope: { id: 'cm-scope', register() {} },
          sourceMode: true,
          updateOptions() {},
          focus() { focusCalls++; cm.hasFocus = true },
          onContextMenu() { ctxMenuCalls++ },
          set(val, clear) {
            setCalls.push({ val, clear })
            docText = val
          },
        }
        this.editMode = this.addChild(em)
        // 模拟 Obsidian showEditor 内部 Hw 回调立即尝试 focus，验证挂载守卫有效拦截抢焦。
        this.editMode.focus()
      }
      showPreview() {
        destroyEditorCount++
        this.editMode = null
      }
      onunload() {}
    }

    let widgetInstance = null
    const app = {
      workspace: { activeEditor: null, unsetActiveEditor(w) { if (this.activeEditor === w) this.activeEditor = null } },
      keymap: {
        pushScope(sc) { pushedScopes.push(sc) },
        popScope(sc) { poppedScopes.push(sc) },
      },
      embedRegistry: {
        embedByExtension: {
          md: (ctx) => new FakeLiveWidgetEditorView(ctx.app, ctx.containerEl),
        },
      },
    }
    const view = {
      app,
      addChild(child) { widgetInstance = child },
      removeChild() {},
    }
    const readCompartmentState = (cm) => {
      const exts = [...cm.state._compartments.values()][0] || []
      const editable = exts.find(e => e.kind === 'editable')?.value
      const contentAttr = exts.find(e => e.kind === 'prec-highest')?.ext?.value?.contenteditable
      const hasReadOnly = exts.some(e => e.kind === 'readOnly')
      return { editable, contentAttr, hasReadOnly }
    }

    const note = mountNativeNote(view, parent, { id: 'live1', type: 'text' }, '- [x] Task In Canvas', {
      onChange() {},
      onBlur() {},
    }, { cmModules: fakeCmModules })
    assert.ok(note && widgetInstance)
    const hostEl = parent.childNodes[0]
    const initialEditMode = widgetInstance.editMode
    const cm = initialEditMode.cm

    // 1) 挂载即进入常驻 Live Preview，且 Compartment 锁定为只读、未抢焦点、未压入 keymap、右键短路
    assert.equal(hostEl.dataset.cmResident, 'true')
    assert.equal(createEditorCount, 1)
    assert.equal(initialEditMode.sourceMode, false, '常驻画布卡片应保持 Live Preview 而非源码模式')
    assert.equal(focusCalls, 0, '挂载常驻 Live Preview 不得抢占画布焦点')
    assert.equal(pushedScopes.length, 0, '非编辑态不得将编辑器快捷键作用域压入 keymap')
    assert.deepEqual(readCompartmentState(cm), { editable: false, contentAttr: 'false', hasReadOnly: false })
    initialEditMode.onContextMenu()
    assert.equal(ctxMenuCalls, 0, '非编辑态不得触发编辑器右键菜单')

    // 2) 单击进入编辑：复用同一 editMode/cm 实例，Compartment 解锁，scrollTop 零跳变，光标定位到点击坐标
    cm.scrollDOM.scrollTop = 72
    note.edit({ clientX: 80, clientY: 60 })
    assert.equal(createEditorCount, 1, '进入编辑态应复用常驻 CM6 实例，不重新创建')
    assert.equal(widgetInstance.editMode, initialEditMode)
    assert.deepEqual(readCompartmentState(cm), { editable: true, contentAttr: 'true', hasReadOnly: false })
    assert.equal(contentFocusCalls, 1)
    assert.equal(posAtCoordsCalls, 1)
    assert.equal(cm.state.selection.main.head, 11)
    assert.equal(cm.scrollDOM.scrollTop, 72)
    assert.equal(pushedScopes.length, 1)
    initialEditMode.onContextMenu()
    assert.equal(ctxMenuCalls, 1, '编辑态应正常放行编辑器右键菜单')

    // 3) 退出编辑：不销毁 editMode，Compartment 切回只读，折叠非空选区并 blur 隐藏源码标记，scrollTop 保持 72
    cm.state.selection = { main: { anchor: 3, head: 11, empty: false } }
    note.blur()
    assert.equal(destroyEditorCount, 0, '常驻模式下 blur 不得销毁 CM6 实例')
    assert.equal(widgetInstance.editMode, initialEditMode)
    assert.deepEqual(readCompartmentState(cm), { editable: false, contentAttr: 'false', hasReadOnly: false })
    assert.equal(cm.state.selection.main.empty, true, '退出编辑应折叠非空选区')
    assert.equal(contentBlurCalls, 1)
    assert.equal(poppedScopes.length, 1)
    assert.equal(cm.scrollDOM.scrollTop, 72)

    // 4) 外部撤销/刷新文本走增量 diff（clear=false），不重建状态且维持只读 Compartment
    note.setText('外部撤销内容')
    assert.deepEqual(setCalls.at(-1), { val: '外部撤销内容', clear: false })
    assert.deepEqual(readCompartmentState(cm), { editable: false, contentAttr: 'false', hasReadOnly: false })

    note.destroy()
})

test('共享 CM6 烘炉冻结静态 HTML：浏览态零单卡实例、卸载保原 HTML 零重烘、复选框/双链委托及单卡唤醒编辑', async () => {
  class FakeCompartment {
    of(ext) { return { kind: 'comp-of', comp: this, ext } }
    reconfigure(ext) { return { kind: 'comp-reconf', comp: this, ext } }
    get(state) { return state._compartments.get(this) }
  }
  const fakeCmModules = {
    Compartment: FakeCompartment,
    StateEffect: { appendConfig: { of: (ext) => ({ kind: 'appendConfig', ext }) } },
    EditorState: { readOnly: { of: (v) => ({ kind: 'readOnly', value: v }) } },
    EditorSelection: { cursor: (pos) => ({ anchor: pos, head: pos, empty: true }) },
    Prec: { highest: (ext) => ({ kind: 'prec-highest', ext }) },
    EditorView: {
      prototype: { scaleX: 1, scaleY: 1 },
      editable: { of: (v) => ({ kind: 'editable', value: v }) },
      contentAttributes: { of: (attrs) => ({ kind: 'contentAttributes', value: attrs }) },
      updateListener: { of: (fn) => ({ kind: 'updateListener', fn }) },
    },
  }

  function matchesSimple(el, part) {
    const s = part.trim()
    if (!s) return false
    if (s === 'input[type="checkbox"]') return el.localName === 'input' && el.attrs?.type === 'checkbox'
    if (s === 'input.task-list-item-checkbox') return el.localName === 'input' && el.classList.contains('task-list-item-checkbox')
    if (s === 'label.task-list-label') return el.localName === 'label' && el.classList.contains('task-list-label')
    if (s === 'a.internal-link') return el.localName === 'a' && el.classList.contains('internal-link')
    if (s === 'a.external-link') return el.localName === 'a' && el.classList.contains('external-link')
    if (s.startsWith('.')) return el.classList.contains(s.slice(1))
    return el.localName === s.toLowerCase()
  }
  function matchesSelector(el, sel) {
    return String(sel || '').split(',').some(p => matchesSimple(el, p))
  }

  function makeRichEl(doc, tag = 'div') {
    const classes = new Set()
    const listeners = new Map()
    const el = {
      ownerDocument: doc,
      tagName: tag.toUpperCase(),
      localName: tag.toLowerCase(),
      childNodes: [],
      attrs: {},
      dataset: {},
      style: {
        removeProperty(k) { delete this[k] },
      },
      scrollTop: 0,
      clientHeight: 180,
      scrollHeight: 360,
      checked: false,
      textContent: '',
      parentNode: null,
      get parentElement() { return this.parentNode },
      get isConnected() {
        let cur = this
        while (cur) {
          if (cur === doc.body) return true
          cur = cur.parentNode
        }
        return false
      },
      get className() { return [...classes].join(' ') },
      set className(val) {
        classes.clear()
        for (const name of String(val || '').split(/\s+/).filter(Boolean)) classes.add(name)
      },
      classList: {
        add: (...xs) => xs.forEach(x => classes.add(x)),
        remove: (...xs) => xs.forEach(x => classes.delete(x)),
        contains: x => classes.has(x),
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v)
        if (k === 'checked') this.checked = true
      },
      getAttribute(k) { return this.attrs[k] ?? null },
      removeAttribute(k) {
        delete this.attrs[k]
        if (k === 'checked') this.checked = false
      },
      append(...items) {
        for (const item of items) {
          if (item.parentNode) item.remove()
          item.parentNode = this
          this.childNodes.push(item)
        }
      },
      replaceChildren(...items) {
        for (const c of this.childNodes) c.parentNode = null
        this.childNodes = []
        this.append(...items)
      },
      remove() {
        if (!this.parentNode) return
        const idx = this.parentNode.childNodes.indexOf(this)
        if (idx >= 0) this.parentNode.childNodes.splice(idx, 1)
        this.parentNode = null
      },
      contains(target) {
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentNode
        }
        return false
      },
      closest(sel) {
        let cur = this
        while (cur) {
          if (matchesSelector(cur, sel)) return cur
          cur = cur.parentNode
        }
        return null
      },
      querySelectorAll(sel) {
        const out = []
        const walk = (node) => {
          for (const child of node.childNodes) {
            if (matchesSelector(child, sel)) out.push(child)
            walk(child)
          }
        }
        walk(this)
        return out
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] ?? null
      },
      cloneNode(deep = false) {
        const copy = makeRichEl(doc, this.localName)
        copy.className = this.className
        copy.attrs = { ...this.attrs }
        copy.dataset = { ...this.dataset }
        copy.checked = Boolean(copy.attrs.checked !== undefined)
        copy.textContent = this.textContent
        copy.hidden = this.hidden
        if (deep) {
          for (const c of this.childNodes) copy.append(c.cloneNode(true))
        }
        return copy
      },
      addEventListener(type, fn) {
        (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn)
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type)
        if (!list) return
        const i = list.indexOf(fn)
        if (i >= 0) list.splice(i, 1)
      },
      dispatch(type, extra = {}) {
        const ev = { type, target: extra.target ?? this, preventDefault() {}, stopPropagation() {}, ...extra }
        for (const fn of [...(listeners.get(type) || [])]) fn(ev)
      },
      focus() {},
      blur() {},
    }
    return el
  }

  const doc = {
    defaultView: { AbortController },
    createElement: (tag) => makeRichEl(doc, tag),
    querySelector: () => null,
  }
  doc.body = makeRichEl(doc, 'body')
  const viewContentEl = makeRichEl(doc, 'div')
  doc.body.append(viewContentEl)

  let bakeDispatchCount = 0
  const openedLinks = []
  const activeWidgets = new Set()

  function renderFakeCmLines(docObj, contentDOM, text) {
    contentDOM.replaceChildren()
    const posMap = new WeakMap()
    let offset = 0
    for (const line of String(text ?? '').split('\n')) {
      const lineEl = docObj.createElement('div')
      lineEl.className = 'cm-line'
      const taskMatch = /^(\s*[-*+]\s+\[)([^\]])(\]\s*)(.*)$/.exec(line)
      if (taskMatch) {
        const cb = docObj.createElement('input')
        cb.setAttribute('type', 'checkbox')
        cb.className = 'task-list-item-checkbox'
        cb.checked = taskMatch[2] !== ' '
        posMap.set(cb, offset + taskMatch[1].length)
        lineEl.append(cb)
        lineEl.textContent = taskMatch[4]
      } else if (line.includes('[[')) {
        const m = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(line)
        if (m) {
          const linkEl = docObj.createElement('span')
          linkEl.className = 'cm-hmd-internal-link'
          linkEl.textContent = m[2] || m[1]
          posMap.set(linkEl, offset + m.index + 2)
          lineEl.append(linkEl)
        }
      } else {
        lineEl.textContent = line
      }
      contentDOM.append(lineEl)
      offset += line.length + 1
    }
    return posMap
  }

  class RichWidgetEditorView {
    constructor(app, containerEl) {
      this.app = app
      this.containerEl = containerEl
      this.text = ''
      this.previewEl = Object.assign(doc.createElement('div'), {
        className: 'markdown-preview-view',
        hidden: false,
        hide() { this.hidden = true },
        show() { this.hidden = false },
      })
      this.editorEl = Object.assign(doc.createElement('div'), {
        className: 'markdown-source-view mod-cm6',
        hidden: true,
        hide() { this.hidden = true },
        show() { this.hidden = false },
      })
      this.containerEl.append(this.previewEl, this.editorEl)
      this.previewMode = { containerEl: this.previewEl, set() {} }
      this.editMode = null
    }
    addChild(child) { return child }
    set(val) { this.text = val }
    showEditor() {
      this.previewEl.hide()
      this.editorEl.show()
      const editorBox = doc.createElement('div')
      editorBox.className = 'cm-editor cm-focused'
      const scroller = doc.createElement('div')
      scroller.className = 'cm-scroller'
      const contentDOM = doc.createElement('div')
      contentDOM.className = 'cm-content'
      contentDOM.setAttribute('contenteditable', 'true')
      scroller.append(contentDOM)
      editorBox.append(scroller)
      this.editorEl.replaceChildren(editorBox)

      let docText = this.text
      let posMap = renderFakeCmLines(doc, contentDOM, docText)
      const state = {
        _compartments: new Map(),
        doc: {
          get length() { return docText.length },
          toString: () => docText,
        },
        selection: { main: { anchor: 0, head: 0, empty: true } },
      }
      const cm = {
        dom: editorBox,
        scrollDOM: scroller,
        contentDOM,
        scaleX: 1,
        hasFocus: false,
        get viewport() { return { from: 0, to: docText.length } },
        state,
        posAtDOM: (el) => posMap.get(el),
        posAtCoords: () => 4,
        requestMeasure() {},
        dispatch(tr) {
          if (tr?.changes) {
            bakeDispatchCount++
            docText = tr.changes.insert
            posMap = renderFakeCmLines(doc, contentDOM, docText)
          }
          if (tr?.selection) state.selection = { main: tr.selection }
        },
      }
      this.editMode = this.addChild({
        cm,
        editorEl: this.editorEl,
        scope: { register() {} },
        sourceMode: false,
        updateOptions() {},
        focus() { cm.hasFocus = true },
        onContextMenu() {},
        set(val) {
          docText = val
          posMap = renderFakeCmLines(doc, contentDOM, docText)
        },
      })
    }
    showPreview() { this.editMode = null }
    onunload() {
      // 模拟 Obsidian WidgetEditorView.unload 清空自身 editorEl
      this.editorEl.replaceChildren()
      this.editMode = null
    }
  }

  const app = {
    workspace: {
      activeEditor: null,
      unsetActiveEditor(w) { if (this.activeEditor === w) this.activeEditor = null },
      openLinkText(link, sourcePath, newLeaf) { openedLinks.push({ link, sourcePath, newLeaf }) },
    },
    keymap: { pushScope() {}, popScope() {} },
    embedRegistry: {
      embedByExtension: {
        md: (ctx) => new RichWidgetEditorView(ctx.app, ctx.containerEl),
      },
    },
  }
  const view = {
    app,
    contentEl: viewContentEl,
    document: { source: { path: 'board.canvas' } },
    addChild(child) { activeWidgets.add(child); return child },
    removeChild(child) { activeWidgets.delete(child); child.onunload?.() },
  }

  // 1) 挂载 3 张普通卡片：仅创建 1 个共享烘炉，3 张卡片均处于冻结静态 HTML 态（0 单卡活实例）
  const p1 = doc.createElement('div')
  const p2 = doc.createElement('div')
  const p3 = doc.createElement('div')
  viewContentEl.append(p1, p2, p3)
  const changes = []
  const card1Text = '- [ ] 待办任务\n[[真实路径/目标笔记|显示别名]]'
  const card1Node = { id: 'card-1', type: 'text', width: 260, height: 180 }
  assert.equal(hasCachedNativeNote(view, doc, card1Node, card1Text), false, '首次烘焙前不应命中 LRU 缓存')
  const note1 = mountNativeNote(view, p1, card1Node, card1Text, {
    onChange(next) { changes.push(next) },
    onBlur() {},
  }, { cmModules: fakeCmModules })
  const note2 = mountNativeNote(view, p2, { id: 'card-2', type: 'text', width: 260, height: 180 }, '卡片 2 内容', {}, { cmModules: fakeCmModules })
  const note3 = mountNativeNote(view, p3, { id: 'card-3', type: 'text', width: 260, height: 180 }, '卡片 3 内容', {}, { cmModules: fakeCmModules })
  assert.ok(note1 && note2 && note3)
  assert.equal(activeWidgets.size, 1, '浏览态 3 张普通卡片应仅共享 1 个隐藏烘炉，零单卡活 CM6 实例')
  const host1 = p1.childNodes[0]
  assert.equal(host1.dataset.cmFrozen, 'true')
  assert.equal(host1.dataset.cmLive, undefined)
  const snapBeforeDestroy = host1.querySelector('.markdown-source-view')
  assert.ok(snapBeforeDestroy)
  assert.equal(snapBeforeDestroy.querySelector('.cm-content').attrs.contenteditable, 'false')
  assert.equal(snapBeforeDestroy.querySelector('.cm-editor').classList.contains('cm-focused'), false)

  // 2) 虚拟化卸载卡片 1 再重新挂载：原 HTML 快照节点引用严格 === 复用（零重烘）且保留 scrollTop
  snapBeforeDestroy.querySelector('.cm-scroller').scrollTop = 88
  const dispatchesBefore = bakeDispatchCount
  note1.destroy()
  assert.equal(activeWidgets.size, 1)
  assert.equal(hasCachedNativeNote(view, doc, card1Node, card1Text), true, '虚拟化卸载后原冻结 HTML 留在 LRU 池应命中缓存查询')
  assert.equal(hasCachedNativeNote(view, doc, card1Node, '已变更的新文本'), false, '文本变化后缓存查询应返回 false')
  const p1Again = doc.createElement('div')
  viewContentEl.append(p1Again)
  const note1Again = mountNativeNote(view, p1Again, { id: 'card-1', type: 'text', width: 260, height: 180 }, '- [ ] 待办任务\n[[真实路径/目标笔记|显示别名]]', {
    onChange(next) { changes.push(next) },
    onBlur() {},
  }, { cmModules: fakeCmModules })
  assert.equal(bakeDispatchCount, dispatchesBefore, '命中 LRU 冻结 HTML 缓存时不得重新烘焙')
  const host1Again = p1Again.childNodes[0]
  const snapAfterRemount = host1Again.querySelector('.markdown-source-view')
  assert.equal(snapAfterRemount, snapBeforeDestroy, '卸载后重新挂载应原封不动复用原 HTML DOM 节点')
  assert.equal(snapAfterRemount.querySelector('.cm-scroller').scrollTop, 88, '复用原 HTML 时必须恢复上次 scrollTop')

  // 3) 浏览态点击冻结 HTML 内的内部双链：经 data-rc-link 精准跳转至真实目标而非别名
  const linkEl = host1Again.querySelector('.cm-hmd-internal-link')
  assert.equal(linkEl.dataset.rcLink, '真实路径/目标笔记')
  host1Again.dispatch('click', { target: linkEl })
  assert.deepEqual(openedLinks, [{ link: '真实路径/目标笔记', sourcePath: 'board.canvas', newLeaf: false }])

  // 4) 浏览态直接点击冻结 HTML 内的任务复选框：准确翻转 [ ] -> [x] 并重烘且保持冻结态
  const cbEl = host1Again.querySelector('input.task-list-item-checkbox')
  host1Again.dispatch('click', { target: cbEl })
  assert.equal(changes.at(-1), '- [x] 待办任务\n[[真实路径/目标笔记|显示别名]]')
  assert.equal(host1Again.dataset.cmFrozen, 'true')
  assert.equal(host1Again.querySelector('input.task-list-item-checkbox').checked, true)
  assert.equal(activeWidgets.size, 1, '勾选复选框后依然保持零单卡活实例')

  // 5) 单击进入编辑：原地挂载 1 个单卡活 CM6 并继承 scrollTop；退出编辑拍新快照并卸载活实例
  host1Again.querySelector('.cm-scroller').scrollTop = 96
  note1Again.edit({ clientX: 50, clientY: 40 })
  assert.equal(activeWidgets.size, 2, '进入编辑时应仅对当前卡片挂载 1 个活 CM6 实例')
  assert.equal(host1Again.dataset.cmLive, 'true')
  assert.equal(host1Again.dataset.cmFrozen, undefined)
  const liveWidget = app.workspace.activeEditor
  assert.equal(liveWidget.editMode.cm.scrollDOM.scrollTop, 96)
  liveWidget.editMode.cm.dispatch({ changes: { from: 0, to: liveWidget.editMode.cm.state.doc.length, insert: '- [x] 编辑后内容' } })
  note1Again.blur()
  assert.equal(activeWidgets.size, 1, '退出编辑后应立即拍下最新 HTML 快照并卸载单卡活 CM6 实例')
  assert.equal(host1Again.dataset.cmFrozen, 'true')
  assert.equal(host1Again.dataset.cmLive, undefined)
  assert.equal(host1Again.querySelector('.cm-scroller').scrollTop, 96)
  assert.equal(changes.at(-1), '- [x] 编辑后内容')

  // 6) 含异步数学公式或图片嵌入的卡片自动分级回退到单卡活实例
  const pMath = doc.createElement('div')
  viewContentEl.append(pMath)
  const noteMath = mountNativeNote(view, pMath, { id: 'card-math', type: 'text' }, '公式 $$E=mc^2$$', {}, { cmModules: fakeCmModules })
  assert.equal(pMath.childNodes[0].dataset.cmLive, 'true')
  assert.equal(pMath.childNodes[0].dataset.cmFrozen, undefined)
  assert.equal(activeWidgets.size, 2)

  note1Again.destroy()
  note2.destroy()
  note3.destroy()
  noteMath.destroy()
  assert.equal(activeWidgets.size, 1, '仅余共享烘炉，随视图关闭统一卸载')
  for (const w of [...activeWidgets]) view.removeChild(w)
  assert.equal(activeWidgets.size, 0)
})

test('Obsidian native-note 清理 CM6/烘炉写入的内联 min-height 与 padding-bottom，避免未超高卡片假溢出出现滚动条', () => {
  const { doc } = makeMiniDoc()
  const parent = doc.createElement('div')

  class PaddedWidgetEditorView {
    constructor(app, containerEl) {
      this.app = app
      this.containerEl = containerEl
      this.text = ''
      this.editorEl = doc.createElement('div')
      this.editorEl.className = 'markdown-source-view mod-cm6'
      this.scroller = doc.createElement('div')
      this.scroller.className = 'cm-scroller'
      this.scroller.style.minHeight = '360px'
      this.sizer = doc.createElement('div')
      this.sizer.className = 'cm-sizer'
      this.sizer.style.minHeight = '360px'
      this.sizer.style.paddingBottom = '220px'
      this.content = doc.createElement('div')
      this.content.className = 'cm-content'
      this.content.style.minHeight = '328px'
      this.content.style.paddingBottom = '180px'
      this.sizer.append(this.content)
      this.scroller.append(this.sizer)
      this.editorEl.append(this.scroller)
      this.containerEl.append(this.editorEl)
      this.previewEl = doc.createElement('div')
      this.previewEl.className = 'markdown-preview-view'
      this.previewSizer = doc.createElement('div')
      this.previewSizer.className = 'markdown-preview-sizer'
      this.previewSizer.style.minHeight = '400px'
      this.previewSizer.style.paddingBottom = '200px'
      this.previewEl.append(this.previewSizer)
      this.containerEl.append(this.previewEl)
      this.previewMode = {
        containerEl: this.previewEl,
        set: () => {
          this.previewSizer.style.minHeight = '400px'
          this.previewSizer.style.paddingBottom = '200px'
        },
      }
      this.editMode = null
    }
    set(val) {
      this.text = val
      this.previewMode.set(val)
    }
    showEditor() {
      this.editMode = {
        cm: {
          scrollDOM: this.scroller,
          contentDOM: this.content,
          dom: this.editorEl,
          scaleX: 1,
          state: { doc: { toString: () => this.text } },
          dispatch() {},
          requestMeasure() {},
        },
        focus() {},
      }
    }
    showPreview() {}
    applyScope() {}
    onunload() {}
  }

  const app = {
    vault: { getMarkdownFiles: () => [] },
    embedRegistry: { embedByExtension: { md: (ctx) => new PaddedWidgetEditorView(ctx.app, ctx.containerEl) } },
    workspace: {},
    keymap: { pushScope() {}, popScope() {} },
  }
  const view = {
    app,
    document: { source: { path: 'board.canvas' } },
    addChild() {},
    removeChild() {},
  }
  const note = mountNativeNote(view, parent, { id: 'short-card', type: 'text', width: 240, height: 120 }, '仅一行文字', {}, { freezeCmHtml: false })
  const host = parent.childNodes[0]
  const previewSizer = host.querySelector('.markdown-preview-sizer')
  assert.equal(previewSizer.style.minHeight, undefined)
  assert.equal(previewSizer.style.paddingBottom, undefined)

  note.edit()
  const sizer = host.querySelector('.cm-sizer')
  const content = host.querySelector('.cm-content')
  const scroller = host.querySelector('.cm-scroller')
  assert.equal(sizer.style.minHeight, undefined)
  assert.equal(sizer.style.paddingBottom, undefined)
  assert.equal(content.style.minHeight, undefined)
  assert.equal(content.style.paddingBottom, undefined)
  assert.equal(scroller.style.minHeight, undefined)

  note.destroy()
})
