import test from 'node:test'
import assert from 'node:assert/strict'
import { contextPosition, showContextMenu } from './context-menu.js'
import { documentMenuItems } from './menu-items.js'

class Element extends EventTarget {
  children=[]
  dataset={}
  attrs={}
  style={}
  scrollTop=0
  constructor(doc,name){
    super()
    this.ownerDocument=doc
    this.tagName=name
  }
  get childElementCount(){return this.children.length}
  get clientWidth(){return this.tagName==='root'?500:226}
  get clientHeight(){return this.tagName==='root'?340:120}
  get offsetWidth(){return this.clientWidth}
  get offsetHeight(){return this.tagName==='button'?32:this.clientHeight}
  get offsetTop(){return this.parent.children.indexOf(this)*32}
  append(...nodes){for(const n of nodes)this.appendChild(n)}
  appendChild(node){node.parent=this;this.children.push(node)}
  setAttribute(name,value){this.attrs[name]=String(value)}
  contains(node){return this===node || this.children.some(child=>child.contains(node))}
  remove(){
    if(!this.parent)return
    this.parent.children=this.parent.children.filter(item=>item!==this)
    this.parent=null
  }
  getBoundingClientRect(){return {left:70,top:40,width:1000,height:680}}
  focus(){this.ownerDocument.activeElement=this}
  click(){if(!this.disabled)this.onclick?.({stopPropagation(){}})}
}
function setup(){
  const doc=Object.assign(new EventTarget(),{defaultView:Object.assign(new EventTarget(),{AbortController})})
  doc.createElement=name=>new Element(doc,name)
  doc.createElementNS=(_,name)=>doc.createElement(name)
  const root=doc.createElement('root')
  const actions=[],events=[]
  const action=(title,icon,extra)=>({title,icon,run:()=>actions.push(title),...extra})
  const event={clientX:1000,clientY:680,preventDefault(){events.push('prevented')}}
  const items=[null,action('编辑','pencil'),null,null,action('粘贴','clipboard-paste',{disabled:true}),
    action('复制','copy'),action('组合','group'),action('删除','trash-2',{danger:true}),null]
  function open(signal){
    root.focus()
    const close=showContextMenu(root,event,items,signal)
    const menu=root.children.at(-1)
    const key=(key,opts={})=>menu.onkeydown({key,stopPropagation(){},preventDefault(){},...opts})
    return {close,menu,key}
  }
  return {root,doc,action,event,items,actions,events,open}
}

test('Windows 右键松开后的原生菜单事件不能立即关闭刚打开的菜单',()=>{
  const {root,doc}=setup()
  const click={button:2,clientX:253,clientY:127,timeStamp:0}
  const show=showContextMenu(root,click,[{title:'新建卡片',run(){}}])
  const fired=new Event('contextmenu',{cancelable:true})
  Object.defineProperties(fired,{clientX:{value:253},clientY:{value:127},timeStamp:{value:77}})
  doc.dispatchEvent(fired)
  assert.ok(fired.defaultPrevented)
  assert.equal(root.children.length,1)
  doc.dispatchEvent(new Event('pointerdown'))
  assert.equal(root.children.length,0)
  show()
})

test('右键菜单按画布内的缩放和偏移计算局部坐标，贴边时向左或向上展开',()=>{
  const {menu,close}=setup().open()
  assert.equal(menu.style.left,'236px')
  assert.equal(menu.style.top,'197px')
  assert.deepEqual(contextPosition({x:20,y:56},{width:600,height:400},{width:226,height:120}),{x:23,y:59})
  assert.deepEqual(contextPosition({x:80,y:65},{width:130,height:140},{width:114,height:124}),{x:8,y:8})
  close()
})

