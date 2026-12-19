import test from 'node:test'
import assert from 'node:assert/strict'
import {
  viewportMargins,
  lodKindOf,
  shouldMountNode,
  cameraNeedsSync,
  edgeInViewport,
} from '../web/ui/viewport-plan.js'

const helpers = {
  isShape: (n) => Boolean(n.excalidraw?.type),
  isMarkdown: (n) => n.type === 'file' && /\.md$/i.test(n.file || ''),
  specOf: (n) => n.runeEmbed || null,
}

const card = (id, x, y, width = 200, height = 120) => ({ id, type: 'text', x, y, width, height, text: '内容' })

function ctxFor(node, overrides = {}) {
  const w = overrides.w ?? 1000
  const h = overrides.h ?? 600
  const margins = viewportMargins(w, h)
  return {
    rect: node,
    w,
    h,
    camera: { x: 0, y: 0, z: 1 },
    mounted: false,
    runeActive: true,
    hidden: false,
    activeId: null,
    selected: false,
    keepSelected: true,
    dragging: false,
    keepAlive: false,
    lodKind: lodKindOf(node, helpers),
    margins,
    ...overrides,
  }
}

test('视口裁剪带滞回缓冲区，防止视口边缘抖动反复挂载卸载', () => {
  // w=1000, h=600 -> in=180, out=360
  const inside = card('in', 100, 100)
  const inBuffer = card('buf', -300, 100, 150, 100) // right=-150，在 in=180 内
  const hysteresis = card('hys', -420, 100, 150, 100) // right=-270，超出 in=180 但在 out=360 内
  const far = card('far', -600, 100, 150, 100) // right=-450，超出 out=360

  assert.equal(shouldMountNode(inside, ctxFor(inside, { mounted: false })), true)
  assert.equal(shouldMountNode(inBuffer, ctxFor(inBuffer, { mounted: false })), true)
  assert.equal(shouldMountNode(hysteresis, ctxFor(hysteresis, { mounted: false })), false)
  assert.equal(shouldMountNode(hysteresis, ctxFor(hysteresis, { mounted: true })), true)
  assert.equal(shouldMountNode(far, ctxFor(far, { mounted: true })), false)
})

test('远景文字 LOD 仅在 Rune 表面激活时作用于文字/MD/链接卡片，永不省略媒体和图形', () => {
  const textNode = card('t', 100, 100, 180, 100)
  const imageNode = { id: 'img', type: 'file', file: 'a.png', x: 100, y: 100, width: 180, height: 100 }
  const shapeNode = { ...textNode, id: 's', excalidraw: { type: 'rectangle' } }
  const latexNode = { ...textNode, id: 'l', runeEmbed: { type: 'latex' } }
  const farCam = { x: 0, y: 0, z: 0.15 } // sw=27, sh=15
  const midCam = { x: 0, y: 0, z: 0.22 } // 滞回区间：未挂载不进，已挂载保留

  assert.equal(shouldMountNode(textNode, ctxFor(textNode, { camera: farCam, mounted: false, runeActive: true })), false)
  assert.equal(shouldMountNode(textNode, ctxFor(textNode, { camera: farCam, mounted: true, runeActive: true })), false)
  assert.equal(shouldMountNode(textNode, ctxFor(textNode, { camera: midCam, mounted: false, runeActive: true })), false)
  assert.equal(shouldMountNode(textNode, ctxFor(textNode, { camera: midCam, mounted: true, runeActive: true })), true)
  // Rune 未激活时不可隐藏文字卡
  assert.equal(shouldMountNode(textNode, ctxFor(textNode, { camera: farCam, mounted: false, runeActive: false })), true)
  // 媒体、图形、公式即使在超远景也绝不省略
  for (const n of [imageNode, shapeNode, latexNode]) {
    assert.equal(lodKindOf(n, helpers), null)
    assert.equal(shouldMountNode(n, ctxFor(n, { camera: farCam, mounted: false, runeActive: true })), true)
  }
})

test('编辑态、小选区与活跃媒体强制保活；大选区不强拉屏外节点；折叠节点卸载', () => {
  const far = card('far', 9000, 9000)
  assert.equal(shouldMountNode(far, ctxFor(far, { activeId: 'far' })), true)
  assert.equal(shouldMountNode(far, ctxFor(far, { selected: true, keepSelected: true })), true)
  assert.equal(shouldMountNode(far, ctxFor(far, { selected: true, keepSelected: false })), false)
  assert.equal(shouldMountNode(far, ctxFor(far, { keepAlive: true })), true)
  assert.equal(shouldMountNode(far, ctxFor(far, { hidden: true, selected: true })), false)
  assert.equal(shouldMountNode(far, ctxFor(far, { hidden: true, keepAlive: true })), true)
})

test('相机同步按位移与倍率节流，连线按贝塞尔控制点凸包裁剪', () => {
  const margins = viewportMargins(1000, 600)
  const prev = { x: 0, y: 0, z: 1, w: 1000, h: 600 }
  assert.equal(cameraNeedsSync(prev, { x: 20, y: -15, z: 1.03 }, 1000, 600, margins), false)
  assert.equal(cameraNeedsSync(prev, { x: 80, y: 0, z: 1 }, 1000, 600, margins), true)
  assert.equal(cameraNeedsSync(prev, { x: 0, y: 0, z: 1.12 }, 1000, 600, margins), true)

  const outEdge = { p: { x: -500, y: 0 }, c: { x: -450, y: 0 }, d: { x: -400, y: 0 }, q: { x: -350, y: 0 } }
  const bentIntoView = { p: { x: -300, y: 0 }, c: { x: 200, y: 100 }, d: { x: 200, y: 300 }, q: { x: -300, y: 400 } }
  assert.equal(edgeInViewport(outEdge, { x: 0, y: 0, z: 1 }, 1000, 600, 100), false)
  assert.equal(edgeInViewport(bentIntoView, { x: 0, y: 0, z: 1 }, 1000, 600, 100), true)
})
