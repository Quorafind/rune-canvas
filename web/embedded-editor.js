import { renderEmbedPreview } from './embedded.js'
import { append, icon } from './ui/chrome.js'
import { delayCall, stopDelay } from './timers.js'

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const unit = value => clamp(value, 0, 1)
const ordered = ([x, y], [u, v]) => [Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)]
const titles = {latex:'LaTeX 公式', mermaid:'Mermaid 图表', pdf:'PDF 页面'}
const samples = {
  latex: String.raw`\int_0^1 x^n\,dx = \frac{1}{n+1}`,
  mermaid: 'flowchart TD\n  A[收集素材] --> B{素材齐全？}\n  B -->|否| C[补充资料]\n  B -->|是| D[开始创作]',
}

// 拖拽空间采用页面左上角为原点的比例坐标，存储空间是旋转前 PDF 的实际点坐标。
// 优先沿用 PDF.js 的变换矩阵，保留 CropBox 原点、旋转和 UserUnit。
function pageGeometry(info) {
  const viewport = info.viewport
  const w = viewport?.width ?? info.width, h = viewport?.height ?? info.height
  const [l, b, r, t] = info.viewBox ?? viewport?.viewBox ?? [0, 0, w, h]
  if (![w, h, l, b, r, t].every(Number.isFinite) || w <= 0 || h <= 0 || r <= l || t <= b) {
    throw new Error('无法读取 PDF 页面尺寸')
  }
  const toPdf = (x, y) => viewport
    ? viewport.convertToPdfPoint(x * w, y * h)
    : [l + x * (r - l), t - y * (t - b)]
  const toScreen = (x, y) => {
    if (!viewport) return [(x - l) / (r - l), (t - y) / (t - b)]
    const [u, v] = viewport.convertToViewportPoint(x, y)
    return [u / w, v / h]
  }
  return {
    bounds:[l, b, r, t], ratio:w / h,
    screen([x, y, u, v]) { return ordered(toScreen(x, y), toScreen(u, v)).map(unit) },
    pdf([x, y, u, v]) {
      return ordered(toPdf(x, y), toPdf(u, v)).map((value, i) => {
        const min = i % 2 ? b : l, max = i % 2 ? t : r
        if (Math.abs(value - min) < 1e-7) return min
        if (Math.abs(value - max) < 1e-7) return max
        return clamp(Math.round(value * 100) / 100, min, max)
      })
    },
  }
}

function button(parent, caption, className, glyph) {
  const el = append(parent, 'rc-ee-button ' + className, null, 'button')
  el.type = 'button'
  if (glyph) {
    const svg = icon(parent.ownerDocument, glyph, 17)
    svg.setAttribute('aria-hidden', 'true')
    el.append(svg)
    el.title = caption
    el.setAttribute('aria-label', caption)
  } else el.textContent = caption
  return el
}

function numeric(parent, name, min, max, step = 'any') {
  const input = append(parent, 'rc-ee-number', null, 'input')
  input.type = 'number'
  input.inputMode = step === 'any' ? 'decimal' : 'numeric'
  input.step = step
  if (min != null) input.min = min
  if (max != null) input.max = max
  input.setAttribute('aria-label', name)
  return input
}

