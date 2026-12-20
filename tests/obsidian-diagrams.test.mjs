import "./env.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const svgNS = "http://www.w3.org/2000/svg";

const mockState = {
  loadMathJax: async () => {},
  renderMath: () => null,
  finishRenderMath: async () => {},
  loadMermaid: async () => null,
};
globalThis.__rcObsidianDiagramsMock = mockState;

const mockModule = "data:text/javascript," + encodeURIComponent([
  "const s = () => globalThis.__rcObsidianDiagramsMock;",
  "export const loadMathJax = (...args) => s().loadMathJax(...args);",
  "export const renderMath = (...args) => s().renderMath(...args);",
  "export const finishRenderMath = (...args) => s().finishRenderMath(...args);",
  "export const loadMermaid = (...args) => s().loadMermaid(...args);",
].join("\n"));

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "obsidian"
      ? { url: mockModule, shortCircuit: true }
      : next(specifier, context);
  },
});

const { renderDiagram } = await import("../obsidian/diagrams.js").finally(() => hooks.deregister());

class Element {
  children = [];
  attrs = new Map();
  className = "";
  style = {
    maxWidth: "",
    maxHeight: "",
    setProperty(name, value) { this[name] = value; },
  };
  offsetWidth = 180;
  offsetHeight = 48;
  scrollWidth = 186;
  scrollHeight = 48;

  constructor(ownerDocument, localName, namespaceURI = null) {
    this.ownerDocument = ownerDocument;
    this.localName = localName;
    this.namespaceURI = namespaceURI;
  }

  get classList() {
    const self = this;
    return {
      contains: (name) => self.className.split(/\s+/).includes(name),
      add(...names) {
        const list = self.className ? self.className.split(/\s+/) : [];
        for (const name of names) if (name && !list.includes(name)) list.push(name);
        self.className = list.join(" ");
        self.attrs.set("class", self.className);
      },
    };
  }

  get textContent() {
    return this.value ?? this.children.map((child) => child.textContent).join("");
  }

  set textContent(text) {
    this.children = [];
    this.value = text;
  }

  setAttribute(name, value) {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "class") this.className = str;
    if (name === "style") {
      const mw = /max-width\s*:\s*([^;]+)/i.exec(str);
      if (mw) this.style.maxWidth = mw[1].trim();
    }
  }

  getAttribute(name) {
    if (name === "class") return this.attrs.get("class") ?? (this.className || null);
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name) {
    this.attrs.delete(name);
  }

  matches(selector) {
    return selector.split(",").map((part) => part.trim()).some((part) => {
      if (part === this.localName) return true;
      if (part.startsWith(".")) return this.classList.contains(part.slice(1));
      if (part.startsWith("[") && part.endsWith("]")) return this.attrs.has(part.slice(1, -1));
      return false;
    });
  }

  querySelectorAll(selector) {
    const all = this.children.flatMap((child) => [child, ...child.querySelectorAll("*")]);
    if (selector === "*") return all;
    return all.filter((el) => el.matches(selector));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }

  append(...nodes) {
    for (const child of nodes) {
      child.remove();
      this.children.push(child);
      child.parent = this;
    }
  }

  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.remove();
    this.append(...nodes);
  }
}

function parseTagTree(doc, markup, mode) {
  const isHtml = mode === "text/html";
  if (!isHtml && /<br>/.test(markup)) {
    const err = new Element(doc, "parsererror");
    return { documentElement: err, querySelector: (sel) => (sel === "parsererror" ? err : null) };
  }
  const nodes = [];
  for (const match of markup.matchAll(/<([\w-]+)\b([^>]*?)(\/?)>/g)) {
    const [, tag, rawAttrs] = match;
    const el = new Element(doc, tag, svgNS);
    for (const [, name, value] of rawAttrs.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      el.setAttribute(name, value);
    }
    nodes.push(el);
  }
  const svgIndex = nodes.findIndex((el) => el.localName === "svg");
  const svg = svgIndex >= 0 ? nodes[svgIndex] : new Element(doc, "div");
  if (svgIndex >= 0) {
    for (const child of nodes.slice(svgIndex + 1)) svg.append(child);
  }
  if (isHtml) {
    const body = new Element(doc, "body");
    if (svgIndex >= 0) body.append(svg);
    return { body, querySelector: (sel) => body.querySelector(sel) };
  }
  return { documentElement: svg, querySelector: () => null };
}

function createHost(t, { dark = false, pele = null } = {}) {
  const byId = new Map();
  const imported = [];
  const doc = {
    createElement: (tag) => new Element(doc, tag),
    importNode(el) {
      imported.push(el);
      el.ownerDocument = doc;
      return el;
    },
    getElementById: (id) => byId.get(id) ?? null,
    registerById(id, el) {
      byId.set(id, el);
      const origRemove = el.remove.bind(el);
      el.remove = () => {
        byId.delete(id);
        origRemove();
      };
    },
    defaultView: {
      pele,
      DOMParser: class {
        parseFromString(markup, mime) {
          return parseTagTree(doc, markup, mime);
        }
      },
    },
  };
  doc.body = doc.createElement("body");
  if (dark) doc.body.className = "theme-dark";
  const parent = doc.createElement("section");

  const prevPele = globalThis.pele;
  delete globalThis.pele;
  t.after(() => {
    if (prevPele === undefined) delete globalThis.pele;
    else globalThis.pele = prevPele;
  });

  return { doc, parent, imported, byId };
}

