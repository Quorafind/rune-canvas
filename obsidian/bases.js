import { Component, MarkdownRenderer, TFile } from "obsidian";
import { safePath } from "./vault.js";

const enableBases = "请在 Obsidian 设置中启用 Bases（数据库）核心插件";

function resolveBase(view, node) {
  const { app, document } = view;
  if (app.embedRegistry?.isExtensionRegistered?.("base") === false ||
      (typeof app.internalPlugins?.getEnabledPluginById === "function" && !app.internalPlugins.getEnabledPluginById("bases"))) {
    throw new Error(enableBases);
  }
  if (typeof node?.file !== "string" || !/\.base$/i.test(node.file)) {
    throw new Error("请选择库内的 .base 文件");
  }
  const file = document.fileFor(node.file);
  if (!(file instanceof TFile) || file.extension?.toLowerCase() !== "base" ||
      typeof file.getRealPath === "function" || (file.vault && file.vault !== app.vault)) {
    throw new Error("只能打开当前库内的 Bases 文件");
  }
  const path = safePath(file.path);
  const source = document.source?.path ?? "";
  const subpath = node.subpath ?? "";
  if (typeof subpath !== "string" || (subpath && (!subpath.startsWith("#") || !subpath.slice(1).trim()))) {
    throw new Error("Bases 视图名须使用 #视图名 格式");
  }
  // 只能组成一个无别名的内部嵌入，拒绝额外闭合符、换行、HTML 和转义符。
  const hasUnsafe = (text) => /[[\]#|\\<>\u2028\u2029]/.test(text) || Array.from(text).some((ch) => ch.charCodeAt(0) < 32);
  const link = path + subpath;
  if (hasUnsafe(node.file.replaceAll("\\", "/")) || hasUnsafe(path) || hasUnsafe(subpath.slice(1)) ||
      link !== link.replaceAll("\u00a0", " ").trim().normalize("NFC")) {
    throw new Error("路径或视图名含有无法安全嵌入的字符");
  }
  if (app.vault.getFileByPath(path) !== file ||
      app.metadataCache.getFirstLinkpathDest(path, source) !== file) {
    throw new Error("Bases 链接与库内文件不一致，请核对路径后重新打开");
  }
  return { document, file, path, source, subpath, link };
}

/** 嵌入只随文件节点的挂载和销毁变化，平移、缩放、选择均由外部容器处理。 */
export function mountBase(view, parent, node) {
  const root = parent.ownerDocument.createElement("div");
  root.className = "rc-base-render";
  parent.append(root);
  let child, disposed = false;

  function release() {
    if (child) view.removeChild(child);
    child = null;
  }

  async function mount() {
    try {
      const { document, file, path, source, link } = resolveBase(view, node);
      child = view.addChild(new Component());
      // 让原生 Bases 负责表格编辑、空文件的默认视图、文件保存及外部修改监听。
      await MarkdownRenderer.render(view.app, "![[" + link + "]]", root, source, child);
      if (disposed) return;
      if (view.document !== document || view.app.vault.getFileByPath(path) !== file) {
        throw new Error("Bases 文件已移动或替换，请重新打开画布");
      }
      const embed = root.querySelector(".internal-embed.bases-embed");
      if (!embed) throw new Error(enableBases);
      if (embed.getAttribute("src") !== link) throw new Error("原生嵌入与指定的 Bases 链接不一致");
    } catch (error) {
      if (disposed) return;
      release();
      const message = parent.ownerDocument.createElement("div");
      message.className = "rc-base-message";
      message.textContent = error?.message ? "无法打开 Bases，" + error.message : "无法打开此 Bases 文件";
      root.replaceChildren(message);
    }
  }
  void mount();
  return {
    destroy() {
      if (disposed) return;
      disposed = true;
      release();
      root.remove();
    },
  };
}

export async function openBase(view, node) {
  const { file, subpath } = resolveBase(view, node);
  const options = { active: true };
  if (subpath) options.eState = { subpath };
  await view.app.workspace.getLeaf("tab").openFile(file, options);
}
