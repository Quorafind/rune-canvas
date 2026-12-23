import { adaptDarkColor, clamp, colorOf, isDarkSurface } from "./ui/geometry.js";

// 元素只使用局部坐标。平移和缩放留给画布，浏览器可以直接重绘矢量路径和文字。
const NS = "http://www.w3.org/2000/svg";
const PAPER = "var(--rc-paper, #f6f7f4)";
const TAU = Math.PI * 2;
const kinds = new Set(["rectangle", "stickynote", "diamond", "ellipse", "line", "arrow", "text", "draw", "freedraw"]);
const geometryCache = new WeakMap();
const measurers = new WeakMap();
let patternId = 0;

const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const length = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const point = ([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000].join(" ");
const opacity = raw => clamp(finite(raw.opacity, 100), 0, 100) / 100;

export function isShape(node) {
    return node?.type === "text" && kinds.has(node.excalidraw?.type) && !node.excalidraw.isDeleted;
}

export function isEditablePolyline(node) {
    return isShape(node) && (node.excalidraw.type === "line" || node.excalidraw.type === "arrow");
}

/** 判断图形是否支持双击原地居中编辑文字（覆盖矩形、圆角矩形、便签、椭圆、菱形、多边形/三角形/云朵等闭合图形及自由文本/折线）。 */
export function isTextBoxShape(node) {
    if (!isShape(node)) return false;
    const type = node.excalidraw?.type;
    return type !== "draw" && type !== "freedraw";
}

/** 计算图形内部居中文字编辑框的局部几何与排版样式，与 SVG 渲染 1:1 对齐。 */
export function shapeTextMetrics(node, core, activePalette, dark = false) {
    if (!isTextBoxShape(node)) return null;
    const g = geometry(node, core);
    const { raw, w, h, linear } = g;
    const standalone = raw.type === "text";
    const style = standalone ? raw : node.excalidrawBoundText ?? {};
    const fontSize = clamp(finite(style.fontSize, 20), 1, 1024);
    const lineHeight = clamp(finite(style.lineHeight, 1.25), 0.5, 4);
    const fontFamily = fonts[finite(style.fontFamily)] ?? "Inter, 'Microsoft YaHei', sans-serif";
    const ratio = raw.type === "diamond" ? 0.55 : raw.type === "ellipse" ? 0.71 : 1;
    const pad = standalone || ratio < 1 ? 0 : 8;
    const width = Math.max(48, Math.round(w * ratio - 2 * pad));
    const height = Math.max(Math.ceil(fontSize * lineHeight) + 8, Math.round(h * ratio - 2 * pad));
    const center = linear && g.points.length
        ? along(g.points, finite(style.labelPosition, 0.5))
        : [w / 2, h / 2];
    const textAlign = linear ? "center" : style.textAlign ?? (standalone ? "left" : "center");
    const verticalAlign = linear ? "middle" : style.verticalAlign ?? (standalone ? "top" : "middle");
    const stroke = adaptDarkColor(color(node.color, color(raw.strokeColor, "#213130", activePalette), activePalette), dark, "stroke");
    const textColor = standalone ? stroke : adaptDarkColor(color(style.strokeColor, "#213130"), dark, "stroke");
    return {
        cx: center[0],
        cy: center[1],
        width,
        height,
        fontSize,
        lineHeight,
        fontFamily,
        textAlign,
        verticalAlign,
        color: textColor,
        angle: finite(raw.angle),
        linear,
        standalone,
    };
}

/** 提取 line / arrow 形状的可编辑世界坐标顶点列表与是否闭合。 */
export function shapeWorldPoints(node, core) {
    if (!isEditablePolyline(node)) return null;
    const raw = node.excalidraw;
    const w = Math.max(1, finite(node.width)), h = Math.max(1, finite(node.height));
    const input = [node.x, node.y, w, h].every(Number.isInteger) ? node
        : { ...node, x: 0, y: 0, width: 1, height: 1 };
    const units = core?.normalizedPoints?.(input) ?? normalized(raw);
    let local = units.map(([ux, uy]) => [finite(ux, 0.5) * w, finite(uy, 0.5) * h]);
    local = local.filter((p, i, all) => i === 0 || length(p, all[i - 1]) > 1e-6);
    if (local.length < 2) local = [[0, 0], [w, h]];
    const loop = local.length > 2 && length(local[0], local.at(-1)) < 1e-6;
    const closed = raw.type === "line" && (loop || raw.polygon === true);
    if (closed && loop) local.pop();
    const angle = finite(raw.angle);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const cx = node.x + w / 2, cy = node.y + h / 2;
    const points = local.map(([lx, ly]) => {
        const dx = lx - w / 2, dy = ly - h / 2;
        return [
            Math.round((cx + dx * cos - dy * sin) * 100) / 100,
            Math.round((cy + dx * sin + dy * cos) * 100) / 100,
        ];
    });
    return { points, closed };
}

// 不把源文件中的 url(...)、CSS 变量、标记或事件处理器交给浏览器。
function color(value, fallback, activePalette) {
    if (typeof value !== "string") return fallback;
    return /^(?:none|transparent|black|white|(?:rgb|hsl)a?\([\d.,%\s/+-]+\))$/i.test(value)
        ? value : colorOf(value, fallback, activePalette);
}

function add(parent, tag, attrs) {
    const el = parent.ownerDocument.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value != null) el.setAttribute(key, String(value));
    }
    parent.appendChild(el);
    return el;
}

