import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('Obsidian native-note 源码严格满足无 iframe、CM6 缩放检测与草稿托管约束', async () => {
  const src = await readFile(new URL('../obsidian/native-note.js', import.meta.url), 'utf8')
  assert.match(src, /this\.useIframe\s*=\s*false/, '必须显式禁用 iframe')
  assert.match(src, /scaleX/, '必须检测 CodeMirror scaleX 缩放支持')
  assert.match(src, /requestMeasure/, '缩放变化时必须调用 CM6 requestMeasure')
  assert.doesNotMatch(src, /vault\.modify|vault\.process/, '草稿托管模式绝不可直接写盘')
})
