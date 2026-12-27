// node --test web/ui/placement.test.mjs
import test from 'node:test'
import '../../tests/env.mjs'
import assert from 'node:assert/strict'
import { Camera, curve } from './geometry.js'
import { chrome } from './chrome.js'
import { documentMenuItems } from './menu-items.js'
import { canvasMenuItems } from './menu-items.js'
import { attachPlacement, placeSelection, selectionBounds, placeArrangement } from './placement.js'

const box = (x,y,width,height)=>({x,y,width,height})
const uiSize = {width:200,height:40}
const desktop = {w:1320,h:840}
const camera = new Camera()
const toolbar = [
  box(22,20,230,48),box(1080,20,218,48),
  box(298,767,724,48),box(1108,767,190,48),
]
function separate(a,b){
  return a.x+a.width<=b.x || b.x+b.width<=a.x || a.y+a.height<=b.y || b.y+b.height<=a.y
}

test('单选操作栏位于对象上沿，随平移缩放保持 14 像素空隙和固定尺寸',()=>{
  const c = new Camera(), target = box(320,230,220,150)
  const initial = placeSelection(target,c,desktop,uiSize,toolbar)
  assert.deepEqual(initial,box(330,176,200,40))
  c.x=75;c.y=35
  c.zoom({x:430,y:250},1.6,true)
  const later = placeSelection(target,c,desktop,uiSize,toolbar)
  assert.equal(later.x+later.width/2,c.screen({x:430,y:230}).x)
  assert.equal(later.y+later.height+14,c.screen(target).y)
  assert.equal(later.height,initial.height)
  assert.equal(later.width,initial.width)
})

test('折叠组、多选、旋转图形和笔迹以可见内容的联合边界定位',()=>{
  const group = {...box(100,240,220,370),id:'g'}
  const picture = {...box(410,115,120,60),id:'p',excalidraw:{angle:Math.PI/2}}
  const hidden = {...box(5,-450,100,250),id:'hidden'}
  const stroke = {id:'pen',...box(48,66,107,35)}
  const s={
    selected:new Set(['g']),selectedInk:new Set(),hidden:new Map([['hidden','g']]),
    strokes:[stroke],display:n=>n===group?{...n,height:40}:n,
  }
  const view={resolve:id=>[group,picture,hidden].find(n=>n.id===id),ink:{bounds:n=>n}}
  assert.deepEqual(selectionBounds(s,view),box(100,240,220,40))
  s.selected.add('p');s.selected.add('hidden')
  assert.deepEqual(selectionBounds(s,view),box(100,85,400,195))
  s.selectedInk.add('pen')
  assert.deepEqual(selectionBounds(s,view),box(48,66,452,214))
  s.selected.clear()
  assert.deepEqual(selectionBounds(s,view),box(48,66,107,35))
})

test('连线按贝塞尔中点定位，重连时跟随新端点和吸附目标',()=>{
  const edge={id:'wire',label:'指向'}
  const a=box(100,154,120,110), b=box(610,233,140,310), c=box(210,280,120,60)
  const s={edge:'wire',edges:[edge],display:n=>n}
  const view={getCurve:()=>curve(a,b,'right','top'),resolve:id=>id==='a'?a:c}
  const check=({mid,p,q})=>{
    const area=selectionBounds(s,view)
    assert.equal(area.x,mid.x)
    assert.equal(area.y+11,mid.y)
    assert.deepEqual(area.ports,[p,q])
    const pos=placeSelection(area,camera,desktop,uiSize,toolbar)
    assert.equal(pos.x+pos.width/2,mid.x)
    assert.ok(mid.y-pos.y-pos.height>=25 && mid.y-pos.y-pos.height<=36)
    for(const port of [p,q])assert.ok(separate(pos,box(port.x-10,port.y-10,20,20)))
  }
  check(curve(a,b,'right','top'))
  s.gesture={kind:'wire',edge,fixed:'a',side:'right',end:'to',to:{x:410,y:210}}
  check(curve(a,box(410,210,0,0),'right'))
  s.gesture.magnet={id:'c',side:'top'}
  check(curve(a,c,'right','top'))
})

test('短斜线的两端都能拖拽，菜单只移到端点外，不远离中点',()=>{
  const edge={id:'short',label:'转场'}
  const state={edge:edge.id,edges:[edge]}
  const mid={x:875,y:518}
  for(const sign of [-1,1]) {
    const p={x:824,y:518+35*sign},q={x:929,y:518-33*sign}
    const area=selectionBounds(state,{getCurve:()=>({mid,p,q})})
    const placed=placeSelection(area,camera,desktop,{width:169,height:39},toolbar)
    const gap=Math.min(p.y,q.y)-(placed.y+placed.height)
    assert.ok(gap>=10&&gap<=16)
    assert.equal(placed.x+placed.width/2,mid.x)
    for(const port of [p,q])assert.ok(separate(placed,box(port.x-10,port.y-10,20,20)))
  }
})

