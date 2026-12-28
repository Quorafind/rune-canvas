// node --test web/ui/gestures.test.mjs
import '../../tests/env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Camera, curve, contains, gridStep, ports } from './geometry.js'
import { installGestures } from './gestures.js'
import { createView } from './view.js'
import { normalizePreferences } from '../preferences.js'
import { createInk } from '../ink.js'
import { createCore } from '../core.js'

const core = await createCore()
const point = (x,y) => ({x,y})

function scene() {
  const events = new Map()
  const stage = {
    focus(){}, setPointerCapture(){},
    getBoundingClientRect(){return {left:15,top:30}},
    addEventListener(kind,handler){events.set(kind,handler)}
  }
  const board = {nodes:[
    {id:'a', type:'text', text:'山', x:0,y:0,width:120,height:80},
    {id:'b', type:'text', text:'海', x:280,y:0,width:120,height:80},
    {id:'c', type:'text', text:'云', x:280,y:180,width:120,height:80},
  ]}
  const s = {
    camera:new Camera(),board,tool:'select',width:4,opacity:1,
    w:900,h:640,gesture:null,preferences:normalizePreferences(),
    selected:new Set(),selectedInk:new Set(),hidden:new Map(),collapsed:new Map(),
    display:n=>n,
    get nodes(){return this.board.nodes},get strokes(){return this.board.runeInk||[]},
    get edges(){return this.board.edges||[]},
  }
  const ink=createInk(null,core)
  const view={
    stage, ink, blur(){},
    hit:p=>s.nodes.find(n=>contains(n,p)),
    getCurve:e=>curve(s.nodes.find(n=>n.id===e.fromNode),s.nodes.find(n=>n.id===e.toNode),e.fromSide,e.toSide)
  }
  const stack=[]
  const api={
    clear(){s.selected.clear();s.selectedInk.clear();s.edge=null},
    repaint(){},hideMenu(){},members:()=>new Set(s.selected),
    commit(before){stack.push(before)},
    makeShape:(id,x,y,w,h)=>core.makeShape(id,s.tool,x,y,w,h,'#22675e')
  }
  const gesture=installGestures(s,view,api,new AbortController().signal)
  let time=0
  function fire(kind,x,y,dataset={},extra={}){
    const target={dataset,closest(selector){
      return Object.keys(dataset).some(key=>selector.includes('[data-'+key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())+']'))?this:null
    }}
    events.get(kind)({
      target,preventDefault(){},clientX:x+15,clientY:y+30,timeStamp:(time+=12),
      pointerType:'mouse',button:0,pointerId:1,...extra
    })
  }
  function drag(from,to,data={},extra={}) {
    fire('pointerdown',...from,data,extra)
    fire('pointermove',...to,{},extra)
    fire('pointerup',...to,{},extra)
  }
  return {s,stack,drag,fire,gesture,api,stage}
}

function blankScene() {
  const fixture=scene(),{api,s,fire}=fixture
  const notes=[],edited=[]
  api.addNote=p=>{
    assert.equal(s.gesture,null)
    notes.push(p)
    // 模拟宿主同步挂载并聚焦新卡片，稍后的原生 dblclick 已经能命中它。
    const node={id:'new'+notes.length,type:'text',x:p.x-145,y:p.y-95,width:290,height:190,text:''}
    s.board={...s.board,nodes:[...s.nodes,node]}
    s.active=node.id
  }
  api.edit=n=>edited.push(n?.id??s.edge)
  api.fold=id=>edited.push(id)
  const click=(x=540,y=330,extra={},data={})=>{
    fire('pointerdown',x,y,data,extra)
    fire('pointerup',x,y,{},extra)
  }
  return {...fixture,notes,edited,click}
}

test('无 dblclick 的宿主两次空白点击按第二次松手的世界坐标建卡，补发事件不重复编辑',()=>{
  const {s,click,fire,stack,notes,edited}=blankScene()
  Object.assign(s.camera,{x:80,y:-20,z:2,target:2})
  click(550,360)
  fire('lostpointercapture',550,360)
  fire('pointerup',550,360)
  assert.deepEqual(notes,[])
  click(553,361)
  fire('lostpointercapture',553,361)
  assert.deepEqual(notes,[point(236.5,190.5)])
  assert.equal(stack.length,0)
  let stopped=false
  fire('dblclick',553,361,{},{stopPropagation(){stopped=true}})
  assert.equal(stopped,true)
  assert.deepEqual(edited,[])
  assert.equal(notes.length,1)
  click(553,361);click(553,361);fire('dblclick',553,361)
  assert.deepEqual(edited,['new1'])
})

