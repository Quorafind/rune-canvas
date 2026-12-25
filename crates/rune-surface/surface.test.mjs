// bun tools/build-surface.mjs 后运行 node --test crates/rune-surface/surface.test.mjs
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {gunzipSync} from 'node:zlib'
import {RuneCpu, compressedSurface, initSurface} from '../../web/generated/surface.js'

test(
  '无 DOM 的 WASM 宿主可直接由 RuneCpu 绘制像素并清屏',
  { skip: !compressedSurface ? '未构建 surface WASM（当前为 ensure-surface-stub 占位）' : false },
  async () => {
  // 必须先构造软件表面。若 WebGPU 已挂载，将掩盖 WASM 独立运行时遗漏初始化的问题。
  await initSurface({module_or_path:gunzipSync(Buffer.from(compressedSurface, 'base64'))})
  const surface = new RuneCpu()
  try {
    const nodes = new Float32Array([12, 12, 45, 45, 0x22675e, 0xff8941, 2, 1])
    const edges = new Float32Array([64, 22, 100, 22, 100, 86, 150, 86, 0x123499, 3])
    const empty = new Float32Array()
    const paint = (scale, cards, wires) => surface.render(320, 220, scale, 1, cards, wires)
    const pixel = (frame, x, y) => Array.from(frame.subarray(4 * (320 * y + x), 4 * (320 * y + x + 1)))
    for (const scale of [1, 2, 1.5]) {
      const frame = paint(scale, nodes, edges)
      assert.equal(frame.length, 320 * 220 * 4)
      assert.deepEqual(pixel(frame, 32 * scale, 32 * scale), [255, 137, 65, 255])
      assert.deepEqual(pixel(frame, 0, 0), [0, 0, 0, 0])
      assert.ok(pixel(frame, Math.floor(101.75 * scale), 54 * scale)[3] > 80)
      assert.deepEqual(paint(scale, nodes, edges), frame)
    }
    assert.ok(paint(1, empty, empty).every(v => v === 0))
  } finally {
    surface.free()
  }
})
