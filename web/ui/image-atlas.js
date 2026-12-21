// 图集始终驻留每个文件的真实缩略图。末层为近景保留，切换分辨率无需移除底图。
const vertex = `#version 300 es
layout(location=0) in vec4 rect;
layout(location=1) in vec4 uv;
layout(location=2) in vec4 info;
layout(location=3) in vec2 corner;
uniform vec3 camera;
uniform vec2 viewport;
out vec2 local;
flat out vec4 tile;
flat out vec4 fit;
flat out vec2 extent;
void main(){
  local=corner;
  vec2 position=(rect.xy+local*rect.zw)*camera.z+camera.xy;
  gl_Position=vec4((position/viewport*2.-1.)*vec2(1.,-1.),0.,1.);
  tile=uv;
  fit=info;
  extent=rect.zw;
}`
const fragment = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray images;
uniform float pixels;
uniform vec3 cardBg;
in vec2 local;
flat in vec4 tile;
flat in vec4 fit;
flat in vec2 extent;
out vec4 result;
void main(){
  vec2 p=(local-.5)*fit.yz+.5;
  vec2 edge=vec2(.5)/vec2(textureSize(images,0).xy);
  vec2 sampleAt=clamp(tile.xy+tile.zw*p,tile.xy+edge,tile.xy+tile.zw-edge);
  vec4 color=texture(images,vec3(sampleAt,fit.x));
  vec3 rgb=any(greaterThan(abs(p-.5),vec2(.5))) ? cardBg : mix(cardBg,color.rgb,color.a);
  float radius=min(14.,min(extent.x,extent.y)*.5);
  vec2 q=abs(local-.5)*extent-extent*.5+radius;
  float d=length(max(q,0.))+min(max(q.x,q.y),0.)-radius;
  float alpha=1.-smoothstep(-.5,.5,d*pixels);
  result=vec4(rgb*alpha,alpha);
}`

function pipeline(gl) {
  const program=gl.createProgram()
  try {
    for(const [kind,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
      const shader=gl.createShader(kind)
      gl.shaderSource(shader,source)
      gl.compileShader(shader)
      gl.attachShader(program,shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program))
    gl.useProgram(program)
    return program
  } catch(error) {
    gl.deleteProgram(program)
    throw error
  }
}

// 运动时每张图都检查时间，静止时按小批次检查。两种预算都至少准许一张底图推进。
const movingBudget={millis:.8,limit:8,interval:1}
const idleBudget={millis:4,limit:96,interval:4}
const blockSize=64
const detailThreshold=1.3

function extent(){
  return {left:Infinity,top:Infinity,right:-Infinity,bottom:-Infinity,count:0}
}

function include(box,x,y,right,bottom,count){
  box.left=Math.min(box.left,x)
  box.top=Math.min(box.top,y)
  box.right=Math.max(box.right,right)
  box.bottom=Math.max(box.bottom,bottom)
  box.count+=count
}

// 整体在屏幕内或屏幕外时直接返回准确数量。仅跨过视口边缘的块需逐项检查。
function covered(box,view){
  if(!box.count||box.left>=view.right||box.right<=view.left||
    box.top>=view.bottom||box.bottom<=view.top)return 0
  if(box.left>=view.left&&box.right<=view.right&&box.top>=view.top&&box.bottom<=view.bottom)return box.count
  return -1
}
function intersects(item,view){
  return item.x<view.right&&item.y<view.bottom&&item.x+item.w>view.left&&item.y+item.h>view.top
}

export function createImageAtlas(parent,host,{invalidate,error}={}) {
  const doc=parent.ownerDocument,win=doc.defaultView
  const canvas=doc.createElement('canvas')
  let gl,program
  try {
    gl=canvas.getContext?.('webgl2',{alpha:true,antialias:false,depth:false,stencil:false,premultipliedAlpha:true})
    if(!gl?.drawArraysInstanced||gl.getParameter(gl.MAX_TEXTURE_SIZE)<1536)return null
    program=pipeline(gl)
  } catch {return null}
  canvas.className='rc-image-atlas'
  Object.assign(canvas.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none',transformOrigin:'0 0'})
  canvas.setAttribute('aria-hidden','true')
  parent.append(canvas)

  const cameraLoc=gl.getUniformLocation(program,'camera')
  const viewportLoc=gl.getUniformLocation(program,'viewport')
  const pixelLoc=gl.getUniformLocation(program,'pixels')
  const cardBgLoc=gl.getUniformLocation(program,'cardBg')
  let cardBg=[1,1,1]
  function resolveCardBg(){
    const dark=Boolean(parent.closest?.('.theme-dark,[data-theme="dark"]')||doc.body?.classList?.contains('theme-dark'))
    const fallback=dark?[35/255,41/255,40/255]:[1,1,1]
    const style=win?.getComputedStyle?.(parent)
    const raw=style?.getPropertyValue?.('--rc-card')?.trim()||style?.getPropertyValue?.('--background-primary')?.trim()||''
    const hex=/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw)
    if(hex){
      let s=hex[1]; if(s.length===3)s=[...s].map(c=>c+c).join('')
      return [parseInt(s.slice(0,2),16)/255,parseInt(s.slice(2,4),16)/255,parseInt(s.slice(4,6),16)/255]
    }
    const rgb=/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(raw)
    if(rgb)return [+rgb[1]/255,+rgb[2]/255,+rgb[3]/255]
    return fallback
  }
  cardBg=resolveCardBg()
  const quad=gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER,quad)
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0,1,0,0,1,1,1]),gl.STATIC_DRAW)
  gl.enableVertexAttribArray(3)
  gl.vertexAttribPointer(3,2,gl.FLOAT,false,0,0)
  const buffer=gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
  for(let i=0;i<3;i++){
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i,4,gl.FLOAT,false,48,i*16)
    gl.vertexAttribDivisor(i,1)
  }
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
  const side=1536,detailSide=side/2
  const assets=new Map(),free=[],ready=[],details=Array(4).fill(null),decoding=new Set()
  const counts={total:0,loaded:0,visible:0,failed:0,unique:0,textures:0}
  const target=gl.TEXTURE_2D_ARRAY
  let texture=null,cols=0,perPage=0,pages=0,tw=0,th=0
  let items=[],queue=[],active=0,detailBusy=null,dirty=false,dead=false,broken=false
  let records=new Float32Array(0),tick=0,notified=false
  let concurrency=4,checked=false,warned=false
  const blocks=[],detailItems=[]
  let all=extent(),peak=null,frame=null,detailReady=null
  let raster=null,transformed=false
  let refine=false,statsDirty=false,checkUpload=false,presented=false,wasPending
  const alive=a=>!dead&&!broken&&assets.get(a.file)===a
  const now=()=>win.performance.now()
  const pending=()=>!dead&&!broken&&!!(dirty||statsDirty||queue.length||active||ready.length||
    detailBusy||detailReady||refine||checkUpload)
  function requestFrame(){
    if(!notified&&!dead){
      notified=true
      invalidate?.()
    }
  }
  function fatal(reason){
    if(dead||broken)return
    broken=true
    canvas.dataset.pending='false'
    canvas.dataset.failedGpu='true'
    error?.(reason,true)
    requestFrame()
  }
  function lost(e){
    e.preventDefault()
    fatal('图片图集的 WebGL 上下文丢失，已请求切回原图。')
  }
  canvas.addEventListener('webglcontextlost',lost)

  function allocate(count){
    // 限制在 16 层 RGBA8 以内（144 MiB）。5,000 张 96×54 图可以按原分辨率驻留。
    for(const [w,h] of [[256,192],[192,128],[128,96],[96,64],[64,48],[48,32],[32,24],[16,16]]){
      tw=w;th=h;cols=Math.floor(side/w);perPage=cols*Math.floor(side/h)
      if(count<=15*perPage)break
    }
    if(count>15*perPage)throw new Error('图片数量超出图集容量')
    pages=Math.min(15,Math.ceil(count/perPage)+1)
    texture=gl.createTexture()
    gl.bindTexture(target,texture)
    gl.texStorage3D(target,1,gl.RGBA8,side,side,pages+1)
    for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(target,p,gl.LINEAR)
    for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(target,p,gl.CLAMP_TO_EDGE)
    if(gl.getError()!==gl.NO_ERROR)throw new Error('无法分配图片图集')
    for(let i=pages*perPage-1;i>=0;i--)free.push(i)
    counts.textures=1
    canvas.dataset.layers=String(pages+1)
  }

  async function decode(a,detail=-1){
    let image,bitmap
    try {
      a.url??=await Promise.resolve().then(()=>alive(a)&&host.resolve(a.file))
      if(!a.url||!alive(a)) {
        if(!a.url)throw new Error('未找到图片')
        return
      }
      image=doc.createElement('img')
      a.image=image
      decoding.add(image)
      image.decoding='async'
      image.crossOrigin='anonymous'
      image.src=a.url
      await image.decode()
      if(!alive(a))return
      const w=image.naturalWidth,h=image.naturalHeight
      if(!w||!h)throw new Error('图片尺寸无效')
      // 大原图解码时控制并发，小缩略图则逐步增加吞吐量。
      concurrency=w*h>2_000_000?3:Math.min(24,concurrency+1)
      a.width=w;a.height=h
      const ratio=detail<0?Math.min(1,tw/w,th/h):Math.min(1,detailSide/w,detailSide/h)
      const width=Math.max(1,Math.round(w*ratio)),height=Math.max(1,Math.round(h*ratio))
      if(ratio<1) {
        if(win.createImageBitmap){
          bitmap=await win.createImageBitmap(image,{resizeWidth:width,resizeHeight:height,
            resizeQuality:'high',premultiplyAlpha:'none'}).catch(()=>null)
        }
        if(!bitmap){
          bitmap=doc.createElement('canvas')
          bitmap.width=width;bitmap.height=height
          bitmap.getContext('2d').drawImage(image,0,0,width,height)
        }
      }
      if(!alive(a))return
      const job={a,detail,width,height,source:bitmap||image}
      if(detail<0)ready.push(job)
      else detailReady=job
      bitmap=null
      requestFrame()
    } catch(err) {
      if(!alive(a))return
      if(detail>=0)a.noDetail=true
      else if(image&&(/^app:|^file:/i.test(a.url)||err.name==='SecurityError')){
        fatal('宿主限制图片纹理读取，已请求切回原图。')
      }else{
        a.failed=true
        counts.failed+=a.uses
        statsDirty=true
        if(!warned){
          warned=true
          error?.('部分图片无法读取，请检查附件路径和文件格式。',false)
        }
        requestFrame()
      }
    } finally {
      decoding.delete(image)
      a.image=null
      bitmap?.close?.()
      if(detail>=0&&detailBusy===a){
        detailBusy=null
        refine=true
      }else if(a.loading){
        a.loading=false
        active--
      }
      pump()
      if(alive(a)&&!active&&!queue.length&&(refine||checkUpload))requestFrame()
    }
  }
  function pump(){
    while(!dead&&!broken&&queue.length&&active<concurrency&&ready.length<64){
      const a=queue.pop()
      if(!alive(a))continue
      a.loading=true
      active++
      void decode(a)
    }
  }
  function sync(nodes){
    if(dead||broken)return
    if(items.length===nodes.length&&items.every((item,i)=>{
      const n=nodes[i]
      return item.asset.file===n.file&&item.x===n.x&&item.y===n.y&&item.w===n.width&&item.h===n.height&&
        item.flipX===(n.excalidraw?.scale?.[0]===-1)&&item.flipY===(n.excalidraw?.scale?.[1]===-1)
    }))return
    const files=new Set(nodes.map(n=>n.file))
    try{
      if(!texture&&files.size)allocate(files.size)
      if(files.size>pages*perPage)throw new Error('图片数量超出当前图集容量')
    }catch(err){fatal(err.message);return}
    for(const [file,a] of assets)if(!files.has(file)){
      assets.delete(file)
      // 宿主可能仍在异步解析路径。删除对象时立即让出其名额，迟到的响应只释放资源。
      if(a.loading){a.loading=false;active--}
      if(detailBusy===a)detailBusy=null
      a.image?.removeAttribute?.('src')
      free.push(a.slot)
      if(a.detail)details[a.detail.index]=null
    }
    for(let i=ready.length-1;i>=0;i--)if(!alive(ready[i].a)){
      ready[i].source.close?.()
      ready.splice(i,1)
    }
    if(detailReady&&!alive(detailReady.a)){
      detailReady.source.close?.()
      detailReady=null
    }
    const additions=[]
    for(const file of files)if(!assets.has(file)){
      const a={file,slot:free.pop()}
      assets.set(file,a)
      additions.push(a)
    }
    for(const a of assets.values())a.uses=0
    counts.loaded=counts.failed=counts.visible=0
    items=nodes.map(n=>{
      const asset=assets.get(n.file)
      asset.uses++
      const item={asset,x:n.x,y:n.y,w:n.width,h:n.height,
        flipX:n.excalidraw?.scale?.[0]===-1,flipY:n.excalidraw?.scale?.[1]===-1}
      if(asset.base){
        counts.loaded++
        if(frame&&intersects(item,frame))counts.visible++
      }else if(asset.failed)counts.failed++
      return item
    })
    counts.total=items.length;counts.unique=assets.size
    queue=queue.filter(alive).concat(additions.reverse())
    dirty=true
    pump()
  }

  function submit({a,source,width,height,detail}){
    try {
      if(!alive(a))return
      const index=detail<0?a.slot%perPage:detail
      const layer=detail<0?Math.floor(a.slot/perPage):pages
      const x=detail<0?index%cols*tw:index%2*detailSide
      const y=detail<0?Math.floor(index/cols)*th:Math.floor(index/2)*detailSide
      gl.texSubImage3D(target,0,x,y,layer,width,height,1,gl.RGBA,gl.UNSIGNED_BYTE,source)
      const tile={x,y,layer,width,height,index}
      if(detail<0)a.base=tile
      else{
        const old=details[detail]
        if(old)old.detail=null
        details[detail]=a
        a.detail=tile
      }
      dirty=true
      checkUpload=true
    } finally {source.close?.()}
  }
  function upload(budget){
    const until=now()+budget.millis
    let done=0
    while(ready.length&&done<budget.limit){
      submit(ready.shift())
      if(++done%budget.interval===0&&now()>=until)break
    }
    if(ready.length)requestFrame()
    pump()
  }
  function rebuild(){
    raster=null
    if(records.length<items.length*12)records=new Float32Array(items.length*12)
    all=extent()
    peak=null
    for(const a of details)if(a)a.maxDemand=0
    blocks.length=detailItems.length=0
    let offset=0
    for(let i=0;i<items.length;i++){
      if(i%blockSize===0)blocks.push(extent())
      const item=items[i]
      const {asset:a,x,y,w,h,flipX,flipY}=item
      const t=a.detail||a.base
      if(!t)continue
      include(blocks[blocks.length-1],x,y,x+w,y+h,1)
      if(!a.noDetail&&(a.width>a.base.width||a.height>a.base.height)){
        item.demand=Math.min(w/a.base.width,h/a.base.height)
        detailItems.push(item)
        if(a.detail)a.maxDemand=Math.max(a.maxDemand,item.demand)
        else if(!peak||item.demand>peak.demand)peak=item
      }
      const ratio=(w*a.height)/(h*a.width)
      records[offset++]=x;records[offset++]=y;records[offset++]=w;records[offset++]=h
      records[offset++]=t.x/side;records[offset++]=t.y/side
      records[offset++]=t.width/side;records[offset++]=t.height/side
      records[offset++]=t.layer;records[offset++]=(flipX?-1:1)*Math.max(1,ratio)
      records[offset++]=(flipY?-1:1)*Math.max(1,1/ratio);records[offset++]=0
    }
    for(const b of blocks)if(b.count)include(all,b.left,b.top,b.right,b.bottom,b.count)
    if(offset)gl.bufferData(gl.ARRAY_BUFFER,records,gl.DYNAMIC_DRAW,0,offset)
    counts.loaded=offset/12
    statsDirty=true
    dirty=false
  }

  function visibility(view){
    const full=covered(all,view)
    if(full>=0)return full
    let visible=0
    for(let i=0;i<blocks.length;i++){
      const n=covered(blocks[i],view)
      if(n>=0){visible+=n;continue}
      const end=Math.min((i+1)*blockSize,items.length)
      for(let j=i*blockSize;j<end;j++){
        if(items[j].asset.base&&intersects(items[j],view))visible++
      }
    }
    return visible
  }

  function wantsDetail(){
    return counts.visible>0&&!!peak&&peak.demand*frame.pixels>=detailThreshold
  }

  // 只在相机停稳且底图已交付后运行。解码期间若发生了缩放或换图，
  // 重新核对热点和空槽，迟到的位图不能冲掉刚进入视口的高清内容。
  function refineView(){
    refine=false
    let candidate=null,largest=0,slot=-1
    if(wantsDetail()){
      const empty=details.indexOf(null)
      if(counts.visible===counts.loaded&&!peak.asset.noDetail){
        // 全部入屏时，最高需求和四个高清格的占用信息在重建实例时已经算好。
        candidate=peak.asset
        slot=empty>=0?empty:details.findIndex(a=>a.maxDemand*frame.pixels<detailThreshold)
      }else{
        tick++
        for(const item of detailItems){
          const a=item.asset
          if(a.noDetail||item.demand*frame.pixels<detailThreshold||!intersects(item,frame))continue
          if(a.detail)a.seen=tick
          else if(item.demand>largest){candidate=a;largest=item.demand}
        }
        slot=empty>=0?empty:details.findIndex(a=>a.seen!==tick)
      }
    }
    if(detailReady){
      const job=detailReady
      detailReady=null
      if(slot>=0&&job.a===candidate){
        job.detail=slot
        submit(job)
        return
      }
      job.source.close?.()
    }
    if(candidate&&slot>=0){
      detailBusy=candidate
      void decode(candidate,slot)
    }
  }

  function publish(){
    if(statsDirty||wasPending===undefined){
      for(const key in counts){
        const value=String(counts[key])
        if(canvas.dataset[key]!==value)canvas.dataset[key]=value
      }
      statsDirty=false
    }
    const busy=pending()
    if(busy!==wasPending){
      wasPending=busy
      canvas.dataset.pending=String(busy)
    }
  }

  // 全景平移或小幅缩放时直接复用合成器持有的真实画面。只相对上次 WebGL
  // 提交做变换，不累计误差。此前被裁掉的区域可能进入屏幕时必须重新光栅化。
  function reuseRaster(){
    if(!raster||raster.w!==frame.w||raster.h!==frame.h||raster.scale!==frame.scale)return false
    const ratio=frame.z/raster.z
    if(ratio<.9||ratio>1.1)return false
    if(covered(all,raster)!==all.count&&
        (frame.left<raster.left||frame.top<raster.top||frame.right>raster.right||frame.bottom>raster.bottom))return false
    const dx=frame.x-raster.x*ratio,dy=frame.y-raster.y*ratio
    canvas.style.transform='translate3d('+dx+'px,'+dy+'px,0) scale('+ratio+')'
    transformed=true
    return true
  }

  function draw(camera,w,h,dpr=1,moving=false){
    if(dead||broken)return
    notified=false
    if(w<=0||h<=0)return
    try {
      const scale=Math.min(dpr||1,2,8192/Math.max(w,h))
      const {x,y,z}=camera
      const changed=!frame||frame.x!==x||frame.y!==y||frame.z!==z||frame.w!==w||frame.h!==h||frame.scale!==scale
      const settle=transformed&&!moving
      if(!changed&&!settle&&!wasPending&&!pending())return
      if(changed){
        frame={x,y,z,w,h,scale,pixels:z*scale,left:-x/z,top:-y/z,right:(w-x)/z,bottom:(h-y)/z}
      }
      if(ready.length)upload(moving?movingBudget:idleBudget)
      let paint=changed||dirty||settle
      if(dirty)rebuild()
      if(paint){
        const visible=visibility(frame)
        if(visible!==counts.visible){counts.visible=visible;statsDirty=true}
        refine=wantsDetail()||!!detailReady
      }
      const loading=active||queue.length||ready.length
      if(refine&&!loading&&!detailBusy){
        if(moving){
          if(paint)requestFrame()
        }else{
          refineView()
          if(dirty){
            rebuild()
            paint=true
            refine=wantsDetail()
            if(refine)requestFrame()
          }
        }
      }
      // 连续滚动不逐批同步查询驱动。首次提交及上传完成时仍检查错误。
      if(checkUpload&&(!moving||!loading||!checked)){
        if(gl.getError()!==gl.NO_ERROR)throw new Error('无法上传图片纹理')
        checkUpload=false
      }
      publish()
      // 浏览器会保留已交给合成器的图像。视频、光标等其他图层刷新时不碰
      // WebGL 默认帧缓冲，也不为等待中的全量替换先提交一张空帧。
      if(counts.loaded&&!paint)return
      if(!counts.loaded&&(!presented||counts.total>counts.failed))return
      if(moving&&counts.loaded&&reuseRaster())return
      const width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale))
      if(canvas.width!==width)canvas.width=width
      if(canvas.height!==height)canvas.height=height
      gl.viewport(0,0,width,height)
      gl.clear(gl.COLOR_BUFFER_BIT)
      if(counts.loaded){
        gl.uniform3f(cameraLoc,x,y,z)
        gl.uniform2f(viewportLoc,w,h)
        gl.uniform1f(pixelLoc,z*scale)
        gl.uniform3f(cardBgLoc,cardBg[0],cardBg[1],cardBg[2])
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,counts.loaded)
        if(!checked&&gl.getError()!==gl.NO_ERROR)throw new Error('无法绘制图片图集')
        checked=true
      }
      presented=counts.loaded>0
      raster=presented?frame:null
      if(transformed){canvas.style.transform='';transformed=false}
    }catch(err){fatal(err.message)}
  }
  function destroy(){
    if(dead)return
    dead=true
    canvas.removeEventListener('webglcontextlost',lost)
    canvas.remove()
    for(const image of decoding)image.removeAttribute?.('src')
    decoding.clear()
    for(const job of ready)job.source.close?.()
    detailReady?.source.close?.()
    detailReady=null
    assets.clear()
    queue.length=items.length=ready.length=free.length=0
    blocks.length=detailItems.length=0
    details.fill(null)
    canvas.dataset.pending='false'
    if(texture)gl.deleteTexture(texture)
    gl.deleteBuffer(buffer)
    gl.deleteBuffer(quad)
    gl.deleteProgram(program)
  }
  return {canvas,sync,draw,pending,stats:()=>({...counts}),refreshTheme(){cardBg=resolveCardBg();dirty=true;raster=null;requestFrame()},destroy}
}
