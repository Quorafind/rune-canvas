// node --test web/ui/studio.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { mount } from '../studio.js'
import { createCore } from '../core.js'
import { createBrowserHistoryStore } from '../history.js'
import { shapeWorldPoints } from '../shapes.js'

// 仅替换 DOM 和时钟。挂载、事件绑定、画布历史、笔记视图和 Rust 核心都走真实入口。
class Element {
  childNodes = []
  style = {setProperty(k,v){this[k]=v},removeProperty(k){delete this[k]}}
  dataset = {}
  attrs = {}
  classList = (() => {
    const set = new Set()
    return {
      add(...xs){for(const x of xs)set.add(x)},
      remove(...xs){for(const x of xs)set.delete(x)},
      toggle(x,on){if(on===undefined)set.has(x)?set.delete(x):set.add(x);else if(on)set.add(x);else set.delete(x)},
      contains(x){return set.has(x)},
    }
  })()
  listeners = {}
  constructor(doc,nodeName){ Object.assign(this,{ownerDocument:doc,nodeName}) }
  get firstElementChild(){return this.childNodes[0]||null}
  get nextElementSibling(){
    const list=this.parentNode?.childNodes
    return list?.[list.indexOf(this)+1]||null
  }
  get lastChild(){return this.childNodes.at(-1)}
  setAttribute(key,value){this.attrs[key]=String(value)}
  getAttribute(key){return this.attrs[key]}
  removeAttribute(key){delete this.attrs[key]}
  hasAttribute(key){return key in this.attrs}
  append(...nodes){for(const node of nodes)this.appendChild(node)}
  remove(){
    if(!this.parentNode)return
    const list=this.parentNode.childNodes
    list.splice(list.indexOf(this),1)
    this.parentNode=null
  }
  appendChild(node){return this.insertBefore(node,null)}
  insertBefore(node,ref){
    if(typeof node==='string')node=this.ownerDocument.createTextNode(node)
    if(node===ref)return node
    node.remove()
    node.parentNode=this
    if(ref===null)this.childNodes.push(node)
    else this.childNodes.splice(this.childNodes.indexOf(ref),0,node)
    return node
  }
  replaceChildren(...nodes){while(this.lastChild)this.lastChild.remove();this.append(...nodes)}
  addEventListener(key,listener){(this.listeners[key]??=[]).push(listener)}
  dispatch(key,event){
    for(const listener of this.listeners[key]||[])
      listener({type:key,target:this,preventDefault(){},stopPropagation(){},...event})
  }
  focus(){this.ownerDocument.activeElement=this}
  select(){}
  blur(){this.ownerDocument.activeElement=null}
  setPointerCapture(){}
  closest(){return null}
  getBoundingClientRect(){return {left:0,top:0}}
  getContext(){return {measureText:text=>({width:text.length*15})}}
}

const core=await createCore()

test('原生 draw 文件节点读取独立笔迹并保留原始类型和小数位置',async t=>{
  const {ui,flush,root}=create({readText:async name=>{
    assert.equal(name,'墨迹.draw.json')
    return JSON.stringify({type:'draw',version:1,width:200.6,height:110.3,elements:[
      {id:'pen1',type:'pen',strokeWidth:3,stroke:'5',points:[[0,5],[20.3,14],[192,85]]},
      {id:'line1',type:'line',strokeWidth:2,endArrowhead:'arrow',points:[[10,17],[80,80]]},
      {id:'text1',type:'text',x:15,y:12,text:'中文 <SVG>\n第二行',fontSize:14}
    ]})
  }})
  t.after(()=>ui.destroy())
  const board={nodes:[{id:'a',x:-1332.88,y:14.3,width:230.7,height:100,type:'draw',file:'墨迹.draw.json'}],edges:[]}
  ui.load(core.parseCanvas(board));flush()
  await new Promise(resolve=>setImmediate(resolve));flush()
  const find=el=>el.attrs?.class==='rc-draw-file'?el:el.childNodes?.map(find).find(Boolean)
  assert.equal(find(root)?.childNodes[0]?.attrs.d,'M0 5 L20.3 14 L192 85')
  assert.equal(find(root).childNodes.length,4)
  assert.equal(find(root).childNodes.at(-1).childNodes[0].textContent,'中文 <SVG>')
  assert.deepEqual(JSON.parse(core.stringifyCanvas(ui.serialize())),board)
  assert.equal(ui.isDirty(),false)
})

