import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createImageAtlas} from '../web/ui/image-atlas.js'

const wait=()=>new Promise(resolve=>setImmediate(resolve))
const item=(file,x=0,y=0,width=96,height=54)=>({type:'file',file,x,y,width,height})
const camera={x:0,y:0,z:1}

function fixture({resolve=async file=>'blob:'+file,width=96,height=54,lost=false,clock=performance}={}){
  const log={uploads:[],buffers:[],draws:[],calls:[],errors:[],closed:0,frames:0,clears:0,viewports:0}
  const gl={
    NO_ERROR:0,DYNAMIC_DRAW:1,
    getParameter:()=>4096,getProgramParameter:()=>true,
    createProgram:()=>({}),createShader:()=>({}),createTexture:()=>({}),createBuffer:()=>({}),
    shaderSource(){},compileShader(){},attachShader(){},deleteShader(){},deleteProgram(){},
    linkProgram(){},useProgram(){},getUniformLocation(){},bindBuffer(){},enableVertexAttribArray(){},
    vertexAttribPointer(){},vertexAttribDivisor(){},enable(){},blendFunc(){},bindTexture(){},texParameteri(){},
    viewport(){log.viewports++},clear(){log.clears++},uniform3f(){},uniform2f(){},uniform1f(){},deleteBuffer(){},
    deleteTexture(){log.deleted=true},
    texStorage3D(_target,_levels,_format,w,h,d){log.bytes=w*h*d*4},
    texSubImage3D(target,level,x,y,z,w,h,depth,format,type,source){
      log.uploads.push({x,y,z,w,h,src:source.src})
    },
    bufferData(target,data,usage,start,count){if(usage===1)log.buffers.push(data.slice(start,start+count))},
    drawArraysInstanced(mode,start,vertices,count){log.draws.push([vertices,count])},
    getError:()=>lost?1285:0
  }
  const canvas=Object.assign(new EventTarget(),{
    dataset:{},style:{},getContext:(_,options)=>{log.options=options;return gl},setAttribute(){},remove(){log.removed=true}
  })
  const doc={
    defaultView:{performance:clock,createImageBitmap:async source=>({src:source.src,close(){log.closed++}})},
    createElement:kind=>kind==='canvas'?canvas:{naturalWidth:width,naturalHeight:height,decode:async()=>{}}
  }
  const atlas=createImageAtlas({ownerDocument:doc,append(){}},{
    resolve(file){log.calls.push(file);return resolve(file)}
  },{invalidate(){log.frames++},error(...args){log.errors.push(args)}})
  return {atlas,log,canvas}
}

test('没有 WebGL2 时保留 DOM 渲染路径',()=>{
  const parent={ownerDocument:{createElement:()=>({getContext:()=>null})}}
  assert.equal(createImageAtlas(parent,{},{}),null)
})

test('乱序解码仍保持画布层级，文件去重，相机变换只更新 uniform',async t=>{
  let finish
  const {atlas,log}=fixture({resolve:file=>file==='slow.png'?new Promise(resolve=>{finish=resolve}):'blob:'+file})
  t.after(()=>atlas.destroy())
  const nodes=[item('slow.png',10),item('fast.jpg',100),item('slow.png',300)]
  atlas.sync(nodes)
  await wait()
  atlas.draw(camera,250,100,2)
  assert.equal(atlas.stats().loaded,1)
  finish('blob:slow.png')
  await wait()
  atlas.draw(camera,250,100,2)
  assert.deepEqual(atlas.stats(),{total:3,loaded:3,visible:2,unique:2,failed:0,textures:1})
  const data=log.buffers.at(-1)
  assert.deepEqual([data[0],data[12],data[24]],[10,100,300])
  assert.equal(data[4],data[28])
  assert.notEqual(data[4],data[16])
  const writes=log.buffers.length
  for(let i=0;i<120;i++){
    atlas.sync(nodes.map(node=>({...node})))
    atlas.draw({x:-280,y:0,z:1},250,100,2)
  }
  assert.equal(log.buffers.length,writes)
  assert.equal(log.calls.length,2)
  assert.equal(log.uploads.length,2)
  assert.equal(atlas.stats().visible,1)
  assert.deepEqual(log.draws.at(-1),[4,3])
  nodes[0].x=410
  atlas.sync(nodes)
  atlas.draw(camera,600,300)
  assert.equal(log.buffers.at(-1)[0],410)
  assert.equal(log.uploads.length,2)
})

