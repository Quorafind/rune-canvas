import {
  FORMULA_BASE_SIZE,
  finalizeMountedSvg,
  measureSvgDimensions,
  parseSanitizedHtmlFragment,
  parseSvgElement,
  stripFormulaDelimiters,
} from "../web/host/diagram-dom.js";
import { getMorzContext, tr } from "./context.js";

async function renderFormula(root, source, ctx) {
  if (typeof ctx?.render?.math !== "function") {
    throw new Error(tr(ctx, "diagram.noMath", "Morz host math renderer requires v0.3.21+", "当前 Morz 宿主版本不支持公式渲染服务（需要 0.3.21+）"));
  }
  const cleaned = stripFormulaDelimiters(source, tr(ctx, "diagram.emptyFormula", "Formula cannot be empty", "公式不能为空"));
  const html = await ctx.render.math(cleaned, { display: true, kind: "tex" });
  if (typeof html !== "string" || !html.trim()) {
    throw new Error(tr(ctx, "diagram.emptyPreview", "Formula returned empty preview", "公式未生成有效预览"));
  }
  const doc = root.ownerDocument;
  const content = doc.createElement("div");
  content.className = "rc-diagram-formula";
  content.append(parseSanitizedHtmlFragment(doc, html, tr(ctx, "diagram.noParser", "DOMParser is unavailable in this environment", "当前环境缺少 DOM 解析器")));

  const merror = content.querySelector?.("mjx-merror, [data-mjx-error], .merror");
  if (merror) {
    const detail = merror.getAttribute?.("data-mjx-error")
      || merror.getAttribute?.("title")
      || merror.textContent?.trim()
      || tr(ctx, "diagram.syntaxError", "Syntax error", "语法错误");
    throw new Error(detail);
  }

  root.append(content);
  root.style.setProperty("--rc-formula-size", FORMULA_BASE_SIZE + "px");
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
        if (innerSvg) ({ width, height } = measureSvgDimensions(innerSvg));
      }
      if (!(width > 0 && height > 0)) {
        width = 240;
        height = 80;
      }
      root.style.setProperty("--rc-math-x", FORMULA_BASE_SIZE * 100 / width + "cqw");
      root.style.setProperty("--rc-math-y", FORMULA_BASE_SIZE * 100 / height + "cqh");
      return { width: Math.ceil(width), height: Math.ceil(height) };
    } finally {
      root.remove();
      root.removeAttribute("data-measuring");
    }
  }
  const innerSvg = content.querySelector?.("svg");
  const measured = innerSvg ? measureSvgDimensions(innerSvg) : { width: 0, height: 0 };
  const width = measured.width > 0 ? measured.width : 240;
  const height = measured.height > 0 ? measured.height : 80;
  root.style.setProperty("--rc-math-x", FORMULA_BASE_SIZE * 100 / width + "cqw");
  root.style.setProperty("--rc-math-y", FORMULA_BASE_SIZE * 100 / height + "cqh");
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
  const parsedSvg = parseSvgElement(doc, markup, {
    unavailableMessage: tr(ctx, "diagram.noParser", "DOMParser is unavailable in this environment", "当前环境缺少 DOM 解析器"),
    invalidMessage: tr(ctx, "diagram.invalidSvg", "Diagram renderer did not return valid SVG", "图表未生成有效 SVG"),
  });
  return finalizeMountedSvg(doc, root, parsedSvg, {
    invalidSizeMessage: tr(ctx, "diagram.invalidSize", "Invalid Mermaid diagram dimensions", "Mermaid 图表尺寸无效"),
  });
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
