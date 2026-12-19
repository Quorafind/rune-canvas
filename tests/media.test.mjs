// node --test tests/media.test.mjs
// 所有设备、计时器与浏览器上下文仅存在于本测试的对象中，不访问麦克风。
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {File} from 'node:buffer'
import {createMedia, createRecorder, mediaKind} from '../web/media.js'
import {createVideoPool} from '../web/video-share.js'

const tick = () => new Promise(resolve => setImmediate(resolve))

class Element extends EventTarget {
  constructor(tag, ownerDocument) {
    super()
    Object.assign(this, {tag, ownerDocument, children:[], dataset:{}, style:{}, attrs:{},
      paused:true, videoWidth:1920, videoHeight:1080, duration:10, currentTime:0})
  }
  append(...nodes) {
    this.children.push(...nodes)
    for (const el of nodes) if (el instanceof Element) el.parentNode = this
  }
  replaceChildren() { this.children.length = 0 }
  setAttribute(k, v) { this.attrs[k] = v }
  removeAttribute(k) { delete this[k] }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(k => k !== this)
    this.parentNode = null
  }
  insertBefore(child) { this.append(child) }
  async play() { this.paused = false; this.dispatchEvent(new Event('play')) }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')) }
  load() {}
  find(key) {
    if (this.attrs['aria-label'] === key || this.tag === key) return this
    for (const child of this.children) {
      const result = child.find?.(key)
      if (result) return result
    }
  }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')) }
  requestVideoFrameCallback(fn) { this.frame = fn; return 1 }
  cancelVideoFrameCallback() { this.frame = null }
  getContext() { return {transferFromImageBitmap: bitmap => { this.bitmap = bitmap }} }
}

class FakeRecorder {
  static isTypeSupported(type) { return type.includes('webm') }
  constructor(stream, settings) { this.mimeType = settings.mimeType }
  start() { this.state = 'recording' }
  pause() { this.state = 'paused' }
  resume() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    queueMicrotask(() => {
      this.ondataavailable?.({data:new Blob(['fake'], {type:this.mimeType})})
      this.onstop?.()
    })
  }
}

function setup() {
  const log = {requests:0, releases:0, stops:0, errors:[], clips:[]}
  const track = {enabled:true, stop() { log.releases++ }}
  const stream = {getTracks:() => [track], getAudioTracks:() => [track]}
  const devices = {async getUserMedia(constraints) {
    assert.deepEqual(constraints, {audio:true, video:false})
    log.requests++
    return stream
  }}
  const win = Object.assign(new EventTarget(), {
    setInterval() {}, clearInterval() {}, File, performance, devicePixelRatio:1,
    MediaRecorder:FakeRecorder, navigator:{mediaDevices:devices},
    createImageBitmap:async (_, options) => ({
      width:options.resizeWidth, height:options.resizeHeight, close() {},
    }),
  })
  const doc = Object.assign(new EventTarget(),{defaultView:win,
    createElement:tag => new Element(tag, doc),
    createElementNS:(_, tag) => new Element(tag, doc)})
  const parent = new Element('section', doc)
  const hooks = {
    onClip(file) { log.clips.push(file) },
    onStop() { log.stops++ },
    onError(error) { log.errors.push(error) },
  }
  return {parent, track, stream, devices, hooks, log}
}

test('图片背景和音频进度无需麦克风权限', async () => {
  const {parent, log} = setup()
  const image = createMedia(parent, 'blob:sample', 'image.jpg', {backgroundStyle:'repeat'})
  parent.find('img').onload()
  assert.equal(parent.children[0].style.backgroundImage, 'url("blob:sample")')
  image.destroy()
  const audio = createMedia(parent, 'blob:sample', 'voice.wav')
  const sound = parent.find('audio')
  assert.equal(sound.paused, true)
  parent.find('播放').click()
  await tick()
  assert.equal(sound.paused, false)
  const seek = parent.find('播放进度')
  seek.value = 0.5
  seek.dispatchEvent(new Event('input'))
  assert.equal(sound.currentTime, 5)
  audio.destroy()
  assert.equal(parent.children.length, 0)
  assert.equal(log.requests, 0)
})