test('五千张不同小图全量驻留，分帧上传且每帧仅一次实例绘制',async t=>{
  const {atlas,log,canvas}=fixture()
  t.after(()=>atlas.destroy())
  const nodes=Array.from({length:5000},(_,i)=>item(i+'.png',i%100*100,Math.floor(i/100)*60))
  atlas.sync(nodes)
  for(let i=0;i<200&&atlas.stats().loaded<nodes.length;i++){
    await wait()
    const before=log.uploads.length
    atlas.draw({x:0,y:0,z:.1},1000,300,1)
    assert.ok(log.uploads.length-before<=96)
  }
  assert.deepEqual(atlas.stats(),{total:5000,unique:5000,visible:5000,loaded:5000,failed:0,textures:1})
  assert.equal(canvas.dataset.visible,'5000')
  assert.equal(log.errors.length,0)
  assert.equal(log.calls.length,5000)
  assert.equal(new Set(log.uploads.map(t=>[t.x,t.y,t.z].join(','))).size,5000)
  assert.ok(log.uploads.every(t=>t.w===96&&t.h===54))
  assert.ok(log.bytes<=144*1024*1024)
  assert.deepEqual(log.draws.at(-1),[4,5000])
})

test('近景补齐过程中保留已上传的真实缩略图，位图用完即释放',async()=>{
  const {atlas,log}=fixture({width:2048,height:1024})
  atlas.sync([item('large.webp',0,0,800,400)])
  await wait()
  atlas.draw(camera,1000,500)
  assert.equal(atlas.stats().loaded,1)
  assert.equal(log.uploads[0].w,256)
  await wait()
  atlas.draw(camera,1000,500)
  assert.equal(log.calls.length,1)
  assert.equal(log.uploads[1].w,768)
  assert.equal(log.closed,2)
  assert.equal(atlas.stats().loaded,1)
  atlas.destroy()
  assert.ok(log.removed&&log.deleted)
})

test('删除未完成任务、缺失文件和设备丢失都可控，迟到的旧帧不会覆盖新图',async()=>{
  let finish
  const {atlas,log,canvas}=fixture({resolve:file=>{
    if(file==='pending.png')return new Promise(resolve=>{finish=resolve})
    if(file==='broken.png')throw new Error('not found')
    return 'blob:'+file
  }})
  atlas.sync([item('pending.png')])
  await wait()
  atlas.sync([item('current.png'),item('broken.png'),item('broken.png',120)])
  finish('blob:pending.png')
  await wait()
  atlas.draw(camera,400,400)
  assert.deepEqual(log.uploads.map(job=>job.src),['blob:current.png'])
  assert.equal(atlas.stats().failed,2)
  assert.equal(log.errors[0][1],false)
  canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true}))
  assert.equal(log.errors.length,2)
  assert.equal(log.errors[1][1],true)
  atlas.destroy()
  atlas.destroy()
})

test('显存申请失败时只通知宿主一次并停止提交',()=>{
  const {atlas,log}=fixture({lost:true})
  atlas.sync([item('photo.png')])
  atlas.sync([item('photo.png')])
  atlas.draw(camera,640,480)
  assert.equal(log.errors.length,1)
  assert.equal(log.errors[0][1],true)
  assert.equal(log.draws.length,0)
  atlas.destroy()
})

