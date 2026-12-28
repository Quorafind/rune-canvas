import { TFile } from "obsidian";
import { collectBacklinks } from "./backlinks.js";
import { buildBaseSampleTemplate, mountBase, openBase } from "./bases.js";
import { revealFileInExplorer } from "./context-menu.js";
import { hasCachedNativeNote, mountNativeNote } from "./native-note.js";
import { hasTemplaterSyntax, renderBaseTemplate } from "./templater.js";
import { VaultDocument, safePath } from "./vault.js";

const MAX_DEPTH = 5;
const closed = () => new DOMException("子画布已关闭或切换", "AbortError");

// Vault.read 不接受 AbortSignal。取消后立即释放等待者，延迟返回的结果不能复活已关闭的视图。
async function readUntil(task, signal) {
  let cancel;
  const stopped = new Promise((_, reject) => {
    cancel = () => reject(closed());
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([task, stopped]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function canvasPath(vault, file) {
  if (!(file instanceof TFile) || file.extension?.toLowerCase() !== "canvas" ||
      typeof file.getRealPath === "function" || (file.vault && file.vault !== vault)) {
    throw new Error("只能嵌入当前库内的 .canvas 文件");
  }
  const path = safePath(file.path, { allowDotDir: true });
  if (vault.getFileByPath(path) !== file) throw new Error("子画布已移动、删除或被替换");
  return path;
}

function mainOnly() {
  throw new Error("请从主画布打开文档后再执行此操作。子画布仅支持保存到原文件。");
}

export function nestedHost(view, parentHost, document = view.document, ancestry = []) {
  // 主宿主在文档载入前随编辑器创建，须到实际打开时才取得父文档；递归调用固定到子文档。
  const followView = arguments[2] === undefined;
  return async (node, signal) => {
    if (view.closed || signal?.aborted) throw closed();
    if (ancestry.length >= MAX_DEPTH) throw new Error("子画布最多嵌套 5 层");
    if (node?.type !== "file" || typeof node.file !== "string" || !/\.canvas$/i.test(node.file)) {
      throw new Error("请选择 .canvas 文件节点");
    }
    const { app, core } = view;
    const root = view.document;
    const parent = followView ? root : document;
    const source = parent.source;
    const ref = node.file;
    const file = parent.fileFor(ref);
    const identity = canvasPath(app.vault, file);
    const trail = [...ancestry, source?.path ?? null];
    if (trail.includes(identity)) throw new Error(`检测到画布循环引用，已停止打开 ${identity}`);

    const child = new VaultDocument(app, core, "canvas");
    const controller = new AbortController();
    const lifetime = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    function check() {
      if (lifetime.aborted || view.closed || view.document !== root || parent.source !== source) throw closed();
      if (canvasPath(app.vault, file) !== identity || parent.fileFor(ref) !== file) {
        throw new Error("子画布的引用目标已变化，请重新打开");
      }
    }
    async function read(action) {
      check();
      const result = await readUntil(action(), lifetime);
      check();
      return result;
    }

    const { board, title, format } = await read(() => child.read(file));
    check();
    const mounted = new Set();
    const baseSnapshots = new Map();
    const baseView = {
      app, document: child,
      addChild: (component) => view.addChild(component),
      removeChild: (component) => view.removeChild(component),
    };
    lifetime.addEventListener("abort", () => {
      for (const base of mounted) base.destroy();
      mounted.clear();
      baseSnapshots.clear();
    }, { once: true });

    let saving = false;
    const host = {
      title, format, saveWithNotes: true, nested: true, identity,
      resolveNodePath: (ref) => {
        try { return child.fileFor(ref)?.path ?? ref; } catch { return ref; }
      },
      preferences: { ...(view.plugin?.preferences ?? parentHost.preferences), saveMode: "manual" },
      notice: parentHost.notice,
      contextMenu: parentHost.contextMenu,
      openSettings: parentHost.openSettings,
      openQuickSettings: parentHost.openQuickSettings,
      resolveSaveConflict: parentHost.resolveSaveConflict,
      // 不继承父编辑器的 onChange、自动保存、文档切换或写入函数。
      open: async () => mainOnly(),
      new: async () => mainOnly(),
      openDroppedFiles: async () => mainOnly(),
      resolve: (path) => read(() => child.resolve(path)),
      readBinary: (path) => read(() => child.readBinary(path)),
      readText: (path, subpath) => read(() => child.readText(path, subpath)),
      writeCardClipboard: (payload, text) => parentHost.writeCardClipboard?.(payload, text),
      readCardClipboard: () => parentHost.readCardClipboard?.() ?? null,
      pdfPath(path) {
        check();
        return child.pdfResource(path).path;
      },
      mountBase(container, item, hooks) {
        check();
        const base = mountBase(baseView, container, item, {
          onData: (snap) => {
            baseSnapshots.set(item.id, snap);
            hooks?.onData?.(snap);
          },
        });
        mounted.add(base);
        return {
          ...base,
          destroy() {
            baseSnapshots.delete(item.id);
            if (mounted.delete(base)) base.destroy();
          },
        };
      },
      hasDynamicSyntax: (text) => hasTemplaterSyntax(text),
      sampleDynamicTemplate: (baseIds = []) =>
        buildBaseSampleTemplate((baseIds || []).map((id) => baseSnapshots.get(id)).find(Boolean) ?? null),
      renderDynamicCard: async (targetNode, rawText, baseIds = []) => {
        const snapshots = (baseIds || []).map((id) => baseSnapshots.get(id)).filter(Boolean);
        if (baseIds?.length && !snapshots.length) return null;
        const isMd = targetNode?.type === "file" && /\.(?:md|markdown)$/i.test(targetNode.file || "");
        const targetFile = isMd ? (child.fileFor?.(targetNode.file) ?? null) : null;
        try {
          return await renderBaseTemplate(app, rawText, snapshots, {
            targetFile,
            sourcePath: targetFile?.path || child.source?.path || "",
          });
        } catch (err) {
          const msg = (err instanceof Error ? err.message : String(err || "解析失败")).replace(/\r?\n/g, " ");
          return `> [!danger] 动态模板解析错误\n> \`${msg}\``;
        }
      },
      mountNote(container, item, initial, hooks, options) {
        check();
        const note = mountNativeNote(baseView, container, item, initial, hooks, options);
        if (!note) return null;
        mounted.add(note);
        return { ...note, destroy() { if (mounted.delete(note)) note.destroy(); } };
      },
      hasCachedNote(item, initial) {
        return hasCachedNativeNote(baseView, view.contentEl?.ownerDocument, item, initial);
      },
      revealFile: async (ref = null) => {
        check();
        const file = ref ? child.fileFor(ref) : child.source?.file;
        if (!file) throw new Error("库内未找到该文件");
        await revealFileInExplorer(view.app, file);
      },
      getBacklinks({ path = null, board = false } = {}) {
        check();
        const target = path ? child.fileFor(path) : board ? child.source?.file : null;
        if (!target) return { incoming: [], outgoing: [] };
        return collectBacklinks(
          app.metadataCache?.resolvedLinks || {},
          target.path,
          child.source?.path ?? ""
        );
      },
      openVaultPath: (path) => read(() => parentHost.openVaultPath(path)),
      openBase: (item) => read(() => openBase(baseView, item)),
      async importFiles(files) {
        check();
        const report = parentHost.notice ? (error) => parentHost.notice(error?.message ?? String(error)) : undefined;
        const result = await child.importFiles(files, report);
        check();
        return result;
      },
      async save(data, targetFormat = "canvas", as = false, notes = {}, automatic = false, options = {}) {
        if (automatic) return false;
        if (as || targetFormat !== "canvas") mainOnly();
        check();
        if (saving) throw new Error("子画布正在保存，请稍后再试");
        saving = true;
        try {
          // 固定原件，不接收外部目标路径。子文档自行预检关联笔记和原文，再通过 Vault.process 提交。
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
    const open = nestedHost(view, host, child, trail);
    host.openNested = async (next, childSignal) => {
      check();
      return open(next, childSignal ? AbortSignal.any([lifetime, childSignal]) : lifetime);
    };

    // 允许先中止渲染再移交草稿。仅保留一次快照，不因退出而自动写入库。
    let recovered = false;
    function recover(data, notes = {}) {
      if (recovered || !data) return false;
      view.plugin.drafts.push({
        document: child,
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
