import { finishRenderMath, loadMathJax, loadMermaid, renderMath } from "obsidian";
import { hostGlobal } from "../web/timers.js";

const svgNS = "http://www.w3.org/2000/svg";
const mathSize = 24;
const prefix = "rc-diagram-" + Math.random().toString(36).slice(2, 10);
let counter = 0;

function formulaSource(source) {
  for (const [open, close] of [["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]]) {
    if (source.startsWith(open) && source.endsWith(close) && source.length >= open.length + close.length) {
      source = source.slice(open.length, -close.length).trim();
      break;
    }
  }
  if (!source) throw new Error("公式不能为空");
  return source;
}

function parsePositiveNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  if (typeof value !== "string") return 0;
  const trimmed = value.trim();
  if (!trimmed || trimmed.endsWith("%")) return 0;
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function viewBoxSize(svg) {
  const viewBox = svg.getAttribute("viewBox");
  if (!viewBox) return { width: 0, height: 0 };
  const parts = viewBox.trim().split(/[\s,]+/).map(Number);
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
    return { width: parts[2], height: parts[3] };
  }
  return { width: 0, height: 0 };
}

function measureSvg(svg, width, height) {
  let w = parsePositiveNumber(width);
  let h = parsePositiveNumber(height);
  if (!(w > 0 && h > 0)) {
    const vb = viewBoxSize(svg);
    w = vb.width;
    h = vb.height;
  }
  if (!(w > 0 && h > 0)) {
    w = parsePositiveNumber(svg.getAttribute("width"));
    h = parsePositiveNumber(svg.getAttribute("height"));
  }
  return { width: w, height: h };
}

function parseSvgMarkup(doc, markup) {
  const Parser = doc.defaultView?.DOMParser ?? hostGlobal().DOMParser;
  if (typeof Parser !== "function") throw new Error("当前环境缺少 SVG 解析器");
  const parser = new Parser();
  const xmlDoc = parser.parseFromString(markup, "image/svg+xml");
  const xmlSvg = xmlDoc?.documentElement;
  if (xmlSvg && xmlSvg.localName === "svg" && xmlSvg.namespaceURI === svgNS &&
      !xmlDoc.querySelector?.("parsererror")) {
    return xmlSvg;
  }
  // 兼容旧版 Mermaid 在 foreignObject 内输出非自闭合 HTML 标签的情况。
  const htmlDoc = parser.parseFromString(markup, "text/html");
  const htmlSvg = htmlDoc?.body?.querySelector?.("svg") ?? htmlDoc?.querySelector?.("svg");
  if (htmlSvg && htmlSvg.localName === "svg") return htmlSvg;
  throw new Error("图表未生成有效 SVG");
}

function addClass(el, name) {
  if (el.classList?.add) {
    el.classList.add(name);
    return;
  }
  const existing = el.getAttribute("class")?.trim() ?? "";
  const classes = existing ? existing.split(/\s+/) : [];
  if (!classes.includes(name)) classes.push(name);
  el.setAttribute("class", classes.join(" "));
}

function measureMountedBox(doc, root, target) {
  root.setAttribute("data-measuring", "");
  doc.body.append(root);
  try {
    void target.offsetHeight;
    const rect = target.getBoundingClientRect?.();
    const width = Math.max(target.scrollWidth || 0, target.offsetWidth || 0, rect?.width || 0);
    const height = Math.max(target.scrollHeight || 0, target.offsetHeight || 0, rect?.height || 0);
    return { width, height };
  } finally {
    root.remove();
    root.removeAttribute("data-measuring");
  }
}

async function renderFormula(root, source) {
  const cleaned = formulaSource(source);
  await loadMathJax();
  if (typeof renderMath !== "function") {
    throw new Error("Obsidian 内置 MathJax 渲染器不可用");
  }
  const rendered = renderMath(cleaned, true);
  if (!rendered) throw new Error("公式未生成有效预览");
  if (typeof finishRenderMath === "function") await finishRenderMath();

  const merror = rendered.matches?.("mjx-merror, [data-mjx-error], .merror")
    ? rendered
    : rendered.querySelector?.("mjx-merror, [data-mjx-error], .merror");
  if (merror) {
    const detail = merror.getAttribute?.("data-mjx-error")
      || merror.getAttribute?.("title")
      || merror.textContent?.trim()
      || "语法错误";
    throw new Error(detail);
  }

  const doc = root.ownerDocument;
  const node = rendered.ownerDocument && rendered.ownerDocument !== doc && typeof doc.importNode === "function"
    ? doc.importNode(rendered, true)
    : rendered;
  const content = doc.createElement("div");
  content.className = "rc-diagram-formula";
  content.append(node);
  root.append(content);

  // 离开相机变换测一次排版；之后由容器查询尺寸自动等比缩放，无需重复渲染。
  root.setAttribute("data-measuring", "");
  root.style.setProperty("--rc-formula-size", mathSize + "px");
  doc.body.append(root);
  try {
    void content.offsetHeight;
    if (doc.fonts?.status === "loading") await doc.fonts.ready;
    const rect = content.getBoundingClientRect?.();
    const width = Math.max(content.scrollWidth || 0, content.offsetWidth || 0, rect?.width || 0);
    const height = Math.max(content.scrollHeight || 0, content.offsetHeight || 0, rect?.height || 0);
    if (!(width > 0 && height > 0)) throw new Error("无法测量公式尺寸");
    root.style.setProperty("--rc-math-x", mathSize * 100 / width + "cqw");
    root.style.setProperty("--rc-math-y", mathSize * 100 / height + "cqh");
    return { width: Math.ceil(width), height: Math.ceil(height) };
  } finally {
    root.remove();
    root.removeAttribute("data-measuring");
  }
}

async function renderMermaidEngine(doc, id, source) {
  const mermaid = await loadMermaid();
  const pele = doc.defaultView?.pele ?? hostGlobal().pele;
  // Obsidian 1.15+ 官方推荐在 loadMermaid() 解析后优先使用内置 Pele 引擎；
  // 旧版 Obsidian 或替换了 loadMermaid 的环境自动回退到 mermaid.render()，且绝不调用全局 initialize() 污染宿主配置。
  if (typeof pele?.render === "function") {
    const rendered = await pele.render(source);
    return typeof rendered === "string" ? { svg: rendered } : rendered;
  }
  if (!mermaid || typeof mermaid.render !== "function") {
    throw new Error("Obsidian 内置 Mermaid 渲染器不可用");
  }
  try {
    const rendered = await mermaid.render(id, source);
    return typeof rendered === "string" ? { svg: rendered } : rendered;
  } catch (error) {
    // 清理传统 Mermaid 渲染失败时可能残留在宿主文档中的临时节点。
    doc.getElementById?.(id)?.remove();
    doc.getElementById?.("d" + id)?.remove();
    throw error;
  }
}

async function renderChart(root, source) {
  const doc = root.ownerDocument;
  const id = prefix + "-" + (++counter).toString(36);
  const rendered = await renderMermaidEngine(doc, id, source);
  const markup = rendered?.svg;
  if (typeof markup !== "string" || !markup.trim()) {
    throw new Error("图表未生成有效 SVG");
  }

  const parsedSvg = parseSvgMarkup(doc, markup);
  for (const script of parsedSvg.querySelectorAll?.("script") ?? []) script.remove();

  const svg = typeof doc.importNode === "function" ? doc.importNode(parsedSvg, true) : parsedSvg;
  let { width, height } = measureSvg(svg, rendered?.width, rendered?.height);
  if (!(width > 0 && height > 0) && doc.body) {
    root.append(svg);
    const measured = measureMountedBox(doc, root, svg);
    width = measured.width;
    height = measured.height;
    svg.remove();
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("Mermaid 图表尺寸无效");
  }

  if (!svg.getAttribute("viewBox")) {
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  addClass(svg, "rc-diagram-svg");
  if (svg.style) {
    svg.style.maxWidth = "";
    svg.style.maxHeight = "";
  }
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  root.append(svg);
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

/**
 * Obsidian 插件端直接复用宿主内置的 MathJax 与 Mermaid/Pele 引擎。
 * 成功后一次性替换旧内容，返回未受画布相机影响的固有尺寸。
 */
export async function renderDiagram(parent, spec) {
  const { type, source } = spec ?? {};
  if (type !== "latex" && type !== "mermaid") throw new Error("未知的图形类型");
  if (typeof source !== "string" || !source.trim()) throw new Error("请输入公式或图表源码");
  const doc = parent.ownerDocument;
  const dark = Boolean(parent.closest?.(".theme-dark") || doc.body?.classList?.contains("theme-dark"));
  const root = doc.createElement("div");
  root.className = type === "mermaid" ? "rc-diagram mermaid" : "rc-diagram";
  root.setAttribute("data-kind", type);
  root.setAttribute("data-tone", dark ? "dark" : "light");
  root.dir = "ltr";
  try {
    const size = type === "latex"
      ? await renderFormula(root, source.trim())
      : await renderChart(root, source.trim());
    parent.replaceChildren(root);
    return size;
  } catch (error) {
    const kind = type === "latex" ? "公式" : "Mermaid 图表";
    throw new Error(kind + "渲染失败，" + String(error?.message ?? error).slice(0, 260), { cause: error });
  }
}