test('静态图集：混合层重绘时不清屏、不读回、不重复提交实例',async t=>{
  const {atlas,log,canvas}=fixture()
  t.after(()=>atlas.destroy())
  const nodes=[item('one.png'),item('one.png',140)]
  atlas.sync(nodes)
  await wait()
  atlas.draw(camera,400,200)
  assert.notEqual(log.options.preserveDrawingBuffer,true)
  assert.equal(atlas.pending(),false)
  assert.equal(canvas.dataset.pending,'false')
  atlas.sync(nodes.map(n=>({...n})))
  atlas.draw({...camera},400,200)
  atlas.draw(camera,400,200,1,true)
  assert.deepEqual([log.clears,log.viewports,log.draws.length,log.buffers.length],[1,1,1,1])
  atlas.draw(camera,400,200,2)
  assert.equal(log.draws.length,2)
  assert.equal(canvas.width,800)
  assert.equal(log.buffers.length,1)
  assert.equal(log.uploads.length,1)
})

test('静态图集：相机改变后区分完整、部分和完全离屏，重复文件按节点计数',async t=>{
  const {atlas,log}=fixture()
  t.after(()=>atlas.destroy())
  atlas.sync([item('a.png'),item('b.png',100),item('a.png',200)])
  await wait()
  const cam={...camera}
  atlas.draw(cam,300,100)
  assert.equal(atlas.stats().visible,3)
  cam.x=-96
  atlas.draw(cam,300,100,1,true)
  assert.equal(atlas.stats().visible,2)
  cam.x=-296
  atlas.draw(cam,300,100,1,true)
  assert.equal(atlas.stats().visible,0)
  cam.x=4
  atlas.draw(cam,300,100)
  assert.equal(atlas.stats().visible,3)
  assert.equal(log.buffers.length,1)
  assert.equal(log.uploads.length,2)
})

test('全景移动复用成图，按原始相机变换，停下或切换屏幕密度就重新绘制',async t=>{
  const {atlas,canvas,log}=fixture()
  t.after(()=>atlas.destroy())
  atlas.sync([item('a.png'),item('b.png',130)])
  await wait()
  atlas.draw({x:20,y:10,z:1},400,200)
  atlas.draw({x:0,y:0,z:1},400,200,1,true)
  assert.equal(canvas.style.transform,'translate3d(-20px,-10px,0) scale(1)')
  const zoom={x:25,y:2,z:1.05}
  atlas.draw(zoom,400,200,1,true)
  assert.equal(canvas.style.transform,'translate3d(4px,-8.5px,0) scale(1.05)')
  assert.equal(log.draws.length,1)
  atlas.draw(zoom,400,200)
  assert.equal(log.draws.length,2)
  assert.equal(canvas.style.transform,'')
  atlas.draw(zoom,400,200,2,true)
  assert.equal(log.draws.length,3)
  assert.equal(canvas.width,800)
  assert.equal(log.uploads.length,2)
})

test('裁剪过的图片重新进入、节点几何变化和大幅缩放都必须提交新图',async t=>{
  const {atlas,canvas,log}=fixture()
  t.after(()=>atlas.destroy())
  atlas.sync([item('a.png',-24)])
  await wait()
  atlas.draw(camera,400,200)
  const inside={x:40,y:8,z:1}
  atlas.draw(inside,400,200,1,true)
  assert.equal(log.draws.length,2)
  atlas.draw({...inside,x:42},400,200,1,true)
  assert.equal(log.draws.length,2)
  atlas.sync([item('a.png',0)])
  atlas.draw(inside,400,200,1,true)
  assert.equal(canvas.style.transform,'')
  assert.equal(log.draws.length,3)
  atlas.draw({...inside,z:1.4},400,200,1,true)
  assert.equal(log.draws.length,4)
})

test('静态图集：替换任务等待期间保留旧帧，异步到达后更新一次，显式清空才移除',async t=>{
  let finish
  const {atlas,log}=fixture({resolve:name=>name==='old.png'?'blob:old':new Promise(resolve=>{finish=resolve})})
  t.after(()=>atlas.destroy())
  atlas.sync([item('old.png')])
  await wait()
  atlas.draw(camera,400,200)
  atlas.sync([item('new.png')])
  await wait()
  atlas.draw(camera,400,200)
  assert.equal(log.clears,1)
  assert.equal(atlas.pending(),true)
  const before=log.frames
  finish('blob:new')
  await wait()
  assert.equal(log.frames,before+1)
  atlas.draw(camera,400,200)
  assert.equal(log.draws.length,2)
  assert.equal(atlas.pending(),false)
  atlas.sync([])
  atlas.draw(camera,400,200)
  atlas.draw(camera,400,200)
  assert.equal(log.clears,3)
  assert.equal(log.draws.length,2)
})