test('原生双击仍能编辑已有节点和连线，纯原生空白双击保留建卡入口',()=>{
  const {s,click,fire,notes,edited}=blankScene()
  click(50,40);click(50,40);fire('dblclick',50,40)
  s.board.edges=[{id:'link',fromNode:'a',toNode:'b'}]
  click(200,40,{},{edge:'link'});click(200,40,{},{edge:'link'});fire('dblclick',200,40,{edge:'link'})
  assert.deepEqual(edited,['a','link'])
  assert.deepEqual(notes,[])
  const native=blankScene()
  native.fire('dblclick',550,315)
  assert.deepEqual(native.notes,[point(550,315)])
})

test('两次触摸可使用不同指针 ID，双指手势不参与空白双击',()=>{
  const {click,fire,notes}=blankScene()
  const touch={pointerType:'touch',pointerId:11,isPrimary:true}
  const other={pointerType:'touch',pointerId:12,isPrimary:false}
  click(540,330,touch)
  fire('pointerdown',540,330,{},touch)
  fire('pointerdown',630,330,{},other)
  fire('pointerup',540,330,{},touch)
  fire('pointerup',630,330,{},other)
  click(540,330,{...touch,pointerId:13})
  assert.deepEqual(notes,[])
  click(547,331,{...touch,pointerId:14})
  assert.deepEqual(notes,[point(547,331)])
})

test('过期、远距、长按、修饰键和混合指针不能构成空白双击',()=>{
  for(const extra of [
    {timeStamp:900},{button:1},{button:2},{isPrimary:false},
    {shiftKey:true},{ctrlKey:true},{altKey:true},{metaKey:true},{pointerType:'pen'}
  ]){
    const {click,notes}=blankScene()
    click()
    click(540,330,extra)
    assert.deepEqual(notes,[],JSON.stringify(extra))
  }
  const {click,fire,notes}=blankScene()
  click();click(557,330)
  fire('pointerdown',557,330)
  fire('pointerup',557,330,{},{timeStamp:900})
  assert.deepEqual(notes,[])
})

test('拖动后返回、取消、平移、滚轮、惯性和缩放均打断空白点击序列',()=>{
  for(const interrupt of [
    ({fire})=>{fire('pointerdown',540,330);fire('pointermove',600,360);fire('pointerup',540,330)},
    ({fire})=>{fire('pointermove',650,390);fire('pointermove',540,330)},
    ({fire})=>{fire('pointerdown',540,330);fire('pointercancel',540,330)},
    ({gesture})=>gesture.cancel(),
    ({s,click})=>{s.space=true;click();s.space=false},
    ({s,click})=>{s.tool='hand';click();s.tool='select'},
    ({fire})=>fire('wheel',540,330,{},{deltaMode:0,deltaX:4,deltaY:0}),
    ({s})=>{s.camera.x+=1},
    ({s})=>{s.camera.vx=100},
    ({s})=>s.camera.zoom(point(540,330),1.1)
  ]){
    const fixture=blankScene()
    fixture.click()
    interrupt(fixture)
    fixture.click()
    fixture.fire('dblclick',540,330)
    assert.deepEqual(fixture.notes,[],String(interrupt))
  }
})

test('端口、尺寸手柄、工具控件、笔迹和落到节点边界的点击都不会在空白处建卡',()=>{
  for(const data of [{port:'a',side:'right'},{resize:'a'},{inkResize:''},{interactive:''}]){
    const {click,fire,notes}=blankScene()
    click(540,330,{},data);click(540,330,{},data);fire('dblclick',540,330,data)
    assert.deepEqual(notes,[])
  }
  const {s,fire,click,notes,edited}=blankScene()
  s.tool='pen'
  fire('pointerdown',480,330);fire('pointermove',540,330);fire('pointerup',600,330)
  s.tool='select'
  click();click();fire('dblclick',540,330)
  assert.deepEqual(edited,[])
  for(let i=0;i<2;i++){
    fire('pointerdown',121,40)
    fire('pointerup',119,40)
  }
  assert.deepEqual(notes,[])
})

test('指针捕获后真实落点是连线或画布外控件时不创建笔记',()=>{
  const {stage,click,notes}=blankScene()
  const edge={closest:selector=>selector.includes('[data-edge]')?edge:null}
  stage.contains=el=>el===stage||el===edge
  let hit=stage
  stage.ownerDocument={elementFromPoint:()=>hit}
  click();hit=edge;click()
  hit=stage;click();hit={};click()
  assert.deepEqual(notes,[])
})