test('保留连续分区、中文标题和图标，跳过禁用项，方向键循环，Enter 与空格只触发一次',()=>{
  const {doc,root,events,actions,open}=setup()
  const {menu,key}=open()
  assert.deepEqual(events,['prevented'])
  assert.equal(menu.attrs.role,'menu')
  assert.equal(menu.children.filter(row=>row.attrs.role==='separator').length,1)
  const rows=menu.children.filter(row=>row.attrs.role==='menuitem')
  assert.equal(rows[1].disabled,true)
  assert.equal(rows.at(-1).dataset.danger,'true')
  assert.equal(rows[0].children[1].textContent,'编辑')
  assert.equal(doc.activeElement,rows[0])
  key('ArrowDown')
  assert.equal(doc.activeElement,rows[2])
  key('ArrowUp')
  key('ArrowUp')
  assert.equal(doc.activeElement,rows.at(-1))
  assert.ok(menu.scrollTop>0)
  key('Home')
  assert.equal(menu.scrollTop,0)
  key('End')
  key('Enter',{repeat:true})
  assert.equal(actions.length,0)
  key('Enter')
  assert.deepEqual(actions,['删除'])
  assert.equal(root.children.length,0)
  assert.equal(doc.activeElement,root)
  rows.at(-1).click()
  assert.equal(actions.length,1)
  open().key(' ')
  assert.deepEqual(actions,['删除','编辑'])
})

test('Esc、外部事件、宿主切换、视图销毁和重复关闭均清理菜单',()=>{
  const {events,root,doc,actions,open}=setup()
  open().key('Escape')
  assert.equal(root.children.length,0)
  for(const kind of ['pointerdown','click','contextmenu','focusin','wheel']){
    open()
    doc.dispatchEvent(new Event(kind))
    assert.equal(root.children.length,0)
  }
  for(const kind of ['blur','resize','pagehide']){
    open()
    doc.defaultView.dispatchEvent(new Event(kind))
    assert.equal(root.children.length,0)
  }
  const inside=open()
  const pointer=new Event('pointerdown')
  pointer.composedPath=()=>[inside.menu.children[0],inside.menu,root]
  doc.dispatchEvent(pointer)
  assert.equal(root.children[0],inside.menu)
  doc.hidden=true
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(root.children.length,0)
  doc.hidden=false
  const previous=open()
  const lifecycle=new AbortController()
  const current=open(lifecycle.signal)
  assert.equal(root.children.length,1)
  previous.close()
  previous.close.hide()
  assert.equal(root.children[0],current.menu)
  lifecycle.abort()
  assert.equal(root.children.length,0)
  const closed=open(lifecycle.signal)
  closed.close.hide()
  assert.equal(root.children.length,0)
  assert.equal(events.length,13)
  assert.equal(actions.length,0)
})

test('所有约定图标均落为 SVG 路径，外部文字不解析成 HTML，空菜单不拦截后续操作',()=>{
  const {root,action,event}=setup()
  const keys=['file-plus-2','square-dashed','link','image','sigma','workflow','file-text','clipboard-paste','scan',
    'maximize','settings','pencil','copy','copy-plus','group','ungroup','layout-grid','list-checks','palette',
    'bring-to-front','send-to-back','trash-2','arrow-left','arrow-right','plus','layers','folder-search','database']
  const raw='<b>标题</b>'
  const close=showContextMenu(root,event,keys.map(icon=>action(raw,icon)))
  for(const button of root.children[0].children){
    assert.ok(button.children[0].children[0].attrs.d.length>0)
    assert.equal(button.children[1].textContent,raw)
  }
  close.hide()
  showContextMenu(root,event,[null])
  assert.equal(root.children.length,0)
})

