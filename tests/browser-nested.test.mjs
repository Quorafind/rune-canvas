import test from 'node:test'
import assert from 'node:assert/strict'
import {File,resolveObjectURL} from 'node:buffer'
import {createCore} from '../web/core.js'
import {bindBrowserAssets} from '../web/browser.js'
import {readBrowserFiles,encodeBrowserDocument} from '../web/ui/browser-files.js'
import {projectZip} from '../web/zip.js'

const core=await createCore()
const file=(path,text)=>{
  const blob=new File([text],path.split('/').at(-1))
  if(path.includes('/'))Object.defineProperty(blob,'webkitRelativePath',{value:path})
  return blob
}
const node=(path,id='a')=>({type:'file',id,x:0,y:0,width:250,height:150,file:path})
const canvas=(...refs)=>({nodes:refs.map((ref,i)=>node(ref,'n'+i)),edges:[]})
const drawing=(path,...refs)=>file(path,JSON.stringify(canvas(...refs)))
function connect(t,files,identity='主.canvas'){
  const host={nestedChanged:t.mock.fn()}
  const link=bindBrowserAssets(core,host,files,identity)
  t.after(link.dispose)
  return host
}

test('多选文件沿引用确定主画布，子目录内的笔记、PDF、媒体和同级共享附件可以读取',async t=>{
  const list=[
    file('资料.md','内容'),file('封面.png','像素'),file('预览.pdf','页'),
    drawing('二级.canvas','../共享.md'),file('共享.md','公共'),
    drawing('一级.canvas','资料.md','封面.png','预览.pdf','下级/二级.canvas'),
    drawing('主.canvas','文档/一级.canvas'),
  ]
  const {board,files,title}=await readBrowserFiles(core,list)
  assert.equal(title,'主')
  const host=connect(t,files)
  const a=await host.openNested(board.nodes[0])
  assert.equal(a.identity,'文档/一级.canvas')
  assert.equal(a.title,'一级')
  assert.equal(await a.host.readText('资料.md'),'内容')
  assert.equal(new TextDecoder().decode(await a.host.readBinary('预览.pdf')),'页')
  const url=await a.host.resolve('封面.png')
  assert.equal(await resolveObjectURL(url).text(),'像素')
  const b=await a.host.openNested(a.board.nodes[3])
  assert.equal(b.identity,'文档/下级/二级.canvas')
  assert.equal(await b.host.readText('../共享.md'),'公共')
  a.dispose()
  assert.equal(resolveObjectURL(url),undefined)
  await assert.rejects(b.host.readText('../共享.md'),{name:'AbortError'})
})

test('子画布只写自己的源文件，祖先逐级获知变更，根文件和未保存的兄弟版本不会被覆盖',async t=>{
  const first=drawing('一级.canvas','二级.canvas'),second=drawing('二级.canvas','表.base')
  const files=new Map([['一级.canvas',first],['二级.canvas',second],['表.base',file('表.base','旧版')]])
  const host=connect(t,files)
  const a=await host.openNested(node('一级.canvas'))
  a.host.nestedChanged=t.mock.fn()
  const b=await a.host.openNested(node('二级.canvas'))
  const stale=await a.host.openNested(node('二级.canvas'))
  assert.equal(await b.host.readText('表.base'),'旧版')
  b.board.nodes[0].x=112
  const answer=await b.host.save(b.board,'canvas',false,{'表.base':'views: []'})
  assert.equal(answer.nested,true)
  assert.equal(host.nestedChanged.mock.callCount(),1)
  assert.equal(a.host.nestedChanged.mock.callCount(),1)
  assert.equal(files.get('一级.canvas'),first)
  assert.ok(!files.has('主.canvas'))
  assert.equal(JSON.parse(await files.get('二级.canvas').text()).nodes[0].x,112)
  assert.equal(await files.get('表.base').text(),'views: []')
  assert.equal(files.get('表.base').type,'text/yaml')
  await assert.rejects(stale.host.save(stale.board,'canvas',false,{'表.base':'覆盖'}),/其他卡片/)
  assert.equal(await files.get('表.base').text(),'views: []')
  await assert.rejects(b.host.save(b.board,'canvas',false,{'主.canvas':'覆盖'}),/不允许/)
  await assert.rejects(b.host.save(b.board,'canvas',true,{}),/原文件/)
})