test('不同平台在按下或松开时派发右键菜单，短按只提交一次原始目标及世界坐标',()=>{
  for(const timing of ['down','up','both','absent']){
    const {api,s,fire,stack}=scene(),calls=[]
    Object.assign(s.camera,{x:60,y:-40,z:2,target:2})
    api.context=(event,world)=>{
      assert.equal(s.gesture,null)
      calls.push([event.clientX,event.clientY,event.target.dataset.edge,world])
    }
    let prevented=0
    const right={button:2}
    const menu=()=>fire('contextmenu',460,40,{},{...right,preventDefault(){prevented++}})
    fire('pointerdown',460,40,{edge:'wire'},right)
    if(timing==='down'||timing==='both')menu()
    assert.equal(calls.length,0)
    fire('pointermove',461,41,{},{buttons:2})
    fire('pointerup',461,41,{},right)
    fire('lostpointercapture',461,41)
    if(timing==='up'||timing==='both')menu()
    assert.deepEqual(calls,[[475,70,'wire',point(200,40)]],timing)
    assert.deepEqual([s.camera.x,s.camera.y,s.camera.vx,s.camera.vy],[60,-40,0,0])
    assert.equal(prevented,timing==='both'?2:timing==='absent'?0:1)
    assert.equal(stack.length,0)
  }
})

test('右键拖拽平移、拖回原处与取消都不会打开菜单，下一次右击仍有效',()=>{
  const {api,s,fire}=scene(),calls=[]
  api.context=(_,p)=>calls.push(p)
  const right={button:2}
  fire('pointerdown',320,160,{},right)
  fire('contextmenu',320,160,{},right)
  fire('pointermove',380,190,{},{buttons:2})
  fire('pointerup',380,190,{},right)
  assert.deepEqual([s.camera.x,s.camera.y],[60,30])
  fire('contextmenu',380,190,{},right)
  fire('contextmenu',320,160,{},right)
  fire('pointerdown',380,190,{},right)
  fire('pointermove',420,190,{},{buttons:2})
  fire('pointerup',380,190,{},right)
  fire('contextmenu',380,190,{},right)
  fire('pointerdown',380,190,{},right)
  fire('pointercancel',380,190,{},right)
  fire('contextmenu',380,190,{},right)
  assert.deepEqual(calls,[])
  fire('pointerdown',380,190,{},right)
  fire('pointerup',380,190,{},right)
  fire('contextmenu',380,190,{},right)
  assert.deepEqual(calls,[point(320,160)])
})

test('无对应指针序列的原生菜单可以打开，编辑区和宿主控件保留系统菜单',()=>{
  const {api,fire}=scene(),calls=[]
  api.context=(_,p)=>calls.push(p)
  fire('contextmenu',180,210,{},{button:2})
  assert.deepEqual(calls,[point(180,210)])
  for(const attr of ['input','textarea','contenteditable','[data-interactive]']){
    const target={dataset:{},isContentEditable:attr==='contenteditable',
      closest:selector=>selector.includes(attr)?target:null}
    const event={target,button:2,preventDefault:()=>assert.fail('不应拦截 '+attr)}
    fire('pointerdown',50,80,{},event)
    fire('pointerup',50,80,{},event)
    fire('contextmenu',50,80,{},event)
  }
  assert.equal(calls.length,1)
})

test('滚轮、连续缩放与两指缩放锚点保持在屏幕原位置',()=>{
  const {s,fire}=scene()
  const anchor=point(320,180)
  const before=s.camera.world(anchor)
  fire('wheel',320,180,{}, {ctrlKey:true,deltaY:-110,deltaX:0,deltaMode:0})
  for(let t=0;t<90;t++){
    s.camera.tick(1/120)
    const p=s.camera.screen(before)
    assert.ok(Math.hypot(p.x-anchor.x,p.y-anchor.y)<1e-6)
  }
  assert.ok(s.camera.z>1)
  const touch={pointerType:'touch'}
  fire('pointerdown',300,180,{},touch)
  fire('pointerdown',340,180,{},{...touch,pointerId:2})
  fire('pointermove',290,180,{},touch)
  const p=s.camera.screen(before)
  assert.ok(Math.abs(p.x-315)<1e-6)
})

test('松开捏合时通知媒体层补齐最终清晰度，无需再触发指针移动',()=>{
  const {s,api,fire}=scene()
  const touch={pointerType:'touch'}
  fire('pointerdown',300,180,{},touch)
  fire('pointerdown',340,180,{},{...touch,pointerId:2})
  fire('pointermove',290,180,{},touch)
  const updates=[]
  api.repaint=full=>updates.push({full,gesture:s.gesture})
  fire('pointerup',290,180,{},touch)
  assert.deepEqual(updates,[{full:false,gesture:null}])
})

test('关闭指针缩放后，滚轮和两指捏合都固定视口中心',()=>{
  const {s,fire}=scene()
  s.preferences.zoomToPointer=false
  const center=point(s.w/2,s.h/2),world=s.camera.world(center)
  const check=()=>{
    const pin=s.camera.screen(world)
    assert.ok(Math.hypot(pin.x-center.x,pin.y-center.y)<1e-6)
  }
  fire('wheel',75,20,{},{ctrlKey:true,deltaX:0,deltaY:-110,deltaMode:0})
  for(let i=0;i<90;i++){s.camera.tick(1/120);check()}
  const before=s.camera.z
  assert.ok(before>1)
  const touch={pointerType:'touch'}
  fire('pointerdown',260,150,{},touch)
  fire('pointerdown',330,150,{},{...touch,pointerId:2})
  fire('pointermove',235,150,{},touch)
  assert.ok(s.camera.z>before)
  check()
})