test('端点在菜单左右之外时不抬高，缩放后按屏幕像素避让',()=>{
  const edge={id:'wide',label:'连线'}
  const mid={x:600,y:400},p={x:320,y:480},q={x:880,y:320}
  const area=selectionBounds({edge:edge.id,edges:[edge]},{getCurve:()=>({mid,p,q})})
  const cam=new Camera()
  const wide=placeSelection(area,cam,desktop,uiSize,toolbar)
  assert.equal(wide.y+wide.height,375)
  cam.zoom(mid,.25,true)
  const narrow=placeSelection(area,cam,desktop,uiSize,toolbar)
  const gap=cam.screen(q).y-(narrow.y+narrow.height)
  assert.ok(gap>=10&&gap<=16)
  assert.equal(narrow.x+narrow.width/2,mid.x)
})

test('靠近边缘时避开文档、保存、绘图和缩放工具；对象离开视口后不显示',()=>{
  const cases=[
    box(12,116,160,140),box(1100,110,190,160),box(330,-500,300,730),
    box(-35,475,76,130),box(1220,692,250,190),box(330,752,600,210),
    box(480,-200,300,1100),box(1250,42,95,790)
  ]
  for(const target of cases){
    const placed=placeSelection(target,camera,desktop,uiSize,toolbar)
    assert.ok(placed)
    assert.ok(placed.x>=8 && placed.y>=8)
    assert.ok(placed.x+placed.width<=desktop.w-8)
    assert.ok(placed.y+placed.height<=desktop.h-8)
    assert.ok([...toolbar,target].every(r=>separate(r,placed)))
  }
  assert.equal(placeSelection(box(1800,245,80,60),camera,desktop,uiSize,toolbar),null)
})

test('窄屏裁剪到可滚动宽度，超大选区仍可操作',()=>{
  const viewport={w:186,h:480}
  const blockers=[box(9,10,82,46),box(96,10,80,46),box(14,420,158,46),box(9,364,168,42)]
  const placed=placeSelection(box(10,80,170,135),camera,viewport,uiSize,blockers)
  assert.deepEqual(placed,box(8,229,170,40))
  const huge=placeSelection(box(-200,-100,900,900),camera,viewport,uiSize,blockers)
  assert.ok(huge&&blockers.every(r=>separate(huge,r)))
})

test('尺寸变化后缓存浮栏边界，连续 120 帧只更新 transform，不读取布局',()=>{
  let measure,reads=0,disconnected=false,lookups=0
  const ResizeObserver=class{
    constructor(fn){measure=fn}
    observe(){}
    disconnect(){disconnected=true}
  }
  const element=(left,top,width,height)=>({
    style:{},clientWidth:width,clientHeight:height,
    getBoundingClientRect(){reads++;return {left,top,width,height}},
  })
  const frame=element(36,41,1320,840)
  frame.ownerDocument={defaultView:{ResizeObserver}}
  const control=element(0,0,200,40)
  const dock=attachPlacement(frame,control,[element(58,61,245,48)])
  const state={...desktop,camera:new Camera(),selected:new Set(['a']),selectedInk:new Set(),hidden:new Map(),display:n=>n}
  const view={resolve:()=>{lookups++;return box(320,230,220,150)}}
  dock.place(state,view)
  measure()
  const initialReads=reads
  for(let n=1;n<=120;n++) {
    state.camera.x=n
    dock.place(state,view)
  }
  assert.equal(control.style.transform,'translate3d(450px,176px,0)')
  assert.equal(reads,initialReads)
  assert.equal(lookups,1)
  dock.invalidate()
  dock.place(state,view)
  assert.equal(lookups,2)
  dock.destroy()
  assert.ok(disconnected)
})