test('图片画中画保留原件，销毁节点时关闭独立窗口', async () => {
  const {parent} = setup()
  const doc = parent.ownerDocument
  const floating = Object.assign(new EventTarget(), {
    document:{...doc, body:new Element('body', doc)},
    close() { this.closed = true; this.dispatchEvent(new Event('pagehide')) },
  })
  doc.defaultView.documentPictureInPicture = {requestWindow:async () => floating}
  const image = createMedia(parent, 'blob:sample', '素材#1.png')
  const source = parent.find('img')
  Object.assign(source, {naturalWidth:1200, naturalHeight:900})
  parent.find('图片画中画').click()
  await tick()
  assert.equal(parent.find('img'), source)
  assert.equal(floating.document.body.find('img').src, 'blob:sample')
  image.destroy()
  assert.equal(floating.closed, true)
})

test('首帧就绪后切远景、放大恢复直出，用户暂停优先且离屏保留来源', async () => {
  const {parent} = setup()
  const live = createMedia(parent, 'blob:sample', 'v.webm')
  const video = parent.find('video')
  live.update({visible:true, width:124, height:84, videoCount:8})
  await tick()
  assert.equal(video.paused, false)
  assert.equal(parent.find('canvas'), undefined)
  video.frame(100)
  await tick()
  assert.equal(parent.find('canvas').bitmap.width, 128)
  const near = {visible:true, width:724, height:500, videoCount:1}
  live.update(near)
  assert.equal(parent.find('canvas'), undefined)
  parent.find('暂停').click()
  live.update(near)
  assert.equal(video.paused, true)
  parent.find('播放').click()
  await tick()
  assert.equal(video.paused, false)
  live.update({...near, visible:false})
  assert.equal(video.paused, true)
  assert.equal(video.src, 'blob:sample')
  live.destroy()
  assert.equal(video.src, undefined)
})

function sharedPair(){
  const {parent}=setup(),doc=parent.ownerDocument
  const sources=[],copies=[]
  doc.createElement=tag=>{
    const el=new Element(tag,doc)
    if(tag==='video')sources.push(el)
    if(tag==='canvas')el.getContext=kind=>kind==='2d'?{drawImage(source){copies.push([el,source])}}:null
    return el
  }
  const pool=createVideoPool(doc)
  const sheet=()=>{const root=new Element('section',doc)
    const live=createMedia(root,'blob:sample','同一视频.mp4',{videoPool:pool})
    live.update({visible:true,width:122,height:68,videoCount:2})
    return {root,live}
  }
  const a=sheet(),b=sheet(),decoder=sources.find(s=>s.src)
  decoder.readyState=4
  return {a,b,decoder,copies,sources,pool}
}

test('两个自动播放实例共用时间线与同档帧，暂停其中一个时保留画面，另一张继续',async()=>{
  const {a,b,decoder,copies,sources,pool}=sharedPair()
  await tick()
  assert.equal(sources.filter(v=>v.src).length,1)
  decoder.currentTime=2.75
  decoder.frame(100)
  assert.equal(copies.length,2)
  assert.equal(copies[0][1],decoder)
  assert.equal(copies[1][1],copies[0][0])
  decoder.frame(117)
  assert.equal(copies.length,2)
  const cover=a.root.find('canvas')
  a.root.find('暂停').click()
  const player=a.root.find('video')
  assert.equal(player.currentTime,2.75)
  assert.ok(player.paused)
  assert.equal(a.root.find('canvas'),cover)
  assert.equal(decoder.paused,false)
  decoder.frame(178)
  assert.equal(copies.length,3)
  player.readyState=4
  player.dispatchEvent(new Event('loadeddata'))
  assert.equal(a.root.find('canvas'),undefined)
  a.live.destroy()
  b.live.destroy()
  assert.equal(decoder.src,undefined)
  assert.equal(decoder.frame,null)
  pool.destroy()
})

