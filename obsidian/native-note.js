import { TFile } from "obsidian";

const cachedWidgetClass = new WeakMap();
const attachedCmViews = new WeakSet();
const cmEditableCompartments = new WeakMap();
const INTERACTIVE_SELECTOR = [
  "input.task-list-item-checkbox",
  "label.task-list-label",
  ".cm-hmd-internal-link",
  ".cm-link",
  ".cm-url",
  "a.internal-link",
  "a.external-link",
  ".cm-fold-indicator",
  ".collapse-indicator",
  ".callout-title",
  ".copy-code-button",
  ".code-block-flair",
].join(",");

function makeProbeFile(app) {
  const existing = app?.vault?.getMarkdownFiles?.()?.[0];
  if (existing) return existing;
  const proto = typeof TFile === "function" && TFile.prototype ? TFile.prototype : Object.prototype;
  return Object.assign(Object.create(proto), {
    vault: app?.vault ?? null,
    path: "__rune_probe__.md",
    name: "__rune_probe__.md",
    basename: "__rune_probe__",
    extension: "md",
    stat: { ctime: 0, mtime: 0, size: 0 },
    parent: app?.vault?.getRoot?.() ?? { path: "/", name: "" },
  });
}

/**
 * 从 Obsidian 原生 Markdown 嵌入注册表解析纯内存 WidgetEditorView 基类，
 * 避免依赖压缩后的内部类名，也绝不创建 iframe。
 */
export function resolveWidgetEditorClass(app, ownerDoc = null) {
  if (!app || typeof app !== "object") return null;
  if (cachedWidgetClass.has(app)) return cachedWidgetClass.get(app);
  const probeFile = makeProbeFile(app);
  const factory = app.embedRegistry?.embedByExtension?.md ??
    app.embedRegistry?.getEmbedCreator?.(probeFile);
  if (typeof factory !== "function") return null;
  const doc = ownerDoc ?? (typeof activeDocument !== "undefined" ? activeDocument : null) ??
    (typeof window !== "undefined" ? window.document : null);
  const probe = doc ? doc.createElement("div") : null;
  if (!probe) return null;
  let sample = null;
  let resolved = null;
  const probeCtx = {
    app,
    containerEl: probe,
    sourcePath: "",
    linktext: probeFile.path || "__rune_probe__",
    displayMode: false,
    showInline: false,
    depth: 0,
    addChild() {},
    removeChild() {},
  };
  try {
    try {
      sample = factory(probeCtx, probeFile, "");
    } catch {
      sample = factory({ app, containerEl: probe, displayMode: false }, null, "");
    }
    // 沿原型链向上定位最顶层具备 showEditor/showPreview 的纯内存基类 WidgetEditorView。
    let cur = sample && Object.getPrototypeOf(sample);
    while (cur && cur !== Object.prototype) {
      if (typeof cur.showEditor === "function" && typeof cur.showPreview === "function") {
        resolved = cur.constructor;
      }
      cur = Object.getPrototypeOf(cur);
    }
  } catch {
    resolved = null;
  } finally {
    try { sample?.unload?.(); } catch { /* 探测实例销毁异常可忽略 */ }
    probe.remove();
  }
  if (resolved) cachedWidgetClass.set(app, resolved);
  return resolved;
}

function resolveHostRequire() {
  if (typeof require === "function") return require;
  if (typeof window !== "undefined" && typeof window.require === "function") return window.require;
  return null;
}

/**
 * 检测当前宿主 CodeMirror 6 是否具备原生 CSS transform 缩放支持（@codemirror/view >= 6.18 的 scaleX/scaleY）。
 */
export function hasCodeMirrorScaleSupport(cm) {
  if (cm && (typeof cm.scaleX === "number" || typeof cm.scaleY === "number")) return true;
  try {
    const req = resolveHostRequire();
    const viewMod = req ? req("@codemirror/view") : null;
    const proto = viewMod?.EditorView?.prototype;
    if (proto && ("scaleX" in proto || "scaleY" in proto)) return true;
  } catch { /* 非 Electron 环境下缺少外部模块时回退 */ }
  return false;
}