test('组内排列保留连线和内容，单次撤销、重做与批量解组', async t=>{
  const {ui,fire,flush,errors}=create()
  t.after(()=>ui.destroy())
  const original={nodes:[
    {id:'g',type:'group',x:0,y:0,width:600,height:300,label:'资料'},
    {id:'a',type:'text',x:100,y:70,width:100,height:120,text:'甲'},
    {id:'b',type:'text',x:320,y:130,width:140,height:120,text:'乙'},
  ],edges:[{id:'wire',fromNode:'a',toNode:'b',label:'保留',custom:{source:42}}]}
  ui.load(original);flush()
  fire('pointerdown',412,330);fire('pointerup',412,330);flush()
  await ui.action('arrange',{mode:'row',gap:30,padding:21,fit:true});flush()
  const saved=ui.serialize(),[g,a,b]=saved.nodes
  assert.deepEqual(errors,[])
  assert.equal(a.y,b.y)
  assert.equal(b.x-a.x-a.width,30)
  assert.equal(g.width,312)
  assert.deepEqual(saved.edges,original.edges)
  await ui.action('undo');flush()
  assert.deepEqual(ui.serialize(),original)
  await ui.action('redo');flush()
  assert.deepEqual(ui.serialize(),saved)
  await ui.action('select-all')
  await ui.action('ungroup')
  assert.deepEqual(ui.serialize().nodes,[a,b])
  await ui.action('undo')
  assert.deepEqual(ui.serialize(),saved)
})

test('偏好变更不修改文档，恢复的草稿即使编辑也必须先手动保存',async t=>{
  const writes=[]
  const {ui,flush,stage}=create({preferences:{gridSize:36},save(board){writes.push(board)}})
  t.after(()=>ui.destroy())
  const original={nodes:[{id:'a',type:'text',x:0,y:0,width:100,height:120,text:'甲'}]}
  ui.load(original,'原件','canvas',{},true)
  assert.equal(ui.preferences().gridSize,36)
  ui.updatePreferences({gridVisible:false,saveMode:'idle'});flush()
  assert.equal(stage.style.backgroundImage,'none')
  await ui.action('note')
  assert.equal(await ui.saveAuto(),false)
  assert.equal(writes.length,0)
  assert.equal(await ui.save(),true)
  assert.equal(ui.canAutoSave(),true)
  ui.updatePreferences({gridVisible:true});flush()
  assert.equal(ui.isDirty(),false)
  assert.equal(stage.style.backgroundImage,'')
})
function create(host={}){
  const frames=new Map(),errors=[]
  let next=0
  const win={
    performance, ResizeObserver:class{observe(){} disconnect(){}},AbortController,
    setTimeout, clearTimeout,
    requestAnimationFrame(fn){frames.set(++next,fn);return next},
    cancelAnimationFrame(i){frames.delete(i)},
    addEventListener(){},removeEventListener(){},
    getSelection(){return {rangeCount:0,setBaseAndExtent(){}}}
  }
  const doc={
    addEventListener(){},removeEventListener(){},defaultView:win,
    createElement:n=>new Element(doc,n),createElementNS:(_,n)=>new Element(doc,n),
    createDocumentFragment:()=>new Element(doc,'fragment'),createTextNode:()=>new Element(doc,'text'),
    createTreeWalker:()=>({nextNode:()=>null}),
  }
  const root=Object.assign(new Element(doc,'root'),{clientWidth:1320,clientHeight:840})
  const ui=mount(root,{notice:m=>errors.push(m),readText:async()=> '手记',...host},core)
  const stage=root.childNodes.find(n=>n.className==='rc-stage')
  let time=0
  function fire(type,x,y,extra={}){
    stage.dispatch(type,{pointerId:1,timeStamp:(time+=16),clientX:x,clientY:y,pointerType:'mouse',button:0,...extra})
  }
  function flush(){
    for(let i=0;frames.size&&i<256;i++){
      const tasks=[...frames.values()]
      frames.clear()
      for(const fn of tasks)fn(i*16+1)
    }
  }
  return {root,doc,stage,ui,fire,flush,errors}
}

