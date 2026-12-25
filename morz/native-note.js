import { createNote } from "../web/notes.js";

/**
 * Morz 卡片 Markdown 笔记挂载器。
 * 遵循 Morz SDK 性能契约：
 * - 预览态使用轻量 createNote 渲染，零 CodeMirror 6 实例开销；
 * - 仅在进入编辑态时按需创建 ctx.editor.create({ variant: "inline", mode: "live", basePath })；
 * - 失焦或退出编辑时立即销毁内嵌编辑器并切回轻量预览。
 * 旧宿主无 ctx.editor.create 时平滑回退到可编辑的 createNote。
 */
export function mountMorzNote(ctx, viewHost, parent, node, initial, hooks, options = {}) {
  const doc = parent.ownerDocument;
  const readOnly = Boolean(options?.readOnly);
  const supportsInlineEditor = !readOnly && typeof ctx?.editor?.create === "function";

  let currentText = String(initial ?? "");
  let editing = false;
  let disposed = false;
  let editor = null;
  let editorHost = null;

  const wrapper = doc.createElement("div");
  wrapper.className = "rc-morz-note";
  parent.append(wrapper);

  const previewHost = doc.createElement("div");
  previewHost.className = "rc-morz-note-preview";
  wrapper.append(previewHost);

  function emitChange(next) {
    if (disposed || typeof next !== "string" || next === currentText) return;
    currentText = next;
    hooks.onChange?.(next);
  }

  const preview = createNote(previewHost, currentText, {
    core: viewHost.core,
    editable: !readOnly && !supportsInlineEditor,
    shouldEnterFinish: hooks.shouldEnterFinish,
    onChange(next) {
      emitChange(next);
    },
    onBlur() {
      if (!supportsInlineEditor) {
        editing = false;
        hooks.onBlur?.();
      }
    },
  });

  function resolveBasePath() {
    if (node?.type === "file" && typeof node.file === "string" && /\.(?:md|markdown)$/i.test(node.file)) {
      return viewHost.document?.links?.get?.(node.file) || node.file;
    }
    return viewHost.document?.source?.path || "";
  }

  function syncFromEditor() {
    if (!editor) return;
    try {
      const value = editor.getValue?.();
      if (typeof value === "string") emitChange(value);
    } catch { /* 编辑器已销毁时忽略 */ }
  }

  function destroyEditor() {
    const active = editor;
    editor = null;
    if (active) {
      try { active.destroy?.(); } catch { /* 销毁幂等 */ }
    }
    if (editorHost) {
      editorHost.remove();
      editorHost = null;
    }
  }

  function edit(event) {
    if (disposed || readOnly) return;
    if (!supportsInlineEditor) {
      editing = true;
      preview.edit(event);
      return;
    }
    if (editing) {
      editor?.focus?.();
      return;
    }
    const savedScrollTop = preview.getScrollTop?.() ?? previewHost.scrollTop ?? 0;
    editing = true;
    previewHost.hidden = true;
    editorHost = doc.createElement("div");
    editorHost.className = "rc-morz-note-editor rc-native-editing";
    editorHost.dataset.interactive = "";
    for (const type of ["pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click", "dblclick", "wheel", "contextmenu"]) {
      editorHost.addEventListener(type, (ev) => ev.stopPropagation());
    }
    wrapper.append(editorHost);

    try {
      editor = ctx.editor.create({
        parent: editorHost,
        doc: currentText,
        editable: true,
        variant: "inline",
        mode: "live",
        basePath: resolveBasePath(),
        onFocus() {},
        onBlur() {
          if (editing && !disposed) blur();
        },
        onKeydown(ev) {
          if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.isComposing && ev.key?.toLowerCase?.() === "s") {
            ev.preventDefault();
            ev.stopPropagation();
            syncFromEditor();
            void viewHost.onSaveShortcut?.(Boolean(ev.shiftKey));
            return true;
          }
          if (ev.key === "Escape" && !ev.isComposing) {
            ev.preventDefault();
            ev.stopPropagation();
            blur();
            return true;
          }
          if (ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
            if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
              ev.preventDefault();
              ev.stopPropagation();
              blur();
              return true;
            }
            if (hooks.shouldEnterFinish?.()) {
              if (!ev.shiftKey && !ev.altKey) {
                ev.preventDefault();
                ev.stopPropagation();
                blur();
                return true;
              }
              if (ev.shiftKey && !ev.altKey) {
                return false;
              }
            }
          }
          return false;
        },
        onChange(value) {
          emitChange(value);
        },
      });
      const syncEditorScroll = () => {
        if (disposed || !editing || !editorHost) return;
        const scroller = editorHost.querySelector?.(".cm-scroller") ?? editorHost;
        if (scroller) scroller.scrollTop = savedScrollTop;
      };
      syncEditorScroll();
      queueMicrotask(syncEditorScroll);
      editor?.focus?.();
    } catch {
      // 宿主编辑器创建失败时平滑回退到内置编辑。
      destroyEditor();
      previewHost.hidden = false;
      editing = false;
      preview.destroy();
      const fallback = createNote(previewHost, currentText, {
        core: viewHost.core,
        editable: true,
        shouldEnterFinish: hooks.shouldEnterFinish,
        onChange: emitChange,
        onBlur: () => hooks.onBlur?.(),
      });
      preview.setText = fallback.setText;
      preview.edit = fallback.edit;
      preview.blur = fallback.blur;
      preview.destroy = fallback.destroy;
      fallback.edit(event);
    }
  }

  function blur() {
    if (disposed || !editing) return;
    if (!supportsInlineEditor) {
      editing = false;
      preview.blur();
      return;
    }
    const savedScrollTop = (editorHost?.querySelector?.(".cm-scroller") ?? editorHost)?.scrollTop ?? 0;
    editing = false;
    syncFromEditor();
    destroyEditor();
    previewHost.hidden = false;
    preview.setText(currentText);
    preview.setScrollTop?.(savedScrollTop);
    hooks.onBlur?.();
  }

  function setText(next) {
    if (disposed || editing) return;
    const value = String(next ?? "");
    if (value === currentText) return;
    currentText = value;
    preview.setText(value);
  }

  function onZoom() {
    // CodeMirror 6.43+ 原生支持外层 CSS transform 缩放，无需额外重测。
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    editing = false;
    destroyEditor();
    preview.destroy();
    wrapper.remove();
  }

  return { edit, blur, setText, onZoom, destroy };
}
