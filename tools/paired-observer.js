// 供 Obsidian 1.16.1 官方开发 CLI 在测试库内执行；仅处理 make-paired-bench 生成的命名样本。
// 该文件导出函数供测试驱动序列化，所有依赖只从显式传入的 app 和当前 Electron 窗口取得。
export async function compare(app, kind, variant, round, frames=120) {
  if(app.vault.getName()!=='obdev'||!['rune','native'].includes(kind)||
      !['100','500','2000','5000','5000-shared'].includes(variant))throw Error('测试参数无效')
  const folder='RuneCanvas-Compare-20261219/'
  const path=folder+'pair-'+variant+'.canvas'
  const f=app.vault.getFileByPath(path)
  const rune=kind==='rune', plugin=app.plugins.getPlugin('rune-canvas'),ws=app.workspace
  const count=parseInt(variant),shared=variant.endsWith('shared')
  if(!f||!plugin||!app.vault.getFileByPath(folder+'assets/m-'+(shared?1:count)+'.png'))throw Error('图片样本尚未就绪')
  if(ws.getLeavesOfType('rune-canvas').some(l=>l.getViewState().state?.path===path)||
    ws.getLeavesOfType('canvas').some(l=>l.view.file===f))throw Error('此样本已有标签，未触碰')
  const sleep=n=>new Promise(r=>setTimeout(r,n)),now=()=>performance.now()
  const mem=async()=>{const d=await process.getProcessMemoryInfo();return [d.private,d.residentSet].map(k=>Math.round(k/102.4)/10)}
  const raf=()=>new Promise((ok,no)=>{
    const timer=setTimeout(()=>no(Error('前台动画帧超时')),3000)
    requestAnimationFrame(t=>{clearTimeout(timer);ok(t)})
  })
  const verify=()=>{if(document.hidden)throw Error('已离开前台')}
  verify()
  const base=await mem(),start=now(),out={kind,variant,round,base,pid:process.pid}
  let leaf,stage,c,view,atlas,timer,busy=false,peak=base.slice()
  const sample=async()=>{
    if(busy)return
    busy=true
    try{const s=await mem();peak=peak.map((n,i)=>Math.max(n,s[i]))}finally{busy=false}
  }
  try{
    timer=setInterval(sample,350)
    if(rune){
      view=await plugin.openTab(f)
      leaf=view.leaf
      stage=view.contentEl.querySelector('.rc-stage')
    }else{
      leaf=ws.getLeaf('tab')
      await leaf.setViewState({type:'canvas',active:true,state:{file:path}})
      await ws.revealLeaf(leaf)
      view=leaf.view
      c=view.canvas
      stage=view.contentEl.querySelector('.canvas-wrapper')??view.contentEl
    }
    if(!stage||(!rune&&(!c||view.file!==f)))throw Error('宿主视图不匹配')
    ws.setActiveLeaf(leaf,{focus:true})
    for(let i=0;i<200;i++){
      if(stage.clientWidth>0 && (rune?view.isReady():c.nodes.size===count))break
      await sleep(25)
    }
    if(rune?!view.isReady():c.nodes.size!==count)throw Error('文档尚未完成加载')
    const w=stage.clientWidth,h=stage.clientHeight
    if(w<200||h<200)throw Error('测试视口无效')
    const span={100:[1005,585],500:[2217,1352],2000:[4439,2709],5000:[7065,4243]}[count]
    const fit=Math.min((w-96)/span[0],(h-206)/span[1],1)
    const world=rune?stage.querySelector('.rc-world'):null
    if(rune)view.studio.fit()
    else c.setState({x:.5,y:span[1]%2/2,zoom:Math.log2(fit)})
    await raf();await raf();verify()
    out.ready=Math.round(now()-start)
    out.size=[w,h]
    out.scale=fit
    const images=()=>stage.querySelectorAll(rune?'img.rc-media-image-content':'.canvas-node img')
    function loaded(){
      atlas=stage.querySelector('.rc-image-atlas')
      if(atlas)return Number(atlas.dataset.loaded)||0
      let ok=0
      for(const img of images())if(img.complete&&img.naturalWidth&&img.naturalHeight)ok++
      return ok
    }
    let n=loaded()
    while(n<count&&now()-start<42000){
      if(ws.activeLeaf!==leaf)throw Error('前台标签发生变化')
      verify()
      await sleep(100)
      n=loaded()
    }
    await raf();await raf()
    out.full=n===count?Math.round(now()-start):null
    out.loaded=n
    out.backend=atlas?'webgl2':rune?stage.dataset.renderer:'canvas'
    clearInterval(timer)
    await sleep(420)
    verify()
    const bounds=stage.getBoundingClientRect()
    function visible(){
      if(atlas)return Number(atlas.dataset.visible)
      let ok=0
      for(const image of images()){
        if(!image.complete||!image.naturalWidth||!image.isConnected)continue
        if(image.checkVisibility&&!image.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue
        const b=image.getBoundingClientRect()
        if(b.width>0&&b.height>0&&b.left<bounds.right&&b.top<bounds.bottom&&b.right>bounds.left&&b.bottom>bounds.top)ok++
      }
      return ok
    }
    out.visible=visible()
    out.settled=await mem()
    out.heap=Math.round(performance.memory.usedJSHeapSize/104857.6)/10
    await sleep(150)
    const matrix=()=>new DOMMatrix(world.style.transform)
    const camera=()=>{
      if(!rune)return [c.x,c.y,2**c.zoom]
      const m=matrix()
      return [(w/2-m.e)/m.a,(h/2-m.f)/m.a,m.a]
    }
    out.initial=camera()
    out.docVisible=!document.hidden
    if(out.visible!==count||out.loaded!==count)return out
    const times=[],poses=[],tick=w=>Math.round(w*100000)/100000
    for(let k=0;k<=frames;k++){
      const t=await raf()
      verify()
      if(ws.activeLeaf!==leaf)throw Error('前台标签发生变化')
      times.push(t)
      poses.push(camera().map(tick))
      if(k===frames)break
      const phase=k%60
      const dy=phase<10?1.6:phase<20?-1.6:0
      const dx=phase>=20?(phase<40?1.5:-1.5):0
      // 两端均经实际滚轮监听器，归一化到相同的目标倍率与平移像素。
      const ctrl=rune||c.options?.defaultWheelBehavior!=='zoom'?!!dy:!dy
      const rect=c?.canvasRect
      stage.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:ctrl,
        clientX:rect?.cx??bounds.left+w/2,clientY:rect?.cy??bounds.top+h/2,
        deltaX:rune?dx:dx/.93,deltaY:rune?dy:dy*.012*300/Math.LN2}))
    }
    const deltas=times.slice(1).map((t,i)=>t-times[i]).sort((a,b)=>a-b)
    const ms=x=>Math.round(x*10)/10
    out.fps=ms(frames*1000/(times.at(-1)-times[0]))
    out.frames=frames
    out.p50=ms(deltas[Math.floor(frames*.50)])
    out.p95=ms(deltas[Math.floor(frames*.95)])
    out.max=ms(deltas.at(-1))
    out.over33=deltas.filter(d=>d>33.5).length
    out.changed=poses.slice(1).filter((p,i)=>p.some((x,j)=>x!==poses[i][j])).length
    out.scaleRange=[Math.min(...poses.map(p=>p[2])),Math.max(...poses.map(p=>p[2]))]
    out.panRange=ms((Math.max(...poses.map(p=>p[0]))-Math.min(...poses.map(p=>p[0])))*fit)
    out.after=visible()
    out.end=await mem()
    return out
  }finally{
    clearInterval(timer)
    if(leaf&&ws.activeLeaf===leaf&&(rune?view.document?.source?.file===f&&!view.studio.isDirty():leaf.view.file===f))await leaf.detach()
    out.peak=peak.map((p,i)=>Math.max(p,out.settled?.[i]||0,out.end?.[i]||0))
  }
}
