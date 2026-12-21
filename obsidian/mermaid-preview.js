import { renderDiagram } from "../web/diagrams.js";
import { delayCall, hostGlobal, stopDelay } from "../web/timers.js";

// 脱离宿主文档的 data:image/svg+xml 无法访问外部样式表。
// 当 Obsidian 内置引擎（如 Pele）使用 CSS 变量配色时，将已解析的变量值内联到离屏 SVG 根节点。
export function inlineSvgCssVars(doc, svg, containerClass = "rc-diagram mermaid") {
  const win = doc?.defaultView;
  if (!win?.getComputedStyle || !win?.XMLSerializer || !doc?.body) return;
  const xml = new win.XMLSerializer().serializeToString(svg);
  const queue = [];
  const seen = new Set();
  const collect = (text) => {
    for (const match of text.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
      if (!seen.has(match[1]) && seen.size < 64) {
        seen.add(match[1]);
        queue.push(match[1]);
      }
    }
  };
  collect(xml);
  if (!queue.length) return;
  const probe = doc.createElement("div");
  probe.className = containerClass;
  probe.setAttribute("data-measuring", "");
  if (doc.body.classList?.contains("theme-dark")) probe.setAttribute("data-tone", "dark");
  doc.body.append(probe);
  try {
    const computed = win.getComputedStyle(probe);
    const decls = [];
    for (let i = 0; i < queue.length; i++) {
      const name = queue[i];
      const value = computed.getPropertyValue(name)?.trim();
      if (!value) continue;
      decls.push(`${name}:${value}`);
      collect(value);
    }
    if (decls.length) {
      const existing = svg.getAttribute("style")?.trim() || "";
      const prefix = existing ? (existing.endsWith(";") ? existing : existing + ";") : "";
      svg.setAttribute("style", prefix + decls.join(";"));
    }
  } finally {
    probe.remove();
  }
}

// 复用画布相同的 Mermaid 渲染管线。原版把 SVG 作为图片解码，必须保留固有宽高与已解析主题变量。
async function preview(doc, source, ratio) {
  const holder = doc.createElement("div");
  const size = await renderDiagram(holder, { type: "mermaid", source });
  const svg = holder.querySelector("svg");
  // 原版把整张位图拉伸到图元的尺寸，故使用相同宽高比的 SVG 画板，
  // viewBox 内的内容保持等比居中。缩放只由原版处理。
  const scale = ratio || size.width / size.height;
  const height = Math.max(1, Math.min(2048, 2048 / scale));
  svg.setAttribute("width", Math.max(1, Math.round(height * scale)));
  svg.setAttribute("height", Math.round(height));
  inlineSvgCssVars(doc, svg, holder.firstElementChild?.className || "rc-diagram mermaid");
  const xml = new doc.defaultView.XMLSerializer().serializeToString(svg);
  const bytes = new TextEncoder().encode(xml);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return "data:image/svg+xml;base64," + btoa(binary);
}

function diagrams(api, ratios) {
  const sources = new Map();
  for (const el of api.getSceneElements()) {
    const source = el.customData?.mermaidText;
    if (el.isDeleted || el.type !== "image" || typeof el.fileId !== "string" || !el.fileId) continue;
    const ratio = el.width / el.height;
    if (ratios && Number.isFinite(ratio) && ratio > 0 && !el.crop)
      ratios.set(el.fileId, Math.min(128, Math.max(1 / 128, +ratio.toFixed(4))));
    // 混用同一 fileId 的冲突图片交给原版，防止一张图覆盖另一张。
    const previous = sources.get(el.fileId);
    sources.set(el.fileId, typeof source === "string" && (!sources.has(el.fileId) || previous === source)
      ? source : null);
  }
  return sources;
}

// 2.6.0 调用的 getDiagramFromText 在部分 Obsidian 版本里已经不存在。
// 只补当前原版视图的图片缓存，不改 scene、库文件、全局 Mermaid 或其他插件。
export function createPreviewBridge(render = preview) {
  const supplied = new WeakMap();
  let ticket = 0, timer, off, hostDoc = null;
  function cancel() {
    ++ticket;
    stopDelay(hostDoc, timer);
    if (typeof off === "function") off();
    off = null;
  }
  async function fill(api, doc, valid) {
    if (!api?.getSceneElements || !api.getFiles || !api.addFiles) return;
    let memo = supplied.get(api);
    if (!memo) supplied.set(api, memo = new Map());
    const ratios = new Map(), before = diagrams(api, ratios);
    for (const id of memo.keys()) if (!before.has(id)) memo.delete(id);
    const tone = doc?.body?.classList?.contains("theme-dark") ? "dark" : "light";
    const available = api.getFiles();
    const missing = (file, old, src, ratio) => !file?.dataURL ||
      (old && file.dataURL === old.url && (old.source !== src || old.ratio !== ratio || old.tone !== tone));
    const batch = new Map();
    for (const [id, source] of before) {
      if (!valid()) return;
      const ratio = ratios.get(id);
      if (!source || !missing(available[id], memo.get(id), source, ratio)) continue;
      try {
        const url = await render(doc, source, ratio);
        batch.set(id, { url, source, ratio, tone });
      } catch {
        // 无效语法也保留原图元，仍可在 Rune 中修正。
      }
    }
    if (!batch.size || !valid()) return;
    const sizes = new Map(), fresh = diagrams(api, sizes), files = api.getFiles(), images = [];
    for (const [id, data] of batch) {
      if (fresh.get(id) !== data.source || sizes.get(id) !== data.ratio ||
          !missing(files[id], memo.get(id), data.source, data.ratio)) continue;
      images.push({ id, dataURL: data.url, mimeType: "image/svg+xml", created: Date.now() });
    }
    if (images.length) {
      api.addFiles(images);
      for (const image of images) memo.set(image.id, batch.get(image.id));
    }
  }

  function schedule(leaf) {
    cancel();
    if (!["excalidraw", "excalidraw-loading"].includes(leaf?.view?.getViewType?.())) return;
    hostDoc = leaf?.view?.containerEl?.ownerDocument ?? null;
    const serial = ticket;
    const probe = async (remaining) => {
      if (serial !== ticket) return;
      const view = leaf.view, file = view.file;
      let ea;
      try {
        if (view.getViewType() === "excalidraw" && file && view.containerEl?.isConnected) {
          const doc = view.containerEl.ownerDocument;
          ea = (doc?.defaultView?.ExcalidrawAutomate ?? hostGlobal().ExcalidrawAutomate)?.getAPI?.(view);
          const api = ea?.getExcalidrawAPI?.();
          if (api?.getSceneElements && (api.onChange || api.getSceneElements().length)) {
            const valid = () => serial === ticket && leaf.view === view && view.file === file &&
              view.containerEl.isConnected;
            const update = () => {
              if (valid()) fill(api, doc, valid).catch(() => {});
            };
            // 相机平移也能触发 onChange。手势结束后才检查一次，不在每帧扫描图元。
            off = api.onChange?.(() => {
              if (!valid()) return;
              stopDelay(doc, timer);
              timer = delayCall(doc, update, 350);
            });
            update();
            return;
          }
        }
      } catch {
        // 视图分两步加载，尚未就绪时 API 可能暂不可用。
      } finally {
        ea?.destroy?.();
      }
      if (serial === ticket && remaining > 0) timer = delayCall(hostDoc, probe, 350, remaining - 1);
    };
    timer = delayCall(hostDoc, probe, 450, 12);
  }
  return { schedule, cancel, fill };
}
