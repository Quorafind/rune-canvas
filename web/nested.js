import {append,icon} from './ui/chrome.js'

export const isCanvas=n=>n?.type==='file'&&/\.canvas$/i.test(n.file)
export const MAX_DEPTH=5

// 以卡片可见区为起点，仅用等比缩放。长宽比差异由圆角裁剪消化。
export function nestingFrames(card,root,width,height){
  if(!card.width||!card.height||!root.width||!root.height||!width||!height)return null
  const sx=width/root.width,sy=height/root.height
  const w=card.width*sx,h=card.height*sy
  const z=Math.max(w/width,h/height)
  const x=(card.left-root.left)*sx+(w-width*z)*.5
  const y=(card.top-root.top)*sy+(h-height*z)*.5
  const cropX=Math.max(0,(width-w/z)*.5),cropY=Math.max(0,(height-h/z)*.5)
  return [
    {transform:'translate3d('+x+'px,'+y+'px,0) scale('+z+')',
      clipPath:'inset('+cropY+'px '+cropX+'px round '+Math.min(90,12/z)+'px)'},
    {transform:'translate3d(0px,0px,0) scale(1)',clipPath:'inset(0px 0px round 0px)'}
  ]
}

// 保持同一套编辑器实例。退出时把它放回卡片，父画布没有重新装载或重新 fit。
export function nestedCard(body,node,{host,depth,root,ancestors,build,activate,deactivate,error,onDirtyChange}) {
  const doc=body.ownerDocument
  const title=append(body,'rc-sub-title')
  title.append(icon(doc,'group',16))
  append(title,'',node.file.split('/').pop(),'span')
  const dirtyDot=append(title,'rc-sub-dirty',null,'i')
  dirtyDot.hidden=true
  dirtyDot.title='子画布有未保存更改'
  dirtyDot.setAttribute('aria-label','子画布有未保存更改')
  const go=append(title,'rc-sub-enter','进入 ↗','button')
  go.type='button'
  go.setAttribute('aria-label','进入子画布')
  go.dataset.interactive=''
  const preview=append(body,'rc-sub-preview')
  const status=append(preview,'rc-file-message','正在读取画布…')
  const portalHint=append(preview,'rc-sub-portal-hint','继续放大进入 ↗')
  portalHint.hidden=true
  const ctl=new doc.defaultView.AbortController()
  const {signal}=ctl
  let loading,child,session,mount,expanded=false,problem,transition,lastDirty=false
  function syncDirtyBadge(){
    const next=Boolean(child?.isDirty?.())
    dirtyDot.hidden=!next
    if(next!==lastDirty){
      lastDirty=next
      onDirtyChange?.(next)
    }
  }
  function setPortalHint(armed){
    const on=Boolean(armed&&!expanded&&!problem&&child)
    portalHint.hidden=!on
    portalHint.dataset.armed=String(on)
  }
  function scale(){
    if(!mount||expanded)return
    mount.style.removeProperty?.('width')
    mount.style.removeProperty?.('height')
    mount.style.removeProperty?.('transform')
  }
  const observer=new doc.defaultView.ResizeObserver(scale)
  observer.observe(preview)
  // moveBefore 可在 DOM 内移动真实媒体而不中断视频/输入状态，旧宿主回退到同一元素。
  function moveTo(container){
    if(container.moveBefore&&mount.isConnected&&container.isConnected)container.moveBefore(mount,null)
    else container.append(mount)
  }
  function collapsed(){
    expanded=false
    body.classList.remove('rc-sub-away')
    mount.inert=true
    mount.classList.remove('rc-sub-open')
    child.setPreviewMode?.(true)
    moveTo(preview)
    scale()
    child.refit(false)
    syncDirtyBadge()
    deactivate(card)
  }
  function stop(){
    const current=transition
    if(!current)return
    transition=null
    current.controller.abort()
    doc.defaultView.clearTimeout(current.watch)
    current.motion.onfinish=null
    for(const a of current.parts)a.cancel()
    current.edge.remove()
    current.scrim.remove()
    mount.classList.remove('rc-sub-moving')
  }
  function animate(open,frames){
    const win=doc.defaultView
    if(!frames||!mount.animate||win.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
      if(!open)collapsed()
      return
    }
    const controller=new win.AbortController()
    const scrim=append(root,'rc-sub-scrim')
    const edge=append(mount,'rc-sub-edge')
    mount.classList.add('rc-sub-moving')
    const timing={duration:380,easing:'cubic-bezier(.23,.74,.24,1)',fill:'both'}
    const motion=mount.animate(frames,timing)
    const parts=[motion,
      scrim.animate([{opacity:0},{opacity:.9,offset:.44},{opacity:1}],timing),
      edge.animate([{opacity:.18},{opacity:1,offset:.35},{opacity:.68,offset:.72},{opacity:0}],timing)]
    for(const el of mount.children){
      if(!el.hidden&&(el.classList.contains('rc-chrome')||el.classList.contains('rc-sub-back')))
        parts.push(el.animate([{opacity:0},{opacity:0,offset:.68},{opacity:1}],timing))
    }
    transition={motion,parts,controller,scrim,edge,open}
    if(!open)for(const a of parts){a.currentTime=timing.duration;a.reverse()}
    const settle=()=>{
      if(transition?.motion!==motion)return
      const returning=!transition.open
      stop()
      if(returning)collapsed()
    }
    // Electron 在窗口被遮挡时可能延迟 finish 事件。离开前台即结束过渡，
    // 避免再次显示时遗留暂时拦截输入的遮罩。
    const watch=()=>{
      win.clearTimeout(transition.watch)
      transition.watch=win.setTimeout(()=>{
        if(doc.hidden||motion.playState==='finished'||!mount.isConnected)settle()
      },timing.duration+70)
    }
    transition.watchdog=watch
    watch()
    doc.addEventListener('visibilitychange',()=>{if(doc.hidden)settle()},{signal:controller.signal})
    const reverse=next=>{
      if(!transition||transition.open===next)return
      transition.open=next
      for(const part of parts)part.reverse()
      watch()
    }
    root.addEventListener('wheel',event=>{
      if(!transition||event.shiftKey||!event.deltaY)return
      event.preventDefault()
      event.stopImmediatePropagation()
      reverse(event.deltaY<0)
    },{capture:true,passive:false,signal:controller.signal})
    motion.onfinish=settle
  }
  function geometry(){
    return nestingFrames(preview.getBoundingClientRect(),root.getBoundingClientRect(),root.clientWidth,root.clientHeight)
  }
  function leave(){
    if(!expanded)return false
    child.flushEdit?.()
    if(child.isRecording()||child.isBusy()){
      child.notify('请先结束当前操作，再返回上一级')
      return false
    }
    syncDirtyBadge()
    if(transition){
      if(transition.open){
        transition.open=false
        for(const part of transition.parts)part.reverse()
        transition.watchdog()
      }
    }else animate(false,geometry())
    return true
  }
  async function load(){
    try {
      if(depth>=MAX_DEPTH)throw Error('嵌套已达 5 层')
      if(!host.openNested)throw Error('请在项目中打开子画布')
      session=await host.openNested(node,signal)
      if(signal.aborted){session?.dispose?.();return}
      if(ancestors.includes(session.identity))throw Error('循环引用 · 已停止展开')
      mount=append(preview,'rc-subview')
      mount.inert=true
      scale()
      child=build(mount,session,leave,[...ancestors,session.identity])
      status.remove()
      syncDirtyBadge()
    }catch(e){
      if(signal.aborted)return
      mount?.remove()
      session?.dispose?.()
      session=null
      problem=e.message||String(e)
      status.textContent=problem
      go.hidden=true
    }
  }
  async function enter(){
    if(expanded||signal.aborted)return
    loading??=load()
    await loading
    if(signal.aborted||expanded)return
    if(!child){if(problem)error(problem);return}
    if(!activate(card))return
    setPortalHint(false)
    const frames=geometry()
    expanded=true
    body.classList.add('rc-sub-away')
    mount.classList.add('rc-sub-open')
    mount.style.removeProperty?.('width')
    mount.style.removeProperty?.('height')
    mount.style.removeProperty?.('transform')
    mount.inert=false
    child.setPreviewMode?.(false)
    child.setHostZoom?.(1)
    moveTo(root)
    child.refit(true)
    animate(true,frames)
  }
  go.onclick=enter
  function hitAtClient(clientX, clientY){
    if(!child||expanded||problem||signal.aborted)return null
    const rect=preview.getBoundingClientRect?.()
    if(!rect||!rect.width||!rect.height)return null
    if(clientX<rect.left||clientX>rect.right||clientY<rect.top||clientY>rect.bottom)return null
    const hit=child.hitAtClient?.(clientX, clientY)
    if(!hit)return null
    return {...hit, childIdentity:session?.identity??node.file}
  }
  function projectDrop(clientX, clientY){
    if(!child||expanded||problem||signal.aborted)return null
    const rect=preview.getBoundingClientRect?.()
    if(!rect||!rect.width||!rect.height)return null
    const cx=Math.max(rect.left,Math.min(rect.right,clientX))
    const cy=Math.max(rect.top,Math.min(rect.bottom,clientY))
    const proj=child.projectClient?.(cx,cy)
    if(!proj)return null
    return {
      ...proj,
      childIdentity:session?.identity??node.file,
      title:node.file.split('/').pop(),
    }
  }
  async function acceptInjected(payload){
    if(!child||expanded||problem||signal.aborted)return {ok:false,reason:'子画布尚未就绪'}
    const res=await child.acceptInjected?.(payload)
    if(res?.ok&&!expanded&&!signal.aborted){
      scale()
      child.refit?.()
    }
    return res||{ok:false,reason:'子画布不支持移入操作'}
  }
  async function removeExtracted(sourceIds, strokeIds){
    if(!child||expanded||problem||signal.aborted)return {ok:false,reason:'子画布尚未就绪'}
    const res=await child.removeExtracted?.(sourceIds, strokeIds)
    if(res?.ok&&!expanded&&!signal.aborted){
      scale()
      child.refit?.()
    }
    return res||{ok:false,reason:'子画布不支持移除操作'}
  }
  async function restoreExtracted(payload){
    if(!child||expanded||problem||signal.aborted)return {ok:false,reason:'子画布尚未就绪'}
    const res=await child.restoreExtracted?.(payload)
    if(res?.ok&&!expanded&&!signal.aborted){
      scale()
      child.refit?.()
    }
    return res||{ok:false,reason:'子画布不支持恢复操作'}
  }
  const card={
    enter,leave,hitAtClient,projectDrop,acceptInjected,removeExtracted,restoreExtracted,
    setPortalHint,syncDirtyBadge,
    get studio(){return child},
    update(visible,_side,_targetSide,hostZoom){
      if(visible&&!loading)loading=load()
      if(visible&&!expanded&&child){
        if(Number.isFinite(hostZoom)&&hostZoom>0)child.setHostZoom?.(hostZoom)
        syncDirtyBadge()
      }
    },
    updatePreferences(values){child?.updatePreferences(values)},
    refreshTheme(){child?.refreshTheme?.()},
    destroy(){
      setPortalHint(false)
      stop()
      ctl.abort()
      observer.disconnect()
      if(expanded)deactivate(card)
      if(child?.isOwnDirty())session?.dispose?.(child.serialize(),child.drafts())
      else session?.dispose?.()
      child?.destroy()
      mount?.remove()
    }
  }
  return card
}
