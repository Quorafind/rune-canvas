import { ItemView, Menu, Notice } from "obsidian";
import { canInsert, isBoard, safePath } from "./vault.js";

const RUNE = "rune-canvas";
const CANVAS = "canvas";

function invoke(action) {
  return async () => {
    try {
      await action();
    } catch (error) {
      new Notice(error?.message ?? String(error));
    }
  };
}

// 只为 Rune 自己的画布创建新菜单。宿主已有的菜单走 installCanvasMenus 追加入口。
export function showCanvasMenu(app, event, items) {
  const menu = new Menu();
  let populated = false;
  let separator = false;
  for (const item of items) {
    if (!item) {
      separator = populated;
      continue;
    }
    if (separator) menu.addSeparator();
    separator = false;
    menu.addItem((row) => {
      row.setTitle(item.title).setIcon(item.icon);
      if (item.danger) row.setWarning(true);
      if (item.disabled) row.setDisabled(true);
      else row.onClick(invoke(item.run));
    });
    populated = true;
  }
  if (populated) {
    event.preventDefault();
    menu.showAtMouseEvent(event);
  }
  return menu;
}

export function installCanvasMenus(plugin) {
  const { app } = plugin;
  const { workspace, vault } = app;
  const registered = new WeakSet();
  const listen = (name, callback) => plugin.registerEvent(workspace.on(name, callback));
  const current = () => {
    const view = workspace.getActiveViewOfType(ItemView);
    return view?.getViewType() === RUNE && view.isReady() ? view : null;
  };

  // 1.16.1 的同一菜单可能先收到节点事件，再收到卡片所引用文件的 file-menu。
  // 标签栏也会先后触发 file-menu 和 leaf-menu。优先采用画布自身的文件，每个菜单只追加一次。
  function append(menu, file, section, target = null) {
    if (!menu?.addItem || registered.has(menu)) return;
    const path = file.path;
    const document = target?.document;
    registered.add(menu);
    menu.addItem((row) => {
      row.setSection?.(section);
      row.setTitle(target ? "插入当前画布" : "用 Rune Canvas 打开")
        .setIcon(target ? "paperclip" : "layout-dashboard")
        .onClick(invoke(async () => {
          if (file.path !== path || vault.getFileByPath(safePath(path)) !== file) {
            throw new Error("文件已移动或删除，请重新选择");
          }
          if (!target) {
            await plugin.openTab(file);
            return;
          }
          if (current() !== target || target.document !== document || !canInsert(file, app)) {
            throw new Error("当前画布或文件已变化，请重新选择");
          }
          target.studio.insertFiles([{ file: path }]);
        }));
    });
  }

  function openCanvas(menu, view, section) {
    if (view?.getViewType?.() !== CANVAS) return;
    const file = view.file;
    if (isBoard(file, app) && file.extension.toLowerCase() === CANVAS) append(menu, file, section);
  }

  listen("file-menu", (menu, file, source, leaf) => {
    if (leaf?.view?.getViewType?.() === RUNE &&
        ["tab-header", "more-options", "sidebar-context-menu"].includes(source)) return;
    if (isBoard(file, app)) append(menu, file, "action");
    else if (canInsert(file, app)) {
      const target = current();
      if (target) append(menu, file, "action", target);
    }
  });
  // 以下事件来自内置 Canvas 和标签菜单，未列入公开类型声明。只读取已知视图，
  // 不接管悬空连线的建卡菜单，也不依赖活动文件猜测右键所属的分栏。
  listen("canvas:selection-menu", (menu, canvas) => openCanvas(menu, canvas?.view, "selection"));
  listen("canvas:node-menu", (menu, node) => openCanvas(menu, node?.canvas?.view, "canvas"));
  listen("canvas:edge-menu", (menu, edge) => openCanvas(menu, edge?.canvas?.view, "canvas"));
  listen("leaf-menu", (menu, leaf) => openCanvas(menu, leaf?.view, "action"));
}
