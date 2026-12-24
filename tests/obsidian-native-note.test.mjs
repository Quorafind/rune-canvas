import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('Obsidian native-note 源码严格满足无 iframe、CM6 缩放检测与草稿托管约束', async () => {
  const src = await readFile(new URL('../obsidian/native-note.js', import.meta.url), 'utf8')
  assert.match(src, /this\.useIframe\s*=\s*false/, '必须显式禁用 iframe')
  assert.match(src, /scaleX/, '必须检测 CodeMirror scaleX 缩放支持')
  assert.match(src, /requestMeasure/, '缩放变化时必须调用 CM6 requestMeasure')
  assert.match(src, /readOnly/, '必须支持笔记嵌入只读模式')
  assert.doesNotMatch(src, /vault\.modify|vault\.process/, '草稿托管模式绝不可直接写盘')

  const previewSrc = await readFile(new URL('../obsidian/note-preview.js', import.meta.url), 'utf8')
  assert.match(previewSrc, /mountNativeNote/, '笔记内画布只读预览应接入原生 Markdown 渲染')

  const notesCss = await readFile(new URL('../web/notes.css', import.meta.url), 'utf8')
  assert.match(notesCss, /--font-text-size/, '原生 Live Preview 必须对齐宿主字号变量')
  assert.match(notesCss, /is-readable-line-width/, '原生卡片必须解除 readable-line-width 居中限宽避免跳动')
  assert.match(notesCss, /\.cm-scroller/, '编辑态必须由 CM6 原生 .cm-scroller 承担内边距与滚动')
  assert.match(notesCss, /--file-folding-offset\s*:\s*0px/, '必须归零折叠偏移避免编辑态右移')
  assert.match(notesCss, /\.cm-gutters\s*\{[^}]*display\s*:\s*none/, '卡片内必须隐藏行号与装订线栏避免编辑态右移')
  assert.match(notesCss, /--checkbox-margin-inline-start/, '任务复选框与列表缩进必须在预览态与编辑态零偏移对齐')

  const studioCss = await readFile(new URL('../web/studio.css', import.meta.url), 'utf8')
  assert.match(studioCss, /--rc-card\s*:\s*var\(--background-primary/, 'Obsidian 宿主下卡片背景必须跟随主题变量')
})
