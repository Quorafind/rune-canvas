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
const { mountNativeNote } = await import('../obsidian/native-note.js').finally(() => hook.deregister())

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
