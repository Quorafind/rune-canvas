import { loadMermaid } from "obsidian";

/** Obsidian 插件直接复用宿主官方内置的 Mermaid 引擎，无需重复打包 2.5+ MB 依赖。 */
export async function renderMermaidSvg(id, source, dark, _limits, font) {
  const mermaid = await loadMermaid();
  if (!mermaid || typeof mermaid.render !== "function") {
    throw new Error("Obsidian 内置 Mermaid 渲染器不可用");
  }
  mermaid.initialize?.({
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    theme: dark ? "dark" : "default",
    fontFamily: font,
  });
  const rendered = await mermaid.render(id, source);
  if (typeof rendered === "string") return { svg: rendered, hostManaged: true };
  return { ...rendered, hostManaged: true };
}
