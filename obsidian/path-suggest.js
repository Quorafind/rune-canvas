const SYSTEM_DOT_DIR = /(?:^|\/)\.(?:obsidian|git|svn|hg|trash|ds_store)(?:\/|$)/i;
const BOARD_EXT = /\.(?:canvas|excalidraw(?:\.md)?)$/i;

export function listVaultFolders(vault) {
  const paths = new Set([""]);
  const raw = typeof vault?.getAllFolders === "function"
    ? vault.getAllFolders(true)
    : (vault?.getAllLoadedFiles?.() || []).filter((item) => Array.isArray(item?.children));
  for (const folder of raw) {
    const p = typeof folder?.path === "string" ? folder.path.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "") : "";
    if (!p || SYSTEM_DOT_DIR.test(p)) continue;
    paths.add(p);
  }
  return [...paths].sort((a, b) => {
    if (!a) return -1;
    if (!b) return 1;
    return a.localeCompare(b, undefined, { sensitivity: "base" });
  });
}

export function extractFileName(rawInput, defaultFileName) {
  const normalized = String(rawInput || "").replaceAll("\\", "/").trim();
  const slash = normalized.lastIndexOf("/");
  if (slash >= 0) {
    const tail = normalized.slice(slash + 1).trim();
    return tail || defaultFileName;
  }
  if (normalized && BOARD_EXT.test(normalized)) return normalized;
  return defaultFileName;
}

export function matchFolders(folders, rawInput, limit = 8) {
  const normalized = String(rawInput || "").replaceAll("\\", "/").trim();
  const slash = normalized.lastIndexOf("/");
  const query = (slash >= 0
    ? normalized.slice(0, slash)
    : (BOARD_EXT.test(normalized) ? "" : normalized)
  ).replace(/^\/+|\/+$/g, "").toLowerCase();

  if (!query) return folders.slice(0, limit);

  const scored = [];
  for (const folder of folders) {
    const lower = folder.toLowerCase();
    const display = folder || "/";
    if (lower === query || display === query) {
      scored.push([0, folder]);
    } else if (lower.startsWith(query + "/") || lower.startsWith(query)) {
      scored.push([1, folder]);
    } else if (lower.includes(query)) {
      scored.push([2, folder]);
    }
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].length - b[1].length || a[1].localeCompare(b[1]));
  return scored.slice(0, limit).map(([, folder]) => folder);
}

export function applyFolderSuggestion(rawInput, folderPath, defaultFileName) {
  const normalized = String(rawInput || "").replaceAll("\\", "/").trim();
  const folder = String(folderPath || "").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  let fileName = extractFileName(normalized, defaultFileName);
  // 若用户未输入路径斜杠且当前文本本身只是所选目录的筛选词，则自动保留原文件名。
  if (!normalized.includes("/") && normalized && !BOARD_EXT.test(normalized)) {
    const lower = normalized.toLowerCase();
    if (folder.toLowerCase().includes(lower) || lower === "/") {
      fileName = defaultFileName;
    } else {
      fileName = normalized;
    }
  }
  return folder ? `${folder}/${fileName}` : fileName;
}

