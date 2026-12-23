// node --test crates/web-core/core.test.mjs
// bun test crates/web-core/core.test.mjs 还会实际启动脚本内置的 Web Worker。
import assert from 'node:assert/strict'
import test from 'node:test'
import {createCore} from '../../web/core.js'
import {readFile} from 'node:fs/promises'

test('原生空白板之后载入带小数位置的节点，WASM 的编辑快照不丢失未改动的轴', async()=>{
  const core=await createCore()
  try {
    const canvas={nodes:[{id:'n',type:'text',text:'示例',x:-1332.88,y:57.31,width:260.4,height:160.7}],edges:[]}
    const scene=core.removeSvgProxy(core.parseCanvas(canvas))
    assert.deepEqual(JSON.parse(core.stringifyCanvas(scene)),canvas)
    scene.nodes[0].y=70
    assert.equal(JSON.parse(core.stringifyCanvas(scene)).nodes[0].x,-1332.88)
  }finally{core.dispose()}
})

test('排列只传紧凑数组，所有 21 项模式可在真实 WASM Worker 中往返', async()=>{
  const core=await createCore()
  const rows=()=>new Float64Array([0,0,800,500,0,3,40,100,120,70,0,0,230,118,128,100,0,0,550,210,140,83,0,0])
  try {
    for(const mode of 'left center-x right top center-y bottom row column grid masonry circle flow-right flow-down same-size same-width same-height justify-x justify-y distribute-x distribute-y fit'.split(' ')){
      const changes=await core.arrange(rows(),new Uint32Array([2,3,1,2]),{mode,gap:29})
      assert.ok(changes instanceof Float64Array,mode)
      assert.ok(changes.length>=5,mode)
      assert.equal(changes.length%5,0)
      for(let k=0;k<changes.length;k+=5)assert.ok(changes[k]<4&&changes[k+3]>0&&changes[k+4]>0)
    }
    await assert.rejects(core.arrange(new Float64Array([5]),new Uint32Array(),{mode:'row'}))
  } finally {core.dispose()}
})

test('原版 Excalidraw 2.6.0 实际移动流程图后的 Drawing 连续往返三次不变',async()=>{
  const core=await createCore()
  try {
    const sample=new URL('../exchange/tests/obsidian-edited-2.6.0.excalidraw.md',import.meta.url)
    let raw=await readFile(sample,'utf8')
    const original=JSON.parse(core.excalidrawMarkdownJson(raw))
    assert.equal(original.elements.length,9)
    for(let i=0;i<3;i++){
      const board=await core.fromExcalidrawMarkdownAsync(raw)
      assert.equal(board.nodes.filter(n=>n.runeEmbed).length,4)
      assert.equal(board.edges.length,3)
      raw=await core.toExcalidrawMarkdownAsync(board)
      assert.deepEqual(JSON.parse(core.excalidrawMarkdownJson(raw)),original)
    }
  } finally {core.dispose()}
})

test('WASM 离线初始化，可同时创建多个独立宿主', async () => {
  const fetch = globalThis.fetch
  globalThis.fetch = () => {throw new Error('不应请求网络资源')}
  try {
    const [a, b] = await Promise.all([createCore(), createCore()])
    assert.deepEqual(a.parseCanvas('\uFEFF{"edges":[]}'), {edges: []})
    assert.throws(() => b.parseCanvas({nodes: null}), Error)
    assert.throws(() => b.fromExcalidraw({type: 'text'}), Error)
    assert.match(b.stringifyCanvas('{"ext":12345678901234567890}'), /12345678901234567890/)
    a.dispose()
    b.dispose()
  } finally {
    globalThis.fetch = fetch
  }
})