test('拖入画布自动匹配随选材料，重复导入同名项目保持独立，根单文件与 ZIP 均保留子附件',async t=>{
  const files=new Map(),host=connect(t,files)
  const list=text=>[drawing('摄影.canvas','图/海.png','草稿.md','拍摄.base'),
    file('草稿.md',text),file('海.png','画面'),file('拍摄.base','views: []'),file('额外.txt','额外')]
  const [a,extra]=await host.importFiles(list('甲'))
  assert.ok(extra.file.endsWith('额外.txt'))
  const [b]=await host.importFiles(list('乙'))
  assert.notEqual(a.file,b.file)
  const ca=await host.openNested(a),cb=await host.openNested(b)
  assert.equal(await ca.host.readText('草稿.md'),'甲')
  assert.equal(await cb.host.readText('草稿.md'),'乙')
  await ca.host.save(ca.board,'canvas',false,{'草稿.md':'新草稿','拍摄.base':'views:\n  - type: list'})
  const root=canvas(a.file)
  for(const archive of [false,true]){
    const pack=await encodeBrowserDocument(core,root,'canvas',{},files,archive,'主.canvas')
    const paths=[...pack.files.keys()]
    assert.equal(paths.length,4)
    assert.ok(paths.includes(a.file))
    assert.ok(!paths.includes(b.file))
    assert.ok(!paths.includes(extra.file))
    const selected=[file('主.canvas',pack.doc)]
    if(archive){
      const zip=await projectZip([['主.canvas',pack.doc],...pack.files])
      const raw=await zip.text()
      for(const [path,data] of pack.files){
        assert.ok(raw.includes(path))
        selected.push(file('目录/'+path,data))
      }
    }else{
      const embedded=JSON.parse(await pack.doc.text()).runeBrowser.files
      const basePath=paths.find(path=>path.endsWith('.base'))
      assert.match(embedded[basePath],/^data:text\/yaml;base64,/)
    }
    const out=await readBrowserFiles(core,selected),loaded=connect(t,out.files)
    const nested=await loaded.openNested(out.board.nodes[0])
    assert.equal(await nested.host.readText('草稿.md'),'新草稿')
    assert.equal(await nested.host.readText('拍摄.base'),'views:\n  - type: list')
    assert.equal(await resolveObjectURL(await nested.host.resolve('图/海.png')).text(),'画面')
  }
})

test('保留不同目录的同名附件，无法确定来源的同名选择和无关的多个主文档均拒绝',async t=>{
  const root=drawing('主.canvas','甲/一.canvas','乙/二.canvas')
  const docs=[root,drawing('一.canvas','图.png'),drawing('二.canvas','图.png')]
  const out=await readBrowserFiles(core,[...docs,file('包/乙/图.png','乙'),file('包/甲/图.png','甲')])
  const host=connect(t,out.files)
  for(const [i,label] of ['甲','乙'].entries()){
    const nested=await host.openNested(out.board.nodes[i])
    assert.equal(await resolveObjectURL(await nested.host.resolve('图.png')).text(),label)
  }
  await assert.rejects(readBrowserFiles(core,[...docs,file('图.png','未知')]),/同名/)
  await assert.rejects(readBrowserFiles(core,[root,drawing('无关.canvas')]),/一张/)
})

test('路径越界、循环和超过五层嵌套均被阻断，取消请求和已卸载的子画布不能保存',async t=>{
  const files=new Map()
  for(let i=1;i<=6;i++)files.set(i+'.canvas',drawing(i+'.canvas'))
  const host=connect(t,files)
  let current=host,child
  for(let i=1;i<=5;i++){
    child=await current.openNested(node(i+'.canvas'))
    current=child.host
  }
  await assert.rejects(current.openNested(node('6.canvas')),/5 层/)
  await assert.rejects(current.openNested(node('主.canvas')),/循环/)
  await assert.rejects(current.openNested(node('1.canvas')),/循环/)
  for(const path of ['../x.canvas','/x.canvas','C:/x.canvas','a/../../x.canvas','https://a/x.canvas']){
    await assert.rejects(host.openNested(node(path)),/路径/)
  }
  await assert.rejects(host.openNested(node('1.canvas'),AbortSignal.abort()),{name:'AbortError'})
  child.dispose()
  await assert.rejects(current.save(child.board),{name:'AbortError'})
  await assert.rejects(readBrowserFiles(core,[drawing('a.canvas','b.canvas'),drawing('b.canvas','a.canvas')]),/循环/)
  const before=files.size
  await assert.rejects(host.importFiles([drawing('bad.canvas','../外部.md'),file('外部.md','拒绝')]),/路径/)
  assert.equal(files.size,before)
})

