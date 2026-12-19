import test from 'node:test'
import assert from 'node:assert/strict'
import {planMedia} from '../web/ui/media-plan.js'
import {createRuneFrame} from '../web/ui/rune-frame.js'

const image=(id,x,y=0)=>({id,x,y,width:80,height:45,type:'file',file:id+'.png'})
const video=(id,x)=>({...image(id,x),file:'loop.mp4'})
const hidden=new Map()

test('视频在图片之间也能合批，静音预览只在相同路径重复出现时共享',()=>{
  const nodes=[image('a',0),video('v1',100),image('b',200),video('v2',300)]
  const p=planMedia(nodes,hidden,2)
  assert.deepEqual(p.pictures.map(n=>n.id),['a','b'])
  assert.deepEqual(p.others.map(n=>n.id),['v1','v2'])
  assert.deepEqual([...p.repeated],['loop.mp4'])
  assert.equal(p.mediaOnly,true)
  const collapsed=planMedia(nodes,new Map([['v1','g']]),2)
  assert.equal(collapsed.repeated.size,0)
})

test('重叠的上层图片和旋转图片保留层级，Rune 只提交批次以外节点',()=>{
  const nodes=[image('a',0),video('v',100),image('over',135),image('chain',200),
    image('b',320),{...image('rotated',420),excalidraw:{angle:.25}}]
  const p=planMedia(nodes,hidden,2)
  assert.equal(p.mediaOnly,false)
  assert.deepEqual(p.pictures.map(n=>n.id),['a','b'])
  assert.deepEqual(p.others.map(n=>n.id),['v','over','chain','rotated'])
  const s={surfaceNodes:p.others,w:700,h:300,hidden,selected:new Set(),imagesBatched:true,edges:[],
    camera:{x:0,y:0,z:1},display:n=>n,get nodes(){throw Error('相机帧不可重新扫描图集')}}
  const packed=createRuneFrame(s,{})
  assert.equal(packed.nodes.length,4*8)
  assert.equal(packed.nodes[8],135)
})

test('图层不可跨越缺少坐标的卡片，未达合批条件保留完整节点',()=>{
  const nodes=[image('a',0),{id:'n',type:'text',text:'说明'},image('b',220)]
  const p=planMedia(nodes,hidden,2)
  assert.equal(p.pictures.length,0)
  assert.equal(p.others,nodes)
  assert.equal(p.mediaOnly,false)
})

test('互不重叠的大量分散文本与图片穿插摆放时全部安全合批',()=>{
  const nodes=[]
  for(let i=0;i<50;i++){
    nodes.push({id:'t'+i,type:'text',text:'笔记',x:(i%10)*400,y:Math.floor(i/10)*300,width:160,height:90})
  }
  for(let i=0;i<600;i++){
    nodes.push(image('p'+i,(i%30)*120,2000+Math.floor(i/30)*80))
  }
  // 穿插额外文本到图片后面，坐标也不相交
  nodes.push({id:'tail',type:'text',text:'尾部说明',x:-500,y:0,width:180,height:100})
  const p=planMedia(nodes,hidden,256)
  assert.equal(p.pictures.length,600)
  assert.equal(p.others.length,51)
  assert.equal(p.mediaOnly,false)
})

test('文本卡片压在底层图片上方或位于图片下方重叠时，均准确撤回重叠图片保 z-order',()=>{
  const text=(id,x,y)=>({id,type:'text',text:'卡',x,y,width:120,height:80})
  const nodes=[
    image('underText',0),
    image('free1',300),
    text('cover',40,0), // 压在 underText 上方
    image('overText',90), // 压在 cover 上方
    image('free2',500),
  ]
  const p=planMedia(nodes,hidden,2)
  assert.deepEqual(p.pictures.map(n=>n.id),['free1','free2'])
  assert.deepEqual(p.others.map(n=>n.id),['underText','cover','overText'])
})

test('无背景分组内的图片可合批，仅压在顶部标题栏上的图片留在原层',()=>{
  const nodes=[
    {id:'g',type:'group',x:0,y:0,width:1000,height:600,label:'素材库'},
    {...image('titleHit',20),y:10},
    {...image('body1',20),y:80},
    {...image('body2',140),y:80},
  ]
  const p=planMedia(nodes,hidden,2)
  assert.deepEqual(p.pictures.map(n=>n.id),['body1','body2'])
  assert.deepEqual(p.others.map(n=>n.id),['g','titleHit'])
})
