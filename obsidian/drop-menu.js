import { SYSTEM_DOT_DIRS, classifyInsertablePath } from "../web/host/vault-common.js";
import { canInsert, isBoard, safePath } from "./vault.js";

/** 判断对象是否为 Obsidian 库内文件夹（TFolder 兼容 duck-typing）。 */
export function isVaultFolder(item) {
  return Boolean(item && Array.isArray(item.children) && typeof item.path === "string");
}

function isHiddenVaultPath(path) {
  return String(path || "")
    .replaceAll("\\", "/")
    .split("/")
    .some((seg) => SYSTEM_DOT_DIRS.test(seg));
}

function isValidVaultFile(app, file) {
  if (!file || typeof file.path !== "string" || typeof file.getRealPath === "function") return false;
  try {
    return app?.vault?.getFileByPath?.(safePath(file.path, { allowDotDir: true })) === file;
  } catch {
    return false;
  }
}

/**
 * 收集文件夹内可插入画布的文件（排除隐藏系统目录与当前画布自身）。
 */
export function collectFolderFiles(folders, app, { recursive = false, excludeFile = null } = {}) {
  const seen = new Set();
  const out = [];
  const stack = [...(folders || [])].filter(isVaultFolder).reverse();

  while (stack.length) {
    const folder = stack.pop();
    if (!folder || isHiddenVaultPath(folder.path)) continue;
    const children = Array.isArray(folder.children) ? folder.children : [];
    for (const child of children) {
      if (isVaultFolder(child)) {
        if (recursive && !isHiddenVaultPath(child.path)) stack.push(child);
        continue;
      }
      if (!child || child === excludeFile || seen.has(child.path)) continue;
      if (!isValidVaultFile(app, child) || !canInsert(child, app)) continue;
      seen.add(child.path);
      out.push(child);
    }
  }

  out.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }));
  return out;
}

/**
 * 按「笔记 / 图片 / 其他媒体与文档」三类统计文件构成。
 */
export function categorizeFiles(files, app) {
  const notes = [];
  const images = [];
  const others = [];
  const all = [];
  const seen = new Set();
  for (const file of files || []) {
    const key = file?.path || file?.name;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    all.push(file);
    const kind = app && isBoard(file, app) ? "other" : classifyInsertablePath(key);
    if (kind === "note") notes.push(file);
    else if (kind === "image") images.push(file);
    else others.push(file);
  }
  const categoryCount = Number(notes.length > 0) + Number(images.length > 0) + Number(others.length > 0);
  return { notes, images, others, all, categoryCount };
}

/**
 * 构建拖入文件夹时弹出的 Obsidian 原生询问菜单。
 * 文件夹拖入始终弹出菜单，按实际存在的类别动态生成选项，含子目录时提供子菜单。
 */
export function buildFolderDropMenu(
  { folders = [], direct, recursive, defaultGroupMode = "folder" },
  onChoose,
) {
  const rec = recursive || { notes: [], images: [], others: [], all: [], categoryCount: 0 };
  const dir = direct || { notes: [], images: [], others: [], all: [], categoryCount: 0 };
  if (!rec.all.length) {
    return { empty: true, items: [], folderLabel: "" };
  }
  const firstFolder = folders[0];
  const baseName = firstFolder?.name || firstFolder?.path?.split("/").filter(Boolean).pop() || "文件夹";
  const folderLabel = folders.length > 1 ? `${baseName} 等 ${folders.length} 个文件夹` : baseName;

  const makeCategoryItems = (scope, suffix = "") => {
    const list = [];
    if (scope.notes.length > 0) {
      list.push({
        title: `插入所有笔记${suffix} (${scope.notes.length})`,
        icon: "file-text",
        run: () => onChoose(scope.notes, { groupLabel: folderLabel }),
      });
    }
    if (scope.images.length > 0) {
      list.push({
        title: `插入所有图片${suffix} (${scope.images.length})`,
        icon: "image",
        run: () => onChoose(scope.images, { groupLabel: folderLabel }),
      });
    }
    if (scope.others.length > 0) {
      list.push({
        title: `插入其他媒体与文档${suffix} (${scope.others.length})`,
        icon: "file",
        run: () => onChoose(scope.others, { groupLabel: folderLabel }),
      });
    }
    if (scope.categoryCount >= 2) {
      list.push({
        title: `插入全部内容${suffix} (${scope.all.length})`,
        icon: "layers",
        run: () => onChoose(scope.all, { groupLabel: folderLabel }),
      });
    }
    return list;
  };

  const hasDirect = dir.all.length > 0;
  const primary = hasDirect ? dir : rec;
  const items = makeCategoryItems(primary, hasDirect ? "" : "（含子目录）");

  const willGroupByDefault = defaultGroupMode === "folder" || defaultGroupMode === "always";
  items.push(null);
  if (willGroupByDefault) {
    items.push({
      title: `插入全部但不建分组 (${primary.all.length})`,
      icon: "ungroup",
      run: () => onChoose(primary.all, { groupLabel: folderLabel, groupOverride: false }),
    });
  } else {
    items.push({
      title: `插入全部并创建文件夹分组 (${primary.all.length})`,
      icon: "group",
      run: () => onChoose(primary.all, { groupLabel: folderLabel, groupOverride: true }),
    });
  }

  if (hasDirect && rec.all.length > dir.all.length) {
    items.push(null, {
      title: `包含子文件夹 (${rec.all.length})`,
      icon: "folder-open",
      submenu: makeCategoryItems(rec),
    });
  }

  return { empty: false, items, folderLabel };
}

/**
 * 构建一次性拖入多个文件时的询问菜单：
 * - 当包含 >= 2 种文件类型（如既有笔记又有图片/PDF）时返回过滤菜单项；
 * - 若全为同一种类型则按免打扰策略返回 null，由调用方直接插入。
 */
export function buildMultiFileDropMenu(categorized, onChoose) {
  if (!categorized || categorized.all.length < 2 || categorized.categoryCount < 2) {
    return null;
  }
  const items = [];
  if (categorized.notes.length > 0) {
    items.push({
      title: `插入所有笔记 (${categorized.notes.length})`,
      icon: "file-text",
      run: () => onChoose(categorized.notes),
    });
  }
  if (categorized.images.length > 0) {
    items.push({
      title: `插入所有图片 (${categorized.images.length})`,
      icon: "image",
      run: () => onChoose(categorized.images),
    });
  }
  if (categorized.others.length > 0) {
    items.push({
      title: `插入其他媒体与文档 (${categorized.others.length})`,
      icon: "file",
      run: () => onChoose(categorized.others),
    });
  }
  items.push(null, {
    title: `插入全部文件 (${categorized.all.length})`,
    icon: "layers",
    run: () => onChoose(categorized.all),
  });
  return items;
}