test("Obsidian 1.15+ 优先调用原生 Pele 引擎，完整放行 CSS 变量且不污染全局 initialize", async (t) => {
  let initCalled = 0;
  let peleSource = null;
  const pele = {
    render(source) {
      peleSource = source;
      return {
        svg: '<svg class="pele-diagram" viewBox="0 0 320 110" style="max-width: 320px"><style>.node{fill:var(--pele-surface)}</style><rect fill="var(--pele-surface)" stroke="var(--pele-border)"/><path marker-end="url(#arrow)" stroke="var(--pele-line)"/><script>alert(1)</script></svg>',
        width: 320,
        height: 110,
      };
    },
  };
  mockState.loadMermaid = async () => ({
    initialize() { initCalled++; },
    async render() { throw new Error("存在 Pele 时不应回退旧接口"); },
  });

  const { parent } = createHost(t, { dark: true, pele });
  const source = "flowchart LR\n    A[构思] --> B[绘制]\n    B --> C[交付]";
  const size = await renderDiagram(parent, { type: "mermaid", source });

  assert.deepEqual(size, { width: 320, height: 110 });
  assert.equal(peleSource, source);
  assert.equal(initCalled, 0);

  const [root] = parent.children;
  assert.equal(root.className, "rc-diagram mermaid");
  assert.equal(root.getAttribute("data-tone"), "dark");
  const [svg] = root.children;
  assert.ok(svg.classList.contains("pele-diagram"));
  assert.ok(svg.classList.contains("rc-diagram-svg"));
  assert.equal(svg.getAttribute("width"), "100%");
  assert.equal(svg.getAttribute("height"), "100%");
  assert.equal(svg.style.maxWidth, "");
  assert.equal(svg.querySelector("rect").getAttribute("fill"), "var(--pele-surface)");
  assert.equal(svg.querySelector("path").getAttribute("marker-end"), "url(#arrow)");
  assert.equal(svg.querySelector("script"), null);
});

test("旧版 Obsidian 回退 loadMermaid().render()，兼容 foreignObject 非自闭合标签、补齐 viewBox 并在失败时清理残留节点", async (t) => {
  let initCalled = 0;
  let capturedId = "";
  const { doc, parent, byId } = createHost(t);
  mockState.loadMermaid = async () => ({
    initialize() { initCalled++; },
    async render(id, source) {
      capturedId = id;
      if (source === "bad-graph") {
        doc.registerById(id, doc.createElement("div"));
        doc.registerById("d" + id, doc.createElement("div"));
        throw new Error("Syntax error in text");
      }
      return {
        svg: '<svg width="240" height="90"><g><foreignObject><div>日出<br>清晨</div></foreignObject></g></svg>',
      };
    },
  });

  const size = await renderDiagram(parent, { type: "mermaid", source: "graph TD\nA-->B" });
  assert.deepEqual(size, { width: 240, height: 90 });
  assert.equal(initCalled, 0);
  const svg = parent.children[0].children[0];
  assert.equal(svg.getAttribute("viewBox"), "0 0 240 90");

  const previous = parent.children[0];
  await assert.rejects(renderDiagram(parent, { type: "mermaid", source: "bad-graph" }), /Syntax error/);
  assert.equal(parent.children[0], previous);
  assert.equal(byId.has(capturedId), false);
  assert.equal(byId.has("d" + capturedId), false);
});

test("LaTeX 直接调用 Obsidian 原生 MathJax，支持跨窗口导入、容器缩放测量与语法错误检测", async (t) => {
  const calls = [];
  const mainDoc = { id: "main-window" };
  mockState.loadMathJax = async () => { calls.push("loadMathJax"); };
  mockState.finishRenderMath = async () => { calls.push("finishRenderMath"); };
  mockState.renderMath = (source, display) => {
    calls.push(["renderMath", source, display]);
    const container = new Element(mainDoc, "mjx-container");
    if (source.includes("\\bad")) {
      const err = new Element(mainDoc, "mjx-merror");
      err.setAttribute("data-mjx-error", "Missing close brace");
      container.append(err);
    } else {
      const math = new Element(mainDoc, "mjx-math");
      math.textContent = source;
      container.append(math);
    }
    return container;
  };

  const { doc, parent, imported } = createHost(t);
  const size = await renderDiagram(parent, { type: "latex", source: "$$\\frac{a}{b}$$" });

  assert.deepEqual(calls, ["loadMathJax", ["renderMath", "\\frac{a}{b}", true], "finishRenderMath"]);
  assert.deepEqual(size, { width: 186, height: 48 });
  assert.equal(doc.body.children.length, 0);
  assert.equal(imported.length, 1);
  const [root] = parent.children;
  assert.equal(root.className, "rc-diagram");
  assert.match(root.style["--rc-math-x"], /cqw$/);
  assert.match(root.style["--rc-math-y"], /cqh$/);

  await assert.rejects(renderDiagram(parent, { type: "latex", source: "\\bad{" }), /Missing close brace/);
  assert.equal(parent.children[0], root);

  await assert.rejects(renderDiagram(parent, { type: "latex", source: "$$$$" }), /公式不能为空/);
  assert.equal(parent.children[0], root);
});
