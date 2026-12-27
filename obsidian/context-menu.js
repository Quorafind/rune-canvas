import { ItemView, Menu, Notice } from "obsidian";
import { buildFolderDropMenu, categorizeFiles, collectFolderFiles, isVaultFolder } from "./drop-menu.js";
import { RUNE_ICON_ID } from "./icon.js";
import { canInsert, isBoard, safePath } from "./vault.js";

const RUNE = "rune-canvas";
const CANVAS = "canvas";
const OBSIDIAN_ICON_FALLBACK = {
  "edge-curve": "spline",
  "edge-straight": "minus",
  "edge-elbow": "corner-down-right",
  "edge-wavy": "waves",
  "edge-dash-solid": "minus",
  "edge-dash-dashed": "ellipsis",
  "edge-dash-dotted": "more-horizontal",
  "edge-thick": "equal",
  "edge-thicker": "menu",
  minimap: "map",
};
const resolveObsidianIcon = (name) => OBSIDIAN_ICON_FALLBACK[name] || name;

function invoke(action) {
  return async () => {
    try {
      await action();
    } catch (error) {
      new Notice(error?.message ?? String(error));
    }
  };
}

/** 在 Obsidian 左侧文件列表中展开并高亮指定文件。 */
export async function revealFileInExplorer(app, file) {
  if (!file) throw new Error("当前画布尚未保存到库内文件");
  const leaves = app.workspace.getLeavesOfType?.("file-explorer") ?? [];
  let leaf = leaves[0];
  if (!leaf && typeof app.workspace.getLeftLeaf === "function") {
    leaf = app.workspace.getLeftLeaf(false);
    if (leaf) await leaf.setViewState({ type: "file-explorer", active: true });
  }
  if (!leaf?.view || typeof leaf.view.revealInFolder !== "function") {
    throw new Error("未找到可用的文件列表视图，请先启用核心插件“文件列表”");
  }
  await app.workspace.revealLeaf?.(leaf);
  leaf.view.revealInFolder(file);
}

/**
 * 递归填充 Obsidian 原生菜单；包含 submenu 的项优先调用原生 MenuItem.setSubmenu()，
 * 不支持 setSubmenu 的环境自动降级为带分组标题的平铺项。
 */
export function populateMenu(menu, items, section = null) {
  let populated = false;
  let separator = false;
  for (const item of items) {
    if (!item) {
      separator = populated;
      continue;
    }
    if (Array.isArray(item.submenu)) {
      const hasContent = item.submenu.some(Boolean);
      if (!hasContent) continue;
      if (separator) menu.addSeparator();
      separator = false;
      let usedSubmenu = false;
      menu.addItem((row) => {
        if (section) row.setSection?.(section);
        row.setTitle(item.title).setIcon(resolveObsidianIcon(item.icon));
        if (typeof row.setSubmenu === "function") {
          const sub = row.setSubmenu();
          if (sub?.addItem) {
            populateMenu(sub, item.submenu);
            usedSubmenu = true;
            return;
          }
        }
        row.setIsLabel?.(true);
        if (!row.setIsLabel) row.setDisabled?.(true);
      });
      if (!usedSubmenu) {
        populateMenu(menu, item.submenu, section);
      }
      populated = true;
      continue;
    }
    if (separator) menu.addSeparator();
    separator = false;
    menu.addItem((row) => {
      if (section) row.setSection?.(section);
      row.setTitle(item.title).setIcon(resolveObsidianIcon(item.icon));
      if (item.danger) row.setWarning(true);
      if (item.disabled) row.setDisabled(true);
      else if (typeof item.run === "function") row.onClick(invoke(item.run));
    });
    populated = true;
  }
  return populated;
}

