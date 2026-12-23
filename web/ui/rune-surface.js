import {initSurface,compressedSurface,RuneCpu,RuneGpu} from '../generated/surface.js'
import {createRuneFrame} from './rune-frame.js'
import {stopDelay} from '../timers.js'

// 数据 Worker 不加载图形模块。页面内所有画布共用一份编译结果和同一 Rune 主线程事件循环。
let started, startingGpu=false, hasGpu=false
async function initialize(){
  const data=Uint8Array.fromBase64?Uint8Array.fromBase64(compressedSurface):
    Uint8Array.from(atob(compressedSurface),ch=>ch.charCodeAt(0))
  const bytes=await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  // Electron 不允许在主线程同步实例化超过 8 MiB 的模块。
  await initSurface({module_or_path:bytes})
}
export function runeSurface(stage,s,view,redraw) {
  const doc=stage.ownerDocument,win=doc.defaultView
  if(!win?.HTMLCanvasElement||typeof WebAssembly==='undefined')return
  let layer,renderer,kind,waiting=false,ready=false,disposed=false,retry,failed=false
  let viewport,previous,firstGpu=false
  // 图集配原生视频时，视频已有不透明画面和独立前景边框。
  // 没有其他几何或连线就不额外申请整屏绘制表面。
  const needed=()=>s.edges.length>0||(!s.mediaOnly&&s.nodes.length>(s.imageBatchSize||0))
  const createLayer=()=>{
    const canvas=doc.createElement('canvas')
    canvas.className='rc-rune-surface'
    canvas.setAttribute('aria-hidden','true')
    canvas.inert=true
    stage.insertBefore(canvas,stage.firstChild)
    return canvas
  }
  const release=()=>{
    const wasReady=ready
    stopDelay(win, retry)
    if(firstGpu)startingGpu=false
    firstGpu=ready=false
    previous=viewport=null
    stage.classList.remove('rc-rune-active')
    layer?.remove()
    layer=null
    renderer?.free()
    renderer=null
    if(wasReady&&!disposed)redraw(true)
  }
  function active(){
    if(!ready){
      ready=true
      stage.dataset.renderer=kind
      stage.classList.add('rc-rune-active')
      redraw(true)
    }
  }
  function fallback(e){
    if(disposed)return
    const prior=kind
    release()
    if(!needed())return
    if(prior==='rune-gpu'){
      layer=createLayer()
      kind='rune-cpu'
      try{renderer=new RuneCpu();redraw(false);return}catch(err){e=err}
    }
    stage.dataset.renderer='compat'
    failed=true
    console.warn('Rune 渲染表面不可用',e)
  }
  function pollReady(attempt){
    if(disposed||kind!=='rune-gpu'||!renderer)return
    if(renderer.ready()){
      startingGpu=firstGpu=false
      hasGpu=true
      active()
    }else if(attempt>=150)fallback(Error('Rune 首帧超时'))
    else retry=win.setTimeout(()=>pollReady(attempt+1),50)
  }
  async function start(){
    waiting=true
    try{
      await(started??=initialize())
      if(disposed||!stage.isConnected||!needed())return
      const gpu=(typeof window==='undefined'||win===window)&&!!win.navigator?.gpu&&(!startingGpu||hasGpu)&&
        !stage.closest('.rc-inline-view,.rc-sub-preview')
      kind=gpu?'rune-gpu':'rune-cpu'
      layer=createLayer()
      if(gpu){
        if(!hasGpu)firstGpu=startingGpu=true
        const target=layer
        layer.addEventListener('runegpufallback',e=>{
          e.preventDefault()
          queueMicrotask(()=>{if(layer===target&&kind==='rune-gpu')fallback(e.detail)})
        })
        renderer=new RuneGpu(layer)
        pollReady(0)
      }else renderer=new RuneCpu()
      redraw(false)
    }catch(err){fallback(err)}
    finally{waiting=false}
  }
  function draw(force){
    if(disposed||failed||!s.w||!s.h)return
    if(!needed()){
      if(renderer||layer)release()
      const backend=s.imagesBatched?'webgl2-media':'empty'
      if(stage.dataset.renderer!==backend)stage.dataset.renderer=backend
      return
    }
    if(!renderer){
      if(!waiting)void start()
      return
    }
    const {x,y,z}=s.camera
    if(!force&&previous&&previous.x===x&&previous.y===y&&previous.z===z&&
      previous.hovered===s.hovered&&previous.themeId===s.themeId&&previous.dark===s.dark&&previous.w===s.w&&previous.h===s.h&&ready)return
    previous={x,y,z,hovered:s.hovered,themeId:s.themeId,dark:s.dark,w:s.w,h:s.h}
    const {nodes,edges}=createRuneFrame(s,view)
    try{
      if(kind==='rune-gpu'){
        renderer.update(z,nodes,edges)
        return
      }
      const dpr=Math.min(win.devicePixelRatio||1,2,Math.sqrt(4194304/(s.w*s.h)))
      const w=Math.max(1,Math.round(s.w*dpr)),h=Math.max(1,Math.round(s.h*dpr))
      if(!viewport||w!==viewport.w||h!==viewport.h){
        layer.width=w;layer.height=h;viewport={w,h}
      }
      const rgba=renderer.render(w,h,dpr,z,nodes,edges)
      if(!ready&&nodes.length&&!rgba.some((v,i)=>i%4===3&&v)){
        stage.dataset.renderer='waiting';return
      }
      const data=new win.ImageData(new Uint8ClampedArray(rgba.buffer,rgba.byteOffset,rgba.byteLength),w,h)
      layer.getContext('2d',{alpha:true}).putImageData(data,0,0)
      active()
    }catch(err){fallback(err)}
  }
  function hover(e){
    const id=e.target.closest?.('.rc-node')?.dataset.key
    if(id!==s.hovered&&!s.gesture){s.hovered=id;redraw(false)}
  }
  stage.addEventListener('pointerover',hover)
  return {draw,active:()=>ready,destroy(){
    disposed=true
    stage.removeEventListener('pointerover',hover)
    release()
  }}
}