test('共享菜单支持子菜单展开、键盘左右返回与触发关闭全部层级',()=>{
  const {root,doc,action,event,actions}=setup()
  const close=showContextMenu(root,event,[
    action('新建卡片','file-plus-2'),
    {title:'插入',icon:'plus',submenu:[
      action('LaTeX 公式','sigma'),
      null,
      action('Mermaid 图表','workflow'),
    ]},
  ])
  const main=root.children[0]
  assert.equal(root.children.length,1)
  const trigger=main.children[1]
  assert.equal(trigger.attrs['aria-haspopup'],'menu')
  assert.equal(trigger.attrs['aria-expanded'],'false')
  main.onkeydown({key:'ArrowDown',stopPropagation(){},preventDefault(){}})
  main.onkeydown({key:'ArrowRight',stopPropagation(){},preventDefault(){}})
  assert.equal(root.children.length,2)
  assert.equal(trigger.attrs['aria-expanded'],'true')
  const sub=root.children[1]
  assert.equal(doc.activeElement,sub.children[0])
  sub.onkeydown({key:'ArrowLeft',stopPropagation(){},preventDefault(){}})
  assert.equal(root.children.length,1)
  assert.equal(trigger.attrs['aria-expanded'],'false')
  assert.equal(doc.activeElement,trigger)
  trigger.click()
  assert.equal(root.children.length,2)
  const reopened=root.children[1]
  reopened.onkeydown({key:'ArrowDown',stopPropagation(){},preventDefault(){}})
  reopened.onkeydown({key:'Enter',stopPropagation(){},preventDefault(){}})
  assert.deepEqual(actions,['Mermaid 图表'])
  assert.equal(root.children.length,0)
  close()
})

test('左上角文档菜单采用多级级联结构，支持三级展开、层级 zIndex、逐级返回与悬停防误关',()=>{
  const {root,doc,event}=setup()
  const invoked=[]
  const timers=new Map()
  let nextTimer=1
  doc.defaultView.setTimeout=(fn,ms)=>{const id=nextTimer++;timers.set(id,{fn,ms});return id}
  doc.defaultView.clearTimeout=id=>{timers.delete(id)}
  const items=documentMenuItems({
    vault:true,
    canCreateNote:true,
    canReveal:true,
    canPackage:true,
    hasHistory:true,
    hasGlobalSettings:true,
    externalViews:[{title:'用原生白板打开',icon:'layout-grid',run:()=>invoked.push('ext')}],
  },(key,val)=>invoked.push([key,val]))

  // 一级菜单应精炼为 5 个级联分组 + 设置 + 帮助
  const topGroups=items.filter(i=>i&&Array.isArray(i.submenu)).map(i=>i.title)
  assert.deepEqual(topGroups,['文件','插入','导出与另存为','视图与面板','画布工具'])

  const close=showContextMenu(root,event,items)
  const level0=root.children[0]
  assert.equal(level0.style.zIndex,'18')

  // 点击「插入 ▸」展开二级，再点击「嵌入对象 ▸」展开三级
  const insertBtn=level0.children.find(c=>c.attrs?.['aria-label']==='插入')
  insertBtn.click()
  assert.equal(root.children.length,2)
  const level1=root.children[1]
  assert.equal(level1.style.zIndex,'19')
  const embedBtn=level1.children.find(c=>c.attrs?.['aria-label']==='嵌入对象')
  embedBtn.click()
  assert.equal(root.children.length,3)
  const level2=root.children[2]
  assert.equal(level2.style.zIndex,'20')

  // 鼠标移过二级普通项触发延迟关闭，但立刻移入三级面板时应取消关闭（悬停防误关）
  const noteBtn=level1.children.find(c=>c.attrs?.['aria-label']?.startsWith('新建文本卡片'))
  noteBtn.onpointermove({pointerType:'mouse'})
  assert.equal(root.children.length,3)
  assert.ok(timers.size>=1)
  level2.onpointerenter()
  assert.equal(timers.size,0)
  assert.equal(root.children.length,3)

  // 点击三级「Mermaid 图表」执行并关闭全部三层菜单
  const mermaidBtn=level2.children.find(c=>c.attrs?.['aria-label']==='Mermaid 图表')
  mermaidBtn.click()
  assert.deepEqual(invoked,[['mermaid',undefined]])
  assert.equal(root.children.length,0)
  close()
})