test('原始线段、图片和手绘笔迹在 Excalidraw 中保持可编辑', async () => {
  const core = await createCore()
  const stroke = {id: 's', brush: 'pencil', width: 3, opacity: 0.7, color: '#124589',
    samples: [{x: 0, y: 0, pressure: 0.4, time: 0}, {x: 94, y: 0, pressure: 0.9, time: 0.1}]}
  const arrow = core.makeShape('L', 'arrow', 72, -1, -20, 0, '#132135')
  const image = {id: 'a', type: 'file', file: '图像.png', x: 0, y: 2, width: 24, height: 24}
  const canvas = {nodes: [arrow, image], edges: [], runeInk: [stroke], vendor: {id: 'abc'}}
  const images = {[image.file]: 'data:image/png;base64,AQID'}
  assert.deepEqual(core.normalizedPoints(arrow), [[1, 0.5], [0, 0.5]])
  assert.ok(core.outline(stroke).length > 3)
  assert.equal(core.hit(stroke, 40, 0), true)
  assert.ok(core.bounds(stroke).width >= 94)
  assert.deepEqual(core.erase([stroke], [28, -8], {x: 28, y: 8}, 3, true), [])
  const {canvas: saved, svg} = core.makeSvg(canvas, 'ink.svg')
  assert.match(svg, /^<svg /)
  assert.equal(saved.nodes.length, 3)
  assert.deepEqual(core.removeSvgProxy(saved), canvas)
  const scene = core.toExcalidraw(saved, images)
  assert.deepEqual(scene.elements.map(e => e.type), ['arrow', 'image', 'freedraw'])
  const back = core.fromExcalidraw(scene)
  assert.deepEqual(core.embeddedImages(back), images)
  assert.deepEqual(back.runeInk, [stroke])
  assert.deepEqual(back.vendor, canvas.vendor)
  assert.deepEqual(core.embeddedImages(core.stripEmbeddedImages(back)), {})
  assert.deepEqual(core.embeddedImages(back), images)
  core.dispose()
})

test('并发 Markdown 请求按各自行号展开，释放 Worker 后拒绝新请求', async () => {
  const core = await createCore()
  const doc = '# 你好 **Rust**\r\n- [ ] 任务\r\n'
  try {
    const [active, rendered, changed] = await Promise.all([
      core.parseMarkdown(doc, 0), core.parseMarkdown(doc), core.toggleTask(doc, 1),
    ])
    assert.equal(active[0].kind, 'source')
    assert.equal(rendered[0].kind, 'heading')
    assert.equal(rendered[0].spans[1].text, 'Rust')
    assert.equal(rendered[0].spans[1].rawStart, 11)
    assert.equal(rendered[1].checked, false)
    assert.equal(changed, '# 你好 **Rust**\r\n- [x] 任务\r\n')
  } finally {
    core.dispose()
  }
  await assert.rejects(core.parseMarkdown(doc), /已关闭/)
})

test('Excalidraw MD 的外部引用、内嵌附件与 Worker 压缩读写保持一致', async () => {
  const core = await createCore()
  const canvas = {
    nodes: [
      {id: 'note1234', type: 'text', x: 8, y: 10, width: 90, height: 70, text: '🚀 笔记'},
      {id: 'file1234', type: 'file', x: -8, y: -10, width: 90, height: 70, file: '素材/试验.png'},
    ],
    runeBrowser: {version: 1, files: {'notes.md': 'data:text/markdown;base64,IyBIZWxsbw=='}},
  }
  const images = {'素材/试验.png': 'data:image/png;base64,AQID'}
  try {
    const external = core.toExcalidrawMarkdown(canvas, {}, false)
    assert.ok(core.isExcalidrawMarkdown(external))
    assert.ok(external.includes('```json'))
    assert.ok(external.includes('[[素材/试验.png]]'))
    assert.equal(core.isExcalidrawMarkdown('# 普通笔记'), false)
    const scene = JSON.parse(core.excalidrawMarkdownJson(external))
    const fileId = scene.elements.find(el => el.type === 'image').fileId
    const restored = core.fromExcalidrawMarkdown(external)
    assert.equal(core.excalidrawMarkdownReferences(restored)[fileId], '素材/试验.png')
    assert.equal(restored.nodes[0].text, '🚀 笔记')
    assert.deepEqual(restored.runeBrowser, canvas.runeBrowser)
    const markdown = await core.toExcalidrawMarkdownAsync(canvas, images)
    assert.ok(markdown.includes('```compressed-json'))
    const back = await core.fromExcalidrawMarkdownAsync(markdown)
    assert.deepEqual(core.embeddedImages(back), images)
    assert.deepEqual(back.runeBrowser, canvas.runeBrowser)
    const moved = core.stripEmbeddedImages(back, {'素材/试验.png': '归档/示例.png'})
    moved.nodes.find(n => n.id === 'file1234').file = '归档/示例.png'
    moved.nodes.find(n => n.id === 'note1234').text = '更新后的标题 🪐'
    const updated = await core.toExcalidrawMarkdownAsync(moved)
    assert.ok(updated.includes('[[归档/示例.png]]'))
    assert.ok(!updated.includes('[[素材/试验.png]]'))
    assert.ok(updated.includes('更新后的标题 🪐 ^note1234'))
    assert.equal((await core.fromExcalidrawMarkdownAsync(updated)).nodes[0].text, '更新后的标题 🪐')
    assert.deepEqual(core.embeddedImages(moved), {})
    assert.deepEqual(core.embeddedImages(back), images)
    assert.throws(() => core.fromExcalidrawMarkdown('# 普通笔记'), Error)
    await assert.rejects(core.fromExcalidrawMarkdownAsync('# 普通笔记'), Error)
    // 一次解压错误不能破坏 Worker 对下一张画布的读取。
    assert.deepEqual((await core.fromExcalidrawMarkdownAsync(markdown)).nodes, back.nodes)
  } finally {
    core.dispose()
  }
})