function codeControls(panel, spec, ui) {
  const original = String(spec.source ?? '')
  const normalized = original.replace(/\r\n?/g, '\n')
  const sample = samples[spec.type]
  const header = append(panel, 'rc-ee-caption')
  append(header, '', '源码', 'span')
  const example = button(header, '填入示例', 'rc-ee-link')
  const area = append(panel, 'rc-ee-source', null, 'textarea')
  area.value = normalized
  area.placeholder = sample
  area.spellcheck = false
  area.autocomplete = 'off'
  area.setAttribute('autocapitalize', 'off')
  area.setAttribute('autocorrect', 'off')
  area.setAttribute('aria-label', titles[spec.type] + '源码')
  const tip = spec.type === 'latex'
    ? '直接写公式，Enter 换行。'
    : '首行指定图表类型，Enter 换行。'
  append(panel, 'rc-ee-hint', tip)
  let composing = false
  function cleanLatex(raw) {
    const trimmed = raw.trim()
    const match = trimmed.match(/^\$\$([\s\S]*)\$\$$/) ||
      trimmed.match(/^\\\[([\s\S]*)\\\]$/)
    return match ? match[1].trim() : raw
  }
  function refresh(delay = 0) {
    const hasSource = Boolean(area.value.trim())
    example.hidden = hasSource
    area.removeAttribute('aria-invalid')
    if (hasSource) {
      let source = area.value === normalized ? original :
        original.includes('\r\n') ? area.value.replaceAll('\n', '\r\n') : area.value
      if (spec.type === 'latex') {
        source = cleanLatex(source)
        if (!source.trim()) {
          area.setAttribute('aria-invalid', 'true')
          ui.invalid('公式内容不能为空（无需输入外层 $$ 分隔符）。')
          return
        }
        if (source.includes('$$')) {
          area.setAttribute('aria-invalid', 'true')
          ui.invalid('LaTeX 公式正文内部不能包含 $$ 分隔符，否则会导致 Excalidraw Markdown 保存失败。')
          return
        }
      }
      ui.render({...spec, source}, delay)
    } else {
      ui.invalidate('输入源码或填入示例，即可查看预览。')
    }
  }
  area.oncompositionstart = () => {
    composing = true
    ui.invalidate()
  }
  area.oncompositionend = () => { composing = false; refresh(120) }
  area.oninput = event => { if (!composing && !event?.isComposing) refresh(150) }
  example.onclick = () => {
    area.value = sample
    area.focus()
    refresh()
  }
  return {
    start() { area.focus({preventScroll:true}); refresh() },
    loaded(_, data) { ui.valid(data) },
    failed(error) { area.setAttribute('aria-invalid', 'true'); ui.invalid(error) },
  }
}

