// node --test web/ui/browser-files.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { File } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { createCore } from '../core.js'
import { projectZip } from '../zip.js'
import { encodeBrowserDocument, formatOf, hasDocument, readBrowserFiles, stem } from './browser-files.js'

const core=await createCore()
const md='excalidraw.md'
const file=(name,content)=>new File([content],name)
test('空白或仅含 BOM 的新画板可直接打开，截断的 JSON 仍报错',async()=>{
  for(const raw of ['', '\uFEFF \n\t']){
    const {board}=await readBrowserFiles(core,[file('未命名.canvas',raw)])
    assert.deepEqual(board,{nodes:[],edges:[]})
  }
  await assert.rejects(readBrowserFiles(core,[file('未命名.canvas','{"nodes":')]))
})
const canvas={
  nodes:[
    {type:'text',id:'title',x:10,y:10,width:180,height:100,text:'月色看海'},
    {type:'file',id:'note',x:210,y:10,width:220,height:150,file:'附件/分镜.md'},
    {type:'file',id:'picture',x:10,y:200,width:260,height:140,file:'附件/图.png'},
    {type:'file',id:'movie',x:300,y:200,width:300,height:170,file:'附件/影像.mp4'}
  ],
  edges:[{id:'link',fromNode:'title',toNode:'note',label:'打开分镜'}]
}
const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2xZ8AAAAASUVORK5CYII=','base64')
const assets=new Map([
  ['附件/分镜.md',file('分镜.md','改前')],['附件/图.png',file('图.png',bytes)],['附件/影像.mp4',file('影像.mp4','movie')]
])
const draft={'附件/分镜.md':'# 修订版\n- [x] 已拍'}
const raw={type:'excalidraw',version:2,source:'https://excalidraw.com',
  elements:[{id:'rect',type:'rectangle',x:7,y:4,width:100,height:80,strokeColor:'#224466'}],
  appState:{viewBackgroundColor:'#ffffff'},files:{}}
const original=['---','excalidraw-plugin: parsed','tags:','  - 项目','---','一段外部说明','# Excalidraw Data',
  '## Text Elements','','%%','## Drawing','\x60\x60\x60json',JSON.stringify(raw),'\x60\x60\x60','%%','额外的文末正文',''].join('\r\n')

test('双后缀优先于普通笔记，文件名可含空格和点',async()=>{
  assert.equal(stem('图.1.EXCALIDRAW.MD'),'图.1')
  assert.equal(formatOf('图.1.EXCALIDRAW.MD'),md)
  assert.equal(formatOf('任务.md'),undefined)
  assert.equal(await hasDocument(core,[file('会话.md','# 说明\n文本')]),false)
  assert.equal(await hasDocument(core,[file('普通.md',original)]),true)
  await assert.rejects(readBrowserFiles(core,[file('a.canvas','{}'),file('b.excalidraw.md',original)]),/一张/)
})

test('普通 .md 标记画布保留前言、正文、换行和非压缩模式，修改写回真实元素',async()=>{
  const opened=await readBrowserFiles(core,[file('海报.md',original)])
  assert.equal(opened.format,md)
  assert.equal(opened.title,'海报')
  opened.board.nodes[0].x=423
  const {doc}=await encodeBrowserDocument(core,opened.board,md,{},opened.files)
  assert.ok(doc.type.startsWith('text/markdown'))
  const saved=await doc.text()
  assert.ok(saved.includes('  - 项目\r\n'))
  assert.ok(saved.includes('一段外部说明'))
  assert.ok(saved.includes('额外的文末正文'))
  assert.ok(saved.includes('\x60\x60\x60json'))
  assert.equal(JSON.parse(core.excalidrawMarkdownJson(saved)).elements[0].x,423)
})

for(const format of ['canvas','excalidraw',md]){
  test('单文件 '+format+' 保留图片、视频、修改后的笔记与连线',async()=>{
    const {doc}=await encodeBrowserDocument(core,canvas,format,draft,assets)
    if(format===md)assert.match(await doc.text(),/compressed-json/)
    const out=await readBrowserFiles(core,[file('测试.'+format,doc)])
    assert.equal(out.format,format)
    assert.equal(out.board.edges[0].label,'打开分镜')
    assert.equal(out.board.runeBrowser,undefined)
    assert.equal(await out.files.get('附件/分镜.md').text(),draft['附件/分镜.md'])
    assert.equal(await out.files.get('附件/影像.mp4').text(),'movie')
    assert.deepEqual(Buffer.from(await out.files.get('附件/图.png').arrayBuffer()),bytes)
  })
}