function mountControls(settings) {
  const all=[],calls=[]
  const doc={defaultView:{ResizeObserver:class{observe(){}disconnect(){}}}}
  function create(){
    const el={ownerDocument:doc,style:{setProperty(){}},dataset:{},classList:{toggle(){},add(){},remove(){}},
      appendChild(){},append(){},remove(){},setAttribute(){},addEventListener(){},removeEventListener(){},focus(){},blur(){}}
    all.push(el)
    return el
  }
  doc.createElement=doc.createElementNS=create
  const root=create()
  const ui=chrome(root,(...args)=>calls.push(args),false,false,settings)
  const find=key=>all.find(el=>el.dataset.action===key)
  const update=values=>ui.update({title:'测试',format:'canvas',zoom:1,selection:1,selectedNodes:1,selectedInk:0,...values})
  return {ui,find,update,all,calls}
}
test('菜单派发公式、Mermaid、PDF 页面命令，选中可编辑的附件才展示编辑按钮',()=>{
  const {ui,find,calls}=mountControls()
  const docItems=documentMenuItems({},(key)=>calls.push([key]))
  const insertSub=docItems.find(item=>item?.title==='插入')?.submenu||[]
  const embedSub=insertSub.find(item=>item?.title==='嵌入对象')?.submenu||[]
  for(const label of ['LaTeX 公式','Mermaid 图表','PDF 页面']){
    const entry=embedSub.find(item=>item?.title===label)
    assert.ok(entry,`插入 -> 嵌入对象子菜单应包含 ${label}`)
    entry.run()
  }
  assert.deepEqual(calls,[['formula'],['mermaid'],['pdf']])
  function editable(target) {
    ui.update({target,selection:1,selectedNodes:1,title:'测试',format:'canvas',zoom:1})
    return !find('edit').hidden
  }
  assert.ok(editable({type:'file',file:'讲义.PDF'}))
  assert.ok(editable({type:'file',file:'论文.pdf#page=2'}))
  assert.ok(editable({type:'file',runeEmbed:{type:'mermaid'}}))
  assert.ok(!editable({type:'file',file:'风景.png'}))
  ui.destroy()
})

test('排列浮层在选区两侧择空停靠，窄窗缩短滚动区且避开操作栏',()=>{
  const scenarios=[
    [desktop,toolbar,box(440,138,430,564),'right'],
    [desktop,toolbar,box(887,202,320,324),'left'],
    [{w:340,h:520},[box(9,10,110,46),box(181,10,150,46),box(14,461,312,46),box(143,406,187,46)],box(34,190,280,120),'narrow']
  ]
  for(const [vp,blocks,target,side] of scenarios){
    const anchor=placeSelection(target,camera,vp,{width:234,height:40},blocks)
    const panel=placeArrangement(target,anchor,vp,blocks)
    assert.ok(panel)
    assert.ok(panel.x>=8&&panel.y>=8)
    assert.ok(panel.x+panel.width<=vp.w-8&&panel.y+panel.height<=vp.h-8)
    assert.ok([anchor,...blocks].every(r=>separate(r,panel)))
    if(side==='right')assert.ok(panel.x>=target.x+target.width)
    if(side==='left')assert.ok(panel.x+panel.width<=target.x)
    if(side==='narrow')assert.ok(panel.height>=140)
  }
  assert.equal(placeArrangement(null,null,desktop,toolbar),null)
})

test('单组与多选可打开排列，普通单选、连线和编辑态隐藏，选择变化时关闭',()=>{
  const {ui,find,update,all}=mountControls()
  const open=find('arrange')
  for(const row of [{target:{type:'text'}},{edge:{}},{selection:0},{selection:2,editing:true}]){
    update(row)
    assert.ok(open.hidden)
  }
  update({selection:2,selectedInk:2,selectedNodes:0})
  assert.ok(!open.hidden)
  const live={...desktop,camera,selected:new Set(),selectedInk:new Set(['pen1','pen2']),strokes:[]}
  const view={ink:{bounds:r=>r}}
  ui.place(live,view)
  open.onclick()
  assert.equal(ui.opened,'arrange')
  live.selectedInk=new Set(['pen1','pen3'])
  ui.place(live,view)
  assert.equal(ui.opened,'')
  update({selectedGroups:1,target:{type:'group',id:'g'}})
  open.onclick()
  const panel=all.find(el=>el.className?.includes('rc-arrange'))
  assert.equal(panel.hidden,false)
  panel.onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}})
  assert.equal(ui.opened,'')
  assert.ok(panel.hidden)
  ui.toggle('arrange')
  ui.toggle('palette')
  assert.ok(panel.hidden)
  ui.destroy()
})

test('22 项排列命令携带完整参数，单组另有选择内容和解组入口',()=>{
  const {ui,find,update,calls}=mountControls()
  update({target:{id:'group',type:'group'},selectedGroups:1})
  const modes=['left','center-x','right','top','center-y','bottom','distribute-x','distribute-y','row','column',
    'grid','masonry','circle','flow-right','flow-down','same-width','same-height','same-size','fit','justify-x','justify-y','optimize']
  for(const mode of modes){
    find('arrange').onclick()
    const control=find('arrange-'+mode)
    assert.ok(control&&!control.disabled,mode)
    control.onclick()
    assert.deepEqual(calls.at(-1),['arrange',{mode,gap:24,padding:24,columns:0,fit:true,order:'visual'}])
    assert.equal(ui.opened,'')
  }
  for(const key of ['ungroup','select-contents']){
    ui.toggle('arrange')
    find(key).onclick()
    assert.deepEqual(calls.at(-1),[key])
  }
  ui.destroy()
})