test('共享预览按可见需求启停，拖动某卡进度不会改变其他卡的时间',async()=>{
  const {a,b,decoder,pool}=sharedPair()
  await tick()
  const view={visible:false,width:90,height:56,videoCount:2}
  a.live.update(view)
  assert.equal(decoder.paused,false)
  b.live.update(view)
  assert.equal(decoder.paused,true)
  b.live.update({...view,visible:true})
  await tick()
  assert.equal(decoder.paused,false)
  a.live.update({...view,visible:true})
  decoder.currentTime=3
  decoder.frame(210)
  const seek=a.root.find('播放进度')
  seek.value=.65
  seek.dispatchEvent(new Event('input'))
  await tick()
  assert.equal(a.root.find('video').currentTime,6.5)
  assert.equal(a.root.find('video').paused,false)
  assert.equal(decoder.currentTime,3)
  assert.equal(decoder.paused,false)
  a.live.destroy();b.live.destroy();pool.destroy()
})

test('解除静音和大幅放大独立接管，向上切档等到相机停稳',async()=>{
  const {a,b,decoder,pool}=sharedPair()
  await tick()
  decoder.currentTime=2.1
  decoder.frame(100)
  a.root.find('取消静音').click()
  await tick()
  assert.equal(a.root.find('video').muted,false)
  assert.equal(decoder.muted,true)
  const zoom={visible:true,width:1350,height:800,videoCount:2}
  b.live.update({...zoom,moving:true})
  assert.equal(b.root.find('video').src,undefined)
  b.live.update({...zoom,moving:false})
  await tick()
  assert.equal(b.root.find('video').src,'blob:sample')
  assert.equal(b.root.find('video').currentTime,2.1)
  assert.equal(decoder.src,undefined)
  a.live.destroy();b.live.destroy();pool.destroy()
})

test('单独视频远景直接呈现，避免在平移时重复生成位图',async()=>{
  const {parent}=setup()
  const live=createMedia(parent,'blob:other','不同源.mp4')
  live.update({visible:true,width:140,height:70,videoCount:4,moving:true})
  await tick()
  const video=parent.find('video')
  assert.equal(video.paused,false)
  assert.equal(video.frame,undefined)
  assert.equal(parent.find('canvas'),undefined)
  live.destroy()
})

test('缩回后先显示原生画面，等共用解码器交付再合并，手动操作的卡片不跟随',async()=>{
  const {a,b,decoder,pool}=sharedPair()
  const large={visible:true,width:1400,height:720,videoCount:2}
  const small={...large,width:150,height:92}
  await tick()
  decoder.currentTime=3.5
  decoder.frame(100)
  a.live.update(large)
  await tick()
  const player=a.root.find('video')
  player.readyState=4
  player.dispatchEvent(new Event('loadeddata'))
  assert.equal(a.root.find('canvas'),undefined)
  a.live.update({...small,moving:true})
  assert.equal(a.root.children[0].dataset.playback,'direct')
  a.live.update(small)
  assert.equal(player.src,'blob:sample')
  assert.equal(player.paused,false)
  decoder.frame(210)
  assert.ok(a.root.find('canvas'))
  assert.equal(player.src,undefined)
  assert.equal(player.paused,true)
  b.live.update(large)
  await tick()
  b.root.find('暂停').click()
  b.live.update(small)
  assert.equal(b.root.children[0].dataset.playback,'direct')
  assert.equal(b.root.find('video').paused,true)
  a.live.destroy();b.live.destroy();pool.destroy()
})

test('独立多路原视频持续播放，开始平移后不再上传异步返回的缩略帧',async()=>{
  const {parent}=setup()
  let complete,closed=false
  parent.ownerDocument.defaultView.createImageBitmap=()=>new Promise(res=>{complete=res})
  const live=createMedia(parent,'blob:other','另一段.mp4')
  const view={visible:true,width:140,height:70,videoCount:7}
  live.update(view)
  await tick()
  const video=parent.find('video')
  video.frame(95)
  live.update({...view,moving:true})
  complete({width:150,height:70,close(){closed=true}})
  await tick()
  assert.equal(closed,true)
  assert.equal(video.paused,false)
  assert.equal(parent.find('canvas'),undefined)
  live.destroy()
})