test('隐藏网格仍可按自定义间距移动和调整大小，Ctrl+Alt 和关掉吸附可自由拖动',()=>{
  const {s,drag,fire}=scene()
  Object.assign(s.preferences,{gridVisible:false,gridSize:32,snapObjects:false})
  fire('pointerdown',40,40)
  fire('pointermove',106,74)
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y],[64,32])
  fire('pointermove',106,74,{},{ctrlKey:true,altKey:true})
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y],[66,34])
  assert.equal(s.gesture.guides,null)
  fire('pointerup',106,74)
  drag([184,112],[194,129],{resize:'a'})
  assert.deepEqual([s.nodes[0].width,s.nodes[0].height],[128,96])
  s.preferences.gridSnap=false
  drag([94,57],[97,60])
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y],[67,35])
  assert.equal(gridStep(s.preferences,1),32)
  assert.equal(gridStep(s.preferences,2),64)
  assert.equal(gridStep(s.preferences,.125)%4,0)
  assert.equal(gridStep({gridSize:4},1),4)
})

test('对象边缘优先于网格，辅助线开关与对象吸附互相独立',()=>{
  const {s,fire}=scene()
  s.board.nodes.length=2
  s.nodes[1].x=283
  fire('pointerdown',20,20)
  fire('pointermove',178,23)
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y],[163,0])
  assert.equal(s.gesture.guides.x.at,283)
  s.preferences.smartGuides=false
  fire('pointermove',178,23)
  assert.equal(s.nodes[0].x,163)
  assert.equal(s.gesture.guides,null)
  Object.assign(s.preferences,{smartGuides:true,snapObjects:false,gridSnap:false})
  fire('pointermove',178,23)
  assert.equal(s.nodes[0].x,158)
  assert.equal(s.gesture.guides.x.delta,5)
  s.preferences.snapObjects=true
  fire('pointerup',178,23,{},{ctrlKey:true,altKey:true})
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y],[158,3])
})

test('中心对中心的容差保持屏幕像素，折叠成员不会竞争吸附',()=>{
  const {s,fire}=scene()
  s.preferences.gridSnap=false
  s.camera.z=2
  s.nodes[1].width=160
  s.nodes[2].x=296
  s.hidden.set('c','b')
  fire('pointerdown',40,40)
  fire('pointermove',632,40)
  assert.equal(s.nodes[0].x,296)
  assert.equal(s.gesture.guides.x,undefined)
  s.preferences.guideTolerance=9
  fire('pointermove',632,40)
  assert.equal(s.gesture.guides.x.at,360)
  assert.equal(s.nodes[0].x,300)
})

test('调整大小只移动右下边缘，参考目标使用旋转后的可见边界',()=>{
  const {s,fire}=scene()
  s.preferences.gridSnap=false
  s.nodes.length=2
  Object.assign(s.nodes[1],{x:300,y:300,width:200,height:40,excalidraw:{angle:Math.PI/2}})
  fire('pointerdown',120,80,{resize:'a'})
  fire('pointermove',376,216)
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y,s.nodes[0].width,s.nodes[0].height],[0,0,380,220])
  assert.equal(s.gesture.guides.x.at,380)
  assert.equal(s.gesture.guides.y.at,220)
  fire('pointerup',376,216)
})

test('选区统一吸附并复用候选索引，连续移动不重新扫描远处图元',()=>{
  const {s,fire}=scene()
  s.preferences.gridSnap=false
  s.selected=new Set(['a','b'])
  s.nodes[2].x=500
  for(let i=0;i<5000;i++)s.nodes.push({...s.nodes[2],id:'far'+i,x:1100+i*10})
  let reads=0
  s.display=n=>{reads++;return n}
  fire('pointerdown',30,30)
  fire('pointermove',126,30)
  const once=reads
  for(let i=0;i<60;i++)fire('pointermove',126+i%3,30)
  assert.equal(reads,once)
  assert.equal(s.gesture.geometry.index.x.center.length,1)
  assert.deepEqual([s.nodes[0].x,s.nodes[1].x,s.nodes[2].x],[100,380,500])
})

