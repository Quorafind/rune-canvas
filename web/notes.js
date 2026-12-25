const noteGraphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

// 源码和浏览器选区都按 UTF-16 计数。保留每行实际的换行符，避免写回时统一改写 CRLF。
function noteRows(text) {
  const rows = [];
  let start = 0;
  for (const match of text.matchAll(/\r\n?|\n/g)) {
    rows.push({ start, raw: text.slice(start, match.index), eol: match[0] });
    start = match.index + match[0].length;
  }
  rows.push({ start, raw: text.slice(start), eol: '' });
  return rows;
}

// Rust 返回行内 UTF-8 字节区间。按有序的区间端点向前扫描一次即可完成转换。
function noteOffsets(raw) {
  let bytes = 0, units = 0;
  return offset => {
    while (bytes < offset && units < raw.length) {
      const cp = raw.codePointAt(units);
      units += cp > 0xffff ? 2 : 1;
      bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    }
    if (offset !== bytes) throw new RangeError('Markdown 源码区间不匹配');
    return units;
  };
}

function noteRowAt(rows, offset) {
  let lo = 0, hi = rows.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].start <= offset) lo = mid;
    else hi = mid;
  }
  return lo;
}

function noteSameStyle(a, b) {
  if (!a || a.kind !== b.kind || a.level !== b.level || a.checked !== b.checked ||
      a.status !== b.status || a.depth !== b.depth || a.callout !== b.callout || a.lang !== b.lang ||
      a.spans.length !== b.spans.length) return false;
  return a.spans.every((span, index) => {
    const next = b.spans[index], s = span.style, t = next.style;
    return span.rawStart === next.rawStart && span.rawEnd === next.rawEnd &&
      span.text === next.text && s.bold === t.bold && s.italic === t.italic &&
      s.strike === t.strike && Boolean(s.highlight) === Boolean(t.highlight) &&
      s.code === t.code && s.link === t.link && Boolean(s.wikilink) === Boolean(t.wikilink) &&
      Boolean(s.tag) === Boolean(t.tag) && Boolean(s.math) === Boolean(t.math) &&
      Boolean(s.footnote) === Boolean(t.footnote) && Boolean(s.muted) === Boolean(t.muted);
  });
}

// DOM 文本节点只存原文。装饰性替换用 CSS content 绘制，Range 与剪贴板始终指向源码。
function noteDecorate(row, parsed, editable) {
  const el = row.el, doc = el.ownerDocument;
  const fragment = doc.createDocumentFragment();
  const offset = noteOffsets(row.raw);
  const add = (cls, text) => {
    const span = doc.createElement('span');
    span.className = cls;
    span.textContent = text;
    fragment.append(span);
    return span;
  };
  let end = 0;
  for (const [n, span] of parsed.spans.entries()) {
    const from = offset(span.rawStart), to = offset(span.rawEnd);
    const raw = row.raw.slice(from, to);
    if (from > end) add('rc-md-mark', row.raw.slice(end, from));
    end = to;
    const s = span.style || {};
    const cls = [s.bold && 'rc-md-bold', s.italic && 'rc-md-italic', s.strike && 'rc-md-strike',
      s.highlight && 'rc-md-highlight', s.code && 'rc-md-mono', s.link && 'rc-md-link',
      s.wikilink && 'rc-md-wikilink', s.tag && 'rc-md-tag', s.math && 'rc-md-math',
      s.footnote && 'rc-md-footnote', s.muted && 'rc-md-muted'].filter(Boolean).join(' ');
    if (parsed.kind === 'task' && n === 0) {
      add('rc-md-mark', raw);
      const button = doc.createElement('button');
      button.className = 'rc-md-box';
      button.type = 'button';
      button.contentEditable = 'false';
      button.dataset.interactive = '';
      button.disabled = !editable;
      button.setAttribute('role', 'checkbox');
      button.setAttribute('aria-checked', String(parsed.checked));
      if (parsed.status) button.dataset.status = parsed.status;
      button.setAttribute('aria-label', row.raw.slice(to).trim().slice(0, 120) || '任务');
      button.style.marginInlineStart = (span.text.length - span.text.trimStart().length) + 'ch';
      fragment.append(button);
    } else if (raw === span.text) {
      if (cls) add(cls, raw);
      else fragment.append(doc.createTextNode(raw));
    } else {
      add('rc-md-mark', raw);
      const alt = add('rc-md-alt ' + cls, '');
      alt.dataset.value = span.text;
      alt.setAttribute('aria-label', span.text);
    }
  }
  if (end < row.raw.length) add('rc-md-mark', row.raw.slice(end));
  if (!parsed.spans.length && !row.raw) fragment.append(doc.createElement('br'));
  el.dataset.kind = parsed.kind;
  el.dataset.level = String(parsed.level || '');
  if (parsed.callout) el.dataset.callout = parsed.callout;
  else el.removeAttribute('data-callout');
  if (parsed.depth) el.dataset.depth = String(parsed.depth);
  else el.removeAttribute('data-depth');
  if (parsed.lang) el.dataset.lang = parsed.lang;
  else el.removeAttribute('data-lang');
  el.replaceChildren(fragment);
}

