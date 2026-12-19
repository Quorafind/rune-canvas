// node --test tests/history.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_HISTORY, appendHistory, createBrowserHistoryStore,
  fingerprintBoard, hashDocKey, makeEntry, summarizeBoard,
} from '../web/history.js'
import { historyPanel } from '../web/ui/history-panel.js'
import { createVaultHistory } from '../obsidian/history.js'

class MockEl {
  dataset = {}
  attrs = {}
  children = []
  style = { setProperty() {} }
  classList = {
    set: new Set(),
    add(...list) { for (const item of list) this.set.add(item) },
    remove(...list) { for (const item of list) this.set.delete(item) },
    toggle(name, on) { if (on) this.set.add(name); else this.set.delete(name) },
    contains(name) { return this.set.has(name) },
  }
  constructor(doc, tag) { this.ownerDocument = doc; this.tag = tag }
  append(node) { this.children.push(node); node.parent = this }
  appendChild(node) { this.append(node); return node }
  replaceChildren(...nodes) { this.children = []; for (const n of nodes) this.append(n) }
  setAttribute(key, value) { this.attrs[key] = String(value) }
  focus() { this.ownerDocument.activeElement = this }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this) }
  find(query) {
    if (this.attrs['aria-label'] === query || this.dataset.action === query ||
        this.className?.split(' ').includes(query)) return this
    for (const child of this.children) {
      const hit = child.find(query)
      if (hit) return hit
    }
  }
}

test('历史快照自动去重、上限裁剪并准确统计节点、连线与笔迹', () => {
  const boardA = {
    nodes: [{ id: 'a', type: 'text', text: '第一版', x: 0, y: 0, width: 200, height: 120 }],
    edges: [
      { id: 'e1', fromNode: 'a', toNode: 'b' },
      { id: 'loop', fromNode: 'a', toNode: 'a' },
    ],
    runeInk: [{ id: 's1', points: [] }],
  }
  assert.deepEqual(summarizeBoard(boardA), { nodes: 1, edges: 1, strokes: 1 })
  assert.equal(fingerprintBoard(boardA), fingerprintBoard(structuredClone(boardA)))

  let list = []
  const first = appendHistory(list, makeEntry(boardA, 'manual', 1000), 3)
  assert.equal(first.added, true)
  list = first.entries
  // 相同内容不重复入队。
  const dup = appendHistory(list, makeEntry(boardA, 'auto', 2000), 3)
  assert.equal(dup.added, false)
  assert.equal(dup.entries.length, 1)

  for (let i = 2; i <= 5; i++) {
    const res = appendHistory(list, makeEntry({ nodes: [{ id: 'n' + i, type: 'text', text: 'v' + i }] }, 'auto', i * 1000), 3)
    assert.equal(res.added, true)
    list = res.entries
  }
  assert.equal(list.length, 3)
  assert.equal(list[0].board.nodes[0].text, 'v5')
  assert.equal(list[2].board.nodes[0].text, 'v3')
  assert.equal(MAX_HISTORY, 30)
})

test('浏览器历史存储支持增删查清与自动去重', async () => {
  const store = createBrowserHistoryStore('test-db', 5)
  const key = hashDocKey('Studio.canvas')
  assert.deepEqual(await store.list(key), [])

  const r1 = await store.record(key, { nodes: [{ id: '1', type: 'text', text: 'A' }] }, 'auto', 1000)
  assert.equal(r1.added, true)
  const r2 = await store.record(key, { nodes: [{ id: '1', type: 'text', text: 'A' }] }, 'manual', 2000)
  assert.equal(r2.added, false)
  const r3 = await store.record(key, { nodes: [{ id: '1', type: 'text', text: 'B' }] }, 'checkpoint', 3000)
  assert.equal(r3.added, true)

  const listed = await store.list(key)
  assert.equal(listed.length, 2)
  assert.equal(listed[0].source, 'checkpoint')
  assert.equal(listed[1].source, 'auto')

  const afterDel = await store.remove(key, listed[0].id)
  assert.equal(afterDel.length, 1)
  assert.equal(afterDel[0].id, listed[1].id)

  assert.deepEqual(await store.clear(key), [])
  assert.deepEqual(await store.list(key), [])
})

