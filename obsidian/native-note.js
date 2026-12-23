import { TFile } from "obsidian";

const cachedWidgetClass = new WeakMap();
const attachedCmViews = new WeakSet();

/**
 * 从 Obsidian 原生 Markdown 嵌入注册表解析纯内存 WidgetEditorView 基类，
 * 避免依赖压缩后的内部类名，也绝不创建 iframe。
 */
export function resolveWidgetEditorClass(app, ownerDoc = null) {
  if (!app || typeof app !== "object") return null;
  if (cachedWidgetClass.has(app)) return cachedWidgetClass.get(app);
  const factory = app.embedRegistry?.embedByExtension?.md;
  if (typeof factory !== "function") {
    cachedWidgetClass.set(app, null);
    return null;
  }
  const doc = ownerDoc ?? (typeof activeDocument !== "undefined" ? activeDocument : null) ??
    (typeof window !== "undefined" ? window.document : null);
  const probe = doc ? doc.createElement("div") : null;
  if (!probe) return null;
  let sample = null;
  let resolved = null;
  try {
    sample = factory({ app, containerEl: probe, displayMode: false }, null, "");
    let proto = sample && Object.getPrototypeOf(sample);
    while (proto && proto !== Object.prototype) {
      const parent = Object.getPrototypeOf(proto);
      // MarkdownEmbed 覆写 loadFile 负责读写磁盘；其父类 WidgetEditorView 提供纯内存预览/编辑双态。
      if (typeof parent?.showEditor === "function" && typeof parent?.showPreview === "function") {
        resolved = parent.constructor;
        break;
      }
      proto = parent;
    }
    if (!resolved && typeof sample?.showEditor === "function" && typeof sample?.showPreview === "function") {
      resolved = sample.constructor;
    }
  } catch {
    resolved = null;
  } finally {
    try { sample?.unload?.(); } catch { /* 探测实例销毁异常可忽略 */ }
    probe.remove();
  }
  cachedWidgetClass.set(app, resolved);
  return resolved;
}

/**
 * 检测当前宿主 CodeMirror 6 是否具备原生 CSS transform 缩放支持（@codemirror/view >= 6.18 的 scaleX/scaleY）。
 */
export function hasCodeMirrorScaleSupport(cm) {
  if (cm && (typeof cm.scaleX === "number" || typeof cm.scaleY === "number")) return true;
  try {
    const viewMod = typeof require === "function" ? require("@codemirror/view") : null;
    const proto = viewMod?.EditorView?.prototype;
    if (proto && ("scaleX" in proto || "scaleY" in proto)) return true;
  } catch { /* 非 Electron 环境下缺少外部模块时回退 */ }
  return false;
}

function tryLoadCmModules() {
  if (typeof require !== "function") return null;
  try {
    const view = require("@codemirror/view");
    const state = require("@codemirror/state");
    if (view?.EditorView && state?.StateEffect) return { EditorView: view.EditorView, StateEffect: state.StateEffect };
  } catch { /* 无法解析外部 CodeMirror 模块时回退 DOM 监听 */ }
  return null;
}

/**
 * 在 Obsidian 中无 iframe 直接挂载原生 Live Preview（阅读态 previewMode + 编辑态 CodeMirror 6 editMode）。
 * 文本修改全部托管给画布草稿缓冲（hooks.onChange），严格遵守插件的手动/空闲保存策略，不擅自写盘。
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
  let editing = false;
  let disposed = false;
  let listenerAttachedFor = null;
  let cmCleanup = null;

  function emitChange(next) {
    if (disposed || typeof next !== "string" || next === currentText) return;
    currentText = next;
    hooks.onChange?.(next);
  }

  class CanvasWidgetEditor extends WidgetEditorView {
    constructor() {
      super(app, hostEl, targetFile, { mode: "preview" });
      this.editable = !readOnly;
      // 显式关闭 iframe，直接使用 Obsidian 内置 CodeMirror 6.18+ 原生 scaleX/scaleY 缩放。
      this.useIframe = false;
      this.scope = null;
    }
    get path() {
      return targetFile?.path || view.document?.source?.path || "";
    }
    save(data, immediately = false) {
      this.text = data;
      this.dirty = false;
      this.requestSave?.cancel?.();
      emitChange(data);
      if (!editing && this._loaded && this.previewMode) {
        this.previewMode.set(data);
      }
    }
    applyScope(scope) {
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

  let widget;
  try {
    widget = new CanvasWidgetEditor();
    view.addChild(widget);
    widget.set(currentText, true);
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
    const cmMods = !hasCmListener ? tryLoadCmModules() : null;
    if (cmMods && typeof cm.dispatch === "function") {
      try {
        cm.dispatch({
          effects: cmMods.StateEffect.appendConfig.of(
            cmMods.EditorView.updateListener.of((update) => {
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
        if (!disposed && editing) widget.editMode?.cm?.requestMeasure?.();
      });
    }
    cmCleanup = () => ac.abort();
  }

  function edit(event) {
    if (disposed || readOnly) return;
    if (editing) {
      widget.editMode?.focus?.();
      return;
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
    attachCmListeners();
    if (hasCodeMirrorScaleSupport(widget.editMode?.cm)) {
      hostEl.dataset.cmScaled = "true";
    }
  }

  function blur() {
    if (disposed || !editing) return;
    const latest = readCmDoc();
    if (latest !== null) emitChange(latest);
    detachCmListeners();
    editing = false;
    hostEl.removeAttribute("data-interactive");
    hostEl.classList.remove("rc-native-editing");
    widget.requestSave?.cancel?.();
    widget.showPreview(false);
    widget.set(currentText, true);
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
    widget.set(value, true);
  }

  function onZoom() {
    if (disposed || !editing) return;
    widget.editMode?.cm?.requestMeasure?.();
  }

  // 预览态允许点击任务复选框、链接、折叠箭头与代码复制按钮，其余点击交给画布选择和拖动。
  hostEl.addEventListener("pointerdown", (event) => {
    if (editing || readOnly) return;
    if (event.target?.closest?.("input.task-list-item-checkbox,a.internal-link,a.external-link,.callout-title,.collapse-indicator,.copy-code-button")) {
      event.stopPropagation();
    }
  });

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

  return { edit, blur, setText, onZoom, destroy };
}