function pdfControls(panel, spec, ui) {
  const file = String(spec.file ?? '')
  const name = append(panel, 'rc-ee-filename', file.split(/[\\/]/).at(-1))
  name.title = file
  const nav = append(panel, 'rc-ee-nav')
  const previous = button(nav, '上一页', 'rc-ee-previous', 'right')
  const page = numeric(nav, 'PDF 页码', 1, null, '1')
  page.value = spec.page ?? 1
  const total = append(nav, 'rc-ee-pages', '/ … 页', 'span')
  const next = button(nav, '下一页', '', 'right')
  const tools = append(panel, 'rc-ee-caption rc-ee-croptitle')
  append(tools, '', '裁剪范围 · pt', 'span')
  const reset = button(tools, '还原整页', 'rc-ee-link')
  const grid = append(panel, 'rc-ee-grid')
  const inputs = ['左 x₁', '下 y₁', '右 x₂', '上 y₂'].map(text => {
    const label = append(grid, 'rc-ee-label', null, 'label')
    append(label, '', text, 'span')
    return numeric(label, text)
  })
  append(panel, 'rc-ee-hint', '在页面上拖动框选。拖动框内移动，拖动四角调整。数值按旋转前的 PDF 坐标填写。')
  const surface = append(ui.media, 'rc-ee-surface')
  surface.setAttribute('aria-hidden', 'true')
  const crop = append(surface, 'rc-ee-crop')
  for (const corner of ['nw','ne','sw','se']) {
    append(crop, 'rc-ee-grip', null, 'span').dataset.corner = corner
  }

  // 不同页面可以有不同的尺寸与旋转，来回查看时分别保留草稿。
  const initialPage = Number(page.value)
  const drafts = new Map()
  let count, geometry, drag, current
  const pageIndex = () => Number(page.value)
  function navigate() {
    const n = pageIndex()
    previous.disabled = n <= 1
    next.disabled = !count || n >= count
  }
  function setCount(value) {
    if (!Number.isSafeInteger(value) || value <= 0) return
    count = value
    page.max = value
    total.textContent = '/ ' + value + ' 页'
    navigate()
  }
  function paint(rect) {
    crop.hidden = !rect
    if (!rect) return
    const [x, y, u, v] = geometry.screen(rect)
    Object.assign(crop.style, {
      left:x * 100 + '%', top:y * 100 + '%',
      width:(u - x) * 100 + '%', height:(v - y) * 100 + '%',
    })
  }
  function validate(writeFields = false, value = null) {
    if (!geometry) return
    const bounds = geometry.bounds
    const rect = writeFields ? (value ?? bounds) :
      inputs.map(input => input.value.trim() ? Number(input.value) : NaN)
    const bad = inputs.map((input, i) => {
      const min = bounds[i % 2], max = bounds[i % 2 + 2]
      input.min = min
      input.max = max
      if (writeFields) input.value = Number.isFinite(rect[i]) ? String(rect[i]) : ''
      const invalid = !Number.isFinite(rect[i]) || rect[i] < min || rect[i] > max
      input.setAttribute('aria-invalid', String(invalid))
      return invalid
    })
    reset.disabled = false
    if (bad.some(Boolean)) {
      ui.invalid('请填写页面范围内的坐标。X 为 ' + bounds[0] + ' 至 ' + bounds[2] +
        '，Y 为 ' + bounds[1] + ' 至 ' + bounds[3] + '。')
      return
    }
    if (rect[2] <= rect[0] || rect[3] <= rect[1]) {
      ui.invalid('右边界须大于左边界，上边界须大于下边界。')
      return
    }
    const selection = bounds.every((v, i) => v === rect[i]) ? null : rect.slice()
    drafts.set(current, selection)
    paint(selection)
    reset.disabled = !selection
    ui.valid({...spec, page:current, rect:selection})
  }
  function load(delay = 0) {
    drag = null
    geometry = null
    surface.hidden = crop.hidden = reset.disabled = true
    for (const input of inputs) { input.disabled = true; input.value = '' }
    navigate()
    const n = pageIndex()
    const invalid = !Number.isSafeInteger(n) || n < 1 || (count != null && n > count)
    page.setAttribute('aria-invalid', String(invalid))
    if (invalid || !file) {
      ui.invalidate()
      ui.invalid(!file ? '缺少 PDF 文件。' : count ? '请输入 1 至 ' + count + ' 的整数页码。' : '请输入正整数页码。')
      return
    }
    // 在未裁剪的整页上做选择，拖动仅更新 CSS，不重复栅格化 PDF。
    ui.render({...spec, page:n, rect:null}, delay)
  }
  function step(delta) {
    page.value = clamp(Math.round(pageIndex() || 1) + delta, 1, count || Number.MAX_SAFE_INTEGER)
    load()
  }
  previous.onclick = () => step(-1)
  next.onclick = () => step(1)
  page.oninput = () => load(170)
  page.onkeydown = e => {
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); load() }
  }
  reset.onclick = () => validate(true)
  for (const input of inputs) input.oninput = () => validate()

  function xy(event, box) {
    return [unit((event.clientX - box.left) / box.width), unit((event.clientY - box.top) / box.height)]
  }
  function cancelDrag() {
    if (!drag) return false
    const original = drag.original
    drag = null
    validate(true, original)
    return true
  }
  surface.onpointerdown = event => {
    if (!geometry || drag || event.button !== 0 || event.isPrimary === false) return
    event.preventDefault()
    const original = drafts.get(current)
    const frame = surface.getBoundingClientRect()
    if (!frame.width || !frame.height) return
    const start = xy(event, frame)
    const corner = event.target.dataset.corner
    const box = original && !crop.hidden ? geometry.screen(original) : null
    const anchor = corner && box
      ? [box[corner.includes('e') ? 0 : 2], box[corner.includes('s') ? 1 : 3]]
      : start
    drag = {id:event.pointerId, original, start, frame, anchor, move:event.target === crop && box}
    surface.setPointerCapture(event.pointerId)
  }
  surface.onpointermove = event => {
    if (!drag || event.pointerId !== drag.id) return
    const end = xy(event, drag.frame)
    if (!drag.moved && end[0] === drag.start[0] && end[1] === drag.start[1]) return
    drag.moved = true
    let rect
    if (drag.move) {
      const [l, t, r, b] = drag.move
      const dx = clamp(end[0] - drag.start[0], -l, 1 - r)
      const dy = clamp(end[1] - drag.start[1], -t, 1 - b)
      rect = [l + dx, t + dy, r + dx, b + dy]
    } else {
      rect = ordered(drag.anchor, end)
    }
    const pdf = geometry.pdf(rect)
    if (pdf[2] > pdf[0] && pdf[3] > pdf[1]) validate(true, pdf)
    else validate(true, drag.original)
  }
  surface.onpointerup = event => {
    if (!drag || event.pointerId !== drag.id) return
    surface.onpointermove(event)
    drag = null
  }
  surface.onpointercancel = surface.onlostpointercapture = event => {
    if (event.pointerId === drag?.id) cancelDrag()
  }
  return {
    start() { page.focus({preventScroll:true}); load() },
    cancelDrag,
    stepPage: step,
    loaded(info, data) {
      setCount(info.pageCount)
      geometry = pageGeometry(info)
      current = data.page
      ui.media.style.setProperty('--rc-ee-ratio', String(geometry.ratio))
      surface.hidden = false
      for (const input of inputs) input.disabled = false
      let selection = drafts.get(current)
      if (current === initialPage && selection === undefined && spec.rect != null) {
        // 外部文档可能按框选方向保存对角点。与 PDF 渲染器一样取有效交集。
        const raw = spec.rect
        if (Array.isArray(raw) && raw.length === 4 && raw.every(Number.isFinite)) {
          const [l, b, r, t] = geometry.bounds
          const [x, y, u, v] = ordered(raw, raw.slice(2))
          selection = [Math.max(l,x), Math.max(b,y), Math.min(r,u), Math.min(t,v)]
        } else selection = []
      }
      validate(true, selection)
    },
    failed(error) {
      setCount(error?.pageCount)
      if (pageIndex() > count) page.setAttribute('aria-invalid', 'true')
      ui.invalid(error)
    },
  }
}

