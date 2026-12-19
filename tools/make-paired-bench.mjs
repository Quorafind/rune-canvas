// 在项目内运行 node tools/make-paired-bench.mjs。只从已有样本读取 PNG，不访问实际笔记库。
// 分档复制时取 pair-N.canvas 和 assets/m-1.png … m-N.png；共享对照只需要 m-1.png。
import assert from 'node:assert/strict'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, inflateSync } from 'node:zlib'

const folder = 'RuneCanvas-Compare-20261219'
const levels = [100, 500, 2000, 5000]
const largest = levels.at(-1)
const width = 96, height = 54, stepX = 101, stepY = 59
const key = id => 'assets/m-' + id + '.png'
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
const target = join(root, 'target')
const input = join(target, 'bench-5000')
const output = join(target, 'paired')

async function directory(path, create = false) {
  if (create) {
    try {
      await mkdir(path)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    }
  }
  const info = await lstat(path)
  assert(info.isDirectory() && !info.isSymbolicLink(), '目录不是普通目录 ' + path)
}

// 排他创建。已有文件只做字节校验，拒绝跟随链接、改写或删除。
async function publish(path, data) {
  try {
    await writeFile(path, data, { flag: 'wx' })
    return 'created'
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
  }
  const info = await lstat(path)
  if (!info.isFile() || info.size !== data.length || !(await readFile(path)).equals(data)) {
    throw Error('同名文件不同，未覆盖 ' + path)
  }
  return 'verified'
}

// 源生成器固定输出单个 IDAT 的 RGB8 无交错 PNG。核实每张实际像素流都不同。
function unpack(uri, checksums) {
  const prefix = 'data:image/png;base64,'
  assert(typeof uri === 'string' && uri.startsWith(prefix))
  const png = Buffer.from(uri.slice(prefix.length), 'base64')
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  let start = 8
  for (const tag of ['IHDR', 'IDAT', 'IEND']) {
    const end = start + 8 + png.readUInt32BE(start)
    assert.equal(png.toString('ascii', start + 4, start + 8), tag)
    assert.equal(crc32(png.subarray(start + 4, end)), png.readUInt32BE(end))
    const data = png.subarray(start + 8, end)
    if (tag === 'IHDR') {
      assert.equal(data.readUInt32BE(0), width)
      assert.equal(data.readUInt32BE(4), height)
      assert.equal(data.subarray(8).toString('hex'), '0802000000')
    } else if (tag === 'IDAT') {
      const stride = width * 3 + 1
      const pixels = inflateSync(data, { maxOutputLength: stride * height })
      assert.equal(pixels.length, stride * height)
      for (let y = 0; y < height; y++) assert.equal(pixels[y * stride], 0)
      checksums.add(crc32(pixels))
    }
    start = end + 4
  }
  assert.equal(start, png.length)
  return png
}

// 保持实际图片尺寸与间隙，选择能在 1576×954 视口中使用最大等比缩放的完整网格。
function layout(count) {
  let best = { fit: 0 }
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols)
    const w = (cols - 1) * stepX + width
    const h = (rows - 1) * stepY + height
    const fit = Math.min(1576 / w, 954 / h)
    if (fit > best.fit) best = { cols, rows, w, h, fit }
  }
  return best
}

async function emit(count, shared, assetBytes) {
  const { cols, rows, w, h, fit } = layout(count)
  const nodes = Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / cols)
    const rowLength = Math.min(count - row * cols, cols)
    const rowWidth = (rowLength - 1) * stepX + width
    return {
      id: (i + 1).toString(16).padStart(16, '0'),
      type: 'file',
      file: folder + '/' + key(shared ? 1 : i + 1),
      x: (i % cols) * stepX - Math.floor(rowWidth / 2),
      y: row * stepY - Math.floor(h / 2),
      width,
      height,
    }
  })
  const filename = 'pair-' + count + (shared ? '-shared' : '') + '.canvas'
  const body = Buffer.from(JSON.stringify({ nodes, edges: [] }) + '\n')
  const status = await publish(join(output, filename), body)
  console.log(JSON.stringify({
    filename, status, nodeCount: count, first: key(1), last: key(shared ? 1 : count),
    assetBytes, canvasBytes: body.length, cols, rows, w, h, fit,
  }))
}

await directory(target)
await directory(input)
const source = join(input, 'media-5000.canvas')
assert((await lstat(source)).isFile(), '源样本不是普通文件')
const { runeBrowser } = JSON.parse(await readFile(source, 'utf8'))
assert.equal(runeBrowser.version, 1)
assert.equal(Object.keys(runeBrowser.files).length, largest)
const checksums = new Set()
const images = Array.from({ length: largest }, (_, i) => unpack(runeBrowser.files[key(i + 1)], checksums))
assert.equal(checksums.size, largest, '源样本有重复像素流或校验值冲突')

await directory(output, true)
await directory(join(output, 'assets'), true)
let done = 0, assetBytes = 0
for (const count of levels) {
  // 每档先准备全部引用，再发布对应画布；限制文件并发，避免短时间占满磁盘队列。
  while (done < count) {
    const batch = images.slice(done, Math.min(done + 12, count))
    await Promise.all(batch.map((png, i) => publish(join(output, key(done + i + 1)), png)))
    for (const png of batch) assetBytes += png.length
    done += batch.length
  }
  await emit(count, false, assetBytes)
}
await emit(largest, true, images[0].length)