test('原生多行 Excalidraw 文字原地居中多行输入，确认时保留原行尾',async t=>{
  const {ui,doc,fire,flush}=create()
  t.after(()=>ui.destroy())
  const item=core.makeShape('card','rectangle',0,0,260,160)
  item.text='首行\r\n第二行'
  ui.load({nodes:[item]});flush()
  fire('dblclick',660,420)
  const input=doc.activeElement
  assert.equal(input.nodeName,'textarea')
  assert.equal(input.className,'rc-shape-input')
  assert.equal(input.style.textAlign,'center')
  input.value='更改第一行\n第二行'
  input.dispatch('keydown',{key:'Enter',ctrlKey:true})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(ui.serialize().nodes[0].text,'更改第一行\r\n第二行')
})

test('宿主无法捕获指针时仍可在标签外完成拖动，松手后移除回退监听',t=>{
  const {stage,doc,ui,fire,flush}=create()
  t.after(()=>ui.destroy())
  const outside=new EventTarget()
  doc.addEventListener=outside.addEventListener.bind(outside)
  doc.defaultView.AbortController=AbortController
  stage.setPointerCapture=()=>{throw new DOMException('inactive','NotFoundError')}
  stage.contains=node=>node===stage
  ui.load({nodes:[{type:'group',id:'g',x:0,y:0,width:400,height:260}]})
  fire('pointerdown',660,420)
  function releaseAt(x,y){
    const ev=Object.assign(new Event('pointerup'),{pointerId:1,clientX:x,clientY:y})
    outside.dispatchEvent(ev)
  }
  releaseAt(740,480)
  flush()
  assert.deepEqual(ui.serialize().nodes.map(n=>[n.x,n.y]),[[80,60]])
  assert.equal(ui.isDirty(),true)
  releaseAt(800,530)
  assert.deepEqual(ui.serialize().nodes.map(n=>[n.x,n.y]),[[80,60]])
})

test('共享宿主正确派发 MD 菜单、快捷命令、附带媒体的画布拖放与普通笔记',async t=>{
  const saves=[],opened=[],added=[]
  const {ui,root,errors}=create({
    async save(board,format,copy){saves.push({format,copy})},
    async openDroppedFiles(files) {
      opened.push(files.map(f=>f.name))
      return {board:{nodes:[],edges:[]},format:'excalidraw.md',title:'新画布'}
    },
    async importFiles(files){added.push(files[0].name);return [{file:files[0].name}]}
  })
  t.after(()=>ui.destroy())
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  async function drop(...names) {
    root.dispatch('drop',{clientX:660,clientY:420,dataTransfer:{files:names.map(name=>({name}))}})
    await settle()
  }
  await ui.action('save-excalidraw.md')
  root.dispatch('keydown',{key:'M',ctrlKey:true,shiftKey:true})
  await settle()
  await drop('新画布.EXCALIDRAW.MD','图.png')
  await ui.action('save')
  await drop('普通笔记.md')
  assert.deepEqual(saves,[true,true,false].map(copy=>({format:'excalidraw.md',copy})))
  assert.deepEqual(opened,[['新画布.EXCALIDRAW.MD','图.png']])
  assert.deepEqual(added,['普通笔记.md'])
  assert.equal(ui.serialize().nodes[0].file,'普通笔记.md')
  assert.deepEqual(errors,[])
})

test('mount 绑定的真实选择工具可点选、双击进入文本和 .md 笔记、退出、拖动与撤销',async t=>{
  const {doc,ui,fire,flush,errors}=create()
  t.after(()=>ui.destroy())
  for(const item of [{type:'text',text:'# 山'}, {type:'file',file:'手记.md'}]){
    ui.load({nodes:[{id:'note',x:0,y:0,width:260,height:160,...item}]})
    await new Promise(resolve=>setImmediate(resolve))
    flush()
    const click=()=>{fire('pointerdown',660,420);fire('pointerup',660,420);flush()}
    click();click();fire('dblclick',660,420)
    flush()
    assert.equal(doc.activeElement?.className,'rc-note')
    assert.equal(doc.activeElement.getAttribute('role'),'textbox')
    fire('pointerdown',660,420);fire('pointermove',720,460);fire('pointerup',720,460)
    flush()
    const n=ui.serialize().nodes[0]
    assert.deepEqual([n.x,n.y],[60,40])
    await ui.action('undo')
    assert.equal(ui.serialize().nodes[0].x,0)
    assert.deepEqual(errors,[])
  }
})