test('排列使用全局偏好，步进与手动输入限制范围，修改过的字段优先于后续全局偏好',()=>{
  const {ui,find,update,calls}=mountControls()
  const group={target:{type:'group',id:'g'},selectedGroups:1}
  update({...group,preferences:{gap:32,padding:40,order:'reverse',columns:4,fit:false}})
  ui.toggle('arrange')
  find('arrange-grid').onclick()
  assert.deepEqual(calls.at(-1)[1],{mode:'grid',gap:32,padding:40,order:'reverse',columns:4,fit:false})
  ui.toggle('arrange')
  find('arrange-gap-more').onclick()
  find('arrange-order-layer').onclick()
  find('arrange-fit-toggle').onclick()
  find('arrange-columns').value='999'
  find('arrange-columns').onchange()
  update({...group,preferences:{gap:64,padding:60,order:'visual',columns:0,fit:false}})
  find('arrange-masonry').onclick()
  assert.deepEqual(calls.at(-1)[1],{mode:'masonry',gap:36,padding:60,order:'layer',columns:100,fit:true})
  assert.deepEqual(ui.arrangeOptions(),{gap:36,padding:60,order:'layer',columns:100,fit:true})
  ui.toggle('arrange')
  find('arrange-padding').value='-10'
  find('arrange-padding').onchange()
  find('arrange-row').onclick()
  assert.equal(calls.at(-1)[1].padding,0)
  ui.destroy()
})

test('快速设置重置会清除当前排列覆盖值，切换文档重新使用全局设置',()=>{
  const {ui,find,update}=mountControls({reset(){}})
  const group={target:{id:'g',type:'group'},selectedGroups:1,preferences:{gap:42}}
  update(group)
  ui.toggle('arrange')
  find('arrange-gap-more').onclick()
  assert.equal(ui.arrangeOptions().gap,46)
  ui.toggle('settings')
  find('settings-reset').onclick()
  update(group)
  assert.equal(ui.arrangeOptions().gap,42)
  ui.toggle('arrange')
  find('arrange-gap-less').onclick()
  assert.equal(ui.arrangeOptions().gap,38)
  update({...group,title:'其他画布'})
  assert.equal(ui.arrangeOptions().gap,42)
  ui.destroy()
})

test('齿轮与调色、文档和排列互斥，当前设置与全局动作传入宿主',()=>{
  const events=[]
  const {ui,find,all,update}=mountControls({
    change:patch=>events.push(patch),
    reset:()=>events.push('reset'),
    global:()=>events.push('global'),
  })
  update({target:{id:'g',type:'group'},selectedGroups:1,preferences:{gridSize:36,gridSnap:false}})
  const pane=all.find(el=>el.className?.includes('rc-quick-settings'))
  assert.equal(find('settings-gridSize').value,'36')
  assert.ok(pane.hidden)
  for(const key of ['palette','menu','arrange']){
    ui.toggle(key)
    find('settings').onclick()
    assert.equal(ui.opened,'settings')
    assert.ok(!pane.hidden)
    ui.toggle(key)
    assert.ok(pane.hidden)
    ui.toggle('')
  }
  ui.toggle('settings')
  find('settings-gridSnap').onclick()
  find('settings-reset').onclick()
  find('settings-global').onclick()
  assert.deepEqual(events,[{gridSnap:true},'reset','global'])
  assert.equal(ui.opened,'')
  assert.ok(pane.hidden)
  ui.destroy()
})

test('顶栏保存按钮不显示文字标签；菜单按子菜单合并公共项并为单选文件卡提供定位入口',()=>{
  const {ui,all}=mountControls()
  assert.equal(all.some(el=>el.className==='rc-save-label'),false)
  ui.destroy()

  const invoked=[]
  const blank=canvasMenuItems({count:0,groups:0,canPaste:false,vault:true,canReveal:true},(k,v)=>invoked.push([k,v]))
  const insertGroup=blank.find(item=>item?.title==='插入')
  assert.ok(Array.isArray(insertGroup?.submenu))
  assert.ok(insertGroup.submenu.some(item=>item?.title==='LaTeX 公式'))
  assert.ok(insertGroup.submenu.some(item=>item?.title==='Mermaid 图表'))

  const fileCard=canvasMenuItems({
    count:1,groups:0,canEdit:true,vault:true,canReveal:true,
    target:{type:'file',file:'资料/笔记.md'},
  },(k,v)=>invoked.push([k,v]))
  const reveal=fileCard.find(item=>item?.title==='在文件列表中显示')
  assert.ok(reveal)
  reveal.run()
  assert.deepEqual(invoked,[['reveal-file','资料/笔记.md']])
  const layerGroup=fileCard.find(item=>item?.title==='层级')
  assert.deepEqual(layerGroup?.submenu.map(i=>i.title),['移到最上层','移到最下层'])
})