// 交互预览可能先于首次挂载发生。此时按 exchange::normalized_points 的规则计算。
function normalized(raw) {
    const points = Array.isArray(raw.points)
        ? raw.points.filter(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1])) : [];
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const [x, y] of points) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
    }
    return points.map(([x, y]) => [
        right > left ? (x - left) / (right - left) : 0.5,
        bottom > top ? (y - top) / (bottom - top) : 0.5,
    ]);
}

// 一段由起点、零至两个控制点、终点构成。命中测试和箭头方向共用同一条轮廓。
function corners(vertices, closed, radius) {
    const segments = [];
    const n = vertices.length;
    let first, last;
    for (let i = 0; i < n; i++) {
        const p = vertices[i], a = vertices[(i + n - 1) % n], b = vertices[(i + 1) % n];
        const r = !closed && (!i || i === n - 1) ? 0 : Math.min(radius, length(a, p) / 2, length(b, p) / 2);
        const enter = r ? mix(p, a, r / length(a, p)) : p;
        const leave = r ? mix(p, b, r / length(b, p)) : p;
        if (last && length(last, enter) > 1e-6) segments.push([last, enter]);
        if (r) segments.push([enter, p, leave]);
        first ??= enter;
        last = leave;
    }
    if (closed && length(last, first) > 1e-6) segments.push([last, first]);
    return segments;
}

function ellipse(w, h, arc) {
    const start = finite(arc?.start);
    const sweep = clamp(finite(arc?.sweep, TAU), 0, TAU) || TAU;
    const count = Math.ceil(sweep / (Math.PI / 4));
    const step = sweep / count, k = 4 / 3 * Math.tan(step / 4);
    const at = (a, tangent = 0) => [
        (1 + Math.cos(a) - Math.sin(a) * tangent) * w / 2,
        (1 + Math.sin(a) + Math.cos(a) * tangent) * h / 2,
    ];
    const segments = [];
    for (let i = 0; i < count; i++) {
        const a = start + i * step, b = a + step;
        segments.push([at(a), at(a, k), at(b, -k), at(b)]);
    }
    if (sweep < TAU - 1e-6) {
        const center = [w / 2, h / 2];
        segments.push([at(start + sweep), center], [center, at(start)]);
    }
    return segments;
}

function sample(segments) {
    const points = [segments[0][0]];
    for (const [a, b, c, d] of segments) {
        if (!c) {
            points.push(b);
            continue;
        }
        const steps = clamp(Math.ceil(Math.sqrt(length(a, d || c))), 3, 32);
        for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const left = mix(mix(a, b, t), mix(b, c, t), t);
            points.push(d ? mix(left, mix(mix(b, c, t), mix(c, d, t), t), t) : left);
        }
    }
    return points;
}

