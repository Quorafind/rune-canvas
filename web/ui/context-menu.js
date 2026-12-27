import { append, icon, svg } from './chrome.js'
import { clamp } from './geometry.js'

// 每个宿主文档只有一个右键菜单，独立的画中画窗口互不干扰。
const active = new WeakMap()
const aliases = {
  link:'link',image:'import',workflow:'mermaid','file-text':'file',file:'file',plus:'plus',
  maximize:'fit',settings:'settings',pencil:'pen','pencil-ruler':'pen',copy:'duplicate',
  group:'group',ungroup:'ungroup','bring-to-front':'front','send-to-back':'back',
  'trash-2':'delete','arrow-left':'start','arrow-right':'end','chevron-right':'right',
  'edge-curve':'edge-curve','edge-straight':'edge-straight','edge-elbow':'edge-elbow','edge-wavy':'edge-wavy',
  'edge-dash-solid':'edge-dash-solid','edge-dash-dashed':'edge-dash-dashed','edge-dash-dotted':'edge-dash-dotted',
  'edge-thick':'edge-thick','edge-thicker':'edge-thicker',
  camera:'camera',download:'download','folder-open':'open',save:'save',history:'history',
  'help-circle':'help','external-link':'drag-out',minimap:'minimap',
  'eye-off':'eye-off',
  sparkles:'sparkles',
}
const paths = {
  eye:'M2 12S5.5 6 12 6S22 12 22 12S18.5 18 12 18S2 12 2 12Z M12 9.5A2.5 2.5 0 1 0 12 14.5A2.5 2.5 0 1 0 12 9.5',
  'file-plus-2':'M5 3H14L19 8V21H5Z M14 3V8H19 M9 14H15 M12 11V17',
  'file-plus':'M5 3H14L19 8V21H5Z M14 3V8H19 M9 14H15 M12 11V17',
  paperclip:'M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
  'sliders-horizontal':'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  'square-dashed':'M7 3H5Q3 3 3 5V7 M10 3H14 M17 3H19Q21 3 21 5V7 M3 10V14 M21 10V14 M3 17V19Q3 21 5 21H7 M10 21H14 M17 21H19Q21 21 21 19V17',
  sigma:'M18 7V4H5L13 12L5 20H18V17',
  'clipboard-paste':'M8 4H5Q4 4 4 6V19Q4 21 6 21H10 M16 4H18Q20 4 20 6V8 M8 3H16V7H8Z M12 11H21V21H12Z M15 14H18M15 18H18',
  scan:'M3 9V5Q3 3 5 3H9 M15 3H19Q21 3 21 5V9 M3 15V19Q3 21 5 21H9 M15 21H19Q21 21 21 19V15 M8 12H16',
  'copy-plus':'M9 9H21V21H9Z M5 15H3V3H15V5 M12 15H18M15 12V18',
  'layout-grid':'M3 3H10V10H3Z M14 3H21V10H14Z M3 14H10V21H3Z M14 14H21V21H14Z',
  'list-checks':'M3 6L5 8L8 4 M3 12L5 14L8 10 M3 18L5 20L8 16 M12 6H21M12 12H21M12 18H21',
  palette:'M12 3C6 3 2 7 2 12C2 18 7 21 12 21C15 21 15 19 14 18C12 16 14 14 16 14H19C23 14 23 9 19 6Q16 3 12 3Z M7 12h.5M9 8h.5M13 7h.5M17 9h.5',
  layers:'M12 3L21 8L12 13L3 8Z M3 13L12 18L21 13 M3 17L12 22L21 17',
  'folder-search':'M3 6H10L12 8H21V19H3Z M10.5 13.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0 M14.8 15.3L17 17.5',
  database:'M4 6a8 3 0 1 0 16 0a8 3 0 1 0 -16 0 M4 6v12a8 3 0 0 0 16 0V6 M4 12a8 3 0 0 0 16 0',
  'git-fork':'M6 6a2.5 2.5 0 1 0 0 .01 M18 6a2.5 2.5 0 1 0 0 .01 M12 18a2.5 2.5 0 1 0 0 .01 M6 8.5v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3v-2 M12 13.5v2',
}
function menuIcon(doc, name) {
  if (Object.hasOwn(aliases,name)) return icon(doc,aliases[name],17)
  if (!Object.hasOwn(paths,name)) return icon(doc,'more',17)
  const el=svg(doc,'svg',{width:17,height:17,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
    'stroke-width':1.75,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})
  el.append(svg(doc,'path',{d:paths[name]}))
  return el
}

// 指针是视口坐标，菜单使用 root 内部的逻辑像素。各轴独立翻转，避免在边缘截断命令。
export function contextPosition(point, viewport, menu) {
  function position(at, extent, length) {
    const margin=Math.min(8,extent/8), gap=3
    const max=extent-length-margin
    if(max<=margin)return margin
    if(!Number.isFinite(at))return clamp((extent-length)/2,margin,max)
    const flipped=at+gap>max && at-gap-length>=margin
    return clamp(flipped?at-gap-length:at+gap,margin,max)
  }
  return {
    x:position(point.x,viewport.width,menu.width),
    y:position(point.y,viewport.height,menu.height),
  }
}