test('WASM 兼容 LZ-String 的 UTF-16 码元、换行折叠和 CRLF 文档', async () => {
  // 与 exchange 的 npm lz-string@1.5.0 独立编码样本一致，避免只测试自编码数据。
  const encoded = 'N4IgLgngDgpiBcIYA8DGBDANgSwCYCd0B3EAGhADcZ8BnbAewDsEAmcmTGAWxkbBoQBtUHgQgAgmXDQ4iMCjBT5yRYkANpoG5XQMB6geHJA8H+BeDcCWO4FgCA4BpdkAF8AulaA='
  const source = [
    '\uFEFF---', 'excalidraw-plugin: parsed', 'owner: Lab', '---', '', '正文', '',
    '# Excalidraw Data', '', '## Text Elements', '', '%%', '## Drawing', '```compressed-json',
    encoded.slice(0, 64), '', encoded.slice(64), '```', '%%', '尾注',
  ].join('\r\n')
  const core = await createCore()
  try {
    const canvas = await core.fromExcalidrawMarkdownAsync(source)
    assert.equal(canvas.nodes[0].text, '新画布✏️👩‍🔬')
    const saved = await core.toExcalidrawMarkdownAsync(canvas)
    assert.ok(saved.includes('owner: Lab\r\n---'))
    assert.ok(saved.includes('```compressed-json\r\n'))
    assert.ok(saved.endsWith('尾注'))
    const broken = source.replace(encoded.slice(64), '!')
    await assert.rejects(core.fromExcalidrawMarkdownAsync(broken), Error)
  } finally {
    core.dispose()
  }
})

test('Markdown 正文里的块锚点、Drawing 示例和起始空行不会破坏画布', async () => {
  const core = await createCore()
  try {
    const texts = ['普通正文 ^ABCD1234\n另一行', '\n\n保留前导空行', '# Drawing\n```json\n{}\n```']
    const nodes = texts.map((text, i) => ({
      id: 'note-' + i, type: 'text', x: i * 110, y: 3, width: 100, height: 70, text,
    }))
    for (const compressed of [false, true]) {
      const doc = await core.toExcalidrawMarkdownAsync({nodes}, {}, compressed)
      const copy = await core.fromExcalidrawMarkdownAsync(doc)
      assert.deepEqual(copy.nodes.map(n => n.text), texts)
    }
  } finally {
    core.dispose()
  }
})

test('WASM 擦除保留笔迹 groupId、忽略 hidden 笔迹，且 SVG 导出跳过隐藏笔迹', async () => {
  const core = await createCore()
  try {
    const grouped = {
      id: 'g1', brush: 'pen', width: 4, opacity: 1, color: '#22675e', groupId: 'ink-grp-1',
      samples: [{x: 0, y: 0, pressure: 0.6, time: 0}, {x: 50, y: 0, pressure: 0.6, time: 0.05}, {x: 100, y: 0, pressure: 0.6, time: 0.1}],
    }
    const hidden = {
      id: 'h1', brush: 'pen', width: 4, opacity: 1, color: '#d45151', hidden: true,
      samples: [{x: 0, y: 0, pressure: 0.6, time: 0}, {x: 100, y: 0, pressure: 0.6, time: 0.1}],
    }
    const cut = core.erase([grouped, hidden], [50, -10], {x: 50, y: 10}, 6, false)
    const pieces = cut.filter(s => !s.hidden)
    assert.ok(pieces.length >= 2, '局部擦除应将可见笔迹切分为多段')
    assert.ok(pieces.every(s => s.groupId === 'ink-grp-1'), '切分后的笔迹片段应保留原 groupId')
    const intactHidden = cut.find(s => s.id === 'h1')
    assert.equal(intactHidden?.hidden, true, '隐藏笔迹不应被擦除且需保留 hidden 属性')

    const onlyHidden = core.makeSvg({nodes: [], edges: [], runeInk: [hidden]}, 'hidden.svg')
    assert.equal(onlyHidden.svg, null, '全部笔迹隐藏时不应生成 SVG 预览')
    const mixed = core.makeSvg({nodes: [], edges: [], runeInk: [grouped, hidden]}, 'mixed.svg')
    assert.ok(mixed.svg && !mixed.svg.includes('#d45151'), 'SVG 预览应仅导出可见笔迹')
  } finally {
    core.dispose()
  }
})
