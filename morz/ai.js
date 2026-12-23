import { withSpec } from "../web/embedded.js";
import { bounds, uid } from "../web/ui/geometry.js";
import { tr } from "./context.js";

const DEFAULT_HOST_TOOLS = ["search_notes", "read_note"];
const MERMAID_HEAD_RE = /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|mindmap|timeline|sankey-beta|xychart-beta|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|block-beta|packet-beta|architecture-beta|kanban|radar-beta)\b/i;

/**
 * 探测 Morz 宿主统一 AI 接口（v1.28+）：优先 ctx.ai，兼容 ctx.services.get("morz.ai")。
 * 插件绝不自行保存或读取任何 API Key。
 */
export function resolveMorzAi(ctx) {
  let candidate = ctx?.ai;
  if (!candidate && typeof ctx?.services?.get === "function") {
    try {
      candidate = ctx.services.get("morz.ai");
    } catch {
      candidate = null;
    }
  }
  if (!candidate || typeof candidate.status !== "function" || typeof candidate.complete !== "function") {
    return null;
  }
  return candidate;
}

/** 每次执行任务前校验宿主 AI 可用状态；disabled / unconfigured 时直接展示宿主可行动提示并中止。 */
export async function ensureMorzAiReady(ctx, ai) {
  if (!ai) return null;
  const st = await ai.status();
  if (st?.available) return st;
  const fallback = st?.state === "disabled"
    ? tr(ctx, "ai.disabled", "AI Assistant plugin is disabled. Enable it in Settings > AI & Agents.", "AI 助手插件已停用，请在「设置 › AI 与智能体 › AI 助手」中启用。")
    : tr(ctx, "ai.unconfigured", "AI provider is not configured. Configure it in Settings > AI & Agents.", "尚未配置 AI 服务商，请在「设置 › AI 与智能体 › AI 助手」中配置后再试。");
  const message = (typeof st?.message === "string" && st.message.trim()) ? st.message.trim() : fallback;
  ctx?.ui?.notice?.(message, { kind: "info", timeout: 7000 });
  return null;
}

function createLinkedAbort(...signals) {
  const controller = new AbortController();
  const cleanups = [];
  const abort = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  for (const sig of signals) {
    if (!sig) continue;
    if (sig.aborted) {
      abort();
      break;
    }
    sig.addEventListener?.("abort", abort, { once: true });
    cleanups.push(() => sig.removeEventListener?.("abort", abort));
  }
  return {
    controller,
    signal: controller.signal,
    cleanup() {
      while (cleanups.length) {
        try { cleanups.pop()(); } catch { /* 忽略监听解绑异常 */ }
      }
    },
  };
}

function isAbortError(error, signal) {
  if (signal?.aborted) return true;
  if (!error) return false;
  if (error.name === "AbortError") return true;
  return /\b(?:aborted|cancelled|canceled)\b|已取消|已中止/i.test(String(error.message || error));
}

function extractJsonBlock(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidates = [];
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(text);
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(text.slice(firstBrace, lastBrace + 1));
  const firstBracket = text.indexOf("[");
  const lastBracket = text.lastIndexOf("]");
  if (firstBracket >= 0 && lastBracket > firstBracket) candidates.push(text.slice(firstBracket, lastBracket + 1));
  for (const chunk of candidates) {
    try {
      return JSON.parse(chunk);
    } catch { /* 继续尝试下一个候选片段 */ }
  }
  return null;
}

/** 解析 AI 扩展子节点输出（优先 JSON，降级兼容 Markdown 标题 / 列表，限制 1–5 项）。 */
export function parseBranchItems(raw) {
  const parsed = extractJsonBlock(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.branches)
      ? parsed.branches
      : Array.isArray(parsed?.children)
        ? parsed.children
        : Array.isArray(parsed?.items)
          ? parsed.items
          : null;

  const out = [];
  if (list) {
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        out.push({ title: item.trim(), content: "" });
      } else if (item && typeof item === "object") {
        const title = String(item.title || item.name || item.label || item.heading || "").trim();
        const content = String(item.content || item.summary || item.detail || item.text || "").trim();
        if (title || content) out.push({ title: title || content.slice(0, 24), content });
      }
      if (out.length >= 5) break;
    }
    if (out.length) return out;
  }

  // 降级解析：按 Markdown 列表项或二级/三级标题拆分
  const lines = String(raw || "").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^```/.test(trimmed)) continue;
    const bullet = /^(?:[-*+]|\d+[.)、])\s+(.+)$/.exec(trimmed);
    const heading = /^#{1,4}\s+(.+)$/.exec(trimmed);
    const body = (bullet?.[1] || heading?.[1] || "").trim();
    if (!body) continue;
    const sep = /^(?:\*\*([^*]+)\*\*|([^：:]{2,28}))\s*[：:]\s*(.+)$/.exec(body);
    if (sep) {
      out.push({ title: (sep[1] || sep[2]).trim(), content: sep[3].trim() });
    } else {
      out.push({ title: body.replace(/^\*\*|\*\*$/g, "").trim(), content: "" });
    }
    if (out.length >= 5) break;
  }
  return out;
}

function normalizeTreeNode(node, state, depth) {
  if (depth > 4 || state.count >= 40) return null;
  let title = "";
  let content = "";
  let rawChildren = [];
  if (typeof node === "string") {
    title = node.trim();
  } else if (node && typeof node === "object") {
    title = String(node.title || node.name || node.label || node.topic || "").trim();
    content = String(node.content || node.summary || node.detail || "").trim();
    if (Array.isArray(node.children)) rawChildren = node.children;
    else if (Array.isArray(node.items)) rawChildren = node.items;
    else if (Array.isArray(node.branches)) rawChildren = node.branches;
  }
  if (!title && !content) return null;
  state.count++;
  const children = [];
  for (const child of rawChildren) {
    const sub = normalizeTreeNode(child, state, depth + 1);
    if (sub) children.push(sub);
    if (state.count >= 40) break;
  }
  return { title: title || content.slice(0, 28), content, children };
}

function parseOutlineToTree(raw, fallbackTitle) {
  const lines = String(raw || "").split(/\r?\n/);
  const root = { title: fallbackTitle || "主题脑图", content: "", children: [] };
  const stack = [{ level: 0, node: root }];
  let count = 1;
  let lastHeadingLevel = 1;

  for (const line of lines) {
    if (count >= 40) break;
    if (!line.trim() || /^```/.test(line.trim())) continue;
    const h = /^(#{1,5})\s+(.+)$/.exec(line.trim());
    const b = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
    let level = 0;
    let text = "";
    if (h) {
      level = h[1].length;
      text = h[2].trim();
      lastHeadingLevel = Math.min(3, Math.max(1, level));
    } else if (b) {
      level = lastHeadingLevel + 1 + Math.floor(b[1].length / 2);
      text = b[2].trim();
    } else {
      continue;
    }
    text = text.replace(/^\*\*|\*\*$/g, "").trim();
    if (!text) continue;
    if (h && level === 1 && root.children.length === 0) {
      root.title = text;
      continue;
    }
    const clampedLevel = Math.min(4, Math.max(2, level));
    while (stack.length > 1 && stack[stack.length - 1].level >= clampedLevel) stack.pop();
    const item = { title: text, content: "", children: [] };
    stack[stack.length - 1].node.children.push(item);
    stack.push({ level: clampedLevel, node: item });
    count++;
  }
  return root;
}

