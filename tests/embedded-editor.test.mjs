// node --test tests/embedded-editor.test.mjs
import { test } from 'node:test'
import './env.mjs'
import assert from 'node:assert/strict'
import { editEmbed } from '../web/embedded-editor.js'

const tick = () => new Promise(resolve => setImmediate(resolve))

// 在内存中验证编辑器的状态与事件，不打开真实文件或应用。
class Element {
  attrs = {}
  dataset = {}
  children = []
  style = {setProperty(name, value) { this[name] = value }}
  constructor(doc, tag) { this.ownerDocument = doc; this.tag = tag }
  append(node) { this.children.push(node); node.parent = this }
  appendChild(node) { this.append(node) }
  setAttribute(key, value) { this.attrs[key] = value }
  removeAttribute(key) { delete this.attrs[key] }
  focus() { this.ownerDocument.activeElement = this }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(el => el !== this)
    this.parent = null
  }
  setPointerCapture(id) { this.pointerId = id }
  getBoundingClientRect() { return {left:25, top:55, width:400, height:200} }
  find(query) {
    if (this.className?.split(' ').includes(query) || this.attrs['aria-label'] === query ||
        this.dataset.corner === query || this.tag === 'button' && this.textContent === query) return this
    for (const child of this.children) {
      const found = child.find(query)
      if (found) return found
    }
  }
}

function setup(spec, renderer = async () => ({})) {
  const doc = {
    createElement:tag => new Element(doc, tag),
    createElementNS:(_, tag) => new Element(doc, tag),
  }
  const root = doc.createElement('div'), life = new AbortController()
  const result = editEmbed(root, spec, {}, life.signal, renderer)
  const find = query => root.find(query)
  const key = (key, options = {}) => {
    const event = {key, preventDefault() { this.prevented = true }, stopPropagation() {}, ...options}
    find('rc-ee-layer').onkeydown(event)
    return event
  }
  return {result, find, key, life, root}
}

test('LaTeX 空内容无法应用，填入示例后等待预览完成再接受快捷键提交', async () => {
  const spec = Object.freeze({type:'latex', source:'', extension:1})
  const pending = Promise.withResolvers()
  const {find, key, result, root} = setup(spec, () => pending.promise)
  assert.equal(find('rc-ee-apply').disabled, true)
  find('填入示例').onclick()
  const source = find('rc-ee-source').value
  assert.match(source, /\\frac/)
  assert.ok(key('Enter', {ctrlKey:true}).prevented)
  pending.resolve({})
  assert.deepEqual(await result, {...spec, source})
  assert.equal(spec.source, '')
  assert.equal(root.children.length, 0)
})

test('Mermaid 保留 CRLF，错误用纯文本反馈，过期结果释放且不覆盖新图表', async () => {
  const old = Promise.withResolvers()
  const source = 'flowchart LR\r\n  A --> B'
  let disposed = 0, signal
  const {find, result, key} = setup({type:'mermaid', source}, (_el, data, _host, options) => {
    if (data.source === source) { signal = options.signal; return old.promise }
    if (data.source === 'bad') throw new Error('<script>语法错误</script>')
    return {destroy() { disposed++ }}
  })
  const area = find('rc-ee-source')
  assert.equal(area.value, 'flowchart LR\n  A --> B')
  area.value = 'bad'
  area.oninput()
  await new Promise(resolve => setTimeout(resolve, 165))
  assert.equal(signal.aborted, true)
  assert.equal(find('rc-ee-error').textContent, '<script>语法错误</script>')
  assert.equal(find('rc-ee-apply').disabled, true)
  old.resolve({destroy() { disposed++ }})
  await tick()
  assert.equal(disposed, 1)
  assert.equal(find('rc-ee-apply').disabled, true)
  area.value = 'flowchart TD\n  A --> C'
  area.oninput()
  key('Enter', {metaKey:true})
  assert.deepEqual(await result, {type:'mermaid', source:'flowchart TD\r\n  A --> C'})
  assert.equal(disposed, 2)
})

test('输入法合成中不关闭，取消和宿主销毁不修改原始对象', async () => {
  const spec = Object.freeze({type:'latex', source:'x + y'})
  const first = setup(spec)
  await tick()
  first.key('Escape', {isComposing:true})
  assert.equal(first.root.children.length, 1)
  first.find('rc-ee-cancel').onclick()
  assert.equal(await first.result, null)
  const pending = Promise.withResolvers()
  const second = setup(spec, () => pending.promise)
  second.life.abort()
  assert.equal(await second.result, null)
  let disposed = false
  pending.resolve({destroy() { disposed = true }})
  await tick()
  assert.equal(disposed, true)
  assert.equal(spec.source, 'x + y')
})

