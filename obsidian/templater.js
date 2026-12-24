/**
 * Base 动态卡片模板解析层：
 * 1. 优先直接调用库内已启用的 Obsidian Templater (templater-obsidian) 官方 WASM 语法解析器；
 * 2. 库内未安装或未启用 Templater 插件时，无缝回退内置同构 <% %> / <%+ %> / <%* %> 解析器。
 */

const TAG_PATTERN = /<%([_-]?)([*+]?)([\s\S]*?)([_-]?)%>/g;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

export function hasTemplaterSyntax(text) {
  if (typeof text !== "string" || !text.includes("<%")) return false;
  return /<%[\s\S]*?%>/.test(text);
}

export function composeBaseContext(snapshots = []) {
  const valid = snapshots.filter(Boolean);
  const primary = valid[0] || {
    file: { name: "", basename: "", path: "" },
    viewName: "",
    columns: [],
    count: 0,
    rows: [],
    row: null,
    rowIndex: -1,
  };
  return {
    ...primary,
    bases: valid,
  };
}

function formatSimpleDate(date, fmt = "YYYY-MM-DD") {
  const pad = (n) => String(n).padStart(2, "0");
  return String(fmt)
    .replaceAll("YYYY", String(date.getFullYear()))
    .replaceAll("MM", pad(date.getMonth() + 1))
    .replaceAll("DD", pad(date.getDate()))
    .replaceAll("HH", pad(date.getHours()))
    .replaceAll("mm", pad(date.getMinutes()))
    .replaceAll("ss", pad(date.getSeconds()));
}

function createFallbackTp(app, targetFile, ctx) {
  const momentFn = typeof activeWindow !== "undefined" && activeWindow?.moment
    ? activeWindow.moment
    : typeof window !== "undefined"
      ? window?.moment
      : null;
  const formatDate = (format = "YYYY-MM-DD", offset = 0) => {
    if (typeof momentFn === "function") {
      const m = momentFn();
      if (typeof offset === "number" && offset !== 0) m.add(offset, "days");
      return m.format(format);
    }
    const d = new Date();
    if (typeof offset === "number" && offset !== 0) d.setDate(d.getDate() + offset);
    return formatSimpleDate(d, format);
  };
  const fm = (targetFile && app?.metadataCache?.getFileCache?.(targetFile)?.frontmatter) || ctx.row || {};
  return {
    base: ctx,
    bases: ctx.bases,
    rows: ctx.rows,
    row: ctx.row,
    frontmatter: fm,
    file: {
      title: targetFile?.basename ?? ctx.row?.name ?? "",
      path: (relative = true) => (relative ? targetFile?.path ?? ctx.row?.path ?? "" : targetFile?.path ?? ""),
      folder: () => {
        const p = targetFile?.path ?? ctx.row?.path ?? "";
        const idx = p.lastIndexOf("/");
        return idx >= 0 ? p.slice(0, idx) : "";
      },
    },
    date: {
      now: (format = "YYYY-MM-DD", offset = 0) => formatDate(format, offset),
      tomorrow: (format = "YYYY-MM-DD") => formatDate(format, 1),
      yesterday: (format = "YYYY-MM-DD") => formatDate(format, -1),
    },
  };
}

export async function parseTemplaterFallback(templateText, scope) {
  const tokens = [];
  let lastIndex = 0;
  let pendingTrimRight = "";
  TAG_PATTERN.lastIndex = 0;
  for (const match of templateText.matchAll(TAG_PATTERN)) {
    let literal = templateText.slice(lastIndex, match.index);
    if (pendingTrimRight === "_") literal = literal.replace(/^\s+/, "");
    else if (pendingTrimRight === "-") literal = literal.replace(/^\r?\n/, "");
    const [, leftTrim, mode, code, rightTrim] = match;
    if (leftTrim === "_") literal = literal.replace(/\s+$/, "");
    else if (leftTrim === "-") literal = literal.replace(/\r?\n[ \t]*$/, "");
    if (literal) tokens.push({ kind: "text", value: literal });
    tokens.push({ kind: mode === "*" ? "exec" : "expr", code });
    pendingTrimRight = rightTrim;
    lastIndex = match.index + match[0].length;
  }
  let tail = templateText.slice(lastIndex);
  if (pendingTrimRight === "_") tail = tail.replace(/^\s+/, "");
  else if (pendingTrimRight === "-") tail = tail.replace(/^\r?\n/, "");
  if (tail) tokens.push({ kind: "text", value: tail });

  let body = 'let tR = "";\nconst { base, bases, rows, row } = tp || {};\n{\n';
  for (const tok of tokens) {
    if (tok.kind === "text") {
      body += `tR += ${JSON.stringify(tok.value)};\n`;
    } else if (tok.kind === "exec") {
      body += `${tok.code}\n`;
    } else {
      const expr = tok.code.trim();
      if (expr) {
        body += `{ const __v = await (${expr}); if (__v !== undefined && __v !== null) tR += String(__v); }\n`;
      }
    }
  }
  body += "}\nreturn tR;";
  const runner = new AsyncFunction("tp", "app", body);
  return runner(scope.tp, scope.app);
}

export async function renderBaseTemplate(app, templateText, snapshots = [], options = {}) {
  if (!hasTemplaterSyntax(templateText)) return String(templateText ?? "");
  const ctx = Array.isArray(snapshots) ? composeBaseContext(snapshots) : composeBaseContext([snapshots]);
  const { targetFile = null, sourcePath = "" } = options;

  const tpPlugin = app?.plugins?.getPlugin?.("templater-obsidian");
  const tpCore = tpPlugin?.templater;
  if (tpCore?.parser?.parse_commands && tpCore?.functions_generator?.generate_object) {
    const contextFile = targetFile ||
      (sourcePath ? app?.vault?.getFileByPath?.(sourcePath) : null) ||
      app?.vault?.getMarkdownFiles?.()?.[0] || null;
    let tpFuncs = {};
    if (contextFile && typeof tpCore.create_running_config === "function") {
      const cfg = tpCore.create_running_config(contextFile, contextFile, 4 /* DynamicProcessor */);
      tpFuncs = await tpCore.functions_generator.generate_object(cfg, 1 /* USER_INTERNAL */);
    }
    const enrichedTp = {
      ...tpFuncs,
      base: ctx,
      bases: ctx.bases,
      rows: ctx.rows,
      row: ctx.row,
    };
    const wrapped = `<%* { const { base, bases, rows, row } = tp; { %>${templateText}<%* } } %>`;
    return tpCore.parser.parse_commands(wrapped, enrichedTp);
  }

  const tp = createFallbackTp(app, targetFile, ctx);
  return parseTemplaterFallback(templateText, { tp, app });
}