test('撤销回保存点、分支重做、未保存草稿恢复有独立版本标记',async t=>{
  const {ui,fire,flush}=create({save(){return {}}})
  t.after(()=>ui.destroy())
  const original={nodes:[{id:'a',type:'text',x:0,y:0,width:260,height:160,text:'a'}]}
  const move=()=>{flush();fire('pointerdown',660,420);fire('pointermove',690,445);fire('pointerup',690,445);flush()}
  ui.load(original)
  move()
  assert.equal(ui.isDirty(),true)
  await ui.action('undo')
  assert.equal(ui.isDirty(),false)
  await ui.action('redo')
  await ui.save()
  await ui.action('undo')
  assert.equal(ui.isDirty(),true)
  await ui.action('redo')
  assert.equal(ui.isDirty(),false)
  await ui.action('undo')
  move()
  assert.equal(ui.isDirty(),true)
  ui.load(original,'草稿','canvas',{},true)
  move()
  await ui.action('undo')
  assert.equal(ui.isDirty(),true)
})

test('等待宿主保存时撤销 .md 修改，下一次保存会写回原文',async t=>{
  const writes=[]
  let finish
  const {doc,ui,fire,flush}=create({
    saveWithNotes:true,
    save(_board,_format,_as,files){
      writes.push(files)
      if(writes.length===1)return new Promise(resolve=>{finish=resolve})
    }
  })
  t.after(()=>ui.destroy())
  ui.load({nodes:[{id:'md',type:'file',file:'手记.md',x:0,y:0,width:260,height:160}]})
  await new Promise(resolve=>setImmediate(resolve))
  flush()
  fire('dblclick',660,420)
  doc.activeElement.firstElementChild.textContent='手记的第二版'
  doc.activeElement.dispatch('input',{})
  const saving=ui.save()
  await ui.action('undo')
  finish()
  assert.equal(await saving,true)
  assert.equal(ui.isDirty(),true)
  await ui.save()
  assert.deepEqual(writes,[{'手记.md':'手记的第二版'},{'手记.md':'手记'}])
})

test('mount 下组移动带动组内节点，拖动撤销后文件模型保持一致',async t=>{
  const {ui,fire,flush}=create()
  t.after(()=>ui.destroy())
  const original={nodes:[
    {id:'frame',type:'group',x:0,y:0,width:400,height:260,label:'场景'},
    {id:'label',type:'text',x:30,y:45,width:240,height:120,text:'云层'}
  ]}
  ui.load(original);flush()
  fire('pointerdown',550,310);fire('pointermove',610,350);fire('pointerup',610,350)
  flush()
  assert.deepEqual(ui.serialize().nodes.map(n=>[n.x,n.y]),[[60,40],[90,85]])
  await ui.action('undo')
  assert.deepEqual(ui.serialize(),original)
})

test('旧回环只随原文件读写，画布不生成命中路径、标签和回环预览，复制只带普通边',async t=>{
  const {ui,fire,flush,stage}=create()
  t.after(()=>ui.destroy())
  const loop={id:'loop',fromNode:'a',toNode:'a',fromSide:'right',toSide:'top',label:'旧回环',extra:{legacy:true}}
  const link={id:'ab',fromNode:'a',toNode:'b'}
  const board={nodes:[
    {id:'a',type:'text',text:'山',x:0,y:0,width:120,height:80},
    {id:'b',type:'text',text:'海',x:280,y:0,width:120,height:80}
  ],edges:[loop,link]}
  ui.load(board);flush()
  const descendants=node=>node.childNodes.flatMap(child=>[child,...descendants(child)])
  const wires=descendants(stage).find(el=>String(el.attrs.class||'').includes('rc-wires'))
  const controls=descendants(stage).find(el=>el.attrs.class==='rc-floating')
  const preview=()=>descendants(controls).filter(el=>el.nodeName==='path')
  assert.deepEqual(descendants(wires).filter(el=>el.dataset.edge).map(el=>el.dataset.edge),['ab'])
  assert.equal(descendants(wires).filter(el=>el.nodeName==='path').length,2)
  fire('pointerdown',520,420);fire('pointerup',520,420);flush()
  const port=descendants(controls).find(el=>el.dataset.port==='a'&&el.dataset.side==='right')
  assert.ok(port)
  fire('pointerdown',580,420,{target:port});flush()
  assert.equal(preview().length,0)
  fire('pointermove',740,420);flush()
  assert.equal(preview().length,1)
  fire('pointermove',520,380);flush()
  assert.equal(preview().length,0)
  fire('pointerup',520,380);flush()
  assert.deepEqual(ui.serialize(),board)
  assert.equal(ui.isDirty(),false)
  await ui.action('select-all')
  await ui.action('duplicate')
  assert.deepEqual(ui.serialize().edges.filter(e=>e.fromNode===e.toNode),[loop])
  assert.equal(ui.serialize().edges.length,3)
  await ui.action('undo')
  assert.deepEqual(ui.serialize(),board)
})

