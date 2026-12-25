import { defaults, normalizePreferences } from '../preferences.js'

// 排列弹层仅维护控件偏好。选中对象和实际几何由宿主提交给同一套 WASM 操作。
const modes = {
  left:['左对齐','M4 3V21 M8 6H20V10H8Z M8 14H15V18H8Z','Ctrl+Shift+←'],
  'center-x':['水平居中','M12 2V5M12 10V14M12 19V22 M4 5H20V10H4Z M7 14H17V19H7Z'],
  right:['右对齐','M20 3V21 M4 6H16V10H4Z M9 14H16V18H9Z','Ctrl+Shift+→'],
  top:['顶对齐','M3 4H21 M6 8H10V20H6Z M14 8H18V15H14Z','Ctrl+Shift+↑'],
  'center-y':['垂直居中','M2 12H5M10 12H14M19 12H22 M5 4H10V20H5Z M14 7H19V17H14Z'],
  bottom:['底对齐','M3 20H21 M6 4H10V16H6Z M14 9H18V16H14Z','Ctrl+Shift+↓'],
  'distribute-x':['水平等距','M2 4V20M22 4V20 M6 7H10V17H6Z M14 7H18V17H14Z','Alt+H'],
  'distribute-y':['垂直等距','M4 2H20M4 22H20 M7 6H17V10H7Z M7 14H17V18H7Z','Alt+V'],
  'same-width':['同宽','M4 4H20V9H4Z M4 15H20V20H4Z M4 9V15M20 9V15'],
  'same-height':['同高','M4 4H9V20H4Z M15 4H20V20H15Z M9 4H15M9 20H15'],
  'same-size':['同尺寸','M2 8H10V16H2Z M14 8H22V16H14Z M10 11H14M10 13H14'],
  'justify-x':['铺满宽度','M2 4V20M22 4V20 M5 12H19M8 9L5 12L8 15 M16 9L19 12L16 15'],
  'justify-y':['铺满高度','M4 2H20M4 22H20 M12 5V19M9 8L12 5L15 8 M9 16L12 19L15 16'],
  row:['横排','M2 7H6V17H2Z M10 7H14V17H10Z M18 7H22V17H18Z'],
  column:['竖排','M7 2H17V6H7Z M7 10H17V14H7Z M7 18H17V22H7Z'],
  grid:['网格','M3 3H10V10H3Z M14 3H21V10H14Z M3 14H10V21H3Z M14 14H21V21H14Z'],
  masonry:['瀑布流','M3 3H10V13H3Z M14 3H21V8H14Z M3 17H10V21H3Z M14 12H21V21H14Z'],
  circle:['环形','M10 2H14V6H10Z M10 18H14V22H10Z M2 10H6V14H2Z M18 10H22V14H18Z M7 5Q5 6 5 7 M17 5Q19 6 19 7 M5 17Q6 19 7 19 M17 19Q19 18 19 17'],
  'flow-right':['向右流程','M2 9H8V15H2Z M16 3H22V9H16Z M16 15H22V21H16Z M8 12H12V6H16M12 12V18H16'],
  'flow-down':['向下流程','M9 2H15V8H9Z M3 16H9V22H3Z M15 16H21V22H15Z M12 8V12H6V16 M12 12H18V16'],
  fit:['适配组框','M3 9V3H9 M15 3H21V9 M3 15V21H9 M15 21H21V15 M7 7H17V17H7Z'],
  optimize:['优化布局','M12 3L13.9 8.1L19 10L13.9 11.9L12 17L10.1 11.9L5 10L10.1 8.1Z M19 15L19.8 17.2L22 18L19.8 18.8L19 21L18.2 18.8L16 18L18.2 17.2Z M5 3L5.6 4.4L7 5L5.6 5.6L5 7L4.4 5.6L3 5L4.4 4.4Z']
}

const orderLabels = [['visual','按位置'],['layer','按图层'],['reverse','反向']]

export function canArrange(state) {
  return !state.editing && !state.edge && (state.selection>=2 ||
    state.selection===1 && (state.selectedGroups===1 || state.target?.type==='group'))
}

