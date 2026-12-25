import { finishRenderMath, loadMathJax, loadMermaid, renderMath } from "obsidian";
import {
  FORMULA_BASE_SIZE,
  finalizeMountedSvg,
  parseSvgElement,
  stripFormulaDelimiters,
} from "../web/host/diagram-dom.js";
import { hostGlobal } from "../web/timers.js";

const prefix = "rc-diagram-" + Math.random().toString(36).slice(2, 10);
let counter = 0;

async function renderFormula(root, source) {
  const cleaned = stripFormulaDelimiters(source);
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
  root.style.setProperty("--rc-formula-size", FORMULA_BASE_SIZE + "px");
  doc.body.append(root);
  try {
    void content.offsetHeight;
    if (doc.fonts?.status === "loading") await doc.fonts.ready;
    const rect = content.getBoundingClientRect?.();
    const width = Math.max(content.scrollWidth || 0, content.offsetWidth || 0, rect?.width || 0);
    const height = Math.max(content.scrollHeight || 0, content.offsetHeight || 0, rect?.height || 0);
    if (!(width > 0 && height > 0)) throw new Error("无法测量公式尺寸");
    root.style.setProperty("--rc-math-x", FORMULA_BASE_SIZE * 100 / width + "cqw");
    root.style.setProperty("--rc-math-y", FORMULA_BASE_SIZE * 100 / height + "cqh");
    return { width: Math.ceil(width), height: Math.ceil(height) };
  } finally {
    root.remove();
    root.removeAttribute("data-measuring");
  }
}

async function renderMermaidEngine(doc, id, source) {
  const mermaid = await loadMermaid();
  const pele = doc.defaultView?.pele ?? hostGlobal().pele;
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
  const parsedSvg = parseSvgElement(doc, markup);
  return finalizeMountedSvg(doc, root, parsedSvg, {
    hintWidth: rendered?.width,
    hintHeight: rendered?.height,
  });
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