export function attachPathSuggest(input, app, { format, defaultFileName }) {
  const doc = input.ownerDocument;
  const host = input.parentElement;
  if (!doc || !host) return () => {};

  const folders = listVaultFolders(app?.vault);
  const wrap = doc.createElement("div");
  wrap.className = "rc-ask-path-wrap";
  host.insertBefore(wrap, input);
  wrap.appendChild(input);

  const list = doc.createElement("div");
  list.className = "rc-path-suggest";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  wrap.appendChild(list);

  let items = [];
  let active = -1;
  let userMoved = false;

  const selectRange = (fullPath) => {
    const start = fullPath.lastIndexOf("/") + 1;
    const suffix = "." + format;
    const end = fullPath.toLowerCase().endsWith(suffix.toLowerCase())
      ? fullPath.length - suffix.length
      : fullPath.length;
    input.setSelectionRange?.(start, Math.max(start, end));
  };

  const close = () => {
    list.hidden = true;
    active = -1;
    userMoved = false;
  };

  const apply = (folder) => {
    const next = applyFolderSuggestion(input.value, folder, defaultFileName);
    input.value = next;
    close();
    input.focus?.();
    selectRange(next);
  };

  const render = () => {
    items = matchFolders(folders, input.value);
    if (!items.length) {
      close();
      return;
    }
    if (active >= items.length) active = items.length - 1;
    list.replaceChildren();
    items.forEach((folder, index) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "rc-path-suggest-item" + (index === active ? " is-selected" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(index === active));
      btn.textContent = folder ? `${folder}/` : "/（库根目录）";
      btn.onmousedown = (event) => {
        event.preventDefault();
        apply(folder);
      };
      list.appendChild(btn);
    });
    list.hidden = false;
  };

  const onInput = () => {
    userMoved = false;
    active = -1;
    render();
  };

  const onFocus = () => {
    render();
  };

  const onBlur = () => {
    close();
  };

  const onKeyDown = (event) => {
    if (event.isComposing) return;
    if (list.hidden && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      render();
    }
    if (list.hidden || !items.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      userMoved = true;
      active = (active + 1) % items.length;
      render();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      userMoved = true;
      active = active <= 0 ? items.length - 1 : active - 1;
      render();
    } else if (event.key === "Tab") {
      event.preventDefault();
      apply(items[active >= 0 ? active : 0]);
    } else if (event.key === "Enter" && userMoved && active >= 0) {
      event.preventDefault();
      event.stopPropagation();
      apply(items[active]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  input.addEventListener("input", onInput);
  input.addEventListener("focus", onFocus);
  input.addEventListener("blur", onBlur);
  input.addEventListener("keydown", onKeyDown);

  return () => {
    input.removeEventListener("input", onInput);
    input.removeEventListener("focus", onFocus);
    input.removeEventListener("blur", onBlur);
    input.removeEventListener("keydown", onKeyDown);
    close();
  };
}

export function matchPureFolders(folders, rawInput, limit = 8) {
  const query = String(rawInput || "").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "").trim().toLowerCase();
  if (!query) return folders.slice(0, limit);
  const scored = [];
  for (const folder of folders) {
    const lower = folder.toLowerCase();
    const display = folder || "/";
    if (lower === query || display === query) {
      scored.push([0, folder]);
    } else if (lower.startsWith(query + "/") || lower.startsWith(query)) {
      scored.push([1, folder]);
    } else if (lower.includes(query)) {
      scored.push([2, folder]);
    }
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].length - b[1].length || a[1].localeCompare(b[1]));
  return scored.slice(0, limit).map(([, folder]) => folder);
}

/** 供设置页纯文件夹路径输入框使用的目录模糊下拉补全器。 */
export function attachFolderSuggest(input, app, { onCommit } = {}) {
  const doc = input?.ownerDocument;
  const host = input?.parentElement;
  if (!doc || !host) return () => {};

  const folders = listVaultFolders(app?.vault);
  const wrap = doc.createElement("div");
  wrap.className = "rc-ask-path-wrap";
  host.insertBefore(wrap, input);
  wrap.appendChild(input);

  const list = doc.createElement("div");
  list.className = "rc-path-suggest";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  wrap.appendChild(list);

  let items = [];
  let active = -1;
  let userMoved = false;

  const close = () => {
    list.hidden = true;
    active = -1;
    userMoved = false;
  };

  const apply = (folder) => {
    input.value = folder;
    close();
    input.focus?.();
    onCommit?.(folder);
  };

  const render = () => {
    items = matchPureFolders(folders, input.value);
    if (!items.length) {
      close();
      return;
    }
    if (active >= items.length) active = items.length - 1;
    list.replaceChildren();
    items.forEach((folder, index) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "rc-path-suggest-item" + (index === active ? " is-selected" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(index === active));
      btn.textContent = folder ? `${folder}/` : "/（库根目录）";
      btn.onmousedown = (event) => {
        event.preventDefault();
        apply(folder);
      };
      list.appendChild(btn);
    });
    list.hidden = false;
  };

  const onInput = () => { userMoved = false; active = -1; render(); };
  const onFocus = () => { render(); };
  const onBlur = () => { close(); };
  const onKeyDown = (event) => {
    if (event.isComposing) return;
    if (list.hidden && (event.key === "ArrowDown" || event.key === "ArrowUp")) render();
    if (list.hidden || !items.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      userMoved = true;
      active = (active + 1) % items.length;
      render();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      userMoved = true;
      active = active <= 0 ? items.length - 1 : active - 1;
      render();
    } else if (event.key === "Tab") {
      event.preventDefault();
      apply(items[active >= 0 ? active : 0]);
    } else if (event.key === "Enter" && userMoved && active >= 0) {
      event.preventDefault();
      event.stopPropagation();
      apply(items[active]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  input.addEventListener("input", onInput);
  input.addEventListener("focus", onFocus);
  input.addEventListener("blur", onBlur);
  input.addEventListener("keydown", onKeyDown);

  return () => {
    input.removeEventListener("input", onInput);
    input.removeEventListener("focus", onFocus);
    input.removeEventListener("blur", onBlur);
    input.removeEventListener("keydown", onKeyDown);
    close();
  };
}
