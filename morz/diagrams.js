import { hostGlobal } from "../web/timers.js";
import { getMorzContext, tr } from "./context.js";

const svgNS = "http://www.w3.org/2000/svg";
const mathSize = 24;

function formulaSource(source, ctx) {
  let cleaned = source;
  for (const [open, close] of [["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]]) {
    if (cleaned.startsWith(open) && cleaned.endsWith(close) && cleaned.length >= open.length + close.length) {
      cleaned = cleaned.slice(open.length, -close.length).trim();
      break;
    }
  }
  if (!cleaned) {
    throw new Error(tr(ctx, "diagram.emptyFormula", "Formula cannot be empty", "公式不能为空"));
  }
  return cleaned;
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

function measureSvg(svg) {
  const vb = viewBoxSize(svg);
  if (vb.width > 0 && vb.height > 0) return vb;
  const w = parsePositiveNumber(svg.getAttribute("width"));
  const h = parsePositiveNumber(svg.getAttribute("height"));
  return { width: w, height: h };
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

function getParser(doc, ctx) {
  const Parser = doc.defaultView?.DOMParser ?? hostGlobal().DOMParser;
  if (typeof Parser !== "function") {
    throw new Error(tr(ctx, "diagram.noParser", "DOMParser is unavailable in this environment", "当前环境缺少 DOM 解析器"));
  }
  return new Parser();
}

function parseHtmlNodes(doc, html, ctx) {
  const parser = getParser(doc, ctx);
  const parsed = parser.parseFromString(html, "text/html");
  for (const script of parsed.querySelectorAll?.("script") ?? []) script.remove();
  const fragment = doc.createDocumentFragment();
  for (const child of Array.from(parsed.body?.childNodes ?? [])) {
    fragment.append(typeof doc.importNode === "function" ? doc.importNode(child, true) : child);
  }
  return fragment;
}

function parseSvgMarkup(doc, markup, ctx) {
  const parser = getParser(doc, ctx);
  const xmlDoc = parser.parseFromString(markup, "image/svg+xml");
  const xmlSvg = xmlDoc?.documentElement;
  if (xmlSvg && xmlSvg.localName === "svg" && xmlSvg.namespaceURI === svgNS &&
      !xmlDoc.querySelector?.("parsererror")) {
    return xmlSvg;
  }
  const htmlDoc = parser.parseFromString(markup, "text/html");
  const htmlSvg = htmlDoc?.body?.querySelector?.("svg") ?? htmlDoc?.querySelector?.("svg");
  if (htmlSvg && htmlSvg.localName === "svg") return htmlSvg;
  throw new Error(tr(ctx, "diagram.invalidSvg", "Diagram renderer did not return valid SVG", "图表未生成有效 SVG"));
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

async function renderFormula(root, source, ctx) {
  if (typeof ctx?.render?.math !== "function") {
    throw new Error(tr(ctx, "diagram.noMath", "Morz host math renderer requires v0.3.21+", "当前 Morz 宿主版本不支持公式渲染服务（需要 0.3.21+）"));
  }
  const cleaned = formulaSource(source, ctx);
  const html = await ctx.render.math(cleaned, { display: true, kind: "tex" });
  if (typeof html !== "string" || !html.trim()) {
    throw new Error(tr(ctx, "diagram.emptyPreview", "Formula returned empty preview", "公式未生成有效预览"));
  }
  const doc = root.ownerDocument;
  const content = doc.createElement("div");
  content.className = "rc-diagram-formula";
  content.append(parseHtmlNodes(doc, html, ctx));

  const merror = content.querySelector?.("mjx-merror, [data-mjx-error], .merror");
  if (merror) {
    const detail = merror.getAttribute?.("data-mjx-error")
      || merror.getAttribute?.("title")
      || merror.textContent?.trim()
      || tr(ctx, "diagram.syntaxError", "Syntax error", "语法错误");
    throw new Error(detail);
  }

  root.append(content);
  root.style.setProperty("--rc-formula-size", mathSize + "px");
  if (doc.body) {
    root.setAttribute("data-measuring", "");
    doc.body.append(root);
    try {
      void content.offsetHeight;
      if (doc.fonts?.status === "loading") await doc.fonts.ready;
      const rect = content.getBoundingClientRect?.();
      let width = Math.max(content.scrollWidth || 0, content.offsetWidth || 0, rect?.width || 0);
      let height = Math.max(content.scrollHeight || 0, content.offsetHeight || 0, rect?.height || 0);
      if (!(width > 0 && height > 0)) {
        const innerSvg = content.querySelector?.("svg");
        if (innerSvg) ({ width, height } = measureSvg(innerSvg));
      }
      if (!(width > 0 && height > 0)) {
        width = 240;
        height = 80;
      }
      root.style.setProperty("--rc-math-x", mathSize * 100 / width + "cqw");
      root.style.setProperty("--rc-math-y", mathSize * 100 / height + "cqh");
      return { width: Math.ceil(width), height: Math.ceil(height) };
    } finally {
      root.remove();
      root.removeAttribute("data-measuring");
    }
  }
  const innerSvg = content.querySelector?.("svg");
  const measured = innerSvg ? measureSvg(innerSvg) : { width: 0, height: 0 };
  const width = measured.width > 0 ? measured.width : 240;
  const height = measured.height > 0 ? measured.height : 80;
  root.style.setProperty("--rc-math-x", mathSize * 100 / width + "cqw");
  root.style.setProperty("--rc-math-y", mathSize * 100 / height + "cqh");
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

async function renderChart(root, source, ctx) {
  if (typeof ctx?.render?.diagram !== "function") {
    throw new Error(tr(ctx, "diagram.noDiagram", "Morz host diagram renderer requires v0.3.21+", "当前 Morz 宿主版本不支持图表渲染服务（需要 0.3.21+）"));
  }
  const markup = await ctx.render.diagram(source, { language: "mermaid" });
  if (typeof markup !== "string" || !markup.trim()) {
    throw new Error(tr(ctx, "diagram.invalidSvg", "Diagram renderer did not return valid SVG", "图表未生成有效 SVG"));
  }
  const doc = root.ownerDocument;
  const parsedSvg = parseSvgMarkup(doc, markup, ctx);
  for (const script of parsedSvg.querySelectorAll?.("script") ?? []) script.remove();

  const svg = typeof doc.importNode === "function" ? doc.importNode(parsedSvg, true) : parsedSvg;
  let { width, height } = measureSvg(svg);
  if (!(width > 0 && height > 0) && doc.body) {
    root.append(svg);
    const measured = measureMountedBox(doc, root, svg);
    width = measured.width;
    height = measured.height;
    svg.remove();
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(tr(ctx, "diagram.invalidSize", "Invalid Mermaid diagram dimensions", "Mermaid 图表尺寸无效"));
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
 * Morz 插件端复用宿主 ctx.render.math() 与 ctx.render.diagram()，无需打包 KaTeX / Mermaid。
 */
export async function renderDiagram(parent, spec) {
  const ctx = getMorzContext();
  const { type, source } = spec ?? {};
  if (type !== "latex" && type !== "mermaid") {
    throw new Error(tr(ctx, "diagram.unknownType", "Unknown diagram type", "未知的图形类型"));
  }
  if (typeof source !== "string" || !source.trim()) {
    throw new Error(tr(ctx, "diagram.emptySource", "Please enter formula or diagram source", "请输入公式或图表源码"));
  }
  const doc = parent.ownerDocument;
  const dark = Boolean(ctx?.theme?.isDark?.() ?? (parent.closest?.(".theme-dark") || doc.body?.classList?.contains("theme-dark")));
  const root = doc.createElement("div");
  root.className = type === "mermaid" ? "rc-diagram mermaid" : "rc-diagram";
  root.setAttribute("data-kind", type);
  root.setAttribute("data-tone", dark ? "dark" : "light");
  root.dir = "ltr";
  try {
    const size = type === "latex"
      ? await renderFormula(root, source.trim(), ctx)
      : await renderChart(root, source.trim(), ctx);
    parent.replaceChildren(root);
    return size;
  } catch (error) {
    const prefix = type === "latex"
      ? tr(ctx, "diagram.formulaFailed", "Formula render failed: ", "公式渲染失败，")
      : tr(ctx, "diagram.mermaidFailed", "Mermaid render failed: ", "Mermaid 图表渲染失败，");
    throw new Error(prefix + String(error?.message ?? error).slice(0, 260), { cause: error });
  }
}
