// node --test tests/ink.test.mjs
import './env.mjs'
import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {createCore} from '../web/core.js'
import {createInk, transform} from '../web/ink.js'

const core = await createCore()

function line(ink, brush = 'pen', y = 20) {
  ink.begin({brush, width:8, color:'#346f68'}, {x:0, y, pressure:.2, time:1})
  ink.push({x:120, y, pressure:.9, time:1.2})
  return ink.finish()
}

test('真实 WASM 轮廓、压感、命中及世界坐标变换一致', () => {
  const ink = createInk(null, core)
  const stroke = line(ink)
  assert.ok(core.outline(stroke).length > 8)
  assert.deepEqual(ink.bounds(stroke), core.bounds(stroke))
  assert.equal(ink.hit([stroke], {x:60,y:20}), stroke.id)
  assert.equal(ink.hit([stroke], {x:60,y:50}), null)
  const scaled = transform(stroke, {x:8, y:-5, originX:4, scaleX:4, scaleY:1})
  assert.equal(scaled.width, 16)
  assert.deepEqual(scaled.samples[0], {x:-4,y:15,pressure:.2,time:1})
  assert.equal(stroke.samples[0].x, 0)
  assert.equal(ink.hit([stroke, scaled], {x:200,y:15}), stroke.id)
})

test('局部擦除沿整个移动路径插值，拆分不破坏其他笔迹及其层序', () => {
  const ink = createInk(null, core)
  const foreground = line(ink, 'highlighter')
  const backing = line(ink, 'pencil')
  const untouched = line(ink, 'pen', 280)
  const strokes = [backing, untouched, foreground]
  const original = structuredClone(strokes)
  const from = {x:60,y:-80}, to = {x:60,y:100}
  assert.equal(ink.hit(strokes, {x:60, y:20}), foreground.id)
  assert.equal(ink.erase(strokes, {x:-500,y:0}, 6), strokes)
  const fragments = ink.erase(strokes, to, 6, false, from)
  assert.equal(fragments.length, 5)
  assert.equal(new Set(fragments.map(s => s.id)).size, 5)
  assert.equal(fragments[0].id, backing.id)
  assert.equal(fragments[2], untouched)
  assert.equal(fragments[3].id, foreground.id)
  assert.equal(ink.hit(fragments, {x:60,y:20}), null)
  assert.ok(ink.hit(fragments, {x:30,y:20}))
  assert.ok(ink.hit(fragments, {x:90,y:20}))
  const leftTip = fragments[0].samples.at(-1)
  assert.ok(leftTip.time > 1 && leftTip.time < 1.2)
  assert.ok(leftTip.pressure > .2 && leftTip.pressure < .9)
  assert.deepEqual(ink.erase(strokes, to, 6, true, from), [untouched])
  assert.deepEqual(strokes, original)
})

test('无压感鼠标不伪造压力，原地抬笔保留压力峰值，取消后不产生笔迹', () => {
  const ink = createInk(null, core)
  ink.begin({brush:'pencil'}, {x:4,y:3,time:0})
  ink.push({x:NaN,y:0})
  const dot = ink.finish()
  assert.equal(dot.samples.length, 1)
  assert.equal(dot.samples[0].pressure, undefined)
  assert.equal(ink.hit([dot], {x:4,y:3}), dot.id)
  ink.begin({brush:'pen'}, {x:10, y:12, pressure:.25})
  ink.push({x:10, y:12, pressure:.7})
  ink.push({x:10, y:12, pressure:0})
  const point = ink.finish()
  assert.equal(point.samples.length, 1)
  assert.equal(point.samples[0].pressure,.7)
  ink.begin({}, {x:10, y:12})
  ink.cancel()
  assert.equal(ink.finish(), null)
})