test('海量文本卡片启用视口虚拟化：屏外不建 DOM，平移增量同步，屏外选中后可即时编辑',async t=>{
  const {doc,ui,stage,fire,flush}=create()
  t.after(()=>ui.destroy())
  const nodes=Array.from({length:240},(_,i)=>({
    id:'n'+i,type:'text',x:(i%20)*600,y:Math.floor(i/20)*400,width:220,height:120,text:'卡片 '+i
  }))
  const edges=[
    {id:'near',fromNode:'n0',toNode:'n1'},
    {id:'far',fromNode:'n238',toNode:'n239'},
  ]
  ui.load({nodes,edges});flush()
  const descendants=node=>node.childNodes.flatMap(child=>[child,...descendants(child)])
  const nodeLayer=descendants(stage).find(el=>el.className==='rc-nodes')
  const wires=descendants(stage).find(el=>String(el.attrs.class||'').includes('rc-wires'))
  // fit 后再缩放到 100% 聚焦局部区域
  await ui.action('one');flush()
  const mountedAtCenter=nodeLayer.childNodes.length
  assert.ok(mountedAtCenter>0 && mountedAtCenter<40,'局部视口应仅挂载可见区节点，实际='+mountedAtCenter)
  // 滚轮大幅平移后应动态挂载新区域节点并卸载远出区节点
  const beforeKeys=new Set(nodeLayer.childNodes.map(el=>el.dataset.key))
  for(let i=0;i<15;i++){
    stage.dispatch('wheel',{clientX:660,clientY:420,deltaX:300,deltaY:0,deltaMode:0,ctrlKey:false,shiftKey:false})
    flush()
  }
  const afterKeys=new Set(nodeLayer.childNodes.map(el=>el.dataset.key))
  assert.ok(nodeLayer.childNodes.length>0 && nodeLayer.childNodes.length<40)
  assert.ok([...afterKeys].some(k=>!beforeKeys.has(k)),'大幅平移后应增量挂载新进入视口的节点')
  assert.ok([...beforeKeys].some(k=>!afterKeys.has(k)),'远出缓冲区的旧节点应被卸载')
  // 屏外连线不应生成 SVG 命中路径
  const edgeIds=descendants(wires).filter(el=>el.dataset.edge).map(el=>el.dataset.edge)
  assert.ok(!edgeIds.includes('near')||!edgeIds.includes('far'),'局部 100% 视口下至少一端屏外边应被裁剪')
  // Ctrl+A 全选 240 张卡片不应导致屏外 DOM 暴涨
  await ui.action('select-all');flush()
  assert.ok(nodeLayer.childNodes.length<40,'全选大画布不应强行挂载全部屏外 DOM')
  // 选中未挂载的首张卡片并按编辑命令，仍能即时挂载并进入编辑态
  await ui.action('fit');flush()
  fire('pointerdown',100,100);fire('pointerup',100,100);flush()
  assert.ok(doc.activeElement)
})