export function showContextMenu(root,event,items,signal,onClose) {
  const doc=root.ownerDocument, win=doc.defaultView
  const previous=active.get(doc)
  previous?.()
  event.preventDefault?.()
  if(signal?.aborted || !items.some(Boolean)) {
    const noop=()=>{}
    return Object.assign(noop,{hide:noop})
  }
  const returnTo=doc.activeElement
  const controller=new win.AbortController()
  const timers=new Set()
  const schedule=(fn,ms)=>{
    if(typeof win?.setTimeout!=='function'){fn();return null}
    const id=win.setTimeout(()=>{timers.delete(id);fn()},ms)
    timers.add(id)
    return id
  }
  const unschedule=id=>{
    if(id==null)return
    timers.delete(id)
    win?.clearTimeout?.(id)
  }
  const panels=[]
  const close=()=>{
    if(controller.signal.aborted)return
    controller.abort()
    for(const id of timers)win?.clearTimeout?.(id)
    timers.clear()
    if(active.get(doc)===close)active.delete(doc)
    signal?.removeEventListener('abort',close)
    while(panels.length)panels.pop().remove()
    onClose?.()
  }
  close.hide=close
  active.set(doc,close)
  signal?.addEventListener('abort',close,{once:true})
  function restore() {
    close()
    const target=returnTo && root.contains(returnTo) ? returnTo : root
    target.focus?.({preventScroll:true})
  }

  const rect=root.getBoundingClientRect()
  const viewportWidth=root.clientWidth||rect.width
  const viewportHeight=root.clientHeight||rect.height
  const kx=rect.width?(root.offsetWidth||viewportWidth)/rect.width:1
  const ky=rect.height?(root.offsetHeight||viewportHeight)/rect.height:1

  function buildPanel(list, label, parentTrigger = null, onBack = null, depth = 0, onHoverSubmenu = null) {
    const menu=append(root, parentTrigger ? 'rc-context-menu rc-context-submenu' : 'rc-context-menu', null, 'div')
    panels.push(menu)
    menu.dataset.interactive=''
    menu.dataset.depth=String(depth)
    menu.style.zIndex=String(18+depth)
    menu.tabIndex=-1
    menu.setAttribute('role','menu')
    menu.setAttribute('aria-label',label)
    const enabled=[]
    let current=-1, divider=false, childClose=null, childTrigger=null, hoverCloseTimer=null

    function cancelHoverClose() {
      unschedule(hoverCloseTimer)
      hoverCloseTimer=null
    }

    function closeChild(refocus = false) {
      cancelHoverClose()
      if (!childClose) return
      const trigger = childTrigger
      const fn = childClose
      childClose = null
      childTrigger = null
      trigger?.setAttribute('aria-expanded','false')
      fn()
      if (refocus) trigger?.focus({preventScroll:true})
    }

    function scheduleCloseChild() {
      if (!childClose) return
      cancelHoverClose()
      hoverCloseTimer = schedule(() => {
        hoverCloseTimer = null
        closeChild(false)
      }, 140)
    }

    menu.onpointerenter = () => {
      onHoverSubmenu?.()
    }

    function choose(index,scroll=true) {
      if(!enabled.length)return
      if(current>=0)enabled[current].tabIndex=-1
      current=(index+enabled.length)%enabled.length
      const selected=enabled[current]
      selected.tabIndex=0
      selected.focus({preventScroll:true})
      if(!scroll)return
      // 只滚动菜单本身，不把宿主的工作区或分栏一起滚走。
      const from=selected.offsetTop, to=from+selected.offsetHeight
      if(from<menu.scrollTop)menu.scrollTop=from
      else if(to>menu.scrollTop+menu.clientHeight)menu.scrollTop=to-menu.clientHeight
    }

    function openSubmenu(trigger, item, focusFirst = false) {
      cancelHoverClose()
      if (childTrigger === trigger && childClose) {
        if (focusFirst) childClose.focusFirst?.()
        return
      }
      closeChild(false)
      const notifyParentHover = () => {
        cancelHoverClose()
        onHoverSubmenu?.()
      }
      const sub = buildPanel(item.submenu, item.title, trigger, () => closeChild(true), depth + 1, notifyParentHover)
      const parentLeft = Number.parseFloat(menu.style.left) || 0
      const parentTop = Number.parseFloat(menu.style.top) || 0
      const margin = Math.min(8, viewportWidth / 8)
      const subW = sub.menu.offsetWidth, subH = sub.menu.offsetHeight
      const rightX = parentLeft + menu.offsetWidth - 2
      const leftX = parentLeft - subW + 2
      const x = rightX + subW <= viewportWidth - margin ? rightX
        : leftX >= margin ? leftX
        : clamp(rightX, margin, Math.max(margin, viewportWidth - subW - margin))
      const rawY = parentTop + trigger.offsetTop - (menu.scrollTop || 0) - 5
      const y = clamp(rawY, margin, Math.max(margin, viewportHeight - subH - margin))
      sub.menu.style.left = x + 'px'
      sub.menu.style.top = y + 'px'
      trigger.setAttribute('aria-expanded','true')
      childTrigger = trigger
      childClose = Object.assign(() => sub.destroy(), { focusFirst: sub.focusFirst })
      if (focusFirst) sub.focusFirst()
    }

    for(const item of list){
      if(!item){
        divider=Boolean(menu.childElementCount)
        continue
      }
      const isSubmenu = Array.isArray(item.submenu)
      if (isSubmenu && !item.submenu.some(Boolean)) continue
      if(divider){
        append(menu,'rc-context-separator').setAttribute('role','separator')
        divider=false
      }
      const button=append(menu,'rc-context-item',null,'button')
      button.type='button';button.tabIndex=-1
      button.dataset.icon=item.icon||'more'
      button.dataset.danger=String(Boolean(item.danger))
      button.setAttribute('role','menuitem')
      button.setAttribute('aria-label',item.title)
      button.title=item.title
      button.append(menuIcon(doc,item.icon))
      append(button,'rc-context-text',item.title,'span')
      if (isSubmenu) {
        button.setAttribute('aria-haspopup','menu')
        button.setAttribute('aria-expanded','false')
        const arrow=append(button,'rc-context-chevron',null,'span')
        arrow.append(icon(doc,'right',14))
      }
      button.disabled=Boolean(item.disabled||(!isSubmenu&&typeof item.run!=='function'))
      button.setAttribute('aria-disabled',String(button.disabled))
      if(button.disabled)continue
      const index=enabled.push(button)-1
      button.onpointermove=e=>{
        onHoverSubmenu?.()
        if(e.pointerType!=='touch' && index!==current)choose(index,false)
        if(e.pointerType!=='touch') {
          if (isSubmenu) openSubmenu(button, item, false)
          else scheduleCloseChild()
        }
      }
      button.onclick=e=>{
        e.stopPropagation()
        if(controller.signal.aborted || button.disabled)return
        if (isSubmenu) {
          openSubmenu(button, item, true)
          return
        }
        restore()
        item.run()
      }
      button._submenuItem = isSubmenu ? item : null
    }

    menu.onkeydown=e=>{
      e.stopPropagation()
      if(e.isComposing)return
      if(e.key==='Tab'){restore();return}
      e.preventDefault()
      switch(e.key){
        case 'Escape':
          if (onBack) onBack()
          else restore()
          break
        case 'ArrowLeft':
          if (onBack) onBack()
          break
        case 'ArrowRight': {
          const activeBtn = enabled[current]
          if (activeBtn?._submenuItem) openSubmenu(activeBtn, activeBtn._submenuItem, true)
          break
        }
        case 'ArrowDown':closeChild(false);choose(current+1);break
        case 'ArrowUp':closeChild(false);choose(current-1);break
        case 'Home':closeChild(false);choose(0);break
        case 'End':closeChild(false);choose(enabled.length-1);break
        case 'Enter':case ' ':
          if(!e.repeat)enabled[current]?.click()
          break
      }
    }
    menu.oncontextmenu=e=>{e.preventDefault();e.stopPropagation()}
    menu.onpointerdown=menu.onkeyup=menu.onwheel=e=>e.stopPropagation()

    function destroy() {
      closeChild(false)
      const idx = panels.indexOf(menu)
      if (idx >= 0) panels.splice(idx, 1)
      menu.remove()
    }
    function focusFirst() {
      if(enabled.length)choose(0)
      else menu.focus({preventScroll:true})
    }
    return { menu, destroy, focusFirst }
  }

  const rootPanel = buildPanel(items, '画布操作')
  const menu = rootPanel.menu
  const capture={capture:true,signal:controller.signal}
  const outside=e=>{
    const path=e.composedPath?.()
    if(panels.some(p => path?.includes(p) || p.contains(e.target)))return
    // Windows 在 pointerup 之后才派发同一次鼠标手势的 contextmenu。
    // 它先到达 document 捕获监听，不能把刚打开的菜单当作外部点击关闭。
    if(e.type==='contextmenu' && event.button===2 &&
       Math.hypot(e.clientX-event.clientX,e.clientY-event.clientY)<=6 &&
       e.timeStamp-event.timeStamp<1500){
      e.preventDefault()
      return
    }
    close()
  }
  for(const type of ['pointerdown','click','focusin','contextmenu','wheel'])doc.addEventListener(type,outside,capture)
  for(const type of ['blur','resize','pagehide'])win.addEventListener(type,close,{signal:controller.signal})
  doc.addEventListener('visibilitychange',()=>{if(doc.hidden)close()},{signal:controller.signal})

  const position=contextPosition({
    x:(event.clientX-rect.left)*kx-(root.clientLeft||0),
    y:(event.clientY-rect.top)*ky-(root.clientTop||0),
  },{width:viewportWidth,height:viewportHeight},{width:menu.offsetWidth,height:menu.offsetHeight})
  menu.style.left=position.x+'px'
  menu.style.top=position.y+'px'
  rootPanel.focusFirst()
  return close
}