/** 解析 AI 生成的多级脑图树（优先 JSON，降级兼容 Markdown 大纲），同时提取可选参考笔记列表。 */
export function parseMindmapTree(raw, fallbackTitle = "主题脑图") {
  const parsed = extractJsonBlock(raw);
  const sources = [];
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    if (Array.isArray(parsed.sources)) {
      for (const s of parsed.sources) {
        if (typeof s === "string" && s.trim()) sources.push(s.trim());
      }
    }
    const tree = normalizeTreeNode(parsed, { count: 0 }, 0);
    if (tree && (tree.children.length > 0 || tree.title)) {
      return { ...tree, sources };
    }
  }
  return { ...parseOutlineToTree(raw, fallbackTitle), sources };
}

/** 从 AI 回复中提取合法 Mermaid 源码（剥离 Markdown 代码围栏与解说文字）。 */
export function extractMermaidSource(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const fenced = /```(?:mermaid)?\s*\n([\s\S]*?)```/i.exec(text);
  const body = (fenced?.[1] ?? text).trim();
  const lines = body.split(/\r?\n/);
  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("%%")) continue;
    if (MERMAID_HEAD_RE.test(trimmed)) {
      startIdx = i;
      break;
    }
  }
  if (startIdx < 0) return null;
  const source = lines.slice(startIdx).join("\n").trim();
  return source || null;
}

function formatNodeText(title, content) {
  const cleanTitle = String(title || "").trim();
  const cleanContent = String(content || "").trim();
  if (cleanTitle && cleanContent && cleanContent !== cleanTitle) {
    return `### ${cleanTitle}\n\n${cleanContent}`;
  }
  return cleanTitle || cleanContent;
}

function estimateCardSize(text, { minW = 240, maxW = 420, minH = 92, maxH = 420 } = {}) {
  const str = String(text || "").trim();
  const lines = str.split(/\r?\n/);
  const maxCols = lines.reduce((m, line) => Math.max(m, Array.from(line).length), 12);
  const width = Math.max(minW, Math.min(maxW, Math.round(110 + maxCols * 8.5)));
  const charsPerLine = Math.max(14, Math.floor((width - 36) / 11));
  let wrappedLines = 0;
  for (const line of lines) {
    wrappedLines += Math.max(1, Math.ceil(Array.from(line).length / charsPerLine));
  }
  const height = Math.max(minH, Math.min(maxH, Math.round(44 + wrappedLines * 24)));
  return { width, height };
}

function quickPickChoice(ctx, options) {
  if (typeof ctx?.ui?.quickPick !== "function") return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    ctx.ui.quickPick({
      ...options,
      onPick: (item) => finish(item),
      onCancel: () => finish(null),
    });
  });
}

async function promptText(ctx, { title, message = "", placeholder = "", value = "" }) {
  if (typeof ctx?.ui?.input !== "function") return null;
  const res = await ctx.ui.input({ title, message, placeholder, value });
  if (res === null || res === undefined) return null;
  const trimmed = String(res).trim();
  return trimmed || null;
}

function formatToolLabel(ctx, call) {
  const name = call?.name || "";
  const arg = call?.input?.query || call?.input?.path || call?.input?.keyword || "";
  const suffix = arg ? `「${String(arg).slice(0, 24)}」` : "";
  if (name === "search_notes") return tr(ctx, "ai.tool.search", `Searching notes ${suffix}…`, `正在检索库内笔记 ${suffix}…`);
  if (name === "read_note") return tr(ctx, "ai.tool.read", `Reading note ${suffix}…`, `正在阅读笔记 ${suffix}…`);
  if (name === "list_notes") return tr(ctx, "ai.tool.list", "Listing vault notes…", "正在浏览库内笔记目录…");
  return tr(ctx, "ai.tool.generic", `Running tool ${name}…`, `正在调用工具 ${name}…`);
}