// 只为 Rune 自己的画布创建新菜单。宿主已有的菜单走 installCanvasMenus 追加入口。
export function showCanvasMenu(app, event, items, onClose) {
  const menu = new Menu();
  if (typeof menu?.addItem !== "function") {
    onClose?.();
    return null;
  }
  if (populateMenu(menu, items)) {
    event?.preventDefault?.();
    if (typeof onClose === "function") menu.onHide?.(onClose);
    if (event?.type === "contextmenu" || typeof menu.showAtPosition !== "function") {
      menu.showAtMouseEvent(event);
    } else if (Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)) {
      menu.showAtPosition({ x: event.clientX, y: event.clientY });
    } else {
      menu.showAtMouseEvent(event);
    }
  } else {
    onClose?.();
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

  function makeOpenItem(file, path) {
    return {
      title: "用 Rune Canvas 打开",
      icon: RUNE_ICON_ID,
      run: async () => {
        if (file.path !== path || vault.getFileByPath(safePath(path)) !== file) {
          throw new Error("文件已移动或删除，请重新选择");
        }
        await plugin.openTab(file);
      },
    };
  }

  function makeInsertItem(file, path, target, label = "插入当前画布") {
    const document = target.document;
    return {
      title: label,
      icon: "paperclip",
      run: async () => {
        if (file.path !== path || vault.getFileByPath(safePath(path)) !== file) {
          throw new Error("文件已移动或删除，请重新选择");
        }
        if (current() !== target || target.document !== document || !canInsert(file, app)) {
          throw new Error("当前画布或文件已变化，请重新选择");
        }
        target.studio.insertFiles([{ file: path }]);
      },
    };
  }

  // 1.16.1 的同一菜单可能先收到节点事件，再收到卡片所引用文件的 file-menu。
  // 标签栏也会先后触发 file-menu 和 leaf-menu。优先采用画布自身的文件，每个菜单只追加一次。
  function append(menu, file, section, target = null, dual = false) {
    if (!menu?.addItem || registered.has(menu)) return;
    const path = file.path;
    registered.add(menu);
    if (dual && target) {
      populateMenu(menu, [{
        title: "Rune Canvas",
        icon: RUNE_ICON_ID,
        submenu: [
          makeOpenItem(file, path),
          makeInsertItem(file, path, target, "作为子画布插入当前画布"),
        ],
      }], section);
      return;
    }
    populateMenu(menu, [target ? makeInsertItem(file, path, target) : makeOpenItem(file, path)], section);
  }

  function openCanvas(menu, view, section) {
    if (view?.getViewType?.() !== CANVAS) return;
    const file = view.file;
    if (isBoard(file, app) && file.extension.toLowerCase() === CANVAS) append(menu, file, section);
  }

  listen("file-menu", (menu, file, source, leaf) => {
    if (leaf?.view?.getViewType?.() === RUNE &&
        ["tab-header", "more-options", "sidebar-context-menu"].includes(source)) return;
    const target = current();
    if (isVaultFolder(file) && target) {
      if (!menu?.addItem || registered.has(menu)) return;
      const currentFile = target.document?.source?.file ?? null;
      const folderMenu = buildFolderDropMenu(
        {
          folders: [file],
          direct: categorizeFiles(collectFolderFiles([file], app, { recursive: false, excludeFile: currentFile }), app),
          recursive: categorizeFiles(collectFolderFiles([file], app, { recursive: true, excludeFile: currentFile }), app),
          defaultGroupMode: plugin.preferences?.dropGroupMode ?? "folder",
        },
        (chosen, opts) => {
          if (current() !== target || !chosen.length) return;
          const attachments = chosen.map((f) => ({ file: f.path }));
          target.studio.insertFiles(attachments, undefined, undefined, undefined, {
            sourceKind: "folder",
            ...opts,
          });
        },
      );
      if (folderMenu.empty) return;
      registered.add(menu);
      populateMenu(menu, [{
        title: "插入文件夹到当前画布",
        icon: "folder-open",
        submenu: folderMenu.items,
      }], "action");
      return;
    }
    if (isBoard(file, app)) {
      const canEmbedSubcanvas = Boolean(
        target &&
        source === "file-explorer-context-menu" &&
        target.document?.source?.file !== file &&
        file.extension?.toLowerCase() === CANVAS &&
        canInsert(file, app)
      );
      append(menu, file, "action", canEmbedSubcanvas ? target : null, canEmbedSubcanvas);
    } else if (canInsert(file, app) && target) {
      append(menu, file, "action", target);
    }
  });
  // 以下事件来自内置 Canvas 和标签菜单，未列入公开类型声明。只读取已知视图，
  // 不接管悬空连线的建卡菜单，也不依赖活动文件猜测右键所属的分栏。
  listen("canvas:selection-menu", (menu, canvas) => openCanvas(menu, canvas?.view, "selection"));
  listen("canvas:node-menu", (menu, node) => openCanvas(menu, node?.canvas?.view, "canvas"));
  listen("canvas:edge-menu", (menu, edge) => openCanvas(menu, edge?.canvas?.view, "canvas"));
  listen("leaf-menu", (menu, leaf) => openCanvas(menu, leaf?.view, "action"));
}