test('历史记录面板支持展示、快照、回档、删除、清空与 Esc 关闭', () => {
  const doc = {
    createElement: tag => new MockEl(doc, tag),
    createElementNS: (_, tag) => new MockEl(doc, tag),
  }
  const root = doc.createElement('div')
  const events = []
  const panel = historyPanel(root, {
    checkpoint: () => events.push('checkpoint'),
    restore: item => events.push(['restore', item.id]),
    remove: id => events.push(['remove', id]),
    clear: () => events.push('clear'),
    close: () => { events.push('close'); panel.setOpen(false) },
  })
  assert.equal(panel.element.hidden, true)
  panel.setOpen(true)
  assert.equal(root.find('history-clear').disabled, true)

  const entry = makeEntry({ nodes: [{ id: '1', type: 'text', text: '旧稿' }] }, 'auto', Date.now() - 120_000)
  panel.setEntries([entry])
  assert.equal(root.find('history-clear').disabled, false)
  root.find('history-checkpoint').onclick()
  root.find('history-restore-' + entry.id).onclick()
  root.find('history-delete-' + entry.id).onclick()
  root.find('history-clear').onclick()
  panel.element.onkeydown({ key: 'Escape', isComposing: false, preventDefault() {}, stopPropagation() {} })
  assert.equal(panel.element.hidden, true)
  assert.deepEqual(events, [
    'checkpoint',
    ['restore', entry.id],
    ['remove', entry.id],
    'clear',
    'close',
  ])
  panel.destroy()
  assert.equal(root.children.length, 0)
})

test('Obsidian 历史存储写入插件隐藏目录并支持画布重命名迁移与未命名内存兜底', async () => {
  const files = new Map()
  const dirs = new Set()
  const plugin = {
    manifest: { id: 'rune-canvas' },
    app: {
      vault: {
        configDir: '.obsidian',
        adapter: {
          async exists(path) { return files.has(path) || dirs.has(path) },
          async mkdir(path) { dirs.add(path) },
          async read(path) { return files.get(path) },
          async write(path, data) { files.set(path, data) },
          async remove(path) { files.delete(path) },
        },
      },
    },
  }
  const store = createVaultHistory(plugin, 5)
  const res = await store.record('工作/架构.canvas', { nodes: [{ id: 'n1', type: 'text', text: '初版' }] }, 'manual', true, 1000)
  assert.equal(res.added, true)
  const expectedOld = `.obsidian/plugins/rune-canvas/history/${hashDocKey('工作/架构.canvas')}.json`
  assert.equal(files.has(expectedOld), true)

  await store.rename('工作/架构.canvas', '归档/新架构.canvas')
  const expectedNew = `.obsidian/plugins/rune-canvas/history/${hashDocKey('归档/新架构.canvas')}.json`
  assert.equal(files.has(expectedOld), false)
  assert.equal(files.has(expectedNew), true)
  const migrated = await store.list('归档/新架构.canvas', true)
  assert.equal(migrated.length, 1)
  assert.equal(migrated[0].board.nodes[0].text, '初版')

  // 未命名画布仅存内存，不写 adapter。
  const beforeCount = files.size
  await store.record('unsaved:abc', { nodes: [{ id: 'u', type: 'text', text: '临时' }] }, 'checkpoint', false, 2000)
  assert.equal(files.size, beforeCount)
  assert.equal((await store.list('unsaved:abc', false)).length, 1)
  store.dropMemory('unsaved:abc')
  assert.deepEqual(await store.list('unsaved:abc', false), [])
})
