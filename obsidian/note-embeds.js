import { vaultLink } from "./vault.js";

// 原生阅读视图与 Live Preview 都会挂载这一层。保留宿主的标题、缩略图、组件和点击处理器。
const SHELL = ".internal-embed.canvas-embed[src], .internal-embed.file-embed.mod-generic[src]";
const NOTE = ".markdown-preview-view, .markdown-reading-view, .markdown-source-view.is-live-preview";
const SKIP = ".rc-studio, .rc-note-frame, .canvas-wrapper, .canvas-node, .bases-embed, [data-type='canvas']";
const CLOSED = "[hidden], [aria-hidden='true'], .is-collapsed, details:not([open])";
const AFFECTS = SHELL + ", .rc-note-frame";

function relevant(change) {
  const target = change.target;
  if (target.closest?.(SKIP)) return false;
  if (target.matches?.(SHELL)) return true;
  if (change.type === "attributes") {
    return target.matches?.(".internal-embed") || !!target.querySelector?.(AFFECTS);
  }
  const contains = node => node.matches?.(AFFECTS) || !!node.querySelector?.(AFFECTS);
  return [...change.addedNodes, ...change.removedNodes].some(contains);
}

function dimensions(shell, frame) {
  // 只写入自己创建的子元素，宿主的 width、height 和样式保持原样。
  for (const key of ["width", "height"]) {
    const value = shell.getAttribute(key)?.trim();
    if (value && /^\d{1,5}(?:\.\d+)?(?:px|%)?$/.test(value) && parseFloat(value) > 0) {
      frame.style.setProperty("--rc-note-" + key, /^\d+(?:\.\d+)?$/.test(value) ? value + "px" : value);
    } else frame.style.removeProperty("--rc-note-" + key);
  }
}

function disposeRenderer(dispose) {
  if (typeof dispose !== "function") return;
  // 单个失效的第三方组件不应阻断其它嵌入的卸载。
  try { dispose(); } catch (error) { console.warn("Rune Canvas 预览清理失败", error); }
}

function release(job) {
  if (!job || job.signal.aborted) return;
  job.controller.abort();
  job.frame.remove();
  disposeRenderer(job.dispose);
}

function detach(shell, entry) {
  shell.classList.remove("rc-note-ready", "rc-note-host");
  release(entry.loading);
  release(entry.current);
}

function stage(plugin, shell, entry, render, valid) {
  const doc = shell.ownerDocument;
  const frame = doc.createElement("div");
  frame.className = "rc-note-frame";
  frame.setAttribute("contenteditable", "false");
  dimensions(shell, frame);
  const surface = doc.createElement("div");
  surface.className = "rc-note-surface";
  const open = doc.createElement("button");
  open.type = "button";
  open.className = "rc-note-open";
  open.textContent = "在 Rune Canvas 打开";
  open.setAttribute("aria-label", open.textContent + " · " + entry.file.name);
  frame.append(surface, open);
  shell.classList.add("rc-note-host");
  shell.append(frame);

  const controller = new AbortController();
  const job = { controller, signal: controller.signal, frame };
  entry.loading = job;
  // 只阻止落到预览内部的点击冒泡，保留原生标题和笔记滚动。
  for (const event of ["click", "auxclick", "dblclick", "mousedown", "pointerdown"]) {
    frame.addEventListener(event, e => e.stopPropagation());
  }
  open.addEventListener("click", async e => {
    e.preventDefault();
    if (job.signal.aborted || !valid()) return;
    try {
      await plugin.openTab(entry.file);
    } catch {
      if (!job.signal.aborted) open.textContent = "打开失败，点击重试";
    }
  });

  void (async () => {
    try {
      const dispose = await render(surface, entry.file, job.signal);
      if (job.signal.aborted) {
        disposeRenderer(dispose);
        return;
      }
      job.dispose = dispose;
      if (!valid() || entry.loading !== job || frame.parentElement !== shell) {
        release(job);
        return;
      }
      const old = entry.current;
      entry.current = job;
      entry.loading = null;
      frame.classList.add("is-ready");
      shell.classList.add("rc-note-ready");
      release(old);
    } catch {
      // 同一版本失败一次后等文件更新再重试，避免 DOM 变化触发失败循环。
      if (entry.loading !== job || job.signal.aborted) return;
      entry.loading = null;
      detach(shell, { current: entry.current, loading: job });
      entry.current = null;
      entry.failed = true;
    }
  })();
}