// 现代 freedraw 在导入时归入 runeInk。遗留 draw 节点也走同一套 Rust 压感轮廓。
function penOutline(node, core, vertices) {
    const raw = node.excalidraw;
    const marker = raw.strokeOptions?.variability === "constant";
    const samples = vertices.map(([x, y], i) => ({
        x, y, time: i / 60,
        pressure: raw.simulatePressure || !Number.isFinite(raw.pressures?.[i]) ? null : raw.pressures[i],
    }));
    return core.outline({
        id: node.id, brush: marker ? "highlighter" : "pen", samples,
        color: color(node.color, "#213130"), opacity: opacity(raw),
        width: clamp(finite(raw.strokeWidth, 1), 0.01, 512) * (marker ? 1.4 : 4.25),
    });
}

function geometry(node, core) {
    const raw = node.excalidraw, kind = raw.type;
    const w = Math.max(1, finite(node.width)), h = Math.max(1, finite(node.height));
    const pen = kind === "draw" || kind === "freedraw";
    const linear = pen || kind === "arrow" || kind === "line";
    let closed = !linear, segments = [];
    if (kind === "ellipse") {
        segments = ellipse(w, h, raw.arc);
    } else if (kind !== "text") {
        let vertices = kind === "diamond"
            ? [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]
            : [[0, 0], [w, 0], [w, h], [0, h]];
        let radius = kind === "stickynote" ? 5 : 0;
        if (raw.roundness) radius = clamp(finite(raw.roundness.value, 32), 0, Math.min(w, h) / 4);
        if (linear) {
            // 拖拽预览允许小数。协议层只接受整数，局部点则与包围盒的绝对位置和大小无关。
            const input = [node.x, node.y, w, h].every(Number.isInteger) ? node
                : { ...node, x: 0, y: 0, width: 1, height: 1 };
            const units = core?.normalizedPoints?.(input) ?? normalized(raw);
            vertices = units.map(([x, y]) => [finite(x, 0.5) * w, finite(y, 0.5) * h]);
            if (pen && vertices.length && core?.outline) {
                const points = penOutline(node, core, vertices);
                if (points.length > 2) {
                    points.push(points[0]);
                    return { raw, w, h, linear, pen, points, closed: true, segments, ink: true };
                }
            }
            vertices = vertices.filter((p, i, all) => i === 0 || length(p, all[i - 1]) > 1e-6);
            if (vertices.length < 2) vertices = [[0, 0], [w, h]];
            const loop = vertices.length > 2 && length(vertices[0], vertices.at(-1)) < 1e-6;
            closed = kind === "line" && (loop || raw.polygon === true);
            if (closed && loop) vertices.pop();
            radius = raw.elbowed ? 12 : raw.roundness || pen ? Infinity : 0;
        }
        segments = corners(vertices, closed, radius);
    }
    return { raw, w, h, closed, linear, pen, segments, points: segments.length ? sample(segments) : [] };
}

// 随机量只来自文档的 seed。弯曲控制点而固定端点，拖动与相机变换不会抖动。
function pathData(g, roughness = 0, seed = 1) {
    let d = "M" + point(g.segments[0][0]);
    function random() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2147483648 - 1;
    }
    for (const segment of g.segments) {
        const a = segment[0], b = segment.at(-1);
        const amp = Math.min(roughness * 2.5, length(a, b) * 0.1);
        const shift = ([x, y]) => point([x + random() * amp, y + random() * amp]);
        if (segment.length === 4) d += "C" + shift(segment[1]) + " " + shift(segment[2]) + " ";
        else if (segment.length === 3) d += "Q" + shift(segment[1]) + " ";
        else if (amp) d += "Q" + shift(mix(a, b, 0.5)) + " ";
        else d += "L";
        d += point(b);
    }
    return d + (g.closed ? "Z" : "");
}