test('Web 笔迹可作为 Excalidraw 自由笔编辑，JSON Canvas 的 SVG 代理能还原原始采样', () => {
  const ink = createInk(null, core)
  const canvas = {nodes:[], edges:[], runeInk:[line(ink), line(ink,'highlighter',80)]}
  const file = core.toExcalidraw(canvas)
  assert.equal(file.type,'excalidraw')
  assert.equal(file.elements.length,2)
  for (const element of file.elements) {
    assert.equal(element.type,'freedraw')
    assert.deepEqual(element.points, [[0,0],[120,0]])
    assert.deepEqual(element.pressures, [.2,.9])
    assert.equal(element.simulatePressure,false)
  }
  assert.deepEqual(core.fromExcalidraw(file).runeInk,canvas.runeInk)
  const exported = core.makeSvg(canvas,'assets/strokes.svg')
  assert.equal(exported.canvas.nodes[0].file,'assets/strokes.svg')
  assert.equal((exported.svg.match(/<path /g) || []).length,2)
  const reopened = core.parseCanvas(core.stringifyCanvas(exported.canvas))
  assert.deepEqual(core.removeSvgProxy(reopened),canvas)
})

// 用最小 SVG 宿主捕获真实路径写入与帧调度，算法仍由正式 WebAssembly 模块提供。
function svgHarness() {
  const queue = new Map()
  let frame = 0
  const doc = {
    createElementNS: () => new Element(),
    defaultView: {
      requestAnimationFrame(cb) { queue.set(++frame,cb); return frame },
      cancelAnimationFrame(id) { queue.delete(id) },
    },
  }
  class Element {
    ownerDocument = doc
    children = []
    attrs = new Map()
    writes = 0
    get firstChild() { return this.children[0] ?? null }
    get nextSibling() {
      const siblings = this.parentNode.children
      return siblings[siblings.indexOf(this)+1] ?? null
    }
    append(...nodes) { for (const n of nodes) this.insertBefore(n, null) }
    insertBefore(n, ref) {
      n.remove()
      n.parentNode = this
      const index = ref ? this.children.indexOf(ref) : this.children.length
      assert.ok(index >= 0)
      this.children.splice(index,0,n)
    }
    remove() {
      if (!this.parentNode) return
      const siblings = this.parentNode.children
      siblings.splice(siblings.indexOf(this), 1)
      this.parentNode = null
    }
    setAttribute(k,v) { if (k === 'd') this.writes++; this.attrs.set(k, String(v)) }
    getAttribute(k) { return this.attrs.get(k) ?? null }
    hasAttribute(k) { return this.attrs.has(k) }
    removeAttribute(k) { this.attrs.delete(k) }
  }
  return {
    svg:new Element(), queue,
    flush() { for (const cb of queue.values()) cb(); queue.clear() },
  }
}

test('合并事件一次刷新，SVG 重排、换色与选择只更新必要属性', () => {
  const {svg,queue,flush} = svgHarness()
  const ink = createInk(svg, core)
  const [layer, preview, tip] = svg.children
  ink.cursor({x:1,y:2},{brush:'eraser',width:2},.25)
  assert.equal(tip.getAttribute('r'),'16')
  assert.equal(tip.getAttribute('display'),null)
  ink.begin({brush:'highlighter'}, {x:0,y:0,time:0})
  assert.equal(tip.getAttribute('display'),'none')
  for (let i = 1; i <= 25; i++) ink.push({x:i*4,y:30*Math.sin(i/5),time:i/180})
  assert.equal(queue.size, 1)
  flush()
  assert.equal(preview.writes, 1)
  assert.match(preview.getAttribute('d'), /^M.+Z$/)
  const first = ink.finish()
  assert.equal(first.samples.length, 26)
  assert.equal(preview.hasAttribute('d'), false)
  const second = line(ink)
  ink.render([first,second], new Set([second.id]))
  const [a,b] = layer.children
  assert.equal(b.getAttribute('vector-effect'), 'non-scaling-stroke')
  assert.equal(b.hasAttribute('stroke'), true)
  second.color = '#7c412b'
  ink.render([second,first])
  assert.equal(layer.children[0],b)
  assert.equal(b.getAttribute('fill'),'#7c412b')
  assert.equal(b.hasAttribute('stroke'),false)
  assert.equal(a.writes, 1)
  assert.equal(b.writes, 1)
  second.samples[0].x -= 15
  ink.invalidate(second)
  ink.render([second])
  assert.equal(layer.children.length, 1)
  assert.equal(b.writes, 2)
  ink.begin({}, {x:0,y:0})
  ink.cancel()
  assert.equal(queue.size,0)
})