test('共用解码失败会回到各自的原生视频，并保留最后一帧直到交接成功',async()=>{
  const {a,b,decoder,pool}=sharedPair()
  await tick()
  decoder.frame(100)
  decoder.dispatchEvent(new Event('error'))
  await tick()
  for(const {root,live} of [a,b]){
    assert.ok(root.find('canvas'))
    const player=root.find('video')
    assert.equal(player.src,'blob:sample')
    assert.equal(player.paused,false)
    player.readyState=4
    player.dispatchEvent(new Event('loadeddata'))
    assert.equal(root.find('canvas'),undefined)
    live.destroy()
  }
  pool.destroy()
})

test('宿主恢复前台时只自动续播可见视频，共享实例和独立视频都尊重手动暂停',async()=>{
  const {a,b,decoder,pool}=sharedPair()
  const doc=a.root.ownerDocument
  const root=new Element('section',doc)
  const direct=createMedia(root,'blob:clip','独立.mp4')
  direct.update({visible:true,width:200,height:120,videoCount:3})
  await tick()
  a.root.find('暂停').click()
  doc.hidden=true
  decoder.pause()
  root.find('video').pause()
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.ok(decoder.paused&&root.find('video').paused)
  doc.hidden=false
  doc.dispatchEvent(new Event('visibilitychange'))
  await tick()
  assert.equal(decoder.paused,false)
  assert.equal(root.find('video').paused,false)
  assert.equal(a.root.find('video').paused,true)
  assert.equal(b.root.children[0].dataset.playing,'true')
  direct.destroy();a.live.destroy();b.live.destroy();pool.destroy()
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.ok(decoder.paused)
})

test('暂停禁用输入轨道，结束立即释放设备，最后一块音频参与保存', async () => {
  const {parent, track, hooks, log} = setup()
  const recorder = createRecorder(parent, hooks)
  await tick()
  assert.equal(log.requests, 1)
  parent.find('暂停录音').click()
  assert.equal(track.enabled, false)
  parent.find('继续录音').click()
  assert.equal(track.enabled, true)
  recorder.stop()
  assert.equal(log.releases, 1)
  await tick()
  assert.equal(log.clips.length, 1)
  assert.equal(mediaKind(log.clips[0].name), 'audio')
  assert.equal(await log.clips[0].text(), 'fake')
  assert.equal(log.stops, 1)
  assert.deepEqual(log.errors, [])
  assert.equal(parent.children.length, 0)
})

test('保存失败后重试原音频，不再次打开输入设备', async () => {
  const {parent, hooks, log} = setup()
  const recorder = createRecorder(parent, {...hooks, async onClip(file) {
    log.clips.push(file)
    if (log.clips.length === 1) throw new Error('写入失败')
  }})
  await tick()
  recorder.stop()
  await tick()
  assert.deepEqual(log.errors, ['写入失败'])
  parent.find('重试保存').click()
  await tick()
  assert.equal(log.clips[0], log.clips[1])
  assert.equal(log.requests, 1)
  assert.equal(log.releases, 1)
  assert.equal(log.stops, 1)
})

test('销毁、迟到授权和拒绝授权均不产生录音文件', async () => {
  const {parent, devices, stream, hooks, log} = setup()
  const cancelled = createRecorder(parent, hooks)
  await tick()
  cancelled.destroy()
  await tick()
  assert.equal(log.releases, 1)
  const {promise, resolve} = Promise.withResolvers()
  devices.getUserMedia = () => promise
  const late = createRecorder(parent, hooks)
  await tick()
  late.stop()
  resolve(stream)
  await tick()
  assert.equal(log.releases, 2)
  devices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError') }
  createRecorder(parent, hooks)
  await tick()
  assert.deepEqual(log.errors, ['未获得麦克风权限'])
  assert.equal(log.clips.length, 0)
  assert.equal(parent.children.length, 0)
})