function tryLoadCmModules() {
  const req = resolveHostRequire();
  if (!req) return null;
  try {
    const view = req("@codemirror/view");
    const state = req("@codemirror/state");
    if (view?.EditorView && state?.StateEffect) {
      return {
        EditorView: view.EditorView,
        StateEffect: state.StateEffect,
        Compartment: state.Compartment ?? null,
        EditorState: state.EditorState ?? null,
        EditorSelection: state.EditorSelection ?? null,
        Prec: state.Prec ?? null,
      };
    }
  } catch { /* 无法解析外部 CodeMirror 模块时回退 DOM 监听 */ }
  return null;
}

function buildEditableExtension(cmMods, isEditable, hardReadOnly) {
  const allowed = Boolean(isEditable && !hardReadOnly);
  const exts = [];
  if (cmMods?.EditorView?.editable?.of) {
    exts.push(cmMods.EditorView.editable.of(allowed));
  }
  if (cmMods?.EditorView?.contentAttributes?.of) {
    // 压过 Obsidian OM.getDynamicExtensions 中硬编码的 contenteditable: "true"。
    const attrExt = cmMods.EditorView.contentAttributes.of({
      contenteditable: allowed ? "true" : "false",
    });
    exts.push(cmMods.Prec?.highest ? cmMods.Prec.highest(attrExt) : attrExt);
  }
  if (hardReadOnly && cmMods?.EditorState?.readOnly?.of) {
    exts.push(cmMods.EditorState.readOnly.of(true));
  }
  return exts;
}

