import { tr } from "./context.js";
import { mountMorzNote } from "./native-note.js";
import { MorzVaultDocument, safePath } from "./vault.js";

const MAX_DEPTH = 5;

function closedError(ctx) {
  return new DOMException(tr(ctx, "nested.closed", "Sub-canvas closed or switched", "子画布已关闭或切换"), "AbortError");
}

async function readUntil(ctx, task, signal) {
  let cancel;
  const stopped = new Promise((_, reject) => {
    cancel = () => reject(closedError(ctx));
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([task, stopped]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function mainOnly(ctx) {
  throw new Error(tr(
    ctx,
    "nested.mainOnly",
    "Return to the main canvas for this action. Nested canvases only save back to their original file.",
    "请从主画布打开文档后再执行此操作。子画布仅支持保存到原文件。"
  ));
}

export function createMorzNestedHost(ctx, view, parentHost, document = view.document, ancestry = []) {
  const followView = arguments[3] === undefined;
  return async (node, signal) => {
    if (view.closed || signal?.aborted) throw closedError(ctx);
    if (ancestry.length >= MAX_DEPTH) {
      throw new Error(tr(ctx, "nested.maxDepth", "Nested canvases support up to 5 levels", "子画布最多嵌套 5 层"));
    }
    if (node?.type !== "file" || typeof node.file !== "string" || !/\.canvas$/i.test(node.file)) {
      throw new Error(tr(ctx, "nested.selectCanvas", "Please select a .canvas file node", "请选择 .canvas 文件节点"));
    }
    const root = view.document;
    const parent = followView ? root : document;
    const source = parent.source;
    const ref = node.file;
    const identity = safePath(await parent.pathFor(ref), { allowDotDir: true, ctx });
    const trail = [...ancestry, source?.path ?? null];
    if (trail.includes(identity)) {
      throw new Error(tr(ctx, "nested.cycle", `Circular canvas reference detected: ${identity}`, `检测到画布循环引用，已停止打开 ${identity}`));
    }

    const child = new MorzVaultDocument(ctx, view.core, "canvas");
    const controller = new AbortController();
    const lifetime = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    function check() {
      if (lifetime.aborted || view.closed || view.document !== root || parent.source !== source) {
        throw closedError(ctx);
      }
    }
    async function read(action) {
      check();
      const result = await readUntil(ctx, action(), lifetime);
      check();
      return result;
    }

    const { board, title, format } = await read(() => child.read(identity));
    check();
    const mounted = new Set();
    const childViewHost = {
      core: view.core,
      document: child,
      onSaveShortcut: () => view.studio?.action?.("save"),
    };
    lifetime.addEventListener("abort", () => {
      for (const item of mounted) item.destroy?.();
      mounted.clear();
    }, { once: true });

    let saving = false;
    const host = {
      title,
      format,
      saveWithNotes: true,
      nested: true,
      identity,
      preferences: { ...view.getPreferences(), saveMode: "manual" },
      notice: parentHost.notice,
      copyText: parentHost.copyText,
      resolveSaveConflict: parentHost.resolveSaveConflict,
      open: async () => mainOnly(ctx),
      new: async () => mainOnly(ctx),
      openDroppedFiles: async () => mainOnly(ctx),
      resolve: (path) => read(() => child.resolve(path)),
      readBinary: (path) => read(() => child.readBinary(path)),
      readText: (path) => read(() => child.readText(path)),
      pdfPath(path) {
        check();
        return child.pdfCacheKey(path);
      },
      mountNote(container, item, initial, hooks) {
        check();
        const note = mountMorzNote(ctx, childViewHost, container, item, initial, hooks, {
          readOnly: Boolean(parentHost.readOnly),
        });
        mounted.add(note);
        return { ...note, destroy() { if (mounted.delete(note)) note.destroy(); } };
      },
      revealFile: async (refPath = null) => {
        check();
        const target = refPath ? await child.pathFor(refPath) : child.source?.path;
        if (!target) throw new Error(tr(ctx, "vault.notFound", "File not found in vault", "库内未找到该文件"));
        ctx.ui.revealInFileTree?.(target);
      },
      async importFiles(files) {
        check();
        const report = parentHost.notice ? (error) => parentHost.notice(error?.message ?? String(error), true) : undefined;
        const result = await child.importFiles(files, report);
        check();
        return result;
      },
      async save(data, targetFormat = "canvas", as = false, notes = {}, automatic = false, options = {}) {
        if (automatic) return false;
        if (as || targetFormat !== "canvas") mainOnly(ctx);
        check();
        if (saving) {
          throw new Error(tr(ctx, "nested.saving", "Sub-canvas is saving, please wait", "子画布正在保存，请稍后再试"));
        }
        saving = true;
        try {
          return await child.save(data, "canvas", null, notes, options);
        } finally {
          saving = false;
        }
      },
    };
    for (const picker of ["pickPdf", "pickVaultFile"]) {
      if (typeof parentHost[picker] === "function") {
        host[picker] = (...args) => read(() => parentHost[picker](...args));
      }
    }
    const open = createMorzNestedHost(ctx, view, host, child, trail);
    host.openNested = async (next, childSignal) => {
      check();
      return open(next, childSignal ? AbortSignal.any([lifetime, childSignal]) : lifetime);
    };

    let recovered = false;
    function recover(data, notes = {}) {
      if (recovered || !data) return false;
      view.pushEmergencyDraft?.({
        path: child.source?.path ?? null,
        format: "canvas",
        board: structuredClone(data),
        notes: structuredClone(notes instanceof Map ? Object.fromEntries(notes) : notes),
      });
      recovered = true;
      return true;
    }
    function dispose(data, notes) {
      controller.abort();
      recover(data, notes);
    }
    return { identity, board, host, title, format, dispose, recover };
  };
}