test('真实视图响应网格变化，按当前缩放呈现可读尺寸和相邻间距',()=>{
  const {s:state,fire}=scene()
  // 链接卡片直接渲染文字，无需模拟笔记编辑器及外部资源。
  for(const node of state.nodes)Object.assign(node,{type:'link',url:'https://example.invalid'})
  fire('pointerdown',30,30)
  fire('pointermove',70,32)
  const element=name=>({
    ownerDocument:doc,name,children:[],attrs:{},dataset:{},classList:{toggle(){}},style:{setProperty(){}},
    get firstElementChild(){return this.children[0]||null},
    get nextElementSibling(){const list=this.parentNode.children;return list[list.indexOf(this)+1]||null},
    setAttribute(k,v){this.attrs[k]=String(v)},
    append(...items){for(const item of items){this.children.push(item);item.parentNode=this}},
    appendChild(item){this.append(item)},
    replaceChildren(...items){this.children=[];this.append(...items)}
  })
  const doc={createElement:element,createElementNS:(_,name)=>element(name),createDocumentFragment:()=>element('fragment')}
  const view=createView(element('root'),state,{},core,{})
  const all=node=>node.children.flatMap(child=>[child,...all(child)])
  const find=name=>all(view.world).find(el=>el.attrs.class===name)
  state.camera.z=2
  state.preferences.gridSize=36
  view.draw()
  assert.equal(view.stage.style.backgroundSize,'72px 72px')
  assert.match(find('rc-guide-size').attrs.transform,/scale\(0\.5\)/)
  assert.equal(find('rc-guide-size').children[1].textContent,'120 × 80')
  assert.equal(find('rc-guide-gap').children[1].textContent,'120')
  const card=all(view.world).find(el=>el.dataset.key==='a')
  fire('pointermove',220,60)
  view.draw()
  assert.equal(view.resolve('a').x,80)
  assert.equal(card.style.left,'80px')
  assert.equal(find('rc-guide-gap').children[1].textContent,'80')
  Object.assign(state.preferences,{gridVisible:false,smartGuides:false})
  view.draw()
  assert.equal(view.stage.style.backgroundImage,'none')
  assert.equal(find('rc-guides'),undefined)
  Object.assign(state.preferences,{gridVisible:true,gridSize:24})
  view.draw()
  assert.equal(view.stage.style.backgroundImage,'')
  assert.equal(view.stage.style.backgroundSize,'48px 48px')
})

test('一次拖动只记录一次，取消手势恢复之前的文档',()=>{
  const {s,fire,gesture,stack,drag}=scene()
  const before=s.board
  fire('pointerdown',30,40);fire('pointermove',64,78)
  assert.notEqual(s.board,before)
  gesture.cancel()
  assert.equal(s.board,before)
  assert.equal(stack.length,0)
  drag([40,40],[81,83])
  assert.equal(stack.length,1)
  assert.equal(s.nodes[0].x,40)
  assert.equal(s.nodes[0].y,40)
  assert.equal(before.nodes[0].x,0)
})

test('磁吸连线与重连端点保留原边的标识',()=>{
  const {s,drag}=scene()
  drag([120,40],[278,40],{port:'a',side:'right'})
  assert.equal(s.edges.length,1)
  const {id,fromNode,toNode,toSide}=s.edges[0]
  assert.deepEqual([fromNode,toNode,toSide],['a','b','left'])
  drag([280,40],[280,220],{port:'b',side:'left',rewire:id,end:'to'})
  assert.equal(s.edges.length,1)
  assert.equal(s.edges[0].id,id)
  assert.equal(s.edges[0].toNode,'c')
})

test('关闭端口磁吸或按住 Alt 后只允许明确命中端口或节点，父组空白不会误连',()=>{
  const {s,drag}=scene()
  const source={port:'a',side:'right'}
  s.nodes.push({type:'group',id:'frame',x:-40,y:-40,width:500,height:360})
  s.preferences.snapPorts=false
  drag([120,40],[268,40],source)
  drag([120,40],[215,147],source)
  assert.equal(s.edges.length,0)
  drag([120,40],[277,40],source)
  drag([120,40],[340,40],source)
  drag([120,40],[340,245],source)
  assert.deepEqual(s.edges.map(e=>[e.toNode,e.toSide]),[['b','left'],['b','left'],['c','bottom']])
  s.preferences.snapPorts=true
  drag([120,40],[268,40],source,{altKey:true})
  assert.equal(s.edges.length,3)
  drag([120,40],[268,40],source)
  assert.equal(s.edges.length,4)
})

test('新建连线跳过起点的全部端口，快速拖回也不会沿用上一次磁吸',()=>{
  const {s,fire,stack}=scene()
  const before=s.board
  const start=()=>fire('pointerdown',120,40,{port:'a',side:'right'})
  start()
  assert.equal(s.gesture.suppressPreview,true)
  for(const [x,y] of [[60,0],[60,80],[0,40],[130,40],[50,30]]){
    fire('pointermove',x,y)
    assert.equal(s.gesture.magnet,undefined)
    assert.equal(s.gesture.suppressPreview,true)
  }
  fire('pointerup',0,40)
  start()
  fire('pointermove',200,40)
  assert.equal(s.gesture.suppressPreview,false)
  fire('pointermove',280,40)
  assert.equal(s.gesture.magnet.id,'b')
  fire('pointerup',120,40)
  assert.equal(s.board,before)
  assert.equal(stack.length,0)
})