export function createArrangement(root, dispatch, close, {append, icon, svg}) {
  const doc=root.ownerDocument
  const element=append(root,'rc-chrome rc-arrange')
  element.dataset.interactive=''
  element.tabIndex=-1
  element.hidden=true
  element.setAttribute('role','dialog')
  element.setAttribute('aria-label','排列与布局')
  const controls = new Map()
  const options={gap:defaults.gap,padding:defaults.padding,columns:defaults.columns,fit:defaults.fit,order:defaults.order}
  const local=new Set(), apply={}
  let caption, header, fitSwitch, footer, groupControls, info, selection, documentKey
  function button(parent,key,name,style,onclick) {
    const b=append(parent,'rc-ar-button '+style,null,'button')
    b.type='button'
    b.setAttribute('aria-label',name)
    b.dataset.action=key
    b.title=name
    b.onclick=onclick
    controls.set(key,b)
    return b
  }
  function command(key,value) {
    close(true)
    if(value===undefined)dispatch(key)
    else dispatch(key,value)
  }
  function action(parent,mode,style='') {
    const [name,path,hotkey]=modes[mode]
    const b=button(parent,'arrange-'+mode,name,style,()=>command('arrange',{mode,...options}))
    if(hotkey)b.title=name+' · '+hotkey
    const glyph=svg(doc,'svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.65,'stroke-linejoin':'round','stroke-linecap':'round','aria-hidden':true})
    glyph.append(svg(doc,'path',{d:path}))
    b.append(glyph)
    if(style!=='rc-ar-icon')append(b,'rc-ar-label',name,'span')
    return b
  }

  function stepper(parent,key,name,step,limit) {
    const field=append(parent,'rc-ar-field')
    append(field,'rc-ar-key',name,'span')
    const box=append(field,'rc-ar-number')
    const smaller=button(box,'arrange-'+key+'-less','减小'+name,'rc-ar-step',()=>adjust(-step))
    smaller.append(icon(doc,'minus',13))
    const input=append(box,'rc-ar-value',null,'input')
    input.type='number'
    input.min=0;input.max=limit;input.step=1;input.inputMode='numeric'
    input.dataset.action='arrange-'+key
    input.setAttribute('aria-label',name)
    input.title=key==='columns'?'网格和瀑布流列数，0 为自动':name+'，单位为画布像素'
    const larger=button(box,'arrange-'+key+'-more','增大'+name,'rc-ar-step',()=>adjust(step))
    larger.append(icon(doc,'plus',13))
    if(key==='columns')input.placeholder='自动'
    function set(value,edited=false) {
      const number=Number(value)
      if(Number.isFinite(number)) {
        const next=Math.min(limit,Math.max(0,Math.round(number)))
        if(edited && next!==options[key])local.add(key)
        options[key]=next
      }
      input.value=key==='columns'&&options[key]===0?'':String(options[key])
      smaller.disabled=options[key]===0
      larger.disabled=options[key]===limit
    }
    apply[key]=set
    function adjust(delta) { set(options[key]+delta,true) }
    input.oninput=()=>{
      const n=Number(input.value)
      if(input.value!==''&&Number.isFinite(n)) {
        options[key]=Math.min(limit,Math.max(0,Math.round(n)))
        local.add(key)
      }
    }
    input.onchange=()=>set(input.value,true)
    input.onblur=()=>set(input.value,true)
    input.onkeydown=e=>{
      if(e.key==='Enter'){e.preventDefault();set(input.value,true);input.blur()}
    }
    set(options[key])
  }

  function order(value) {
    options.order=value
    for(const [key] of orderLabels) controls.get('arrange-order-'+key).setAttribute('aria-pressed',String(key===value))
  }
  function fit(value) {
    options.fit=value
    fitSwitch.setAttribute('aria-checked',String(value))
  }

  function build() {
    const panel=append(element,'rc-ar-panel')
    const top=append(panel,'rc-ar-header')
    const badge=append(top,'rc-ar-badge')
    badge.append(icon(doc,'arrange',18))
    header=append(top,'rc-ar-title','排列布局','span')
    caption=append(top,'rc-ar-caption',null,'span')
    button(top,'arrange-close','关闭排列','rc-ar-close',()=>close(true)).append(icon(doc,'close',17))
    const body=append(panel,'rc-ar-body')
    const geometry=append(body,'rc-ar-section')
    const align=append(geometry,'rc-ar-row')
    append(align,'rc-ar-section-title','对齐','span')
    const aligns=append(align,'rc-ar-axes')
    for(const keys of [['left','center-x','right'],['top','center-y','bottom']]){
      const trio=append(aligns,'rc-ar-trio')
      for(const mode of keys)action(trio,mode,'rc-ar-icon')
    }
    const distribute=append(geometry,'rc-ar-row')
    append(distribute,'rc-ar-section-title','分布','span')
    const pair=append(distribute,'rc-ar-pair')
    for(const key of ['distribute-x','distribute-y'])action(pair,key,'rc-ar-line')
    const sizes=append(geometry,'rc-ar-sizes')
    for(const key of ['same-width','same-height','same-size','justify-x','justify-y'])action(sizes,key,'rc-ar-size')

    const layout=append(body,'rc-ar-section')
    const row=append(layout,'rc-ar-row')
    append(row,'rc-ar-section-title','自动布局','span')
    const orders=append(row,'rc-ar-orders')
    orders.setAttribute('role','group')
    orders.setAttribute('aria-label','排列顺序')
    for(const [value,name] of orderLabels) {
      const b=button(orders,'arrange-order-'+value,name,'rc-ar-order',()=>{local.add('order');order(value)})
      b.textContent=name
    }
    apply.order=order
    order(options.order)
    const optBtn=action(layout,'optimize','rc-ar-optimize')
    optBtn.title='优化布局（自动避障并重排已有连线端口）'
    append(optBtn,'rc-ar-hint','自动避障 · 重排连线','span')
    const grid=append(layout,'rc-ar-grid')
    for(const mode of ['row','column','grid','masonry','circle','flow-right','flow-down','fit'])action(grid,mode,'rc-ar-tile')
    const values=append(layout,'rc-ar-values')
    stepper(values,'gap','间距',4,512)
    stepper(values,'padding','内边距',4,512)
    stepper(values,'columns','列数',1,100)

    groupControls=append(body,'rc-ar-group-control')
    fitSwitch=button(groupControls,'arrange-fit-toggle','自动调整组框','rc-ar-switch',()=>{local.add('fit');fit(!options.fit)})
    fitSwitch.setAttribute('role','switch')
    append(fitSwitch,'','自动调整组框','span')
    append(fitSwitch,'rc-ar-track')
    apply.fit=fit
    fit(options.fit)
    footer=append(body,'rc-ar-footer')
    for(const [key,name] of [['select-contents','选择组内对象'],['ungroup','取消分组']]){
      const b=button(footer,key,name,'rc-ar-group-action',()=>command(key))
      b.append(icon(doc,key,16))
      append(b,'',name,'span')
      if(key==='ungroup')b.title=name+' · Ctrl+Shift+G'
    }
    element.onkeydown=e=>{
      if(e.isComposing)return
      if(e.key==='Escape'){
        e.preventDefault()
        e.stopPropagation()
        close(true)
        return
      }
      // 排列面板打开聚焦时，允许画布的对齐/分布/解组/撤销/保存组合键穿透到 studio 捕获层，
      // 仅阻止普通单键冒泡干扰外部容器。
      if(!e.ctrlKey&&!e.metaKey&&!e.altKey)e.stopPropagation()
    }
  }

  function description(state) {
    const groups=state.selectedGroups??Number(state.target?.type==='group')
    const single=groups===1 && state.selection===1
    return {groups,single,count:state.selection,key:state.target?.id,label:state.target?.label}
  }
  function open() {
    if(!header)build()
    const {groups,single,count,label}=info
    header.textContent=single?'组内排列':'排列布局'
    caption.textContent=single?(label||'当前分组'):count+' 个对象'
    caption.title=caption.textContent
    groupControls.hidden=!single
    footer.hidden=!groups
    controls.get('select-contents').hidden=!single
    controls.get('arrange-fit').disabled=!single
    controls.get('arrange-fit').title=single?'按内容调整组框':'单独选中分组后可用'
    element.dataset.singleGroup=String(single)
    element.hidden=false
  }

  function update(s) {
    const key=JSON.stringify([s.title,s.format])
    if(documentKey!==key){local.clear();documentKey=key}
    if(s.preferences) {
      const prefs=normalizePreferences(s.preferences)
      for(const key of Object.keys(options)){
        if(local.has(key)||prefs[key]===options[key])continue
        options[key]=prefs[key]
        apply[key]?.(prefs[key])
      }
    }
    const next=description(s)
    if(!element.hidden && (!canArrange(s)||next.key!==info?.key||next.count!==info?.count||next.groups!==info?.groups))close()
    info=next
  }
  function track(state) {
    if(element.hidden)return
    if(!selection) {
      selection={nodes:new Set(state.selected),ink:new Set(state.selectedInk)}
      return
    }
    const same=(a,b)=>a.size===b.size&&[...a].every(id=>b.has(id))
    if(!same(selection.nodes,state.selected)||!same(selection.ink,state.selectedInk))close()
  }
  return {
    element,open,update,track,
    values:()=>({...options}),
    resetPreferences(){local.clear()},
    reset(){selection=null},
  }
}