const pdf = Object.freeze({type:'pdf', file:'素材/笔记.pdf', page:1, rect:null})
const renderPage = async () => ({pageCount:3, width:100, height:200})
const pointer = (target, x, y) => ({
  target, pointerId:2, button:0, clientX:25 + 400*x, clientY:55 + 200*y, preventDefault() {},
})
function select(surface, start, end, target = surface) {
  surface.onpointerdown(pointer(target, ...start))
  surface.onpointerup(pointer(surface, ...end))
}

test('PDF 框选支持反向拖动、边界吸附、撤销当前拖动和四角缩放，全程只渲染一次', async () => {
  let requests = 0
  const {find, key, result} = setup(pdf, async (_, spec) => {
    assert.equal(spec.rect, null)
    requests++
    return renderPage()
  })
  await tick()
  assert.equal(find('rc-ee-pages').textContent, '/ 3 页')
  const surface = find('rc-ee-surface'), box = find('rc-ee-crop')
  select(surface, [.75,.75], [.25,.25])
  assert.deepEqual([box.style.left, box.style.top, box.style.width], ['25%', '25%', '50%'])
  select(surface, [.5,.5], [1.6,1.5], box)
  assert.equal(find('左 x₁').value, '50')
  assert.equal(find('下 y₁').value, '0')
  surface.onpointerdown(pointer(box,.8,.8))
  surface.onpointermove(pointer(surface,.3,.3))
  key('Escape')
  assert.equal(find('左 x₁').value, '50')
  select(surface, [.5,.5], [.2,.4], find('nw'))
  find('rc-ee-apply').onclick()
  assert.deepEqual(await result, {...pdf, rect:[20,0,100,120]})
  assert.equal(requests, 1)
})

test('PDF 旋转 90°，非零 CropBox 原点与双倍 UserUnit 双向转换', async () => {
  const viewport = {
    width:400, height:200, viewBox:[10,20,110,220],
    convertToPdfPoint:(u,v) => [10 + v/2, 20 + u/2],
    convertToViewportPoint:(x,y) => [(y - 20)*2, (x - 10)*2],
  }
  const {find, result} = setup(pdf, async () => ({viewport, pageCount:1}))
  await tick()
  select(find('rc-ee-surface'), [.05,.2], [.30,.9])
  assert.equal(find('rc-ee-crop').style.left, '5%')
  assert.equal(find('rc-ee-crop').style.top, '20%')
  find('rc-ee-apply').onclick()
  assert.deepEqual(await result, {...pdf, rect:[30,30,100,80]})
})

test('PDF 翻页分别保存选区，拒绝越界和空裁剪，可还原整页', async () => {
  const rect = Object.freeze([20,25,80,125])
  const {find, result} = setup({...pdf, rect}, renderPage)
  await tick()
  const left = find('左 x₁')
  left.value = '90'
  left.oninput()
  assert.equal(find('rc-ee-apply').disabled, true)
  left.value = '15.75'
  left.oninput()
  find('下一页').onclick()
  await tick()
  assert.equal(left.value, '0')
  find('上一页').onclick()
  await tick()
  assert.equal(left.value, '15.75')
  find('还原整页').onclick()
  const page = find('PDF 页码')
  page.value = '4'
  page.oninput()
  assert.equal(find('rc-ee-apply').disabled, true)
  page.value = '1'
  page.onkeydown({key:'Enter', preventDefault() {}})
  await tick()
  find('rc-ee-apply').onclick()
  assert.deepEqual(await result, pdf)
  assert.deepEqual(rect, [20,25,80,125])
})

test('PDF 首次打开越界页可修复，反序裁剪与页面取交集后保持有效', async () => {
  const spec = {...pdf, page:6}
  const {find, result} = setup(spec, async (el, data) => {
    if (data.page > 3) throw Object.assign(new RangeError('PDF 仅有 3 页'), {pageCount:3})
    return renderPage()
  })
  await tick()
  assert.equal(find('rc-ee-apply').disabled, true)
  assert.equal(find('PDF 页码').attrs['aria-invalid'], 'true')
  assert.equal(find('rc-ee-pages').textContent, '/ 3 页')
  find('上一页').onclick()
  await tick()
  find('rc-ee-apply').onclick()
  assert.deepEqual(await result, {...pdf, page:3})

  const reversed = setup({...pdf, rect:[90,222,-7,55]}, renderPage)
  await tick()
  reversed.find('rc-ee-apply').onclick()
  assert.deepEqual(await reversed.result, {...pdf, rect:[0,55,90,200]})
})
