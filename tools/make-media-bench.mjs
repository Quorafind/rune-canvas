// Node.js 22+，运行 node tools/make-media-bench.mjs。只在项目 target 内新建样本。
// 同一序号使用同一组像素，三个独立图档可逐级比较，另有同图复用对照组。
import assert from 'node:assert/strict'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync, inflateSync } from 'node:zlib'

const width = 96, height = 54, gap = 5
const sizes = [500, 2000, 5000]
const largest = sizes.at(-1)
const stride = width * 3 + 1 // PNG 每行先写过滤器编号 0，再写 RGB8

function chunk(name, payload = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(12 + payload.length)
  bytes.writeUInt32BE(payload.length, 0)
  bytes.write(name, 4, 4, 'ascii')
  payload.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

const header = Buffer.alloc(13)
header.writeUInt32BE(width, 0)
header.writeUInt32BE(height, 4)
header[8] = 8
header[9] = 2
const prefix = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', header),
])
const end = chunk('IEND')

function png(rows) {
  const data = deflateSync(rows, { level: 6 })
  assert(inflateSync(data).equals(rows), 'PNG 像素流不能往返解压')
  return Buffer.concat([prefix, chunk('IDAT', data), end])
}

function randomFor(id) {
  let state = Math.imul(id, 0x9e3779b1)
  return limit => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return Math.floor((state >>> 0) * limit / 4294967296)
  }
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))
const palettes = [
  [[30, 46, 103], [255, 166, 130], [47, 47, 83]],
  [[15, 95, 132], [254, 220, 131], [13, 70, 88]],
  [[40, 26, 82], [222, 112, 163], [54, 29, 76]],
  [[6, 58, 82], [110, 225, 203], [13, 59, 65]],
  [[96, 55, 95], [248, 168, 83], [93, 44, 52]],
  [[61, 87, 135], [191, 231, 247], [29, 54, 95]],
]

// 逐张绘制天空、天体、山脊或城市、湖面倒影和前景，避免用 PNG 元数据制造差异。
function landscape(id) {
  const rand = randomFor(id)
  const [sky, horizon, shade] = palettes[rand(palettes.length)]
  const light = [255, 229 + rand(27), 155 + rand(95)]
  const sunX = 12 + rand(72), sunY = 8 + rand(15), radius = 4 + rand(7)
  const water = 33 + rand(9), city = rand(4) === 0
  const phase = rand(90), period = 17 + rand(32), offset = rand(64)
  const distant = mix(shade, horizon, 0.47)
  const middle = mix(shade, horizon, 0.17)
  const front = mix(shade, [5, 10, 27], 0.52)
  const rows = Buffer.alloc(stride * height)
  const paint = (x, y, color) => {
    const p = y * stride + 1 + 3 * x
    rows[p] = color[0]
    rows[p + 1] = color[1]
    rows[p + 2] = color[2]
  }
  for (let y = 0; y < height; y++) {
    const band = y < water ? mix(sky, horizon, y / water) : mix(horizon, sky, 0.28 + (y - water) * 0.032)
    const reflection = radius * (1.2 - rand(90) / 100)
    for (let x = 0; x < width; x++) {
      const dx = x - sunX, dy = y - sunY
      const sun = dx * dx + dy * dy <= radius * radius
      const glint = Math.abs(dx) < reflection && rand(6) !== 0
      paint(x, y, (y < water ? sun : glint) ? light : band)
    }
  }
  const ridge = (x, span) => Math.abs((x % span) / span - 0.5) * 2
  const block = 3 + rand(6)
  let roof = 0
  for (let x = 0; x < width; x++) {
    const peak = water - 19 + Math.floor(12 * ridge(x + phase, period) + 5 * ridge(x + offset, 29))
    const hill = water - 9 + Math.floor(6 * ridge(x + offset, 41) + 3 * ridge(x + phase, 15))
    if (x % block === 0) roof = water - 3 - rand(15)
    for (let y = peak; y < water; y++) paint(x, y, y < peak + 2 && y < water - 13 ? light : distant)
    for (let y = city ? roof : hill; y < water; y++) {
      const window = city && x % block > 0 && x % 2 === 1 && y % 3 === 1 && rand(3) !== 0
      paint(x, y, window ? light : middle)
    }
    const bank = height - 2 - Math.floor(6 * ridge(x + phase, 70) + 2 * ridge(x + offset, 17))
    for (let y = bank; y < height; y++) paint(x, y, front)
  }
  return rows
}

const pathOf = id => 'assets/m-' + id + '.png'

function canvas(count, images, shared) {
  const cols = Math.round(Math.sqrt(count * 1.55 * (height + gap) / (width + gap)))
  const rows = Math.ceil(count / cols)
  const span = cols * (width + gap) - gap, high = rows * (height + gap) - gap
  const nodes = [], files = {}
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / cols)
    const rowSize = Math.min(cols, count - row * cols)
    const x = (i % cols) * (width + gap) - Math.floor((rowSize * (width + gap) - gap) / 2)
    const y = row * (height + gap) - Math.floor(high / 2)
    const source = shared ? 1 : i + 1
    const file = pathOf(source)
    nodes.push({ id: 'img-' + String(i + 1).padStart(4, '0'), type: 'file', file, x, y, width, height })
    files[file] = images[source - 1]
  }
  assert(Math.abs(span / high - 1.55) < 0.06)
  const uniqueImages = Object.keys(files).length
  assert.equal(uniqueImages, shared ? 1 : count)
  const body = Buffer.from(JSON.stringify({ nodes, edges: [], runeBrowser: { version: 1, files } }) + '\n')
  return { body, info: { nodeCount: count, uniqueImages, pixels: uniqueImages * width * height,
    grid: cols + '×' + rows, bounds: span + '×' + high, bytes: body.length } }
}

async function outputDirectory() {
  let dir = await realpath(fileURLToPath(new URL('../', import.meta.url)))
  for (const child of ['target', 'bench-5000']) {
    dir = join(dir, child)
    try {
      await mkdir(dir)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    }
    const stat = await lstat(dir)
    assert(stat.isDirectory() && !stat.isSymbolicLink(), '拒绝向链接或非目录位置写入 ' + dir)
  }
  return dir
}

// 独占新建；再次运行时校验已有内容，绝不覆盖与预期不同的同名文件。
async function publish(path, body) {
  try {
    await writeFile(path, body, { flag: 'wx' })
    return 'created'
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
  }
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size !== body.length || !body.equals(await readFile(path))) {
    throw Error('目标已存在且内容不同，未覆盖 ' + path)
  }
  return 'verified'
}

const output = await outputDirectory()
const images = [], pixels = new Set()
for (let i = 1; i <= largest; i++) {
  const rows = landscape(i)
  const signature = crc32(rows)
  assert(!pixels.has(signature), '重复像素流或 CRC 冲突，序号 ' + i)
  pixels.add(signature)
  images.push('data:image/png;base64,' + png(rows).toString('base64'))
}
const variants = sizes.map(count => ({ count, shared: false }))
variants.push({ count: largest, shared: true })
for (const { count, shared } of variants) {
  const filename = 'media-' + count + (shared ? '-shared' : '') + '.canvas'
  const { body, info } = canvas(count, images, shared)
  const status = await publish(join(output, filename), body)
  console.log(JSON.stringify({ filename, ...info, status }))
}