test('MD 压缩包以相对附件组织，图片使用原版插件可读的 wiki 引用',async()=>{
  const {doc,files}=await encodeBrowserDocument(core,canvas,md,draft,assets,true)
  const body=await doc.text()
  assert.ok(body.includes('[[附件/图.png]]'))
  const scene=JSON.parse(core.excalidrawMarkdownJson(body))
  assert.equal(JSON.stringify(scene).includes('data:image/'),false)
  const entries=[['旅行.excalidraw.md',doc],...files]
  const zip=await projectZip(entries)
  const content=await zip.text()
  for(const [name] of entries)assert.ok(content.includes(name))
  const restored=await readBrowserFiles(core,entries.map(([name,data])=>file(name.split('/').at(-1),data)))
  assert.equal(await restored.files.get('附件/分镜.md').text(),draft['附件/分镜.md'])
  assert.deepEqual(Buffer.from(await restored.files.get('附件/图.png').arrayBuffer()),bytes)
})

test('原版 2.6.0 压缩样本可从浏览器修改文字、保存并找回外链图片',async()=>{
  const sample=await readFile(new URL('../../crates/exchange/tests/obsidian-2.6.0.excalidraw.md',import.meta.url))
  const opened=await readBrowserFiles(core,[file('图.excalidraw.md',sample),file('summit.png',bytes)])
  const title=opened.board.nodes.find(n=>n.id==='PnVQAijA')
  const path='RuneCanvas-QA-20261219/media/summit.png'
  assert.ok(opened.files.has(path))
  assert.match(title.text,/林间日记/)
  title.text='湖边清晨'
  const {doc}=await encodeBrowserDocument(core,opened.board,md,{},opened.files)
  const text=await doc.text()
  assert.ok(text.includes('rune-qa: original-v1'))
  assert.ok(text.includes('湖边清晨 ^PnVQAijA'))
  assert.ok(text.includes('[['+path+']]'))
  const reread=await readBrowserFiles(core,[file('图.excalidraw.md',doc)])
  assert.equal(reread.board.nodes.find(n=>n.id===title.id).text,title.text)
  assert.deepEqual(Buffer.from(await reread.files.get(path).arrayBuffer()),bytes)
})

test('原生 JSON 内嵌图片转 MD 压缩包时仍有指向图片的 wiki 链接',async()=>{
  const native={
    ...raw,
    files:{file0:{id:'file0',mimeType:'image/png',dataURL:'data:image/png;base64,'+bytes.toString('base64'),created:1}},
    elements:[{type:'image',id:'photo',x:20,y:20,width:40,height:40,fileId:'file0'}]
  }
  const opened=await readBrowserFiles(core,[file('图.excalidraw',JSON.stringify(native))])
  const {doc,files}=await encodeBrowserDocument(core,opened.board,md,{},opened.files,true)
  const [path]=files.keys()
  assert.ok((await doc.text()).includes('[['+path+']]'))
  const reread=await readBrowserFiles(core,[file('图.excalidraw.md',doc),file(path.split('/').at(-1),files.get(path))])
  assert.equal(reread.board.nodes[0].file,path)
  assert.deepEqual(Buffer.from(await reread.files.get(path).arrayBuffer()),bytes)
})

test('歧义的同名附件和不安全路径在切换文档前被拒绝',async()=>{
  const duplicate=structuredClone(canvas)
  duplicate.nodes[1].file='另一处/图.png'
  await assert.rejects(readBrowserFiles(core,[file('doc.canvas',JSON.stringify(duplicate)),file('图.png',bytes)]),/同名/)
  const unsafe={runeBrowser:{version:1,files:{'../a.md':'data:text/markdown;base64,YQ=='}}}
  await assert.rejects(readBrowserFiles(core,[file('doc.canvas',JSON.stringify(unsafe))]),/无效附件路径/)
})
