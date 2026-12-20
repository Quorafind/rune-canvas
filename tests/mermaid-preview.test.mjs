import './env.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createPreviewBridge, inlineSvgCssVars} from '../obsidian/mermaid-preview.js'

const make = (fileId,mermaidText) => ({type:'image',fileId,customData:{mermaidText}})
function scene(elements,files={}) {
  const calls=[]
  return {elements,files,calls,getSceneElements:()=>elements,getFiles:()=>files,
    addFiles(items){calls.push(items);for(const item of items)files[item.id]=item}}
}
test('仅补同一个原版视图缺失的 Mermaid 图像，按 fileId 去重，尊重原生更新',async()=>{
  const a=make('a','graph TD; A-->B'), b=make('b','已有')
  const api=scene([a,a,b,{...make('del','删除'),isDeleted:true},make('c','冲突'),make('c',null)],
    {b:{dataURL:'native'}})
  const bridge=createPreviewBridge(async(_,source)=>'svg:'+source)
  const draw=()=>bridge.fill(api,null,()=>true)
  const input=JSON.stringify(api.elements)
  await draw()
  assert.equal(api.calls[0].length,1)
  assert.equal(api.files.a.dataURL,'svg:graph TD; A-->B')
  assert.equal(api.files.b.dataURL,'native')
  assert.equal(JSON.stringify(api.elements),input)
  await draw()
  assert.equal(api.calls.length,1)
  a.customData.mermaidText='新内容'
  await draw()
  assert.equal(api.files.a.dataURL,'svg:新内容')
  api.files.a.dataURL='另一个渲染器'
  a.customData.mermaidText='外部更新'
  await draw()
  assert.equal(api.files.a.dataURL,'另一个渲染器')
  assert.equal(api.calls.length,2)
})

test('画布缩放复用原图，更改图元比例后更新 SVG 画板，避免文字变形',async()=>{
  const n={...make('a','abc'),width:382,height:129}
  const api=scene([n])
  const bridge=createPreviewBridge(async(_,src,ratio)=>src+':'+ratio)
  await bridge.fill(api,null,()=>true)
  assert.equal(api.files.a.dataURL,'abc:2.9612')
  n.width*=2;n.height*=2
  await bridge.fill(api,null,()=>true)
  assert.equal(api.calls.length,1)
  n.width=n.height
  await bridge.fill(api,null,()=>true)
  assert.equal(api.files.a.dataURL,'abc:1')
})

test('加载中切换文件、原版已渲染或更改图元时丢弃延迟到达的结果',async()=>{
  for (const mode of ['cancel','changed','resolved','invalid']){
    const item=make('id','原文')
    const api=scene([item])
    let open=true
    const bridge=createPreviewBridge(async()=>{
      if(mode==='cancel')open=false
      if(mode==='changed')item.customData.mermaidText='变更'
      if(mode==='resolved')api.files.id={dataURL:'ready'}
      if(mode==='invalid')throw Error('图表无效')
      return '过期'
    })
    await bridge.fill(api,null,()=>open)
    assert.equal(api.calls.length,0)
  }
})

test('导出离屏 SVG 预览时将嵌套 CSS 变量内联到 SVG 根节点',()=>{
  const styles = new Map()
  const attrs = new Map([['style', 'fill:var(--pele-bg)']])
  const svg = {
    getAttribute: (name) => attrs.get(name) ?? null,
    setAttribute: (name, value) => attrs.set(name, String(value)),
  }
  const appended = []
  const doc = {
    createElement() {
      return {
        attrs: new Map(),
        setAttribute(k, v) { this.attrs.set(k, v) },
        remove() { this.removed = true },
      }
    },
    body: {
      classList: { contains: (name) => name === 'theme-dark' },
      append(node) { appended.push(node) },
    },
    defaultView: {
      XMLSerializer: class {
        serializeToString() {
          return '<svg><rect fill="var(--pele-surface)" stroke="var(--pele-border)"/></svg>'
        }
      },
      getComputedStyle() {
        return {
          getPropertyValue: (name) => styles.get(name) ?? '',
        }
      },
    },
  }
  styles.set('--pele-surface', 'var(--background-secondary)')
  styles.set('--background-secondary', '#1e2423')
  styles.set('--pele-border', '#4a8178')

  inlineSvgCssVars(doc, svg)
  assert.equal(appended.length, 1)
  assert.equal(appended[0].removed, true)
  assert.equal(appended[0].attrs.get('data-tone'), 'dark')
  assert.equal(appended[0].attrs.get('data-measuring'), '')
  const inline = attrs.get('style')
  assert.match(inline, /--pele-surface:var\(--background-secondary\)/)
  assert.match(inline, /--background-secondary:#1e2423/)
  assert.match(inline, /--pele-border:#4a8178/)
})