function fillPaint(layer, raw, width, dark) {
    const baseFill = color(raw.backgroundColor, raw.type === "stickynote" ? "#fff3bf" : "none");
    const fill = adaptDarkColor(baseFill, dark, "fill");
    const style = raw.fillStyle;
    if (fill === "transparent" || fill === "none" || !["hachure", "cross-hatch", "zigzag"].includes(style)) return fill;
    const id = "rc-hatch-" + ++patternId, gap = Math.max(4, width * 4);
    const pattern = add(add(layer, "defs", {}), "pattern", {
        id, width: gap, height: gap, patternUnits: "userSpaceOnUse", patternTransform: "rotate(-44)",
    });
    let d = "M0 " + gap / 2 + "H" + gap;
    if (style === "cross-hatch") d += "M" + gap / 2 + " 0V" + gap;
    if (style === "zigzag") d = "M0 " + gap * 0.8 + "L" + gap / 2 + " " + gap * 0.2 + "L" + gap + " " + gap * 0.8;
    add(pattern, "path", { d, fill: "none", stroke: fill, "stroke-width": Math.max(0.6, width * 0.55) });
    return "url(#" + id + ")";
}

const endType = raw => raw.endArrowhead === undefined && raw.type === "arrow" ? "arrow" : raw.endArrowhead;
const headSize = width => 12 + width * 1.6;

function arrowhead(layer, type, tip, next, stroke, width) {
    if (!type || type === "none" || typeof type !== "string") return;
    const angle = Math.atan2(next[1] - tip[1], next[0] - tip[0]) * 360 / TAU;
    const size = headSize(width);
    const head = add(layer, "g", {
        transform: "translate(" + point(tip) + ") rotate(" + angle + ") scale(" + size + ")",
        fill: "none", stroke, "stroke-width": width / size,
    });
    const fill = type.endsWith("_outline") ? PAPER : stroke;
    const bar = x => add(head, "path", { d: "M" + x + " -.45v.9" });
    if (["circle", "circle_outline", "dot"].includes(type)) {
        add(head, "circle", { cx: 0.36, cy: 0, r: 0.35, fill });
    } else if (type === "bar") bar(0);
    else if (type.startsWith("triangle")) add(head, "path", { d: "M0 0L.9 -.45V.45Z", fill });
    else if (type.startsWith("diamond")) add(head, "path", { d: "M0 0L.56 -.38L1.12 0L.56 .38Z", fill });
    else if (/^(cardinality|crowfoot)_/.test(type)) {
        if (type.endsWith("many")) add(head, "path", { d: "M0 -.44L.72 0L0 .44" });
        else bar(0.42);
        if (type.includes("zero_or")) add(head, "circle", { cx: 1.1, cy: 0, r: 0.26, fill: PAPER });
        else if (/one_or|exactly/.test(type)) bar(0.9);
    } else add(head, "path", { d: "M1 -.44L0 0L1 .44" });
}

function drawOutline(layer, g, stroke, dark) {
    const { raw, points } = g;
    const width = clamp(finite(raw.strokeWidth, 1), 0, 512);
    const fill = g.closed ? fillPaint(layer, raw, width, dark) : "none";
    const dash = raw.strokeStyle === "dashed" ? [8, 5 + width] : raw.strokeStyle === "dotted" ? [0.08, 2.5 + width] : null;
    const roughness = g.pen || points.length > 4096 ? 0 : clamp(finite(raw.roughness, 1), 0, 3);
    const double = roughness > 0.4 && !dash && width > 0;
    for (let i = 0; i <= Number(double); i++) {
        add(layer, "path", {
            d: pathData(g, roughness, finite(raw.seed, 1) + i * 7411),
            fill: i === 0 ? fill : "none", "fill-rule": "evenodd",
            stroke, "stroke-width": double ? width * 0.82 : width,
            "stroke-dasharray": dash?.join(" "),
        });
    }
    if (g.closed || !width || g.pen) return;
    arrowhead(layer, raw.startArrowhead, points[0], points[1], stroke, width);
    arrowhead(layer, endType(raw), points.at(-1), points.at(-2), stroke, width);
}

function along(points, fraction) {
    let total = 0;
    for (let i = 1; i < points.length; i++) total += length(points[i - 1], points[i]);
    let remaining = total * clamp(fraction, 0, 1);
    for (let i = 1; i < points.length; i++) {
        const distance = length(points[i - 1], points[i]);
        if (distance && remaining <= distance) return mix(points[i - 1], points[i], remaining / distance);
        remaining -= distance;
    }
    return points.at(-1);
}