export function installNoteEmbeds(plugin, render) {
  const { app } = plugin;
  const { workspace, vault } = app;
  // 精简宿主或不支持销毁回调时，完全沿用原生视图。
  if (!plugin.register || !workspace.getLeavesOfType || !app.metadataCache?.getFirstLinkpathDest) return;
  const sources = new WeakMap(), versions = new WeakMap(), panes = new Map();
  let stopped = false, queued = false;
  const pending = new Set();
  function sourceFor(shell, view) {
    if (!shell.closest(NOTE) || shell.closest(SKIP) || shell.closest(CLOSED) ||
        shell.isConnected === false || shell.checkVisibility?.() === false) return null;
    const path = view.file?.path;
    if (!path || !/\.md$/i.test(path)) return null;
    // 嵌套笔记内的短链接以实际渲染的子笔记为准。没有明确来源则保留原生预览。
    const source = shell.parentElement?.closest(".markdown-embed") ? sources.get(shell) : path;
    const src = shell.getAttribute("src");
    const link = src?.split(/[|#]/, 1)[0].trim();
    if (!source || !link || !/\.canvas$/i.test(link)) return null;
    const file = vaultLink(app, link, source);
    if (file?.extension?.toLowerCase() !== "canvas" || (file.vault && file.vault !== vault)) return null;
    return { source, src, file, path: file.path, version: versions.get(file) };
  }

  function scan(pane) {
    const { root, view, entries } = pane;
    const found = new Set();
    for (const shell of root.querySelectorAll(SHELL)) {
      const match = sourceFor(shell, view);
      if (!match) continue;
      found.add(shell);
      let entry = entries.get(shell);
      const same = entry && entry.source === match.source && entry.file === match.file &&
        entry.src === match.src && entry.path === match.path;
      if (same && entry.version === match.version && (entry.failed ||
        (entry.loading ?? entry.current)?.frame.parentElement === shell)) {
        for (const job of [entry.current, entry.loading]) if (job) dimensions(shell, job.frame);
        continue;
      }
      if (same && entry.current?.frame.parentElement === shell) {
        release(entry.loading);
        entry.version = match.version;
      } else {
        if (entry) detach(shell, entry);
        entry = match;
        entries.set(shell, entry);
      }
      stage(plugin, shell, entry, render, () => {
        if (stopped || entries.get(shell) !== entry || !root.contains(shell)) return false;
        const now = sourceFor(shell, view);
        return now?.file === entry.file && now.source === entry.source && now.src === entry.src &&
          now.path === entry.path && now.version === entry.version;
      });
    }
    for (const [shell, entry] of entries) {
      if (found.has(shell)) continue;
      entries.delete(shell);
      detach(shell, entry);
    }
  }

  function enqueue(pane) {
    if (stopped) return;
    pending.add(pane);
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const pane of pending) if (panes.get(pane.root) === pane) scan(pane);
      pending.clear();
    });
  }

  function close(pane) {
    pane.observer.disconnect();
    panes.delete(pane.root);
    pending.delete(pane);
    for (const [shell, entry] of pane.entries) detach(shell, entry);
    pane.entries.clear();
  }

  function sync() {
    if (stopped) return;
    const active = new Set();
    for (const leaf of workspace.getLeavesOfType("markdown")) {
      const view = leaf.view, root = view?.contentEl;
      const Observer = root?.ownerDocument?.defaultView?.MutationObserver;
      if (!Observer || !root?.querySelectorAll || view.getViewType?.() !== "markdown") continue;
      active.add(root);
      let pane = panes.get(root);
      if (pane && pane.view !== view) { close(pane); pane = null; }
      if (!pane) {
        // 只监听该 Markdown 面板，忽略我们的预览内部变化。不扫描整个 document。
        const observer = new Observer(changes => { if (changes.some(relevant)) enqueue(pane); });
        pane = { root, view, observer, entries: new Map() };
        panes.set(root, pane);
        observer.observe(root, {
          subtree: true, childList: true, attributes: true,
          attributeFilter: ["src", "width", "height", "class", "hidden", "aria-hidden", "open", "style"],
        });
      }
      enqueue(pane);
    }
    for (const [root, pane] of panes) if (!active.has(root)) close(pane);
  }

  function destroy() {
    stopped = true;
    for (const pane of panes.values()) close(pane);
  }
  plugin.register(destroy);
  plugin.registerMarkdownPostProcessor?.((el, ctx) => {
    if (stopped || !ctx.sourcePath || el.closest?.(SKIP)) return;
    for (const shell of el.querySelectorAll(".internal-embed[src]")) {
      if (!/\.canvas(?:[|#]|$)/i.test(shell.getAttribute("src"))) continue;
      sources.set(shell, ctx.sourcePath);
      // 阅读视图可能复用已经加载的原生外壳，此时不一定会再次触发 DOM 变化。
      for (const pane of panes.values()) if (pane.root.contains(shell)) enqueue(pane);
    }
  });
  for (const event of ["layout-change", "file-open", "active-leaf-change"]) {
    plugin.registerEvent(workspace.on(event, sync));
  }
  plugin.registerEvent(workspace.on("css-change", () => {
    if (stopped) return;
    for (const pane of panes.values()) {
      for (const entry of pane.entries.values()) {
        if (typeof entry.current?.dispose?.refreshTheme === "function") {
          entry.current.dispose.refreshTheme();
        } else if (entry.file) {
          versions.set(entry.file, (versions.get(entry.file) ?? 0) + 1);
          enqueue(pane);
        }
      }
    }
  }));
  for (const event of ["modify", "create", "rename", "delete"]) {
    plugin.registerEvent(vault.on(event, file => {
      if (file?.extension?.toLowerCase() !== "canvas" && event !== "rename") return;
      if (event === "modify") {
        versions.set(file, (versions.get(file) ?? 0) + 1);
        for (const pane of panes.values()) {
          if ([...pane.entries.values()].some(entry => entry.file === file)) enqueue(pane);
        }
      } else sync();
    }));
  }
  workspace.onLayoutReady?.(sync);
  sync();
  return destroy;
}