/**
 * text 节点和 .md 附件共享此视图。宿主持有原文，接收修改并统一处理显式保存。
 * 同一 core 的 Markdown Worker 服务所有笔记，销毁视图时不能结束宿主的 Worker。
 */
export function createNote(parent, initial, { core, onChange, onBlur, shouldEnterFinish, editable = true } = {}) {
  const doc = parent.ownerDocument;
  const win = doc.defaultView;
  const root = doc.createElement('div');
  root.className = 'rc-note';
  root.dir = 'auto';
  parent.append(root);
  let source = '', shown = '', dynamicPreview = null, rows = [], version = 0;
  let editing = false, disposed = false, composing = false;
  let active = null, beforeNative = null, parsing = false, repaint = false;
  let lastEdit = null;
  const undo = [], redo = [];

  function rowElement(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    const row = el?.closest('[data-rc-line]');
    return row?.parentElement === root ? row : null;
  }

  function position(node, offset) {
    if (node === root) return rows[offset]?.start ?? source.length;
    const el = rowElement(node);
    if (!el) return null;
    const range = doc.createRange();
    range.selectNodeContents(el);
    range.setEnd(node, offset);
    return rows[Number(el.dataset.rcLine)].start + range.toString().length;
  }

  function selection() {
    const sel = win.getSelection();
    if (!sel?.rangeCount) return null;
    const anchor = position(sel.anchorNode, sel.anchorOffset);
    const focus = sel.isCollapsed ? anchor : position(sel.focusNode, sel.focusOffset);
    return anchor == null || focus == null ? null : { anchor, focus };
  }

  function point(offset) {
    const row = rows[noteRowAt(rows, offset)];
    let left = Math.max(0, Math.min(offset - row.start, row.raw.length));
    const walker = doc.createTreeWalker(row.el, 4); // NodeFilter.SHOW_TEXT
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (left <= node.length) return [node, left];
      left -= node.length;
    }
    return [row.el, 0];
  }

  function reveal(focus) {
    const next = rows[noteRowAt(rows, focus)].el;
    if (active === next) return;
    active?.classList.remove('rc-md-source');
    active = next;
    active.classList.add('rc-md-source');
  }

  function followCaret() {
    if (composing || !editing) return;
    const sel = selection();
    if (sel) reveal(sel.focus);
  }

  function place(sel, scroll = true) {
    if (!editing || !sel || composing) return;
    reveal(sel.focus);
    const dom = win.getSelection();
    dom.setBaseAndExtent(...point(sel.anchor), ...point(sel.focus));
    if (!scroll || !dom.rangeCount || !root.clientHeight) return;
    const box = root.getBoundingClientRect();
    const range = dom.getRangeAt(0).cloneRange();
    range.collapse(sel.focus <= sel.anchor);
    const rect = range.getBoundingClientRect();
    const caret = rect.height ? rect : active.getBoundingClientRect();
    const scale = box.height / root.offsetHeight || 1;
    if (caret.bottom > box.bottom) root.scrollTop += (caret.bottom - box.bottom) / scale + 8;
    else if (caret.top < box.top) root.scrollTop -= (box.top - caret.top) / scale + 8;
  }

  // 每个节点最多提交一个待完成的解析请求。旧版本迟到时，直接转入最新原文。
  async function parse() {
    if (disposed || !core?.parseMarkdown) return;
    if (parsing || composing) { repaint = true; return; }
    parsing = true;
    repaint = false;
    const rev = version;
    try {
      const parsed = await core.parseMarkdown(shown);
      if (disposed || rev !== version) return;
      if (composing) { repaint = true; return; }
      const sel = editing && selection();
      if (parsed.length !== rows.length) throw new RangeError('Markdown 行数不匹配');
      for (const line of parsed) {
        const row = rows[line.index];
        // 保留没有改变的行及其 DOM 节点，避免长笔记每键一次整篇重建。
        if (noteSameStyle(row.parsed, line)) continue;
        noteDecorate(row, line, editable);
        row.parsed = line;
      }
      place(sel, false);
    } catch {
      // 解析器暂不可用时保留可编辑的原文，绝不把输入作为 HTML 插入。
      if (!disposed && rev === version && !composing) {
        const sel = editing && selection();
        for (const row of rows) rawRow(row);
        place(sel, false);
      }
    } finally {
      parsing = false;
      if (repaint && !composing && !disposed) void parse();
    }
  }

  function rawRow(row, retainSize = false) {
    row.parsed = null;
    if (!retainSize) {
      row.el.removeAttribute('data-kind');
      row.el.removeAttribute('data-level');
      row.el.removeAttribute('data-callout');
      row.el.removeAttribute('data-depth');
      row.el.removeAttribute('data-lang');
    }
    if (row.raw) row.el.textContent = row.raw;
    else row.el.replaceChildren(doc.createElement('br'));
  }

  function renderShown(displayText, sel, reconcile = false) {
    shown = displayText;
    version++;
    const next = noteRows(shown);
    for (let i = 0; i < next.length; i++) {
      const row = next[i], old = rows[i];
      row.el = old?.el || doc.createElement('div');
      if (!old) {
        row.el.dataset.rcLine = String(i);
        row.el.className = 'rc-md-line';
      }
      // 系统输入法或原生按词删除可能合并、拆分 DOM 行，按源码模型恢复正确顺序。
      if (root.childNodes[i] !== row.el) root.insertBefore(row.el, root.childNodes[i] || null);
      row.el.classList.toggle('rc-md-blank', !row.raw);
      if (old?.raw === row.raw && (!reconcile || row.el.textContent === row.raw)) {
        row.parsed = old.parsed;
      } else {
        rawRow(row, row.el === active);
      }
    }
    while (root.childNodes.length > next.length) root.lastChild.remove();
    rows = next;
    root.classList.toggle('rc-md-empty', !shown);
    place(sel);
    void parse();
  }

  function update(text, sel, reconcile = false) {
    source = text;
    const target = (!editing && dynamicPreview !== null) ? dynamicPreview : source;
    renderShown(target, sel, reconcile);
  }

  const caret = focus => ({ anchor: focus, focus });
  const snapshot = sel => ({ text: source, sel: sel || caret(source.length) });
  function change(next, sel, previous, type = '') {
    if (next === source || !editable || disposed) return;
    const now = win.performance.now();
    const merge = type && lastEdit?.type === type && now - lastEdit.time < 750 &&
      previous && previous.anchor === previous.focus && previous.focus === lastEdit.focus;
    if (!merge) {
      undo.push(snapshot(previous));
      const limit = Math.max(1, Math.min(100, Math.floor(2_000_000 / Math.max(source.length, 1))));
      while (undo.length > limit) undo.shift();
    }
    lastEdit = { type, time: now, focus: sel.focus };
    redo.length = 0;
    update(next, sel, type === 'native');
    onChange?.(next);
  }

  function history(from, to) {
    if (!from.length || !editable) return;
    lastEdit = null;
    to.push(snapshot(selection()));
    const { text, sel } = from.pop();
    update(text, sel);
    onChange?.(text);
  }

  function insert(value, type = '', direction = 0) {
    const sel = selection();
    if (!sel) return;
    let a = Math.min(sel.anchor, sel.focus), b = Math.max(sel.anchor, sel.focus);
    if (a === b && direction) {
      const index = noteRowAt(rows, a), row = rows[index], column = a - row.start;
      // 按字素簇退格，避免拆开 emoji、音标或跨平台的 CRLF。
      if (direction < 0 && !column) a -= rows[index - 1]?.eol.length || 0;
      else if (direction > 0 && column >= row.raw.length) b += row.eol.length;
      else {
        const cluster = noteGraphemes?.segment(row.raw).containing(column - (direction < 0 ? 1 : 0));
        if (cluster) {
          a = row.start + cluster.index;
          b = a + cluster.segment.length;
        } else if (direction < 0) a -= /[\uDC00-\uDFFF]/.test(source[a - 1]) ? 2 : 1;
        else b += (source.codePointAt(b) || 0) > 0xffff ? 2 : 1;
      }
    }
    change(source.slice(0, a) + value + source.slice(b), caret(a + value.length), sel, type);
  }

  function lineEnding() {
    const sel = selection();
    return rows[noteRowAt(rows, sel?.focus || 0)].eol || rows[0].eol || '\n';
  }

  function beforeInput(event) {
    if (!editing || composing || event.isComposing) return;
    beforeNative = selection();
    if (!event.cancelable) return;
    const type = event.inputType;
    if (type === 'insertText' && event.data != null) {
      event.preventDefault();
      insert(event.data, 'typing');
    } else if (type === 'insertParagraph' || type === 'insertLineBreak') {
      event.preventDefault();
      insert(lineEnding());
    } else if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
      event.preventDefault();
      insert('', type, type === 'deleteContentBackward' ? -1 : 1);
    } else if (type === 'historyUndo' || type === 'historyRedo') {
      event.preventDefault();
      if (type === 'historyUndo') history(undo, redo);
      else history(redo, undo);
    }
  }

  // 输入法的候选阶段完全由浏览器处理。合成提交后再替换行，避免打断候选窗口。
  function nativeInput() {
    if (!editing || composing) return;
    const next = Array.from(root.childNodes, (el, i) =>
      (i ? rows[i - 1]?.eol || '\n' : '') + (el.textContent || '')).join('');
    const sel = selection() || caret(next.length);
    if (next !== source) change(next, sel, beforeNative, 'native');
    else if (repaint) void parse();
    beforeNative = null;
  }

  function toggleWrap(marker) {
    const sel = selection();
    if (!sel || !editable) return;
    const a = Math.min(sel.anchor, sel.focus), b = Math.max(sel.anchor, sel.focus);
    const len = marker.length, selected = source.slice(a, b);
    const isSingleStar = marker === '*';
    const outerExact = a >= len && source.slice(a - len, a) === marker && source.slice(b, b + len) === marker &&
      (!isSingleStar || !(a >= 2 && source.slice(a - 2, a) === '**' && source.slice(b, b + 2) === '**' &&
        source[a - 3] !== '*' && source[b + 2] !== '*'));
    if (outerExact) {
      change(source.slice(0, a - len) + selected + source.slice(b + len), { anchor: a - len, focus: b - len }, sel);
      return;
    }
    const innerExact = selected.length >= len * 2 && selected.startsWith(marker) && selected.endsWith(marker) &&
      (!isSingleStar || !(selected.length >= 4 && selected.startsWith('**') && selected.endsWith('**') &&
        !selected.startsWith('***')));
    if (innerExact) {
      const inner = selected.slice(len, selected.length - len);
      change(source.slice(0, a) + inner + source.slice(b), { anchor: a, focus: a + inner.length }, sel);
      return;
    }
    change(source.slice(0, a) + marker + selected + marker + source.slice(b), { anchor: a + len, focus: b + len }, sel);
  }

  function insertMarkdownLink() {
    const sel = selection();
    if (!sel || !editable) return;
    const a = Math.min(sel.anchor, sel.focus), b = Math.max(sel.anchor, sel.focus);
    const selected = source.slice(a, b);
    if (/^https?:\/\/\S+$/i.test(selected)) {
      const replacement = `[](${selected})`;
      change(source.slice(0, a) + replacement + source.slice(b), caret(a + 1), sel);
      return;
    }
    const replacement = `[${selected}](url)`;
    const urlStart = a + 1 + selected.length + 2;
    change(source.slice(0, a) + replacement + source.slice(b), { anchor: urlStart, focus: urlStart + 3 }, sel);
  }

  function keydown(event) {
    if (!editing || composing || event.isComposing || event.keyCode === 229) return;
    const key = event.key.toLowerCase();
    const mod = event.metaKey || event.ctrlKey;
    if (mod && !event.altKey && (key === 'z' || key === 'y')) {
      event.preventDefault();
      if (key === 'y' || event.shiftKey) history(redo, undo);
      else history(undo, redo);
    } else if (mod && !event.altKey && !event.shiftKey && key === 'b') {
      event.preventDefault();
      toggleWrap('**');
    } else if (mod && !event.altKey && !event.shiftKey && key === 'i') {
      event.preventDefault();
      toggleWrap('*');
    } else if (mod && !event.altKey && !event.shiftKey && (key === 'e' || key === '`')) {
      event.preventDefault();
      toggleWrap('`');
    } else if (mod && !event.altKey && !event.shiftKey && key === 'k') {
      event.preventDefault();
      insertMarkdownLink();
    } else if (mod && !event.altKey && event.shiftKey && key === 'x') {
      event.preventDefault();
      toggleWrap('~~');
    } else if (mod && !event.altKey && event.shiftKey && key === 'h') {
      event.preventDefault();
      toggleWrap('==');
    } else if (!mod && event.altKey && event.shiftKey && (key === '5' || event.code === 'Digit5')) {
      event.preventDefault();
      toggleWrap('~~');
    } else if (key === 'escape' || (mod && key === 'enter')) {
      event.preventDefault();
      blur();
    } else if (key === 'enter') {
      event.preventDefault();
      if (shouldEnterFinish?.()) {
        if (event.shiftKey) insert(lineEnding());
        else if (!event.altKey) blur();
      } else {
        insert(lineEnding());
      }
    } else if (key === 'tab') {
      event.preventDefault();
      if (!event.shiftKey) {
        insert('  ');
      } else {
        const sel = selection();
        if (!sel) return;
        const a = Math.min(sel.anchor, sel.focus), b = Math.max(sel.anchor, sel.focus);
        const lineStart = source.lastIndexOf('\n', Math.max(0, a - 1)) + 1;
        const chunk = source.slice(lineStart, b);
        const lines = chunk.split('\n');
        let firstRemoved = 0;
        let totalRemoved = 0;
        const out = lines.map((ln, idx) => {
          const m = ln.match(/^(?: {1,2}|\t)/);
          if (!m) return ln;
          if (idx === 0) firstRemoved = m[0].length;
          totalRemoved += m[0].length;
          return ln.slice(m[0].length);
        });
        if (totalRemoved > 0) {
          const nextSource = source.slice(0, lineStart) + out.join('\n') + source.slice(b);
          const nextAnchor = Math.max(lineStart, a - firstRemoved);
          const nextFocus = Math.max(lineStart, b - totalRemoved);
          change(nextSource, { anchor: nextAnchor, focus: nextFocus }, sel);
        }
      }
    }
  }

  function edit(event) {
    if (!editable || disposed || editing) return;
    if (shown !== source) renderShown(source, null, false);
    let pos = source.length;
    if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      const { clientX: x, clientY: y } = event;
      const hit = doc.caretPositionFromPoint?.(x, y);
      const fallback = !hit && doc.caretRangeFromPoint?.(x, y);
      const el = rowElement(event.target);
      const row = el && rows[Number(el.dataset.rcLine)];
      pos = (hit ? position(hit.offsetNode, hit.offset) :
        fallback ? position(fallback.startContainer, fallback.startOffset) : null)
        ?? (row ? row.start + row.raw.length : pos);
    }
    editing = true;
    root.dataset.interactive = '';
    root.setAttribute('role', 'textbox');
    root.setAttribute('aria-multiline', 'true');
    root.setAttribute('contenteditable', 'plaintext-only');
    if (!root.isContentEditable) root.setAttribute('contenteditable', 'true');
    root.focus({ preventScroll: true });
    place(caret(pos));
    doc.addEventListener('selectionchange', followCaret);
  }

  function blur() {
    if (!editing) return;
    if (composing) {
      composing = false;
      nativeInput();
    }
    editing = false;
    doc.removeEventListener('selectionchange', followCaret);
    active?.classList.remove('rc-md-source');
    active = null;
    lastEdit = null;
    root.blur();
    for (const attr of ['contenteditable', 'data-interactive', 'role', 'aria-multiline']) {
      root.removeAttribute(attr);
    }
    if (dynamicPreview !== null && shown !== dynamicPreview) {
      renderShown(dynamicPreview, null, false);
    }
    onBlur?.();
  }

  async function toggle(button) {
    if (!editable || composing || !core?.toggleTask || (!editing && dynamicPreview !== null)) return;
    const rev = version;
    const index = Number(rowElement(button).dataset.rcLine);
    const sel = selection() || caret(rows[index].start);
    try {
      const next = await core.toggleTask(source, index);
      if (!disposed && version === rev && typeof next === 'string') change(next, sel, sel);
    } catch {
      // 后台已关闭或任务行失效，保留原文与原勾选状态。
    }
  }

  function contain(event) {
    const { type } = event;
    const box = event.target.closest?.('.rc-md-box');
    if (!editing && !box) return;
    if (!editing && box &&
      root.closest?.('.rc-stage.rc-multi-selected') &&
      root.closest?.('.rc-node.rc-selected')) {
      return;
    }
    event.stopPropagation();
    if (box && type === 'mousedown') event.preventDefault();
    if (box && type === 'click') void toggle(box);
    if (type === 'dragstart' || type === 'drop') event.preventDefault();
  }
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mouseup',
    'click', 'dblclick', 'contextmenu', 'keydown', 'keyup', 'beforeinput', 'input',
    'paste', 'copy', 'cut', 'dragstart', 'drop', 'compositionstart', 'compositionend']) {
    root.addEventListener(type, contain);
  }
  root.addEventListener('keydown', keydown);
  root.addEventListener('beforeinput', beforeInput);
  root.addEventListener('input', nativeInput);
  root.addEventListener('compositionstart', () => {
    beforeNative = selection();
    composing = true;
    root.classList.remove('rc-md-empty');
  });
  root.addEventListener('compositionend', () => {
    composing = false;
    nativeInput();
    root.classList.toggle('rc-md-empty', !source);
  });
  root.addEventListener('paste', event => {
    if (!editing) return;
    event.preventDefault();
    const text = event.clipboardData?.getData('text/plain');
    if (text) insert(text.replace(/\r\n?|\n/g, lineEnding()));
  });
  for (const type of ['copy', 'cut']) root.addEventListener(type, event => {
    const sel = editing && selection();
    if (!sel || sel.anchor === sel.focus || !event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain',
      source.slice(Math.min(sel.anchor, sel.focus), Math.max(sel.anchor, sel.focus)));
    if (type === 'cut') insert('');
  });
  root.addEventListener('blur', blur);

  function setText(value) {
    const text = String(value ?? '');
    if (disposed || (rows.length && text === source)) return;
    undo.length = redo.length = 0;
    lastEdit = null;
    if (rows.length && text !== source) dynamicPreview = null;
    update(text, editing && selection());
  }

  function setDynamicPreview(rendered) {
    if (disposed) return;
    const next = typeof rendered === 'string' ? rendered : null;
    if (next === dynamicPreview) return;
    dynamicPreview = next;
    if (!editing) {
      const target = dynamicPreview !== null ? dynamicPreview : source;
      if (target !== shown) renderShown(target, null, false);
    }
  }

  function destroy() {
    disposed = true;
    doc.removeEventListener('selectionchange', followCaret);
    editing = false;
    root.remove();
    undo.length = redo.length = rows.length = 0;
  }

  setText(initial);
  return {
    setText,
    setDynamicPreview,
    edit,
    blur,
    destroy,
    getScrollTop: () => root.scrollTop,
    setScrollTop(value) { root.scrollTop = Math.max(0, Number(value) || 0); },
    get editing() { return editing; },
  };
}