function syncCmEditable(cmMods, cm, isEditable, hardReadOnly) {
  if (!cm || typeof cm.dispatch !== "function" || !cmMods?.Compartment || !cmMods?.StateEffect?.appendConfig) {
    return false;
  }
  let compartment = cmEditableCompartments.get(cm);
  if (!compartment) {
    compartment = new cmMods.Compartment();
    cmEditableCompartments.set(cm, compartment);
  }
  const ext = buildEditableExtension(cmMods, isEditable, hardReadOnly);
  try {
    const installed = cm.state && typeof compartment.get === "function"
      ? compartment.get(cm.state) !== undefined
      : false;
    cm.dispatch({
      effects: installed
        ? compartment.reconfigure(ext)
        : cmMods.StateEffect.appendConfig.of(compartment.of(ext)),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 在 Obsidian 中无 iframe 直接挂载原生 Live Preview：
 * - 可编辑卡片且宿主暴露 @codemirror/state Compartment 时，单实例常驻 CM6 Live Preview，
 *   以 Compartment 动态切换 editable（非编辑态只读锁定、编辑态原地解锁），保证双态 DOM 与排版 100% 一致；
 * - 只读嵌入或无 CM6 模块环境自动回退预览/编辑双态，文本修改统一托管给画布草稿缓冲（hooks.onChange）。
 */
export function mountNativeNote(view, parent, node, initial, hooks, options = {}) {
  const { app } = view;
  const doc = parent.ownerDocument;
  const readOnly = Boolean(options?.readOnly);
  const WidgetEditorView = resolveWidgetEditorClass(app, doc);
  if (!WidgetEditorView) return null;

  const hostEl = doc.createElement("div");
  hostEl.className = "rc-native-note markdown-embed";
  parent.append(hostEl);

  const isMarkdownFile = node.type === "file" && /\.(?:md|markdown)$/i.test(node.file || "");
  let targetFile = null;
  if (isMarkdownFile) {
    const candidate = view.document?.fileFor?.(node.file);
    if (candidate instanceof TFile) targetFile = candidate;
  }

  let currentText = initial || "";
  let dynamicText = null;
  let editing = false;
  let disposed = false;
  let residentLive = false;
  let listenerAttachedFor = null;
  let cmCleanup = null;
  let lastScrollTop = 0;
  let previewDirty = false;
  const cmMods = options?.cmModules ?? tryLoadCmModules();

  function patchEditMode(em) {
    if (!em || typeof em !== "object") return;
    if (!em._runeFocusPatched && typeof em.focus === "function") {
      em._runeFocusPatched = true;
      const origFocus = em.focus.bind(em);
      em.focus = (...args) => {
        if (!editing || disposed) return;
        return origFocus(...args);
      };
    }
    if (!em._runeCtxPatched && typeof em.onContextMenu === "function") {
      em._runeCtxPatched = true;
      const origCtx = em.onContextMenu.bind(em);
      em.onContextMenu = (...args) => {
        if (!editing || disposed) return;
        return origCtx(...args);
      };
    }
  }

  function emitChange(next) {
    if (disposed || typeof next !== "string" || next === currentText) return;
    currentText = next;
    dynamicText = null;
    previewDirty = true;
    hooks.onChange?.(next);
  }

  function createWidget(ctorMode) {
    const probeFallback = targetFile ?? makeProbeFile(app);
    const embedCtx = {
      app,
      containerEl: hostEl,
      sourcePath: targetFile?.path || view.document?.source?.path || "",
      linktext: targetFile?.path ? targetFile.path + (node.subpath || "") : "",
      displayMode: false,
      showInline: false,
      depth: 0,
    };
    class CanvasWidgetEditor extends WidgetEditorView {
      constructor() {
        if (ctorMode === "ctx") {
          super(embedCtx, probeFallback, "");
          if (!targetFile) this.file = null;
        } else {
          super(app, hostEl, targetFile, { mode: "preview" });
        }
        this.editable = !readOnly;
        // 显式关闭 iframe，直接使用 Obsidian 内置 CodeMirror 6.18+ 原生 scaleX/scaleY 缩放。
        this.useIframe = false;
        this.scope = null;
      }
      get path() {
        return targetFile?.path || view.document?.source?.path || "";
      }
      getFile() {
        return this.file ?? null;
      }
      getHoverSource() {
        return this.editMode ? "editor" : "preview";
      }
      getFoldInfo() {
        if (this._localFoldInfo) return this._localFoldInfo;
        return this.file ? (this.app?.foldManager?.load?.(this.file) ?? null) : null;
      }
      onMarkdownFold() {
        const info = this.getMode?.() === "preview"
          ? this.previewMode?.renderer?.getFoldInfo?.()
          : this.editMode?.getFoldInfo?.();
        if (info) this._localFoldInfo = info;
        if (this.file && info) this.app?.foldManager?.save?.(this.file, info);
      }
      addChild(child) {
        if (child && (child.cm || child.editorEl)) patchEditMode(child);
        return typeof super.addChild === "function" ? super.addChild(child) : child;
      }
      showPreview(focus = false) {
        if (residentLive && dynamicText === null) {
          if (editing) blur();
          return;
        }
        return typeof super.showPreview === "function" ? super.showPreview(focus) : undefined;
      }
      async loadFile() {
        // 草稿托管模式不主动从磁盘重载，统一使用内存文本快照。
      }
      save(data, immediately = false) {
        void immediately;
        this.text = data;
        this.dirty = false;
        this.requestSave?.cancel?.();
        emitChange(data);
        if ((!residentLive || dynamicText !== null) && !editing && this._loaded && this.previewMode) {
          this.previewMode.set(dynamicText ?? data);
        }
      }
      applyScope(scope) {
        if (!editing && scope) return;
        if (scope === this.scope) return;
        if (this.scope) app.keymap?.popScope?.(this.scope);
        this.scope = scope;
        if (scope) {
          // 确保编辑原生 Markdown 卡片时按 Ctrl/Cmd+S 先同步草稿，再触发画布保存，不被编辑器 Scope 吞掉。
          if (typeof scope.register === "function" && !scope._runeSaveBound) {
            scope._runeSaveBound = true;
            for (const [mods, as] of [[["Mod"], false], [["Mod", "Shift"], true]]) {
              scope.register(mods, "s", (event) => {
                if (event?.defaultPrevented) return;
                event?.preventDefault?.();
                event?.stopPropagation?.();
                const latest = readCmDoc();
                if (latest !== null) emitChange(latest);
                void view.studio?.action?.(as ? "save-as" : "save");
                return false;
              });
            }
          }
          app.keymap?.pushScope?.(scope);
        }
      }
      onunload() {
        this.requestSave?.cancel?.();
        this.applyScope(null);
        super.onunload();
      }
    }
    const inst = new CanvasWidgetEditor();
    if ((inst.containerEl && inst.containerEl !== hostEl) || (inst.app && inst.app !== app)) {
      throw new Error("WidgetEditorView constructor signature mismatch");
    }
    return inst;
  }

  let widget;
  try {
    try {
      widget = createWidget("app");
    } catch {
      hostEl.replaceChildren?.();
      widget = createWidget("ctx");
    }
    view.addChild(widget);
    if (!readOnly && cmMods?.Compartment) {
      widget.text = currentText;
      widget.useIframe = false;
      widget.showEditor();
      patchEditMode(widget.editMode);
      const cm = widget.editMode?.cm;
      if (cm && typeof cm.dispatch === "function") {
        if (widget.editMode.sourceMode === true) {
          widget.editMode.sourceMode = false;
          widget.editMode.updateOptions?.();
        }
        if (syncCmEditable(cmMods, cm, false, readOnly)) {
          residentLive = true;
          hostEl.dataset.cmResident = "true";
          if (cm.hasFocus) cm.contentDOM?.blur?.();
          if (hasCodeMirrorScaleSupport(cm)) {
            hostEl.dataset.cmScaled = "true";
          }
        }
      }
    }
    if (!residentLive) {
      widget.set(currentText, true);
    }
  } catch {
    hostEl.remove();
    return null;
  }

  function readCmDoc() {
    const cm = widget.editMode?.cm;
    return cm?.state?.doc ? cm.state.doc.toString() : null;
  }

  function detachCmListeners() {
    cmCleanup?.();
    cmCleanup = null;
    listenerAttachedFor = null;
  }

  function attachCmListeners() {
    const cm = widget.editMode?.cm;
    if (!cm || listenerAttachedFor === cm) return;
    detachCmListeners();
    listenerAttachedFor = cm;

    const ac = new (doc.defaultView?.AbortController || AbortController)();
    const { signal } = ac;
    const sync = () => {
      const text = readCmDoc();
      if (text !== null) emitChange(text);
    };

    // 优先挂接原生 CM6 EditorView.updateListener 零延迟捕获文档变更（含 IME、粘贴、表格编辑、撤销）。
    let hasCmListener = attachedCmViews.has(cm);
    const activeCmMods = !hasCmListener ? (cmMods || tryLoadCmModules()) : null;
    if (activeCmMods && typeof cm.dispatch === "function") {
      try {
        cm.dispatch({
          effects: activeCmMods.StateEffect.appendConfig.of(
            activeCmMods.EditorView.updateListener.of((update) => {
              if (update.docChanged) emitChange(update.state.doc.toString());
            })
          ),
        });
        attachedCmViews.add(cm);
        hasCmListener = true;
      } catch { /* CM6 扩展挂接失败时退回 DOM 输入监听 */ }
    }

    const dom = cm.dom || widget.editorEl;
    if (dom) {
      if (!hasCmListener) {
        for (const type of ["input", "keyup", "compositionend", "paste", "cut"]) {
          dom.addEventListener(type, () => queueMicrotask(sync), { signal });
        }
      }
      dom.addEventListener("keydown", (event) => {
        if (!editing) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.isComposing &&
            event.key?.toLowerCase?.() === "s") {
          event.preventDefault();
          event.stopPropagation();
          sync();
          void view.studio?.action?.(event.shiftKey ? "save-as" : "save");
          return;
        }
        if (event.key === "Escape" && !event.isComposing) {
          // 补全弹窗开启时先让 Obsidian 关闭弹窗，否则退出编辑返回画布。
          if (doc.querySelector?.(".suggestion-container")) return;
          event.preventDefault();
          event.stopPropagation();
          blur();
          return;
        }
        if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
          if (doc.querySelector?.(".suggestion-container")) return;
          if ((event.ctrlKey || event.metaKey) && !event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            blur();
            return;
          }
          if (hooks.shouldEnterFinish?.()) {
            if (!event.shiftKey && !event.altKey) {
              event.preventDefault();
              event.stopPropagation();
              blur();
              return;
            }
            if (event.shiftKey && !event.altKey) {
              const activeCm = widget.editMode?.cm;
              if (activeCm?.state && typeof activeCm.dispatch === "function") {
                event.preventDefault();
                event.stopPropagation();
                activeCm.dispatch(activeCm.state.replaceSelection("\n"), { scrollIntoView: true });
              }
            }
          }
        }
      }, { signal, capture: true });
      // 在 CM6 挂载后主动请求一次尺寸重测，确保外层 CSS scale 立即生效。
      queueMicrotask(() => {
        if (!disposed && (editing || residentLive)) widget.editMode?.cm?.requestMeasure?.();
      });
    }
    cmCleanup = () => ac.abort();
  }

  if (residentLive) {
    attachCmListeners();
  }

  function getPreviewScroller() {
    const previewContainer = widget?.previewMode?.containerEl;
    if (previewContainer?.classList?.contains?.("markdown-preview-view")) return previewContainer;
    const fromContainer = previewContainer?.querySelector?.(".markdown-preview-view");
    if (fromContainer) return fromContainer;
    if (widget?.previewEl?.classList?.contains?.("markdown-preview-view")) return widget.previewEl;
    return widget?.previewEl?.querySelector?.(".markdown-preview-view") ??
      hostEl.querySelector?.(".markdown-preview-view") ?? null;
  }

  function getEditorScroller() {
    return widget?.editMode?.cm?.scrollDOM ??
      widget?.editorEl?.querySelector?.(".cm-scroller") ??
      hostEl.querySelector?.(".cm-scroller") ?? null;
  }

  function applyScrollerTop(el, top) {
    if (!el || !Number.isFinite(top)) return;
    el.scrollTop = Math.max(0, top);
  }

  function applyPreview() {
    if (disposed || editing) return;
    const shown = dynamicText ?? currentText;
    if (typeof widget.previewMode?.set === "function") {
      widget.previewMode.set(shown);
    } else {
      widget.set(shown, true);
    }
    previewDirty = false;
  }

  function edit(event) {
    if (disposed || readOnly) return;
    if (editing) {
      if (app.workspace) app.workspace.activeEditor = widget;
      widget.editMode?.focus?.();
      return;
    }
    if (residentLive && widget.editMode?.cm) {
      const cm = widget.editMode.cm;
      const wasDynamic = dynamicText !== null;
      const prevTop = wasDynamic
        ? (getPreviewScroller()?.scrollTop ?? lastScrollTop)
        : (cm.scrollDOM?.scrollTop ?? lastScrollTop);
      lastScrollTop = prevTop;
      if (wasDynamic) {
        widget.previewEl?.hide?.();
        widget.editorEl?.show?.();
      }
      if (readCmDoc() !== currentText) {
        widget.text = currentText;
        widget.editMode.set?.(currentText, false);
      }
      editing = true;
      hostEl.dataset.interactive = "";
      hostEl.classList.add("rc-native-editing");
      if (app.workspace) app.workspace.activeEditor = widget;
      syncCmEditable(cmMods, cm, true, readOnly);
      if (!widget.editor && widget.editMode?.editor) {
        widget.editor = widget.editMode.editor;
      }
      if (!widget.scope && widget.editMode?.scope) {
        widget.applyScope(widget.editMode.scope);
      }
      attachCmListeners();
      applyScrollerTop(cm.scrollDOM, prevTop);
      if (typeof cm.contentDOM?.focus === "function") {
        cm.contentDOM.focus({ preventScroll: true });
      } else {
        widget.editMode?.focus?.();
      }
      if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        cm.requestMeasure?.();
        const pos = cm.posAtCoords?.({ x: event.clientX, y: event.clientY }, false);
        if (typeof pos === "number" && cmMods?.EditorSelection) {
          cm.dispatch({
            selection: cmMods.EditorSelection.cursor(pos),
            userEvent: "select.pointer",
            scrollIntoView: false,
          });
        }
      }
      applyScrollerTop(cm.scrollDOM, prevTop);
      queueMicrotask(() => {
        if (disposed || !editing) return;
        applyScrollerTop(cm.scrollDOM, prevTop);
        cm.requestMeasure?.();
      });
      if (hasCodeMirrorScaleSupport(cm)) {
        hostEl.dataset.cmScaled = "true";
      }
      return;
    }
    const savedScrollTop = getPreviewScroller()?.scrollTop ?? lastScrollTop;
    lastScrollTop = savedScrollTop;
    if (widget.text !== currentText) {
      widget.text = currentText;
    }
    editing = true;
    hostEl.dataset.interactive = "";
    hostEl.classList.add("rc-native-editing");
    if (app.workspace) app.workspace.activeEditor = widget;
    const coords = event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      ? { x: event.clientX, y: event.clientY }
      : undefined;
    widget.useIframe = false;
    widget.showEditor(coords);
    if (!widget.editor && widget.editMode?.editor) {
      widget.editor = widget.editMode.editor;
    }
    if (!widget.scope && widget.editMode?.scope) {
      widget.applyScope(widget.editMode.scope);
    }
    attachCmListeners();
    applyScrollerTop(getEditorScroller(), savedScrollTop);
    queueMicrotask(() => {
      if (disposed || !editing) return;
      applyScrollerTop(getEditorScroller(), savedScrollTop);
      widget.editMode?.cm?.requestMeasure?.();
    });
    if (hasCodeMirrorScaleSupport(widget.editMode?.cm)) {
      hostEl.dataset.cmScaled = "true";
    }
  }

  function blur() {
    if (disposed || !editing) return;
    const savedScrollTop = getEditorScroller()?.scrollTop ?? lastScrollTop;
    lastScrollTop = savedScrollTop;
    const latest = readCmDoc();
    if (latest !== null && latest !== currentText) {
      emitChange(latest);
    }
    if (widget.text !== currentText) {
      widget.text = currentText;
    }
    editing = false;
    hostEl.removeAttribute("data-interactive");
    hostEl.classList.remove("rc-native-editing");
    widget.requestSave?.cancel?.();
    widget.applyScope?.(null);
    if (residentLive && widget.editMode?.cm) {
      const cm = widget.editMode.cm;
      const mainSel = cm.state?.selection?.main;
      if (mainSel && !mainSel.empty && cmMods?.EditorSelection) {
        cm.dispatch({
          selection: cmMods.EditorSelection.cursor(mainSel.head),
          scrollIntoView: false,
        });
      }
      syncCmEditable(cmMods, cm, false, readOnly);
      cm.contentDOM?.blur?.();
      applyScrollerTop(cm.scrollDOM, savedScrollTop);
      if (dynamicText !== null) {
        widget.editorEl?.hide?.();
        widget.previewEl?.show?.();
        applyPreview();
        applyScrollerTop(getPreviewScroller(), savedScrollTop);
      }
      if (app.workspace?.activeEditor === widget) {
        app.workspace.unsetActiveEditor?.(widget);
      }
      hooks.onBlur?.();
      return;
    }
    detachCmListeners();
    widget.showPreview(false);
    if (previewDirty || dynamicText !== null) applyPreview();
    const restorePreviewScroll = () => {
      if (disposed || editing) return;
      applyScrollerTop(getPreviewScroller(), savedScrollTop);
    };
    restorePreviewScroll();
    widget.previewMode?.renderer?.onRendered?.(restorePreviewScroll);
    queueMicrotask(restorePreviewScroll);
    doc.defaultView?.requestAnimationFrame?.(restorePreviewScroll);
    if (app.workspace?.activeEditor === widget) {
      app.workspace.unsetActiveEditor?.(widget);
    }
    hooks.onBlur?.();
  }

  function setText(next) {
    if (disposed || editing) return;
    const value = next || "";
    if (value === currentText) return;
    currentText = value;
    dynamicText = null;
    previewDirty = false;
    if (residentLive && widget.editMode?.cm) {
      widget.text = value;
      widget.previewEl?.hide?.();
      widget.editorEl?.show?.();
      widget.editMode.set?.(value, false);
      syncCmEditable(cmMods, widget.editMode.cm, false, readOnly);
      return;
    }
    widget.set(value, true);
  }

  function setDynamicPreview(rendered) {
    if (disposed) return;
    const next = typeof rendered === "string" ? rendered : null;
    if (next === dynamicText) return;
    dynamicText = next;
    if (residentLive && !editing) {
      if (dynamicText !== null) {
        widget.editorEl?.hide?.();
        widget.previewEl?.show?.();
        applyPreview();
      } else {
        widget.previewEl?.hide?.();
        widget.editorEl?.show?.();
        if (readCmDoc() !== currentText) {
          widget.text = currentText;
          widget.editMode?.set?.(currentText, false);
        }
        syncCmEditable(cmMods, widget.editMode?.cm, false, readOnly);
      }
      return;
    }
    applyPreview();
  }

  function onZoom() {
    if (disposed || (!editing && !residentLive)) return;
    widget.editMode?.cm?.requestMeasure?.();
  }

  function isScrollbarHit(event) {
    const scroller = getEditorScroller();
    if (!scroller || !(scroller.scrollHeight > scroller.clientHeight + 1)) return false;
    return event?.target === scroller && !widget?.editMode?.cm?.contentDOM?.contains?.(event.target);
  }

  hostEl.addEventListener("scroll", (event) => {
    if (disposed) return;
    const target = event?.target;
    if (!target || !Number.isFinite(target.scrollTop)) return;
    if (target === getPreviewScroller() || target === getEditorScroller()) {
      lastScrollTop = target.scrollTop;
    }
  }, true);

  // 焦点重回编辑中的卡片时保活 activeEditor，确保 Obsidian 内置与插件编辑器命令/自定义快捷键始终命中当前卡片。
  hostEl.addEventListener("focusin", () => {
    if (!disposed && editing && app.workspace) {
      app.workspace.activeEditor = widget;
    }
  });

  const inMultiSelectedCard = () => Boolean(
    hostEl.closest?.(".rc-stage.rc-multi-selected") &&
    hostEl.closest?.(".rc-node.rc-selected")
  );

  // 非编辑态允许点击任务复选框、链接、折叠箭头、复制按钮与原生滚动条；多选态下优先交由画布整组拖动。
  hostEl.addEventListener("pointerdown", (event) => {
    if (editing || disposed || inMultiSelectedCard()) return;
    if ((!readOnly && event.target?.closest?.(INTERACTIVE_SELECTOR)) || isScrollbarHit(event)) {
      event.stopPropagation();
    }
  });

  // 非编辑态拦截落入 CM6 正文的 mousedown，避免拖动卡片时触发 CM6 内部鼠标拉选文本或抢焦（画布手势均基于 pointer 事件）。
  hostEl.addEventListener("mousedown", (event) => {
    if (editing || disposed) return;
    if (!inMultiSelectedCard() && ((!readOnly && event.target?.closest?.(INTERACTIVE_SELECTOR)) || isScrollbarHit(event))) return;
    if (widget?.editMode?.cm?.contentDOM?.contains?.(event.target) || widget?.editorEl?.contains?.(event.target)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  function destroy() {
    if (disposed) return;
    disposed = true;
    detachCmListeners();
    if (editing) {
      editing = false;
      if (app.workspace?.activeEditor === widget) {
        app.workspace.unsetActiveEditor?.(widget);
      }
    }
    widget.requestSave?.cancel?.();
    view.removeChild(widget);
    hostEl.remove();
  }

  return { edit, blur, setText, setDynamicPreview, onZoom, destroy };
}