test('重连两端与 Shift 拖动均排除固定节点，无效松手保留原边及历史',()=>{
  const {s,drag,fire,stack}=scene()
  const edge={id:'e',fromNode:'a',fromSide:'right',toNode:'b',toSide:'left',label:'原边'}
  s.board.edges=[edge]
  const before=s.board
  drag([280,40],[60,0],{port:'b',side:'left',rewire:'e',end:'to'})
  drag([120,40],[400,40],{port:'a',side:'right',rewire:'e',end:'from'})
  fire('pointerdown',280,40,{port:'b',side:'left'},{shiftKey:true})
  fire('pointermove',280,220)
  assert.equal(s.gesture.magnet.id,'c')
  fire('pointerup',120,40)
  assert.equal(s.board,before)
  assert.equal(s.edges[0],edge)
  assert.equal(stack.length,0)
})

test('同 ID 的展示副本不能自连，尺寸和位置相同的不同节点仍然可连',()=>{
  const {s,fire}=scene()
  const a=s.nodes[0],b={...a,id:'b'}
  s.board.nodes=[b,a]
  assert.equal(curve(a,a,'left','right'),null)
  assert.equal(curve(a,{...a}),null)
  assert.equal(ports(a,{...a}),null)
  assert.ok(curve(a,b))
  fire('pointerdown',120,40,{port:'a',side:'right'})
  fire('pointermove',0,40)
  assert.deepEqual(s.gesture.magnet,{id:'b',side:'left'})
  assert.equal(s.gesture.suppressPreview,false)
  fire('pointerup',0,40)
  assert.deepEqual(s.edges.map(e=>[e.fromNode,e.toNode]),[['a','b']])
})

test('重连时折叠组代理固定端点，拖回组上的其他端口不能创建视觉回环',()=>{
  const {s,drag,stack}=scene()
  s.hidden.set('a','c')
  s.board.edges=[{id:'e',fromNode:'a',toNode:'b'}]
  const before=s.board
  drag([280,40],[340,260],{port:'b',side:'left',rewire:'e',end:'to'})
  assert.equal(s.board,before)
  assert.equal(stack.length,0)
})

test('笔压、几何与擦除经过同一套 Rust WASM 几何内核',()=>{
  const {s,drag}=scene()
  s.tool='pen'
  drag([80,80],[280,80],{}, {pointerType:'pen',pressure:.55})
  assert.equal(s.strokes.length,1)
  assert.equal(s.strokes[0].samples[0].pressure,.55)
  s.tool='eraser'
  drag([180,40],[180,110])
  assert.equal(s.strokes.length,2)
  s.tool='arrow'
  drag([400,340],[200,110])
  assert.equal(s.nodes.at(-1).excalidraw.type,'arrow')
  assert.deepEqual(core.normalizedPoints(s.nodes.at(-1)),[[1,1],[0,0]])
  const out=core.toExcalidraw(s.board)
  const restored=core.fromExcalidraw(out)
  assert.equal(restored.runeInk.length,2)
  assert.equal(restored.nodes.length,4)
})

test('四边与四角 8 方向缩放锚定对边，resizeMode 配置精确切换手柄渲染数量',()=>{
  const {s,drag}=scene()
  s.preferences.gridSnap=false
  s.preferences.snapObjects=false
  // 原节点 a: { x: 0, y: 0, width: 120, height: 80 }，右=120，下=80
  // 1) 向左拖左边 w (-30px)：右边 120 不动，x=-30, width=150, height=80
  drag([0,40],[-30,60],{resize:'a',resizeDir:'w'})
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y,s.nodes[0].width,s.nodes[0].height],[-30,0,150,80])
  // 2) 向上拖上边 n (-20px)：底边 80 不动，y=-20, height=100, x=-30, width=150
  drag([40,0],[90,-20],{resize:'a',resizeDir:'n'})
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y,s.nodes[0].width,s.nodes[0].height],[-30,-20,150,100])
  // 3) 拖左上角 nw (+20, +15)：右下角 (120, 80) 锚定不动
  drag([-30,-20],[-10,-5],{resize:'a',resizeDir:'nw'})
  assert.deepEqual([s.nodes[0].x,s.nodes[0].y,s.nodes[0].width,s.nodes[0].height],[-10,-5,130,85])
  // 4) 视图渲染：all 模式渲染 4 角 + 4 边热区，corner 模式只渲染 1 个右下角 se 手柄
  const element=name=>({
    ownerDocument:doc,name,children:[],attrs:{},dataset:{},classList:{toggle(){}},style:{setProperty(){}},
    get firstElementChild(){return this.children[0]||null},
    get nextElementSibling(){const list=this.parentNode.children;return list[list.indexOf(this)+1]||null},
    setAttribute(k,v){this.attrs[k]=String(v)},
    append(...items){for(const item of items){this.children.push(item);item.parentNode=this}},
    appendChild(item){this.append(item)},
    replaceChildren(...items){this.children=[];this.append(...items)}
  })
  const doc={createElement:element,createElementNS:(_,name)=>element(name),createDocumentFragment:()=>element('fragment')}
  for(const node of s.nodes)Object.assign(node,{type:'link',url:'https://example.invalid'})
  const view=createView(element('root'),s,{},core,{})
  const all=node=>node.children.flatMap(child=>[child,...all(child)])
  s.selected=new Set(['a'])
  s.preferences.resizeMode='all'
  view.draw()
  const handlesAll=all(view.world).filter(el=>el.dataset.resize==='a')
  assert.deepEqual(handlesAll.map(el=>el.dataset.resizeDir).sort(),['e','n','ne','nw','s','se','sw','w'])
  s.preferences.resizeMode='corner'
  view.draw()
  const handlesCorner=all(view.world).filter(el=>el.dataset.resize==='a')
  assert.deepEqual(handlesCorner.map(el=>el.dataset.resizeDir),['se'])
})