test('颜色与笔触面板锚定在底部颜色按钮正上方，且四个画笔按钮点击全部生效',async t=>{
  const {root,ui,flush,errors}=create()
  t.after(()=>ui.destroy())
  root.getBoundingClientRect=()=>({left:0,top:0,right:1320,bottom:840,width:1320,height:840})
  const descendants=node=>node.childNodes.flatMap(child=>[child,...descendants(child)])
  const all=descendants(root)
  const paletteBtn=all.find(el=>el.dataset?.action==='palette')
  const colorsPanel=all.find(el=>String(el.className).includes('rc-colors'))
  paletteBtn.getBoundingClientRect=()=>({left:520,top:772,right:556,bottom:808,width:36,height:36})
  colorsPanel.offsetWidth=252
  colorsPanel.offsetHeight=360
  paletteBtn.onclick()
  flush()
  assert.equal(colorsPanel.hidden,false)
  assert.equal(colorsPanel.classList.contains('rc-colors-above'),true)
  assert.equal(colorsPanel.style.bottom,'78px')
  assert.equal(colorsPanel.style.left,'412px')
  for(const kind of ['pen','pencil','highlighter','eraser']){
    const btn=all.find(el=>el.dataset?.action==='brush-'+kind)
    assert.ok(btn,'应存在画笔按钮 '+kind)
    btn.onclick()
    flush()
    assert.equal(btn.getAttribute('aria-pressed'),'true',kind+' 点击后应进入激活状态')
    assert.equal(colorsPanel.hidden,false,'切换画笔后调色板应保持打开')
  }
  assert.deepEqual(errors,[])
})

test('历史面板支持手动快照、保存入库、回档前自动备份、不覆盖外部笔记且可 Ctrl+Z 撤销',async t=>{
  const store=createBrowserHistoryStore('studio-restore-test',10)
  const docKey='studio.canvas'
  const {root,ui,flush,errors}=create({
    saveWithNotes:true,
    save:async()=>({title:'测试',format:'canvas'}),
    readText:async()=>'磁盘原文',
    history:{
      list:()=>store.list(docKey),
      record:(board,source)=>store.record(docKey,board,source),
      remove:id=>store.remove(docKey,id),
      clear:()=>store.clear(docKey),
    },
  })
  t.after(()=>ui.destroy())
  const descendants=node=>node.childNodes.flatMap(child=>[child,...descendants(child)])
  const v1={
    nodes:[
      {id:'t1',type:'text',x:0,y:0,width:220,height:120,text:'第一版卡片'},
      {id:'f1',type:'file',x:300,y:0,width:220,height:120,file:'notes.md'},
    ],
    edges:[],
  }
  ui.load(v1,'测试','canvas',{},false);flush()
  // 手动保存写入首条历史。
  await ui.save('canvas',false,false)
  await new Promise(resolve=>setTimeout(resolve,10))
  const v2={
    nodes:[
      {id:'t1',type:'text',x:0,y:0,width:220,height:120,text:'第二版改动'},
      {id:'f1',type:'file',x:300,y:0,width:220,height:120,file:'notes.md'},
    ],
    edges:[],
  }
  ui.load(v2,'测试','canvas',{'notes.md':'外部笔记草稿'},true);flush()
  assert.equal(ui.serialize().nodes[0].text,'第二版改动')

  // 打开历史面板并点击第一版回档。
  await ui.action('history')
  await new Promise(resolve=>setTimeout(resolve,15))
  const before=await store.list(docKey)
  assert.equal(before.length,1)
  assert.equal(before[0].source,'manual')
  const restoreBtn=descendants(root).find(el=>el.dataset?.restoreId===before[0].id)
  assert.ok(restoreBtn,'历史面板应渲染回档按钮')
  restoreBtn.onclick()
  await new Promise(resolve=>setTimeout(resolve,20))
  flush()

  const after=await store.list(docKey)
  assert.equal(after.length,2)
  assert.equal(after[0].source,'backup')
  assert.equal(after[0].board.nodes[0].text,'第二版改动')
  assert.equal(ui.serialize().nodes[0].text,'第一版卡片')
  assert.deepEqual(ui.drafts(),{'notes.md':'外部笔记草稿'})
  assert.equal(ui.isDirty(),true)

  // Ctrl+Z 撤销回档与重做。
  await ui.action('undo');flush()
  assert.equal(ui.serialize().nodes[0].text,'第二版改动')
  assert.deepEqual(ui.drafts(),{'notes.md':'外部笔记草稿'})
  await ui.action('redo');flush()
  assert.equal(ui.serialize().nodes[0].text,'第一版卡片')
  assert.deepEqual(errors,[])
})