function extractNotePathsFromTool(call, result, bucket) {
  const pathArg = call?.input?.path;
  if (typeof pathArg === "string" && pathArg.trim()) bucket.add(pathArg.trim());
  const content = typeof result === "string" ? result : (typeof result?.content === "string" ? result.content : "");
  if (!content) return;
  for (const m of content.matchAll(/(?:^|[\s"'(])([^\s"'()<>[\]]+\.md)\b/gm)) {
    if (m[1] && !m[1].startsWith("http")) bucket.add(m[1]);
    if (bucket.size >= 12) break;
  }
}

/**
 * 为单个 Morz 画布视图创建统一 AI 编排器（复用 ctx.ai，单次任务单次调用，适配 PKMer 逐任务确认）。
 */
export function createMorzCanvasAi(ctx, { viewSignal } = {}) {
  let activeJob = null;

  function currentAi() {
    return resolveMorzAi(ctx);
  }

  function isBusy() {
    return Boolean(activeJob);
  }

  function cancel() {
    if (!activeJob) return false;
    activeJob.cancel();
    return true;
  }

  function actionsFor(sel) {
    if (!currentAi()) return [];
    const t = (key, en, zh) => tr(ctx, key, en, zh);
    if (sel?.edge) return [];
    const nodeCount = sel?.selectedNodes || 0;
    const single = sel?.singleNode || null;
    const isSingleGroup = Boolean(single && single.type === "group");
    const isSingleCard = Boolean(single && single.type !== "group");

    if (!nodeCount) {
      return [
        { key: "generate-mindmap", title: t("ai.act.mindmap", "Generate MindMap from Topic…", "AI 生成脑图…"), icon: "git-fork" },
        { key: "generate-mindmap-notes", title: t("ai.act.mindmapNotes", "Generate MindMap with Vault Notes…", "AI 结合库内笔记生成脑图…"), icon: "folder-search" },
        { key: "mermaid", title: t("ai.act.mermaid", "Generate Mermaid Diagram…", "AI 生成 Mermaid 图表…"), icon: "workflow" },
      ];
    }
    if (isSingleCard) {
      return [
        { key: "expand", title: t("ai.act.expand", "Expand Child Branches", "AI 扩展子节点"), icon: "git-fork" },
        { key: "polish", title: t("ai.act.polish", "Polish / Ask AI…", "AI 卡片润色 / 提问…"), icon: "sparkles" },
        { key: "mermaid", title: t("ai.act.mermaidFromCard", "Generate Mermaid from Card", "AI 生成 Mermaid 图表"), icon: "workflow" },
      ];
    }
    // 多选卡片或选中群组
    if (isSingleGroup || nodeCount >= 2) {
      return [
        { key: "summarize", title: t("ai.act.summarize", "Summarize Selection", "AI 总结所选内容"), icon: "file-text" },
        { key: "mermaid", title: t("ai.act.mermaidFromSel", "Generate Mermaid from Selection", "AI 生成 Mermaid 图表"), icon: "workflow" },
      ];
    }
    return [];
  }

  async function collectNodeDigest(bridge, nodes, maxChars = 6000) {
    const parts = [];
    let used = 0;
    for (const node of nodes) {
      if (!node || node.type === "group") continue;
      const raw = (await bridge.readNodeText(node)) || "";
      const text = raw.trim();
      if (!text) continue;
      const header = node.type === "file" && node.file ? `[笔记: ${node.file}]` : `[卡片]`;
      const chunk = `${header}\n${text.slice(0, 1400)}`;
      if (used + chunk.length > maxChars && parts.length > 0) break;
      parts.push(chunk);
      used += chunk.length;
    }
    return parts.join("\n\n---\n\n");
  }

  async function run(actionKey, bridge, options = {}) {
    const ai = currentAi();
    if (!ai) {
      ctx?.ui?.notice?.(tr(ctx, "ai.unavailable", "Host AI interface is unavailable", "当前宿主版本不支持统一 AI 接口"), { kind: "info" });
      return false;
    }
    if (activeJob) {
      ctx?.ui?.notice?.(tr(ctx, "ai.busy", "An AI task is already running. Wait or cancel it first.", "当前已有 AI 任务正在运行，请等待完成或先点击取消"), { kind: "info" });
      return false;
    }

    const status = await ensureMorzAiReady(ctx, ai);
    if (!status) return false;

    const modelLabel = status.model || status.label || status.provider || "AI";
    const ctxInfo = bridge.getContext(options.at);

    // 收集用户输入阶段（在进入流式任务锁之前，不占用请求，也避免无意义的 PKMer 确认）
    let topic = null;
    let mermaidPrompt = null;
    let polishMode = null;

    if (actionKey === "expand") {
      if (!ctxInfo.singleNode || ctxInfo.singleNode.type === "group") {
        ctx.ui?.notice?.(tr(ctx, "ai.needSingle", "Select a single card first", "请先选中一张卡片"), { kind: "info" });
        return false;
      }
    } else if (actionKey === "summarize") {
      if (!ctxInfo.targetNodes.length) {
        ctx.ui?.notice?.(tr(ctx, "ai.needSelection", "Select multiple cards or a group first", "请先选中多张卡片或一个分组"), { kind: "info" });
        return false;
      }
    } else if (actionKey === "generate-mindmap" || actionKey === "generate-mindmap-notes") {
      topic = await promptText(ctx, {
        title: actionKey === "generate-mindmap-notes"
          ? tr(ctx, "ai.mindmapNotesTitle", "Generate MindMap with Vault Notes", "AI 结合库内笔记生成脑图")
          : tr(ctx, "ai.mindmapTitle", "Generate MindMap from Topic", "AI 生成画布脑图"),
        message: actionKey === "generate-mindmap-notes"
          ? tr(ctx, "ai.mindmapNotesMsg", "Enter a topic. AI will search & read related vault notes first.", "输入主题，AI 将先只读检索库内相关笔记，再在画布生成结构化脑图。")
          : tr(ctx, "ai.mindmapMsg", "Enter a topic to generate a structured mindmap on the canvas.", "输入主题或问题，AI 将一次性生成多级脑图节点。"),
        placeholder: tr(ctx, "ai.mindmapPlaceholder", "e.g., Local-first sync architecture", "例如：本地优先同步架构设计"),
      });
      if (!topic) return false;
    } else if (actionKey === "mermaid") {
      if (!ctxInfo.targetNodes.length) {
        mermaidPrompt = await promptText(ctx, {
          title: tr(ctx, "ai.mermaidTitle", "Generate Mermaid Diagram", "AI 生成 Mermaid 图表"),
          message: tr(ctx, "ai.mermaidMsg", "Describe the flowchart, sequence diagram, or architecture you want.", "描述你想生成的流程图、时序图、状态图或架构图。"),
          placeholder: tr(ctx, "ai.mermaidPlaceholder", "e.g., User OAuth login sequence diagram", "例如：用户扫码登录的时序图"),
        });
        if (!mermaidPrompt) return false;
      }
    } else if (actionKey === "polish") {
      if (!ctxInfo.singleNode || ctxInfo.singleNode.type === "group") {
        ctx.ui?.notice?.(tr(ctx, "ai.needSingle", "Select a single card first", "请先选中一张卡片"), { kind: "info" });
        return false;
      }
      const choices = [
        { id: "key-points", label: tr(ctx, "ai.polish.points", "Extract Key Points", "提炼要点"), detail: tr(ctx, "ai.polish.pointsDesc", "Summarize into crisp bullet points", "将内容归纳为精炼要点列表"), edgeLabel: "AI 提炼", prompt: "请提炼以下内容的核心要点，以简洁的 Markdown 无序列表呈现（保留关键结论与数据，不要编造信息）：" },
        { id: "expand", label: tr(ctx, "ai.polish.expand", "Expand & Elaborate", "扩写补充"), detail: tr(ctx, "ai.polish.expandDesc", "Add structure, examples, and missing context", "补充论证细节、示例或可执行步骤"), edgeLabel: "AI 扩写", prompt: "请基于以下卡片内容进行有条理的扩写补充，增加关键逻辑、具体示例或行动建议（使用清晰 Markdown）：" },
        { id: "rewrite", label: tr(ctx, "ai.polish.rewrite", "Polish & Rewrite", "润色改写"), detail: tr(ctx, "ai.polish.rewriteDesc", "Make wording clearer and more concise", "优化表达逻辑与文风，使其更清晰自然"), edgeLabel: "AI 润色", prompt: "请润色改写以下内容，使其逻辑更流畅、表达更精准简洁（保留原意，直接输出改写后的 Markdown）：" },
        { id: "custom", label: tr(ctx, "ai.polish.custom", "Custom Prompt / Question…", "自定义指令 / 提问…"), detail: tr(ctx, "ai.polish.customDesc", "Ask a question or specify an instruction", "输入你的具体问题或处理指令"), edgeLabel: "AI 回答", prompt: "" },
      ];
      let picked = typeof ctx?.ui?.quickPick === "function"
        ? await quickPickChoice(ctx, {
            placeholder: tr(ctx, "ai.polish.pick", "Choose an AI action for this card", "选择对该卡片执行的 AI 操作"),
            items: choices,
          })
        : choices[3];
      if (!picked) return false;
      if (picked.id === "custom") {
        const customPrompt = await promptText(ctx, {
          title: tr(ctx, "ai.polish.customTitle", "Ask AI about this Card", "向 AI 提问或输入指令"),
          message: tr(ctx, "ai.polish.customMsg", "Result will be placed in a connected card without overwriting the original.", "生成结果将以关联卡片形式放在右侧，不会覆盖原卡片。"),
          placeholder: tr(ctx, "ai.polish.customPlaceholder", "e.g., Translate to English / List potential risks", "例如：翻译成英文 / 列出潜在风险与改进方案"),
        });
        if (!customPrompt) return false;
        picked = { ...picked, prompt: customPrompt };
      }
      polishMode = picked;
    } else {
      return false;
    }

    // 绑定三方中止信号：宿主插件生命周期 + 当前视图销毁 + 画布 studio 销毁 + 本次任务手动取消
    const linked = createLinkedAbort(ctx?.lifecycle?.signal, viewSignal, bridge.signal);
    const { controller, signal } = linked;
    let streamHandle = null;
    activeJob = {
      cancel() {
        controller.abort();
      },
    };

    const setBanner = (title, detail) => {
      if (signal.aborted) return;
      bridge.setProgress({ active: true, title, model: modelLabel, detail });
    };

    try {
      if (actionKey === "expand") {
        const target = ctxInfo.singleNode;
        const targetText = ((await bridge.readNodeText(target)) || "").trim();
        if (!targetText) {
          ctx.ui?.notice?.(tr(ctx, "ai.emptyCard", "Selected card has no text content", "所选卡片暂无可用于扩展的文字内容"), { kind: "info" });
          return false;
        }
        const contextLines = [];
        if (ctxInfo.parentNode) {
          const pText = ((await bridge.readNodeText(ctxInfo.parentNode)) || "").trim().slice(0, 400);
          if (pText) contextLines.push(`父级主题：${pText}`);
        }
        if (ctxInfo.siblingNodes.length) {
          const sibTitles = [];
          for (const sib of ctxInfo.siblingNodes.slice(0, 8)) {
            const st = ((await bridge.readNodeText(sib)) || "").split(/\r?\n/).find((l) => l.trim());
            if (st) sibTitles.push(st.replace(/^#+\s*/, "").trim().slice(0, 60));
          }
          if (sibTitles.length) contextLines.push(`已有同级分支（请避免重复）：${sibTitles.join("、")}`);
        }

        let streamed = "";
        const bannerTitle = tr(ctx, "ai.banner.expand", "Expanding branches", "正在扩展子节点");
        setBanner(bannerTitle, tr(ctx, "ai.banner.waiting", "Waiting for model…", "等待模型响应…"));

        const reply = await ai.complete({
          system: "你是画布与思维导图助手。请围绕给定卡片内容，生成 3 到 5 个互不重复、结构清晰的子分支节点。严格只输出 JSON 数组，格式为：[{\"title\":\"简短标题\",\"content\":\"1-2句关键说明\"}]，使用与输入相同的语言，不要输出额外解释。",
          messages: [{
            role: "user",
            content: `${contextLines.length ? contextLines.join("\n") + "\n\n" : ""}当前卡片内容：\n${targetText.slice(0, 3000)}`,
          }],
          stream: true,
          signal,
          onText(delta) {
            if (signal.aborted || !delta) return;
            streamed += delta;
            setBanner(bannerTitle, tr(ctx, "ai.banner.chars", `${streamed.length} chars`, `已生成 ${streamed.length} 字`));
          },
        });
        if (signal.aborted) {
          ctx.ui?.notice?.(tr(ctx, "ai.cancelled", "AI generation cancelled", "已取消 AI 生成"), { kind: "info" });
          return false;
        }
        const items = parseBranchItems(reply?.text || streamed);
        if (!items.length) {
          throw new Error(tr(ctx, "ai.parseFailed", "Model response could not be parsed into child nodes", "未能从 AI 回复中解析出有效的子节点"));
        }

        const startX = Math.round(target.x + target.width + 180);
        const totalEstH = items.length * 124 + Math.max(0, items.length - 1) * 28;
        let curY = Math.round(target.y + target.height / 2 - totalEstH / 2);
        const newNodes = [];
        const newEdges = [];
        for (const item of items) {
          const text = formatNodeText(item.title, item.content);
          const sz = estimateCardSize(text, { minW: 230, maxW: 320, minH: 84, maxH: 220 });
          const node = {
            id: uid(),
            type: "text",
            x: startX,
            y: curY,
            width: sz.width,
            height: sz.height,
            text,
          };
          if (target.color) node.color = target.color;
          newNodes.push(node);
          const edge = {
            id: uid(),
            fromNode: target.id,
            fromSide: "right",
            toNode: node.id,
            toSide: "left",
          };
          if (target.color) edge.color = target.color;
          newEdges.push(edge);
          curY += sz.height + 28;
        }
        bridge.insertNodesAndEdges({
          nodes: newNodes,
          edges: newEdges,
          selectIds: newNodes.map((n) => n.id),
          layoutRootId: ctxInfo.mindmapAutoLayout ? target.id : null,
        });
        ctx.ui?.notice?.(
          tr(ctx, "ai.done.expand", `Added ${newNodes.length} AI child nodes`, `已扩展生成 ${newNodes.length} 个子节点（Ctrl+Z 可撤销）`),
          { kind: "success" }
        );
        return true;
      }

      if (actionKey === "summarize") {
        const digest = await collectNodeDigest(bridge, ctxInfo.targetNodes);
        if (!digest) {
          ctx.ui?.notice?.(tr(ctx, "ai.emptySel", "Selected cards contain no readable text", "所选卡片中没有可供总结的文本内容"), { kind: "info" });
          return false;
        }
        const relLines = [];
        const idSet = new Set(ctxInfo.targetNodes.map((n) => n.id));
        const titleById = new Map();
        for (const n of ctxInfo.targetNodes) {
          const t = ((await bridge.readNodeText(n)) || "").split(/\r?\n/).find((l) => l.trim()) || n.file || n.id;
          titleById.set(n.id, t.replace(/^#+\s*/, "").trim().slice(0, 28));
        }
        for (const e of ctxInfo.edges) {
          if (idSet.has(e.fromNode) && idSet.has(e.toNode)) {
            const lbl = e.label ? `(${e.label})` : "";
            relLines.push(`${titleById.get(e.fromNode)} ->${lbl} ${titleById.get(e.toNode)}`);
          }
        }
        const anchorBox = ctxInfo.selectionBox || bounds(ctxInfo.targetNodes);
        const connectFrom = ctxInfo.primaryNode?.id || ctxInfo.targetNodes[0]?.id || null;
        streamHandle = bridge.beginStreamingCard({
          anchorBox,
          connectFromId: connectFrom,
          edgeLabel: "AI 总结",
          width: 380,
          height: 240,
          initialText: tr(ctx, "ai.streamingPlaceholder", "Generating summary…", "正在生成 AI 总结…"),
        });

        let streamed = "";
        const bannerTitle = tr(ctx, "ai.banner.summarize", "Summarizing selection", "正在总结所选内容");
        setBanner(bannerTitle, tr(ctx, "ai.banner.waiting", "Waiting for model…", "等待模型响应…"));

        const reply = await ai.complete({
          system: "你是知识整理与画布总结助手。请提炼用户选中的多张卡片和它们之间的关联，生成一张结构清晰、重点突出的 Markdown 汇总卡片（包含：核心主题、关键要点、结论或下一步）。使用与输入相同的语言，简洁明了。",
          messages: [{
            role: "user",
            content: `所选内容：\n${digest}${relLines.length ? "\n\n卡片连线关系：\n" + relLines.slice(0, 24).join("\n") : ""}`,
          }],
          stream: true,
          signal,
          onText(delta) {
            if (signal.aborted || !delta) return;
            streamed += delta;
            streamHandle?.update(streamed);
            setBanner(bannerTitle, tr(ctx, "ai.banner.chars", `${streamed.length} chars`, `已生成 ${streamed.length} 字`));
          },
        });
        if (signal.aborted) {
          streamHandle?.cancel();
          streamHandle = null;
          ctx.ui?.notice?.(tr(ctx, "ai.cancelled", "AI generation cancelled", "已取消 AI 生成"), { kind: "info" });
          return false;
        }
        const finalText = (reply?.text || streamed || "").trim();
        if (!finalText) {
          streamHandle?.cancel();
          streamHandle = null;
          throw new Error(tr(ctx, "ai.emptyReply", "Model returned empty content", "AI 返回内容为空"));
        }
        const sz = estimateCardSize(finalText, { minW: 340, maxW: 440, minH: 180, maxH: 460 });
        streamHandle.finish(finalText, sz);
        streamHandle = null;
        ctx.ui?.notice?.(tr(ctx, "ai.done.summarize", "Summary card created", "已生成汇总卡片（Ctrl+Z 可撤销）"), { kind: "success" });
        return true;
      }

      if (actionKey === "generate-mindmap" || actionKey === "generate-mindmap-notes") {
        const useNotes = actionKey === "generate-mindmap-notes";
        const bannerTitle = useNotes
          ? tr(ctx, "ai.banner.mmNotes", "Researching notes & building mindmap", "正在检索笔记并生成脑图")
          : tr(ctx, "ai.banner.mm", "Generating mindmap", "正在生成脑图");
        let streamed = "";
        const referencedNotes = new Set();
        let finalReplyText = "";

        if (useNotes && typeof ai.run === "function") {
          let hostTools = DEFAULT_HOST_TOOLS;
          if (typeof ai.tools === "function") {
            try {
              const availableTools = await ai.tools();
              if (Array.isArray(availableTools) && availableTools.length) {
                const names = new Set(availableTools.map((tool) => tool?.name).filter(Boolean));
                const filtered = DEFAULT_HOST_TOOLS.filter((name) => names.has(name));
                if (filtered.length) hostTools = filtered;
              }
            } catch { /* 查询工具清单失败时沿用默认只读工具 */ }
          }
          setBanner(bannerTitle, tr(ctx, "ai.banner.searching", "Searching vault notes…", "准备检索库内相关笔记…"));
          const res = await ai.run({
            system: "你是知识库脑图构建专家。请先利用提供的只读笔记工具检索并阅读与主题最相关的笔记，再基于检索到的真实笔记内容生成多级思维导图 JSON。严格输出 JSON 对象：{\"title\":\"中心主题\",\"sources\":[\"参考笔记路径.md\"],\"children\":[{\"title\":\"一级分支\",\"children\":[{\"title\":\"二级要点\",\"content\":\"可选简短补充\"}]}]}。共 2-3 层、3-6 个一级分支，每分支 2-4 个子节点，使用与主题相同的语言。",
            messages: [{ role: "user", content: `请结合我的笔记库，围绕以下主题生成结构化脑图：${topic}` }],
            hostTools,
            maxSteps: 6,
            stream: true,
            signal,
            onToolCall(call) {
              if (signal.aborted) return;
              setBanner(bannerTitle, formatToolLabel(ctx, call));
            },
            onToolResult(call, result) {
              if (signal.aborted) return;
              extractNotePathsFromTool(call, result, referencedNotes);
            },
            onText(delta) {
              if (signal.aborted || !delta) return;
              streamed += delta;
              setBanner(bannerTitle, tr(ctx, "ai.banner.chars", `${streamed.length} chars`, `已生成 ${streamed.length} 字`));
            },
          });
          if (Array.isArray(res?.toolCalls)) {
            for (const call of res.toolCalls) extractNotePathsFromTool(call, call?.result, referencedNotes);
          }
          if (res?.stopped || signal.aborted) {
            ctx.ui?.notice?.(tr(ctx, "ai.cancelled", "AI generation cancelled", "已取消 AI 生成"), { kind: "info" });
            return false;
          }
          finalReplyText = (res?.text || streamed || "").trim();
        } else {
          setBanner(bannerTitle, tr(ctx, "ai.banner.waiting", "Waiting for model…", "等待模型响应…"));
          const reply = await ai.complete({
            system: "你是思维导图设计专家。请围绕用户主题生成结构清晰的多级脑图 JSON。严格输出 JSON 对象：{\"title\":\"中心主题\",\"children\":[{\"title\":\"一级分支\",\"children\":[{\"title\":\"二级要点\",\"content\":\"可选简短说明\"}]}]}。共 2-3 层、3-6 个一级分支，每个分支 2-4 个子节点，使用与主题相同的语言，不要输出额外解释。",
            messages: [{ role: "user", content: `请围绕以下主题生成结构化脑图：${topic}` }],
            stream: true,
            signal,
            onText(delta) {
              if (signal.aborted || !delta) return;
              streamed += delta;
              setBanner(bannerTitle, tr(ctx, "ai.banner.chars", `${streamed.length} chars`, `已生成 ${streamed.length} 字`));
            },
          });
          if (signal.aborted) {
            ctx.ui?.notice?.(tr(ctx, "ai.cancelled", "AI generation cancelled", "已取消 AI 生成"), { kind: "info" });
            return false;
          }
          finalReplyText = (reply?.text || streamed || "").trim();
        }

        const tree = parseMindmapTree(finalReplyText, topic);
        for (const src of tree.sources || []) referencedNotes.add(src);
        if (!tree.title) {
          throw new Error(tr(ctx, "ai.parseMindmapFailed", "Could not parse mindmap structure from AI response", "未能从 AI 回复中解析出脑图结构"));
        }

        const origin = ctxInfo.anchorPoint || { x: 0, y: 0 };
        const newNodes = [];
        const newEdges = [];
        const branchPalette = ["1", "2", "3", "4", "5", "6"];
        const rootId = uid();
        const rootText = formatNodeText(tree.title, tree.content);
        const rootSize = estimateCardSize(rootText, { minW: 240, maxW: 320, minH: 84, maxH: 160 });
        newNodes.push({
          id: rootId,
          type: "text",
          x: Math.round(origin.x - rootSize.width / 2),
          y: Math.round(origin.y - rootSize.height / 2),
          width: rootSize.width,
          height: rootSize.height,
          text: rootText,
        });

        let rowCursor = 0;
        const buildBranch = (item, parentId, depth, branchColor) => {
          const text = formatNodeText(item.title, item.content);
          const sz = estimateCardSize(text, { minW: 210, maxW: 300, minH: 72, maxH: 180 });
          const id = uid();
          const node = {
            id,
            type: "text",
            x: Math.round(origin.x + depth * 280),
            y: Math.round(origin.y + (rowCursor++) * 116),
            width: sz.width,
            height: sz.height,
            text,
          };
          if (branchColor) node.color = branchColor;
          newNodes.push(node);
          const edge = {
            id: uid(),
            fromNode: parentId,
            fromSide: "right",
            toNode: id,
            toSide: "left",
          };
          if (branchColor) edge.color = branchColor;
          newEdges.push(edge);
          for (const child of item.children || []) buildBranch(child, id, depth + 1, branchColor);
        };

        (tree.children || []).forEach((branch, idx) => {
          buildBranch(branch, rootId, 1, branchPalette[idx % branchPalette.length]);
        });

        // 若结合库内笔记检索到了参考来源，附加一张带双链的参考来源卡片
        if (useNotes && referencedNotes.size > 0) {
          const refs = [...referencedNotes].slice(0, 10);
          const refText = `### ${tr(ctx, "ai.sourcesHeading", "Referenced Notes", "参考来源笔记")}\n\n` +
            refs.map((p) => `- [[${p}]]`).join("\n");
          const refSize = estimateCardSize(refText, { minW: 250, maxW: 360, minH: 100, maxH: 260 });
          const refId = uid();
          newNodes.push({
            id: refId,
            type: "text",
            x: Math.round(origin.x + 280),
            y: Math.round(origin.y + (rowCursor++) * 116),
            width: refSize.width,
            height: refSize.height,
            text: refText,
            color: "5",
          });
          newEdges.push({
            id: uid(),
            fromNode: rootId,
            fromSide: "right",
            toNode: refId,
            toSide: "left",
            label: tr(ctx, "ai.sourcesEdge", "Sources", "参考来源"),
            color: "5",
          });
        }

        bridge.insertNodesAndEdges({
          nodes: newNodes,
          edges: newEdges,
          selectIds: [rootId],
          layoutRootId: rootId,
          fitTarget: true,
        });
        ctx.ui?.notice?.(
          tr(ctx, "ai.done.mindmap", `Generated mindmap with ${newNodes.length} nodes`, `已生成包含 ${newNodes.length} 个节点的脑图（Ctrl+Z 可撤销）`),
          { kind: "success" }
        );
        return true;
      }

      if (actionKey === "mermaid") {
        const basis = mermaidPrompt || await collectNodeDigest(bridge, ctxInfo.targetNodes);
        if (!basis) {
          ctx.ui?.notice?.(tr(ctx, "ai.emptyMermaid", "No content to generate a Mermaid diagram", "暂无可用于生成图表的内容"), { kind: "info" });
          return false;
        }
        let streamed = "";
        const bannerTitle = tr(ctx, "ai.banner.mermaid", "Generating Mermaid diagram", "正在生成 Mermaid 图表");
        setBanner(bannerTitle, tr(ctx, "ai.banner.waiting", "Waiting for model…", "等待模型响应…"));

        const reply = await ai.complete({
          system: "你是 Mermaid 图表专家。请根据用户输入生成语法严格正确、节点简洁清晰的 Mermaid 源码（优先 flowchart LR/TD、sequenceDiagram 或 stateDiagram-v2）。节点文本含括号或特殊符号请使用双引号包裹。只输出 ```mermaid 代码块，不要输出额外说明。",
          messages: [{ role: "user", content: basis.slice(0, 4000) }],
          stream: true,
          signal,
          onText(delta) {
            if (signal.aborted || !delta) return;
            streamed += delta;
            setBanner(bannerTitle, tr(ctx, "ai.banner.chars", `${streamed.length} chars`, `已生成 ${streamed.length} 字`));
          },
        });
        if (signal.aborted) {
          ctx.ui?.notice?.(tr(ctx, "ai.cancelled", "AI generation cancelled", "已取消 AI 生成"), { kind: "info" });
          return false;
        }
        const source = extractMermaidSource(reply?.text || streamed);
        if (!source) {
          throw new Error(tr(ctx, "ai.invalidMermaid", "Model did not return valid Mermaid syntax", "未能从 AI 回复中提取出合法的 Mermaid 图表源码"));
        }

        const anchorBox = ctxInfo.selectionBox;
        const x = anchorBox ? Math.round(anchorBox.x + anchorBox.width + 96) : Math.round((ctxInfo.anchorPoint?.x ?? 0) - 240);
        const y = anchorBox ? Math.round(anchorBox.y) : Math.round((ctxInfo.anchorPoint?.y ?? 0) - 140);
        const card = withSpec({
          id: uid(),
          type: "text",
          x,
          y,
          width: 480,
          height: 290,
        }, { type: "mermaid", source });

        const edges = [];
        if (ctxInfo.primaryNode) {
          edges.push({
            id: uid(),
            fromNode: ctxInfo.primaryNode.id,
            fromSide: "right",
            toNode: card.id,
            toSide: "left",
            label: "Mermaid",
          });
        }
        bridge.insertNodesAndEdges({
          nodes: [card],
          edges,
          selectIds: [card.id],
          fitTarget: false,
        });
        ctx.ui?.notice?.(tr(ctx, "ai.done.mermaid", "Mermaid diagram card inserted", "已插入 AI 生成的 Mermaid 图表卡片（Ctrl+Z 可撤销）"), { kind: "success" });
        return true;
      }

      if (actionKey === "polish") {
        const target = ctxInfo.singleNode;
        const targetText = ((await bridge.readNodeText(target)) || "").trim();
        if (!targetText) {
          ctx.ui?.notice?.(tr(ctx, "ai.emptyCard", "Selected card has no text content", "所选卡片暂无文本内容"), { kind: "info" });
          return false;
        }
        streamHandle = bridge.beginStreamingCard({
          anchorBox: target,
          connectFromId: target.id,
          edgeLabel: polishMode.edgeLabel || "AI",
          width: Math.max(300, Math.min(420, target.width || 320)),
          height: Math.max(160, Math.min(340, target.height || 180)),
          initialText: tr(ctx, "ai.streamingPlaceholder", "Generating…", "正在生成 AI 回复…"),
        });

        let streamed = "";
        const bannerTitle = `${polishMode.label || "AI"}`;
        setBanner(bannerTitle, tr(ctx, "ai.banner.waiting", "Waiting for model…", "等待模型响应…"));

        const reply = await ai.complete({
          system: "你是专业写作与知识卡片助手。请严格遵循用户指令处理给定卡片内容，直接输出清晰、可直接作为画布卡片使用的 Markdown 文本，不要输出多余寒暄。",
          messages: [{
            role: "user",
            content: `指令：${polishMode.prompt}\n\n原卡片内容：\n${targetText.slice(0, 4000)}`,
          }],
          stream: true,
          signal,
          onText(delta) {
            if (signal.aborted || !delta) return;
            streamed += delta;
            streamHandle?.update(streamed);
            setBanner(bannerTitle, tr(ctx, "ai.banner.chars", `${streamed.length} chars`, `已生成 ${streamed.length} 字`));
          },
        });
        if (signal.aborted) {
          streamHandle?.cancel();
          streamHandle = null;
          ctx.ui?.notice?.(tr(ctx, "ai.cancelled", "AI generation cancelled", "已取消 AI 生成"), { kind: "info" });
          return false;
        }
        const finalText = (reply?.text || streamed || "").trim();
        if (!finalText) {
          streamHandle?.cancel();
          streamHandle = null;
          throw new Error(tr(ctx, "ai.emptyReply", "Model returned empty content", "AI 返回内容为空"));
        }
        const sz = estimateCardSize(finalText, { minW: 300, maxW: 440, minH: 140, maxH: 460 });
        streamHandle.finish(finalText, sz);
        streamHandle = null;
        ctx.ui?.notice?.(tr(ctx, "ai.done.polish", "Derived AI card created", "已生成派生结果卡片（保留原卡片，Ctrl+Z 可撤销）"), { kind: "success" });
        return true;
      }

      return false;
    } catch (error) {
      streamHandle?.cancel?.();
      streamHandle = null;
      if (isAbortError(error, signal)) {
        ctx.ui?.notice?.(tr(ctx, "ai.cancelled", "AI generation cancelled", "已取消 AI 生成"), { kind: "info" });
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui?.notice?.(tr(ctx, "ai.failed", `AI request failed: ${message}`, `AI 生成失败：${message}`), { kind: "error", timeout: 9000 });
      return false;
    } finally {
      linked.cleanup();
      activeJob = null;
      bridge.setProgress(null);
    }
  }

  return {
    actionsFor,
    run,
    cancel,
    isBusy,
    dispose() {
      cancel();
    },
  };
}