test('背景纹理切换同步 dataset.gridStyle、主副格尺寸与网格原点对齐偏移',()=>{
  const {s}=scene()
  const element=name=>({
    ownerDocument:doc,name,children:[],attrs:{},dataset:{},classList:{toggle(){}},style:{setProperty(){}},
    get firstElementChild(){return this.children[0]||null},
    get nextElementSibling(){const list=this.parentNode.children;return list[list.indexOf(this)+1]||null},
    setAttribute(k,v){this.attrs[k]=String(v)},
    append(...items){for(const item of items){this.children.push(item);item.parentNode=this}},
    appendChild(item){this.append(item)},
    replaceChildren(...items){this.children=[];this.append(...items)}
  })
  const doc={createElement:element,createElementNS:(_,name)=>element(name),createDocumentFragment:()=>element('fragment')}
  s.board.nodes=[]
  const view=createView(element('root'),s,{},core,{})
  s.camera={x:10,y:20,z:2}
  s.preferences.gridSize=20
  s.preferences.gridVisible=true

  s.preferences.gridStyle='dots'
  view.draw()
  assert.equal(view.stage.dataset.gridStyle,'dots')
  assert.equal(view.stage.style.backgroundImage,'')
  assert.equal(view.stage.style.backgroundSize,'40px 40px')
  assert.equal(view.stage.style.backgroundPosition,'-10px 0px')

  s.preferences.gridStyle='cross'
  view.draw()
  assert.equal(view.stage.dataset.gridStyle,'cross')
  assert.equal(view.stage.style.backgroundSize,'40px 40px')
  assert.equal(view.stage.style.backgroundPosition,'-10px 0px')

  s.preferences.gridStyle='lines'
  view.draw()
  assert.equal(view.stage.dataset.gridStyle,'lines')
  assert.equal(view.stage.style.backgroundSize,'40px 40px')
  assert.equal(view.stage.style.backgroundPosition,'10px 20px')

  s.preferences.gridStyle='ruled'
  view.draw()
  assert.equal(view.stage.dataset.gridStyle,'ruled')
  assert.equal(view.stage.style.backgroundSize,'40px 40px')
  assert.equal(view.stage.style.backgroundPosition,'10px 20px')

  s.preferences.gridStyle='blueprint'
  view.draw()
  assert.equal(view.stage.dataset.gridStyle,'blueprint')
  assert.equal(view.stage.style.backgroundSize,'200px 200px, 200px 200px, 40px 40px, 40px 40px')
  assert.equal(view.stage.style.backgroundPosition,'10px 20px')

  s.preferences.gridVisible=false
  view.draw()
  assert.equal(view.stage.style.backgroundImage,'none')
  s.preferences.gridVisible=true
  view.draw()
  assert.equal(view.stage.style.backgroundImage,'')
})

test('卡片滚动条仅在实际滚动时添加 rc-scrolling 类，未溢出卡片与纯点击选中不显露滚动条',async()=>{
  const {fire}=scene()
  const makeScroller=(scrollHeight,clientHeight)=>{
    const cls=new Set(['cm-scroller'])
    return {
      scrollHeight,clientHeight,scrollWidth:200,clientWidth:200,
      classList:{
        add:c=>cls.add(c),
        remove:c=>cls.delete(c),
        contains:c=>cls.has(c),
      },
    }
  }
  // 1) 未溢出卡片即使派发 scroll 也不添加 rc-scrolling
  const shortScroller=makeScroller(120,180)
  fire('scroll',0,0,{},{target:shortScroller})
  assert.equal(shortScroller.classList.contains('rc-scrolling'),false)

  // 2) 溢出卡片滚动时立即添加 rc-scrolling，停止滚动后自动清除
  const longScroller=makeScroller(480,180)
  assert.equal(longScroller.classList.contains('rc-scrolling'),false)
  fire('scroll',0,0,{},{target:longScroller})
  assert.equal(longScroller.classList.contains('rc-scrolling'),true)
  await new Promise(r=>setTimeout(r,960))
  assert.equal(longScroller.classList.contains('rc-scrolling'),false)
})