const fonts = {
    1: "Virgil, 'Segoe Print', KaiTi, cursive", 2: "Helvetica, Arial, sans-serif",
    3: "Cascadia, Consolas, monospace", 5: "Excalifont, 'Segoe Print', KaiTi, cursive",
    6: "Nunito, Arial, sans-serif", 7: "'Lilita One', 'Arial Black', sans-serif",
    8: "'Comic Shanns', monospace", 9: "'Liberation Sans', Arial, sans-serif", 10: "Assistant, sans-serif",
};

function wrap(text, width, ctx) {
    const lines = [];
    for (const paragraph of text.split(/\r\n?|\n/)) {
        if (ctx.measureText(paragraph).width <= width) {
            lines.push(paragraph);
            continue;
        }
        let line = "";
        const append = word => {
            if (line && ctx.measureText(line + word).width > width) {
                lines.push(line.trimEnd());
                line = "";
            }
            if (line || word.trim()) line += word;
        };
        for (const word of paragraph.match(/\s+|[\w'’-]+|./gu) ?? []) {
            if (ctx.measureText(word).width <= width) append(word);
            else for (const char of word) append(char);
        }
        lines.push(line);
    }
    return lines;
}

function label(layer, node, g, stroke, dark) {
    const { raw, w, h, linear } = g;
    const standalone = raw.type === "text";
    const style = standalone ? raw : node.excalidrawBoundText ?? {};
    const font = clamp(finite(style.fontSize, 20), 1, 1024);
    const leading = font * clamp(finite(style.lineHeight, 1.25), 0.5, 4);
    const family = fonts[finite(style.fontFamily)] ?? "Inter, 'Microsoft YaHei', sans-serif";
    const doc = layer.ownerDocument;
    if (!measurers.has(doc)) measurers.set(doc, doc.createElement("canvas").getContext("2d"));
    const ctx = measurers.get(doc);
    ctx.font = font + "px " + family;
    const ratio = raw.type === "diamond" ? 0.55 : raw.type === "ellipse" ? 0.71 : 1;
    const pad = standalone || ratio < 1 ? 0 : 6;
    const width = Math.max(1, w * ratio - 2 * pad), height = Math.max(1, h * ratio - 2 * pad);
    const center = linear ? along(g.points, finite(style.labelPosition, 0.5)) : [w / 2, h / 2];
    const align = linear ? "center" : style.textAlign ?? (standalone ? "left" : "center");
    const vertical = linear ? "middle" : style.verticalAlign ?? (standalone ? "top" : "middle");
    const anchor = align === "left" ? "start" : align === "right" ? "end" : "middle";
    const x = center[0] + (anchor === "start" ? -width / 2 : anchor === "end" ? width / 2 : 0);
    const body = style.originalText === node.text && typeof style.text === "string" ? style.text : node.text;
    const lines = wrap(body, linear || style.autoResize ? Infinity : width, ctx);
    const block = lines.length * leading;
    const y = center[1] - block / 2 + (vertical === "top" ? (block - height) / 2 : vertical === "bottom" ? (height - block) / 2 : 0);
    if (linear) {
        const span = lines.reduce((max, line) => Math.max(max, ctx.measureText(line).width), 0) + 8;
        g.label = { x: x - span / 2, y, width: span, height: block };
        add(layer, "rect", { ...g.label, rx: 3, fill: PAPER });
    }
    const textColor = standalone ? stroke : adaptDarkColor(color(style.strokeColor, "#213130"), dark, "stroke");
    const text = add(layer, "text", {
        fill: textColor,
        "font-family": family, "font-size": font, "text-anchor": anchor, "dominant-baseline": "central",
        opacity: standalone ? 1 : opacity(style), "xml:space": "preserve",
    });
    lines.forEach((line, i) => {
        add(text, "tspan", { x, y: y + (i + 0.5) * leading }).textContent = line;
    });
}

export function renderShape(parent, node, core, activePalette, options = {}) {
    if (!isShape(node)) return false;
    const dark = isDarkSurface(parent);
    const g = geometry(node, core);
    const { w, h, raw } = g;
    const svg = parent.ownerDocument.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "rc-shape-svg");
    const layer = add(svg, "g", {
        transform: "rotate(" + finite(raw.angle) * 360 / TAU + " " + w / 2 + " " + h / 2 + ")",
        opacity: opacity(raw), "stroke-linecap": "round", "stroke-linejoin": "round",
    });
    const stroke = adaptDarkColor(color(node.color, color(raw.strokeColor, "#213130", activePalette), activePalette), dark, "stroke");
    if (g.ink) add(layer, "path", { d: "M" + g.points.map(point).join(" ") + "Z", fill: stroke });
    else if (g.segments.length) drawOutline(layer, g, stroke, dark);
    if (!options?.hideText && typeof node.text === "string" && node.text) label(layer, node, g, stroke, dark);
    geometryCache.set(node, { raw, w, h, points: g.points, label: g.label, closed: g.closed });
    parent.replaceChildren(svg);
    return true;
}

/** 点和容差均为世界坐标。旋转取逆后，在路径局部空间计算线段距离和奇偶填充。 */
export function hitShape(node, point, tolerance = 0) {
    if (!isShape(node) || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
    const raw = node.excalidraw;
    const w = Math.max(1, finite(node.width)), h = Math.max(1, finite(node.height));
    const dx = point.x - node.x - w / 2, dy = point.y - node.y - h / 2;
    const a = finite(raw.angle), cos = Math.cos(a), sin = Math.sin(a);
    const x = w / 2 + dx * cos + dy * sin, y = h / 2 - dx * sin + dy * cos;
    const width = clamp(finite(raw.strokeWidth, 1), 0, 512);
    const margin = Math.max(0, finite(tolerance)) + width / 2;
    const inside = (left, top, width, height) =>
        x >= left - margin && x <= left + width + margin && y >= top - margin && y <= top + height + margin;
    const cached = geometryCache.get(node);
    const valid = cached?.raw === raw && cached.w === w && cached.h === h;
    if (valid && cached.label) {
        const box = cached.label;
        if (inside(box.x, box.y, box.width, box.height)) return true;
    }
    const line = raw.type === "arrow" || raw.type === "line";
    const extra = line ? headSize(width) * 1.5 : raw.type === "draw" || raw.type === "freedraw" ? width * 3 : 0;
    if (!inside(-extra, -extra, w + 2 * extra, h + 2 * extra)) return false;
    if (raw.type === "text") return true;
    const { points, closed } = valid ? cached : geometry(node);
    if (line && !closed && width) {
        // 箭头宽于水平或竖直线段的包围盒，单独在端点的切线坐标中判定。
        const near = (type, tip, next) => {
            if (!type || type === "none") return false;
            const tx = next[0] - tip[0], ty = next[1] - tip[1];
            const scale = Math.hypot(tx, ty) || 1;
            const u = ((x - tip[0]) * tx + (y - tip[1]) * ty) / scale;
            const v = ((x - tip[0]) * ty - (y - tip[1]) * tx) / scale;
            const size = headSize(width);
            const extent = type === "bar" ? 0 : type === "arrow" ? size : size * 1.4;
            return u >= -margin && u <= extent + margin && Math.abs(v) <= size * 0.46 + margin;
        };
        if (near(raw.startArrowhead, points[0], points[1]) ||
            near(endType(raw), points.at(-1), points.at(-2))) return true;
    }
    let fill = false;
    for (let i = 1; i < points.length; i++) {
        const [ax, ay] = points[i - 1], [bx, by] = points[i];
        const vx = bx - ax, vy = by - ay;
        const t = clamp(((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1), 0, 1);
        if ((x - ax - vx * t) ** 2 + (y - ay - vy * t) ** 2 <= margin ** 2) return true;
        if (closed && (ay > y) !== (by > y) && x < ax + (y - ay) * vx / vy) fill = !fill;
    }
    return fill;
}