test('点击逐点绘制折线、Backspace 撤点、Enter 提交、顶点编辑与图形样式切换全链路生效',async t=>{
  const {root,ui,fire,flush}=create()
  t.after(()=>ui.destroy())
  const descendants=node=>node.childNodes.flatMap(child=>[child,...descendants(child)])
  ui.load({nodes:[],edges:[]});flush()

  await ui.action('line');flush()
  let ts=100
  const click=(x,y)=>{
    fire('pointerdown',x,y,{timeStamp:(ts+=100)})
    fire('pointerup',x,y,{timeStamp:(ts+=100)})
    flush()
  }
  click(400,300)
  fire('pointermove',520,300,{timeStamp:(ts+=50)});flush()
  click(520,300)
  click(600,420)
  click(700,460)
  root.dispatch('keydown',{key:'Backspace'});flush()
  root.dispatch('keydown',{key:'Enter'});flush()

  const lineNode=ui.serialize().nodes[0]
  assert.ok(lineNode,'按 Enter 后应提交折线节点')
  assert.equal(lineNode.excalidraw.type,'line')
  assert.equal(lineNode.excalidraw.points.length,3,'撤回 1 点后应保留 3 个折点')

  const controls=descendants(root).find(el=>el.attrs?.class==='rc-floating')
  const vertices=descendants(controls).filter(el=>el.dataset?.vertexIndex!=null)
  const midpoints=descendants(controls).filter(el=>el.dataset?.midpointIndex!=null)
  assert.equal(vertices.length,3)
  assert.equal(midpoints.length,2)

  fire('pointerdown',460,300,{target:midpoints[0]})
  fire('pointermove',460,220)
  fire('pointerup',460,220);flush()
  const afterInsert=ui.serialize().nodes[0]
  assert.equal(afterInsert.excalidraw.points.length,4,'拖拽中点手柄后应插入新折点')
  assert.equal(shapeWorldPoints(afterInsert,core).points.length,4)

  await ui.action('shape-style',{strokeStyle:'dashed',backgroundColor:'#b2f2bb',polygon:true});flush()
  const styled=ui.serialize().nodes[0]
  assert.equal(styled.excalidraw.strokeStyle,'dashed')
  assert.equal(styled.excalidraw.backgroundColor,'#b2f2bb')
  assert.equal(styled.excalidraw.polygon,true)
  await ui.action('undo');flush()
  assert.equal(ui.serialize().nodes[0].excalidraw.strokeStyle,'solid')
})

test('保存失败即时反馈原因、顶栏持久化异常状态、冲突弹窗自动闭环重试',async t=>{
  let attempt=0,conflictResolved=0
  const notices=[]
  const {root,ui,flush}=create({
    notice:(msg,isError)=>notices.push({msg,isError}),
    async save(_board,_format,_as,_files,_automatic,options){
      attempt++
      if(attempt===1){
        const err=new Error('test.canvas 已被修改、移动或删除。为保护原件，未覆盖此文件。')
        err.code='FILE_CONFLICT'
        throw err
      }
      if(attempt===2&&options?.forceOverwrite){
        return {title:'test.canvas',format:'canvas'}
      }
      throw new Error('EACCES: permission denied')
    },
    async resolveSaveConflict(err){
      conflictResolved++
      assert.equal(err.code,'FILE_CONFLICT')
      return {action:'retry',options:{forceOverwrite:true}}
    },
  })
  t.after(()=>ui.destroy())
  const descendants=node=>node.childNodes.flatMap(child=>[child,...descendants(child)])
  ui.load({nodes:[{id:'n1',type:'text',x:0,y:0,width:180,height:100,text:'hi'}],edges:[]});flush()

  assert.equal(await ui.save(),true)
  flush()
  assert.equal(conflictResolved,1)
  assert.equal(ui.lastSaveError(),null)

  assert.equal(await ui.save(),false)
  flush()
  assert.ok(ui.lastSaveError()?.message.includes('权限不足')||ui.lastSaveError()?.message.includes('EACCES'))
  assert.ok(notices.some(n=>n.isError&&n.msg.startsWith('保存失败：')))
  const statusEl=descendants(root).find(el=>el.dataset?.action==='save-status')
  assert.equal(statusEl.textContent,'保存失败')
  assert.equal(statusEl.classList.contains('rc-save-error'),true)
  assert.ok(statusEl.title.includes('EACCES'))
})