test('滚轮高倍速缩放不被过度压缩，一阶阻尼首帧快速跟手，触控板捏合会话不中途掉速',()=>{
  const {s,fire}=scene()
  // 1) 一阶指数收敛：60Hz 单帧进度应超过 45%
  fire('wheel',320,180,{},{ctrlKey:true,deltaY:-100,deltaX:0,deltaMode:0,timeStamp:100})
  const target1=s.camera.target
  s.camera.tick(1/60)
  const progress=Math.log(s.camera.z)/Math.log(target1)
  assert.ok(progress>0.45,`首帧进度过慢: ${progress}`)

  // 2) 调高 wheelSpeed 到 250% 时单格缩放不被旧 0.45 阈值压扁
  const high=scene()
  high.s.preferences.wheelSpeed=250
  high.fire('wheel',320,180,{},{ctrlKey:true,deltaY:-100,deltaX:0,deltaMode:0,timeStamp:200})
  assert.ok(high.s.camera.target>1.7,`高倍速滚轮目标倍率应接近线性: ${high.s.camera.target}`)

  // 3) 触控板捏合会话锁：先轻捏 -4，16ms 后快速捏到 -18，应即时到位且保持捏合灵敏度不掉速
  const pinch=scene()
  pinch.fire('wheel',320,180,{},{ctrlKey:true,deltaY:-4,deltaX:0,deltaMode:0,timeStamp:1000})
  const afterSmall=pinch.s.camera.z
  assert.equal(afterSmall,pinch.s.camera.target,'触控板捏合应零延迟即时生效')
  pinch.fire('wheel',320,180,{},{ctrlKey:true,deltaY:-18,deltaX:0,deltaMode:0,timeStamp:1016})
  const ratio=pinch.s.camera.z/afterSmall
  assert.equal(pinch.s.camera.z,pinch.s.camera.target)
  assert.ok(ratio>Math.exp(0.15),`快速捏合中途不应掉回鼠标灵敏度: ratio=${ratio}`)
})

test('双向脑图拖动根节点一级分支跨中心实时预览翻边，Ctrl 改接允许同根换侧',()=>{
  const {s,api,fire}=scene()
  s.preferences.gridSnap=false
  s.board={
    nodes:[
      {id:'root',type:'text',x:400,y:240,width:160,height:80,text:'中心'},
      {id:'b1',type:'text',x:640,y:240,width:140,height:72,text:'右侧'},
    ],
    edges:[{id:'e1',fromNode:'root',fromSide:'right',toNode:'b1',toSide:'left'}],
  }
  const syncCalls=[]
  api.mindmapEnabled=()=>true
  api.mindmapDirection=()=>'BI'
  api.syncMindmapDrag=(ids,opts)=>syncCalls.push({ids,opts})

  // 直接把 b1 从右侧拖到根节点左侧
  fire('pointerdown',700,276)
  fire('pointermove',260,276)
  assert.ok(s.gesture.mindmapFlip,'应生成翻边预览')
  assert.equal(s.gesture.mindmapFlip.fromSide,'left')
  assert.equal(s.gesture.mindmapFlip.toSide,'right')
  fire('pointerup',260,276)
  assert.equal(syncCalls.length,1)
  assert.deepEqual(syncCalls[0].opts,{reparented:false})

  // 复位后按住 Ctrl 拖到同一根节点左侧，验证允许同根换侧改接
  s.board={
    nodes:[
      {id:'root',type:'text',x:400,y:240,width:160,height:80,text:'中心'},
      {id:'b1',type:'text',x:640,y:240,width:140,height:72,text:'右侧'},
    ],
    edges:[{id:'e1',fromNode:'root',fromSide:'right',toNode:'b1',toSide:'left'}],
  }
  fire('pointerdown',700,276,{},{ctrlKey:true})
  fire('pointermove',280,276,{},{ctrlKey:true})
  assert.ok(s.gesture.autoLink,'Ctrl 拖动应允许改接到根节点另一侧')
  assert.equal(s.gesture.autoLink.targetId,'root')
  assert.equal(s.gesture.autoLink.switchSide,true)
  assert.equal(s.gesture.autoLink.fromSide,'left')
  fire('pointerup',280,276,{},{ctrlKey:true})
  assert.equal(syncCalls.length,2)
  assert.deepEqual(syncCalls[1].opts,{reparented:true})
})
