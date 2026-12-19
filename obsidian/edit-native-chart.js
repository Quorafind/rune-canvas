import { hostGlobal } from "../web/timers.js";
import { editEmbed } from "../web/embedded-editor.js";

const editing = new WeakSet();

function selectedChart(api) {
  // 原版 getViewSelectedElements(false) 仍会带上绑定文字，按实际选区判断。
  const selected = Object.entries(api.getAppState().selectedElementIds ?? {})
    .filter(([, active]) => active);
  const scene = api.getSceneElements();
  const element = selected.length === 1 && scene.find((el) => el.id === selected[0][0]);
  if (!element || element.isDeleted || element.type !== "image" || !element.fileId ||
      typeof element.customData?.mermaidText !== "string") {
    throw new Error("请在原版 Excalidraw 中单独选中一张保留 Mermaid 源码的图表");
  }
  if (element.locked) throw new Error("请先解锁选中的 Mermaid 图表");
  if (scene.some((el) => el !== element && !el.isDeleted && el.type === "image" && el.fileId === element.fileId)) {
    throw new Error("其他图像与所选图表共用文件标识，无法安全地单独更新预览");
  }
  return element;
}

function checkView(view, file, path, api, ea) {
  if (view.leaf?.view !== view || view.file !== file || file.path !== path ||
      view.app.vault.getFileByPath(path) !== file || !view.containerEl.isConnected ||
      ea.getExcalidrawAPI() !== api) {
    throw new Error("原版视图已切换或文件已移动，已取消图表更新");
  }
}

/** 仅提交选中的一个原版 image 元素，磁盘写入由原版视图管理。 */
export async function editNativeChart(view, signal) {
  if (signal?.aborted) return false;
  const file = view?.file;
  if (view?.getViewType?.() !== "excalidraw" || !file || !view.containerEl?.isConnected) {
    throw new Error("请先打开原版 Excalidraw 绘图");
  }
  const doc = view.containerEl.ownerDocument;
  if (editing.has(doc)) throw new Error("已有图表正在编辑");
  const ea = (doc.defaultView?.ExcalidrawAutomate ?? hostGlobal().ExcalidrawAutomate)?.getAPI?.(view);
  if (!ea) throw new Error("原版 Excalidraw 自动化接口不可用");
  editing.add(doc);
  let root;
  try {
    const api = ea.getExcalidrawAPI();
    if (!api?.getSceneElements || !api.getAppState) throw new Error("请等待原版绘图加载完成");
    const path = file.path;
    const vault = view.app.vault;
    checkView(view, file, path, api, ea);
    const initial = selectedChart(api);
    const original = JSON.stringify(initial);
    const source = initial.customData.mermaidText;
    const stamp = file.stat?.mtime;
    const before = await vault.read(file);
    if (signal?.aborted) return false;
    checkView(view, file, path, api, ea);
    if (file.stat?.mtime !== stamp || JSON.stringify(selectedChart(api)) !== original) {
      throw new Error("绘图在读取时发生变化，请重新选择后再试");
    }

    // 在原版所在窗口创建独立容器，复用 Rune 的局部样式，避免改动宿主或弹出窗口的主题。
    root = doc.createElement("div");
    root.className = "rc-studio rc-native-chart-editor";
    Object.assign(root.style, {
      position: "fixed", inset: "0", width: "100%", height: "100%",
      zIndex: "2147483646", background: "transparent", pointerEvents: "auto",
    });
    doc.body.append(root);
    const result = await editEmbed(root, { type: "mermaid", source }, {}, signal);
    if (signal?.aborted || !result || source === result.source) return false;
    if (result.type !== "mermaid" || typeof result.source !== "string" || !result.source.trim()) {
      throw new Error("Mermaid 源码无效");
    }
    checkView(view, file, path, api, ea);
    const current = await vault.read(file);
    if (signal?.aborted) return false;
    checkView(view, file, path, api, ea);
    if (before !== current) throw new Error("绘图文件在编辑期间发生变化，未覆盖文件。请重新打开图表核对");
    const latest = selectedChart(api);
    if (JSON.stringify(latest) !== original) throw new Error("所选图表在编辑期间已变化，请重新选择后再试");

    // 2.6.0 会在复制时递增版本和 nonce。禁用 copyImages，避免丢失或替换原图文件。
    ea.copyViewElementsToEAforEditing([latest], false);
    const copy = ea.getElement(latest.id);
    if (!copy || copy === latest || copy.fileId !== latest.fileId || copy.id !== latest.id) {
      throw new Error("无法安全复制所选图表");
    }
    copy.customData = { ...latest.customData, mermaidText: result.source };
    if (signal?.aborted) return false;
    // 明确让原版先设置 dirty，再由 TextFileView.save 写入，以免 React 更新前跳过保存。
    if (!await ea.addElementsToView(false, false, false, false)) throw new Error("原版未能应用图表修改");
    checkView(view, file, path, api, ea);
    const applied = api.getSceneElements().find((item) => item.id === latest.id);
    if (applied?.fileId !== latest.fileId || applied.customData?.mermaidText !== result.source) {
      throw new Error("原版未确认应用本次修改，请检查图表");
    }
    if (file.stat?.mtime !== stamp || signal?.aborted) {
      throw new Error("图表已交给原版，但保存前文件或视图发生变化，请核对后手动保存");
    }
    await view.save();
    // 原版 2.6.0 在忙碌时可能直接返回。不要静默宣称已写入，也不要强制二次覆盖。
    checkView(view, file, path, api, ea);
    if (await vault.read(file) === before) {
      throw new Error("图表已应用，但尚未确认原版写入文件，请在原版中保存");
    }
    return true;
  } finally {
    root?.remove();
    editing.delete(doc);
    ea.destroy?.();
  }
}