/**
 * 只编辑临时副本，宿主收到非空返回值后再提交一次画布历史。
 * signal 可连接画布实例的生命周期，避免销毁时留下 PDF 和图表渲染任务。
 */
export async function editEmbed(root, spec, host, signal, renderer = renderEmbedPreview) {
  if (signal?.aborted || !Object.hasOwn(titles, spec?.type)) return null
  const doc = root.ownerDocument
  const before = doc.activeElement
  const pdf = spec.type === 'pdf'
  const title = titles[spec.type]
  const layer = append(root, 'rc-ee-layer')
  layer.dataset.interactive = ''
  const dialog = append(layer, 'rc-ee-dialog', null, 'section')
  dialog.dataset.type = spec.type
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('aria-label', '编辑' + title)
  const header = append(dialog, 'rc-ee-header')
  const glyph = append(header, 'rc-ee-glyph')
  if (spec.type === 'latex') glyph.textContent = '∑'
  else glyph.append(icon(doc, pdf ? 'file' : 'group', 19))
  append(header, 'rc-ee-heading', title)
  const close = button(header, '关闭', 'rc-ee-close', 'close')
  const main = append(dialog, 'rc-ee-main')
  const panel = append(main, 'rc-ee-controls')
  const preview = append(main, 'rc-ee-preview')
  const top = append(preview, 'rc-ee-caption')
  append(top, '', pdf ? '页面预览' : '实时预览', 'span')
  const state = append(top, 'rc-ee-state', '', 'span')
  state.setAttribute('role', 'status')
  const matte = append(preview, 'rc-ee-matte')
  const media = append(matte, 'rc-ee-media')
  const message = append(matte, 'rc-ee-message')
  const error = append(dialog, 'rc-ee-error')
  error.setAttribute('role', 'alert')
  const footer = append(dialog, 'rc-ee-footer')
  const shortcut = append(footer, 'rc-ee-shortcut')
  append(shortcut, '', 'Ctrl / ⌘', 'kbd')
  append(shortcut, '', 'Enter', 'kbd')
  append(shortcut, '', '应用', 'span')
  const cancel = button(footer, '取消', 'rc-ee-cancel')
  const apply = button(footer, '应用', 'rc-ee-apply')
  apply.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter')

  return new Promise(resolve => {
    let current, pending, candidate, timer
    let closed = false, requested = false
    function release(job) {
      if (!job) return
      job.controller.abort()
      job.el?.remove()
      job.result?.destroy?.()
    }
    function stop() {
      stopDelay(doc, timer)
      release(pending)
      pending = null
      requested = false
    }
    function finish(value) {
      if (closed) return
      closed = true
      signal?.removeEventListener('abort', abort)
      stop()
      release(current)
      layer.remove()
      if (before?.isConnected) before.focus({preventScroll:true})
      resolve(value)
    }
    function abort() { finish(null) }
    function submit() {
      if (candidate) finish(candidate)
      else if (pending) requested = true
    }
    function status(mode, label, warning = '') {
      dialog.dataset.mode = mode
      state.textContent = label
      apply.disabled = mode !== 'ready'
      error.hidden = !warning
      error.textContent = warning
      preview.setAttribute('aria-busy', String(mode === 'busy'))
      message.hidden = Boolean(current)
      if (!candidate) message.textContent = mode === 'busy' ? '正在生成预览…' : '等待预览'
    }
    function invalidate(hint) {
      stop()
      candidate = null
      status('empty', '待输入')
      if (hint) {
        message.hidden = false
        message.textContent = hint
      }
    }
    function invalid(reason) {
      candidate = null
      requested = false
      const text = String(reason?.message || reason || '无法预览，请检查内容。').slice(0, 500)
      status('error', current ? '上次预览' : '无法预览', text)
    }
    function valid(value) {
      candidate = value
      status('ready', pdf ? '可拖动框选' : '已更新')
      if (requested) finish(value)
    }
    function render(data, delay) {
      invalidate()
      status('busy', '更新中')
      const job = {controller:new AbortController()}
      pending = job
      // 预览层保持真实尺寸，方便 Mermaid 测量。过期任务不能改写当前预览。
      async function run() {
        if (job !== pending) return
        job.el = append(media, 'rc-ee-asset')
        job.el.dataset.staging = ''
        try {
          const result = await renderer(job.el, data, host, {signal:job.controller.signal, side:1250})
          if (job !== pending) { result?.destroy?.(); return }
          job.result = result
          pending = null
          release(current)
          current = job
          delete job.el.dataset.staging
          controls.loaded(result, data)
        } catch (reason) {
          if (job !== pending && job !== current) return
          if (job === pending) pending = null
          if (job === current) current = null
          release(job)
          controls.failed(reason)
        }
      }
      if (delay) timer = delayCall(doc, run, delay)
      else void run()
    }
    const controls = (pdf ? pdfControls : codeControls)(panel, spec, {media, render, valid, invalid, invalidate})
    close.onclick = cancel.onclick = abort
    apply.onclick = submit
    signal?.addEventListener('abort', abort, {once:true})
    layer.onkeydown = event => {
      event.stopPropagation()
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault()
        if (!controls.cancelDrag?.()) abort()
      } else if (pdf && (event.key === 'PageUp' || event.key === 'PageDown')) {
        event.preventDefault()
        controls.stepPage?.(event.key === 'PageUp' ? -1 : 1)
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        submit()
      } else if (event.key === 'Tab') {
        const items = [...dialog.querySelectorAll('textarea,input,button')].filter(el => !el.disabled && !el.hidden)
        const first = items[0], last = items.at(-1)
        if (doc.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault()
          const target = event.shiftKey ? last : first
          target.focus()
        }
      }
    }
    layer.onkeyup = layer.onpointerdown = layer.ondblclick = layer.onwheel = event => event.stopPropagation()
    controls.start()
  })
}