test('空子画布直接可编辑，子画布内再次导入时，媒体与空白画布的内容均能随主画布保存',async t=>{
  const files=new Map([['空.canvas',file('空.canvas','\ufeff \r\n')]])
  const host=connect(t,files),empty=await host.openNested(node('空.canvas'))
  assert.deepEqual(empty.board,{nodes:[],edges:[]})
  const [ref]=await empty.host.importFiles([drawing('二级.canvas','风景.jpg'),file('风景.jpg','照片')])
  await empty.host.save(canvas(ref.file))
  const pack=await encodeBrowserDocument(core,canvas('空.canvas'),'canvas',{},files,true,'主.canvas')
  assert.deepEqual([...pack.files.keys()].sort(),['空.canvas',ref.file,ref.file.replace('二级.canvas','风景.jpg')].sort())
})

test('子画布自身内嵌的附件只打包一次，混合格式项目仍可还原独立目录中的图片和 YAML',async t=>{
  const raw=await encodeBrowserDocument(core,canvas('图.png','清单.base'),'canvas',{'清单.base':'views: []'},
    new Map([['图.png',file('图.png','内容')]]))
  const paths=new Map([['内/主.canvas',raw.doc]])
  for(const format of ['canvas','excalidraw','excalidraw.md']){
    const root=await encodeBrowserDocument(core,canvas('内/主.canvas'),format,{},paths,false,'主.'+format)
    const nested=JSON.parse(await root.files.get('内/主.canvas').text())
    assert.equal(nested.runeBrowser,undefined)
    const opened=await readBrowserFiles(core,[file('主.'+format,root.doc)])
    const host=connect(t,opened.files,'主.'+format)
    const child=await host.openNested(opened.board.nodes[0])
    assert.equal(await child.host.readText('清单.base'),'views: []')
    assert.equal(await resolveObjectURL(await child.host.resolve('图.png')).text(),'内容')
  }
})

test('子画布保存手绘时保留特有 SVG，拒绝与其他文档共享的笔记旧版本覆盖',async t=>{
  const notes=file('笔记.md','原文')
  const files=new Map([['笔记.md',notes],['内/子.canvas',drawing('子.canvas','../笔记.md')]])
  const host=connect(t,files),child=await host.openNested(node('内/子.canvas'))
  child.board.runeInk=[{id:'s',brush:'pencil',width:3,opacity:1,color:'#123456',
    samples:[{x:0,y:0,pressure:.5,time:0},{x:15,y:16,pressure:.5,time:.1}]}]
  assert.equal(await child.host.readText('../笔记.md'),'原文')
  await child.host.save(child.board)
  await child.host.save(child.board)
  assert.equal([...files.keys()].filter(name=>name.endsWith('.svg')).length,1)
  const pack=await encodeBrowserDocument(core,canvas('内/子.canvas'),'canvas',{},files,true)
  assert.match(await pack.files.get('内/rune-ink.svg').text(),/^<svg /)
  const [proxy]=JSON.parse(await pack.files.get('内/子.canvas').text()).nodes.filter(n=>n.runeInkProxy)
  assert.equal(proxy.file,'rune-ink.svg')
  await host.writeText('笔记.md','主画布修改')
  await assert.rejects(child.host.save(child.board,'canvas',false,{'../笔记.md':'冲突修改'}),/其他画布/)
  assert.equal(await host.readText('笔记.md'),'主画布修改')
  await assert.rejects(child.host.save(canvas('../主.canvas')),/循环/)
})

test('不同目录下同名子画布按目录匹配，输入文件不携带目录时报告歧义',async t=>{
  const docs=[drawing('项目/主.canvas','a/子.canvas','b/子.canvas'),
    drawing('项目/a/子.canvas','表.base'),drawing('项目/b/子.canvas','表.base')]
  const opened=await readBrowserFiles(core,[...docs,file('项目/a/表.base','甲'),file('项目/b/表.base','乙')])
  const host=connect(t,opened.files)
  for(const [i,expected] of ['甲','乙'].entries()){
    const child=await host.openNested(opened.board.nodes[i])
    assert.equal(await child.host.readText('表.base'),expected)
  }
  await assert.rejects(readBrowserFiles(core,[docs[0],drawing('子.canvas'),drawing('子.canvas')]),/同名/)
})

test('取消进行中的读取立即返回，迟到的内嵌文件不能混入父项目',async t=>{
  const waiting=Promise.withResolvers(),abort=new AbortController()
  const slow={arrayBuffer:()=>waiting.promise}
  const files=new Map([['缓慢.canvas',slow]])
  const host=connect(t,files)
  const opening=host.openNested(node('缓慢.canvas'),abort.signal)
  abort.abort()
  await assert.rejects(opening,{name:'AbortError'})
  waiting.resolve(new TextEncoder().encode(JSON.stringify({
    runeBrowser:{version:1,files:{'残留.md':'data:text/markdown;base64,YQ=='}}
  })).buffer)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual([...files.keys()],['缓慢.canvas'])
})
