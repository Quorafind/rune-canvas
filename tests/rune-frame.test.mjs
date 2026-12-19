import test from 'node:test'
import assert from 'node:assert/strict'
import { createRuneFrame } from '../web/ui/rune-frame.js'
import { curve } from '../web/ui/geometry.js'

const pt=(x,y)=>({x,y})
const note=(id,x=10,y=20,width=120,height=80)=>({type:'text',id,x,y,width,height,text:'笔记'})
const link=(id,fromNode,toNode)=>({id,fromNode,toNode})
function scene(nodes,edges=[]) {
  const index=new Map(nodes.map(n=>[n.id,n]))
  const s={
    w:1000,h:600,camera:{x:0,y:0,z:1},nodes,edges,
    selected:new Set(),hidden:new Map(),collapsed:new Set(),
    display(n){return this.collapsed.has(n.id)?{...n,height:40}:n},
  }
  const view={
    resolve:id=>index.get(s.hidden.get(id)??id),
    getCurve(edge){
      const a=view.resolve(edge.fromNode), b=view.resolve(edge.toNode)
      if(!a||!b||a.id===b.id)return null
      return curve(s.display(a),s.display(b),a.id===edge.fromNode?edge.fromSide:null,b.id===edge.toNode?edge.toSide:null)
    },
  }
  return {s,view}
}

test('固定步长按屏幕逻辑像素投影，保留颜色与选中、悬停、编辑状态',()=>{
  const {s,view}=scene([
    note('a'),{...note('b',-9,23,36,28),color:'#80F'},
    {...note('c'),color:'6',type:'file',file:'分镜.md'},
    {...note('d'),color:'#ff000080',type:'link',url:'https://example.org'}
  ])
  s.camera={x:12.5,y:-24,z:1.5}
  s.selected.add('b')
  s.hovered=s.active='b'
  const frame=createRuneFrame(s,view)
  assert.ok(frame.nodes instanceof Float32Array)
  assert.ok(frame.edges instanceof Float32Array)
  assert.equal(frame.edges.length,0)
  assert.deepEqual([...frame.nodes],[
    27.5,6,180,120,0xdadfdb,0xffffff,0,1,
    -1,10.5,54,42,0x8800ff,0xf9f2ff,2|4|16|32,1,
    27.5,6,180,120,0x8a64c1,0xf9f7fc,0,1,
    27.5,6,180,120,0xff0000,0xfff9f9,0,1
  ])
})

test('折叠后只提交可见组，连线按组代理端点重新路由，内部边和自环不绘制',()=>{
  const {s,view}=scene([
    {...note('g',40,80,200,280),type:'group'},
    note('a',60,110),note('b',60,220),note('c',440,60,120,80),
  ],[
    {...link('wire','a','c'),fromSide:'top',fromEnd:'arrow',color:'1'},
    link('internal','a','b'),link('loop','c','c')
  ])
  s.selected.add('g')
  s.edge='wire'
  s.hidden.set('a','g');s.hidden.set('b','g');s.collapsed.add('g')
  s.camera={x:1,y:2,z:.5}
  const {nodes,edges}=createRuneFrame(s,view)
  assert.equal(nodes.length,16)
  assert.deepEqual([...nodes.slice(0,8)],[21,42,100,20,0x478881,0x478881,1|2,Math.fround(.08)])
  assert.deepEqual([...edges],[121,52,166,52,176,52,221,52,0xd45151,1|2|4])
})

test('选中形状只提交选框，未选形状和手绘不重复提交，公式仍是普通卡片',()=>{
  const {s,view}=scene([
    {...note('a'),excalidraw:{type:'ellipse'}},
    {...note('b',100,80,90,50),excalidraw:{type:'rectangle',angle:Math.PI/2},color:'2'},
    {...note('c'),excalidraw:{type:'text'},runeEmbed:{type:'latex'},color:'#112233'},
  ])
  s.strokes=[{samples:[pt(0,0),pt(30,0)]}]
  s.selected.add('b')
  const {nodes}=createRuneFrame(s,view)
  assert.equal(nodes.length,16)
  assert.deepEqual([...nodes.slice(0,4)],[120,60,50,90])
  assert.equal(nodes[6],2|8)
  assert.equal(nodes[7],0)
  assert.equal(nodes[12],0x112233)
  assert.equal(nodes[14],0)
})

test('裁剪保留阴影余量与小尺寸，旋转后进入视口的图片仍可见',()=>{
  const {s,view}=scene([
    note('outside',-800,-90,20,20),
    note('shadow',-35,50,10,20),
    note('remote',1100,220),
    {...note('rotated',540,80,30,140),type:'file',file:'雪山.png',excalidraw:{type:'image',angle:Math.PI/2}},
    note('bad',NaN,0)
  ])
  s.camera.z=2
  const {nodes}=createRuneFrame(s,view)
  assert.equal(nodes.length,16)
  assert.deepEqual([...nodes.slice(0,4)],[-70,100,20,40])
  assert.deepEqual([...nodes.slice(8,12)],[970,270,280,60])
  s.camera.z=1/64
  assert.equal(createRuneFrame(s,view).nodes[2],10/64)
})

test('端点都在视口外时仍检查两个贝塞尔控制点；重接中的边交给 SVG 预览',()=>{
  const items=[link('curve','a','b'),link('flat','b','c'),link('invalid','c','a')]
  const {s,view}=scene([],items)
  items[0].toEnd='none'
  const p=pt(-210,0),q=pt(-180,210),c=pt(500,80),d=pt(500,140)
  view.getCurve=edge=>({p,q,c:edge===items[1]?p:c,d:edge===items[1]?q:edge===items[2]?pt(0,Infinity):d})
  s.camera={x:10,y:20,z:1.5}
  assert.deepEqual([...createRuneFrame(s,view).edges],[-305,20,760,140,760,230,-260,335,0x899d99,0])
  s.gesture={kind:'wire',edge:items[0],moved:false}
  assert.equal(createRuneFrame(s,view).edges.length,10)
  s.gesture.moved=true
  assert.equal(createRuneFrame(s,view).edges.length,0)
})

test('五千张图的两种模式都只使用模型，批量图集仍保留选中图片与视频',()=>{
  const items=Array.from({length:5000},(_,i)=>({
    id:String(i),type:'file',file:'素材/'+i+'.PNG',x:(i%100)*9,y:Math.floor(i/100)*9,width:8,height:8,
    get el(){throw new Error('不可读取 DOM')},
  }))
  items.push({...note('v'),type:'file',file:'湖面.mp4'})
  const {s,view}=scene(items)
  view.resolve=()=>{throw new Error('不应通过视图查找普通节点')}
  const all=createRuneFrame(s,view)
  assert.equal(all.nodes.length,5001*8)
  s.imagesBatched=true
  s.selected.add('4999')
  const batch=createRuneFrame(s,view)
  assert.equal(batch.nodes.length,2*8)
  assert.equal(batch.nodes.buffer.byteLength,2*8*Float32Array.BYTES_PER_ELEMENT)
  assert.deepEqual([...batch.nodes.slice(0,4)],[891,441,8,8])
  assert.equal(batch.nodes[6],2)
  assert.deepEqual([...batch.nodes.slice(8,12)],[10,20,120,80])
  assert.equal(all.nodes[4999*8+6],0)
})