test('静态图集：模拟时钟控制移动上传预算，剩余任务持续唤醒',async t=>{
  let time=0
  const {atlas,log}=fixture({clock:{now:()=>++time}})
  t.after(()=>atlas.destroy())
  atlas.sync([item('a.png'),item('b.png',110),item('c.png',220)])
  await wait()
  const before=log.frames
  atlas.draw(camera,400,200,1,true)
  assert.equal(log.uploads.length,1)
  assert.equal(atlas.pending(),true)
  assert.equal(log.frames,before+1)
  atlas.draw(camera,400,200)
  assert.equal(atlas.stats().loaded,3)
  assert.equal(atlas.stats().visible,3)
  assert.equal(atlas.pending(),false)
})

test('静态图集：运动结束后同一相机补齐近景，过期的高清位图只释放',async t=>{
  const {atlas,log}=fixture({width:2048,height:1024})
  t.after(()=>atlas.destroy())
  atlas.sync([item('big.png',0,0,800,400)])
  await wait()
  atlas.draw(camera,1000,500,1,true)
  await wait()
  assert.equal(log.uploads.length,1)
  assert.equal(atlas.pending(),true)
  atlas.draw(camera,1000,500)
  await wait()
  assert.equal(log.clears,1)
  atlas.draw({...camera,z:.2},1000,500)
  assert.equal(log.closed,2)
  assert.equal(log.uploads.length,1)
  assert.equal(atlas.pending(),false)
  atlas.draw(camera,1000,500)
  await wait()
  atlas.draw(camera,1000,500)
  assert.equal(log.uploads.at(-1).w,768)
  assert.equal(atlas.pending(),false)
})

test('静态图集：设备丢失后迟到的解码不会触发提交',async()=>{
  let finish
  const {atlas,log,canvas}=fixture({resolve:()=>new Promise(resolve=>{finish=resolve})})
  atlas.sync([item('a.png')])
  await wait()
  atlas.draw(camera,240,160)
  assert.equal(atlas.pending(),true)
  canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true}))
  finish('blob:a')
  await wait()
  atlas.draw(camera,240,160)
  assert.equal(atlas.pending(),false)
  assert.equal(canvas.dataset.pending,'false')
  assert.equal(log.errors.length,1)
  assert.equal(log.clears,0)
  assert.equal(log.uploads.length,0)
  atlas.destroy()
})

test('静态图集：撤回未完成的路径解析后不再等待，迟到的结果不会唤醒静态层',async t=>{
  let finish
  const {atlas,log}=fixture({resolve:()=>new Promise(resolve=>{finish=resolve})})
  t.after(()=>atlas.destroy())
  assert.equal(atlas.pending(),false)
  atlas.sync([item('pending.avif')])
  await wait()
  atlas.sync([])
  atlas.draw(camera,200,100)
  assert.equal(atlas.pending(),false)
  const scheduled=log.frames
  finish('blob:pending')
  await wait()
  assert.equal(log.frames,scheduled)
  assert.equal(log.uploads.length,0)
  assert.equal(log.draws.length,0)
})

test('静态图集：独立失败只更新节点统计，不清除现有图片',async t=>{
  let reject
  const {atlas,canvas,log}=fixture({resolve:file=>file==='a.png'?'blob:a':
    new Promise((_,fail)=>{reject=fail})})
  t.after(()=>atlas.destroy())
  atlas.sync([item('a.png'),item('unknown.jpg',100),item('unknown.jpg',200)])
  await wait()
  atlas.draw(camera,300,160)
  assert.equal(log.clears,1)
  reject(new Error('missing'))
  await wait()
  atlas.draw(camera,300,160)
  assert.equal(atlas.pending(),false)
  assert.equal(canvas.dataset.failed,'2')
  assert.equal(atlas.stats().visible,1)
  assert.equal(log.clears,1)
  assert.equal(log.draws.length,1)
})
