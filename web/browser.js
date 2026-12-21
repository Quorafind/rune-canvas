import {createCore} from './core.js'
import {mount} from './studio.js'
import {ask} from './ui/chrome.js'
import {normalizePreferences} from './preferences.js'
import {createBrowserHistoryStore, hashDocKey} from './history.js'
import {projectZip, safeName} from './zip.js'

import {
  assetPath,checkNested,dataBlob,decodeDocument,encodeBrowserDocument,formatOf,hasDocument,
  key,noteFiles,readBrowserFiles,readProjects,stem,
} from './ui/browser-files.js'

function pick() {
  return new Promise(resolve=>{
    const el=document.createElement('input')
    el.type='file';el.multiple=true
    el.onchange=()=>resolve(Array.from(el.files))
    el.oncancel=()=>resolve([])
    el.click()
  })
}
function download(name,content) {
  const a=document.createElement('a')
  a.download=name
  a.href=URL.createObjectURL(content)
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),60000)
}

async function dimensions(file){
  if(!file.type?.startsWith('image/')||typeof createImageBitmap!=='function')return {}
  try{
    const bm=await createImageBitmap(file)
    const scale=Math.min(1,360/bm.width,280/bm.height)
    const width=Math.max(30,Math.round(bm.width*scale)),height=Math.max(30,Math.round(bm.height*scale))
    bm.close()
    return {width,height}
  }catch{return {}}
}

/** 根画布及每个子画布共享文件映射，各自持有文档身份、编辑基线和对象 URL。 */
export function bindBrowserAssets(core,host,assets,identity,parents=[],signal) {
  const urls=new Map(),reads=new Map(),life=new AbortController()
  const active=signal?AbortSignal.any([signal,life.signal]):life.signal
  const scope={host,identity,dispose:()=>life.abort()}
  const chain=[...parents,scope]
  let original=assets.get(identity)
  active.addEventListener('abort',()=>{
    for(const {url} of urls.values())URL.revokeObjectURL(url)
    urls.clear()
  },{once:true})

  function pathFor(ref){
    active.throwIfAborted()
    const path=assetPath(scope.identity,ref)
    if(formatOf(path)==='canvas')checkNested(path,chain.map(item=>item.identity))
    return path
  }
  function attachment(path){
    const file=assets.get(path)
    if(!file)throw new Error('找不到附件 '+path+'，打开画布时请一并选择附件')
    return file
  }
  function checkNotes(notes){
    active.throwIfAborted()
    for(const path of notes.keys()){
      if(reads.has(path)&&reads.get(path)!==assets.get(path))throw new Error('附件已被其他画布修改，请重新打开 '+path)
    }
  }
  function commitNotes(notes){
    checkNotes(notes)
    for(const [path,blob] of notes){
      assets.set(path,blob)
      reads.set(path,blob)
    }
  }
  scope.notes=drafts=>{
    const notes=noteFiles(scope.identity,drafts)
    checkNotes(notes)
    return ()=>commitNotes(notes)
  }

  host.resolve=async ref=>{
    const path=pathFor(ref),file=attachment(path),last=urls.get(path)
    if(last?.file!==file){
      if(last)URL.revokeObjectURL(last.url)
      urls.set(path,{file,url:URL.createObjectURL(file)})
    }
    return urls.get(path).url
  }
  host.readText=async ref=>{
    const path=pathFor(ref),file=attachment(path)
    reads.set(path,file)
    return file.text()
  }
  host.writeText=async (ref,value)=>scope.notes({[ref]:value})()
  host.pdfPath=ref=>{pathFor(ref);return ref}
  host.readBinary=async ref=>{
    const path=pathFor(ref)
    if(!/\.pdf$/i.test(path))throw new Error('请选择 PDF 附件')
    const file=attachment(path)
    if(file.size>512*1024*1024)throw new Error('PDF 超出 512 MiB 限制')
    return file.arrayBuffer()
  }
  host.importFiles=async list=>{
    active.throwIfAborted()
    const {projects,rest}=await readProjects(core,list,true,chain.length)
    const added=new Map(),nodes=[]
    // 每张拖入画布使用独立目录。相同名称的子附件不会串到先前的项目。
    const occupied=new Set()
    for(const path of assets.keys()){
      let prefix=''
      for(const part of path.split('/')){
        prefix+=(prefix?'/':'')+part
        occupied.add(prefix.toLowerCase())
      }
    }
    const unique=name=>{
      let ref='assets/'+name
      for(let i=2;occupied.has(pathFor(ref).toLowerCase());i++)ref='assets/'+i+'-'+name
      occupied.add(pathFor(ref).toLowerCase())
      return ref
    }
    for(const {root,files} of projects){
      const dir=unique(stem(root.name)),file=dir+'/'+root.name
      const path=pathFor(file)
      added.set(path,root)
      for(const [ref,blob] of files)added.set(assetPath(path,ref),blob)
      nodes.push({file})
    }
    for(const item of rest){
      const cleanName=Array.from(item.name,ch=>ch.charCodeAt(0)<32?'_':ch).join('').replace(/[/\\:*?"<>|]/g,'_')
      const file=unique(cleanName)
      added.set(pathFor(file),item)
      nodes.push({file,...await dimensions(item)})
    }
    active.throwIfAborted()
    for(const path of added.keys())if(assets.has(path))throw new Error('附件已存在，请重新导入 '+path)
    for(const [path,file] of added)assets.set(path,file)
    return nodes
  }
  host.openNested=async (node,external)=>{
    const request=external?AbortSignal.any([active,external]):active
    request.throwIfAborted()
    const path=pathFor(node.file)
    if(formatOf(path)!=='canvas')throw new Error('只能嵌入 .canvas 画布')
    const file=attachment(path)
    const {board,files}=await decodeDocument(core,file,'canvas',request)
    request.throwIfAborted()
    if(file!==assets.get(path))throw new Error('读取期间子画布已更改，请重新打开')
    const additions=new Map()
    for(const [ref,blob] of files){
      const key=assetPath(path,ref)
      if(key===path||chain.some(item=>item.identity===key))throw new Error('内嵌附件不能替换画布本身 '+key)
      if(!assets.has(key))additions.set(key,blob)
    }
    for(const [key,blob] of additions)assets.set(key,blob)
    const title=stem(path.split('/').at(-1))
    const child={title,format:'canvas',saveWithNotes:true}
    const {dispose}=bindBrowserAssets(core,child,assets,path,chain,request)
    return {identity:path,board,host:child,title,format:'canvas',dispose}
  }
  if(parents.length){
    host.save=async (board,format='canvas',as=false,drafts={})=>{
      if(as||format!=='canvas')throw new Error('子画布只能保存原文件，请从主画布下载项目')
      const commit=scope.notes(drafts),baseline=original
      const {doc,files,inkPath}=await encodeBrowserDocument(core,board,format,drafts,assets,true,identity,parents.map(item=>item.identity))
      active.throwIfAborted()
      if(assets.get(identity)!==baseline)throw new Error('子画布已由其他卡片修改，请重新打开 '+identity)
      commit()
      if(inkPath)assets.set(inkPath,files.get(inkPath))
      assets.set(identity,doc)
      original=doc
      for(const parent of parents)parent.host.nestedChanged?.()
      return {title:host.title,format,nested:true}
    }
  }
  return scope
}

export async function start(demo, media, title='Studio') {
  const core=await createCore()
  const root=document.getElementById('app')
  const prefKey='rune-canvas:preferences:v1'
  const draftKey='rune-canvas:autosave:v1:'+(location.hash||'#studio')
  const readStorage=k=>{try{return JSON.parse(localStorage.getItem(k)||'null')}catch{return null}}
  const writeStorage=(k,v)=>{
    try{
      const s=JSON.stringify(v)
      if(s.length>4_000_000)return {ok:false,reason:'画布数据超过浏览器本地自动保存上限（4 MB），请手动点击保存下载文件'}
      localStorage.setItem(k,s)
      return {ok:true}
    }catch(error){
      const reason=error?.name==='QuotaExceededError'
        ?'浏览器本地存储空间已满，无法自动保存草稿，请手动点击保存下载文件'
        :'浏览器限制了本地存储写入（'+(error?.message||error)+'），请手动点击保存下载文件'
      return {ok:false,reason}
    }
  }
  const clearDraft=()=>{try{localStorage.removeItem(draftKey)}catch{ /* 忽略存储异常 */ }}
  let savedPrefs=normalizePreferences(readStorage(prefKey))
  const historyStore=createBrowserHistoryStore()
  let editor, pop, format='canvas', autoTimer=null, latestDraft=null, storageWarned=false
  const historyKey=()=>hashDocKey((location.hash||'#studio')+'::'+(session?.identity||title+'.'+format))
  function cancelAuto(){clearTimeout(autoTimer);autoTimer=null}
  function flushAuto(){
    cancelAuto()
    if(!latestDraft||savedPrefs.saveMode==='manual')return
    const snapshot=latestDraft
    const written=writeStorage(draftKey,{title,format,...snapshot})
    if(!written.ok){
      if(!storageWarned){
        storageWarned=true
        editor?.reportSaveError?.(written.reason, true)
      }
      return
    }
    storageWarned=false
    latestDraft=null
    void historyStore.record(historyKey(),snapshot.board,'auto').then(()=>{
      editor?.refreshHistory?.()
    }).catch(()=>{})
  }
  document.title=title+' · Rune Canvas'
  let assets=new Map(Object.entries(media).map(([k, v])=>[k,dataBlob(v)]))
  let session
  function replace({board,title:nextTitle,format:nextFormat,files}) {
    cancelAuto();latestDraft=null;clearDraft()
    session.dispose()
    assets=files;title=nextTitle;format=nextFormat
    session=bindBrowserAssets(core,host,assets,title+'.'+format)
    document.title=title+' · Rune Canvas'
    return {board,title,format}
  }
  async function openFiles(list) {
    const next = await readBrowserFiles(core,list)
    return replace(next)
  }
  const encode=(board,ext,drafts,archive,name=session.identity)=>encodeBrowserDocument(core,board,ext,drafts,assets,archive,name)
  const host={
    title,format,saveWithNotes:true,
    preferences:savedPrefs,
    onPreferencesChange(next,prev){
      const modeChanged=!prev||next.saveMode!==prev.saveMode
      const delayChanged=!prev||next.saveDelay!==prev.saveDelay
      savedPrefs=normalizePreferences(next)
      writeStorage(prefKey,savedPrefs)
      if(!modeChanged&&!delayChanged)return
      cancelAuto()
      if(savedPrefs.saveMode==='manual'){
        latestDraft=null
        return
      }
      if(!modeChanged&&savedPrefs.saveMode==='idle'&&latestDraft){
        autoTimer=setTimeout(flushAuto,savedPrefs.saveDelay*1000)
      }
    },
    onChange(board,drafts){
      cancelAuto()
      if(savedPrefs.saveMode==='manual'){latestDraft=null;return}
      latestDraft={board,drafts}
      if(savedPrefs.saveMode==='idle'){
        autoTimer=setTimeout(flushAuto,savedPrefs.saveDelay*1000)
      }
    },
    onManualSave(){cancelAuto();latestDraft=null;clearDraft()},
    history:{
      list:()=>historyStore.list(historyKey()),
      record:(board,source)=>historyStore.record(historyKey(),board,source),
      remove:id=>historyStore.remove(historyKey(),id),
      clear:()=>historyStore.clear(historyKey()),
    },
    new:async()=>replace({board:{nodes:[],edges:[]},title:'未命名',format:'canvas',files:new Map()}),
    hasDocument:files=>hasDocument(core,files),
    openDroppedFiles:openFiles,
    async open(){
      const files=await pick()
      return files.length?openFiles(files):null
    },
    async save(board,ext,as,drafts) {
      const next=as?await ask(root,'另存为文件名',title,'保存'):title
      if(!next?.trim())return false
      const name=safeName(stem(next.trim())).replaceAll('/','-')
      const commit=session.notes(drafts)
      const {doc}=await encode(board,ext,drafts,false,name+'.'+ext)
      commit()
      cancelAuto();latestDraft=null;storageWarned=false;clearDraft()
      download(name+'.'+ext,doc)
      title=name;format=ext
      session.identity=name+'.'+ext
      document.title=name+' · Rune Canvas'
      return {title,format}
    },
    async package(board,ext,drafts) {
      const {doc,files}=await encode(board,ext,drafts,true)
      const name=title+'.'+ext
      const entries=[[name,doc],...[...files].map(([k,v])=>[key(k),v])]
      download(title+'.zip',await projectZip(entries))
    },
  }
  session=bindBrowserAssets(core,host,assets,title+'.'+format)
  if(window.documentPictureInPicture) host.pin=async on=>{
    if(!on){pop?.close();return false}
    pop=await window.documentPictureInPicture.requestWindow({width:880,height:600})
    for (const item of document.querySelectorAll('link[rel=stylesheet],style')) {
      const copy=item.cloneNode(true)
      if(item.href)copy.href=item.href
      pop.document.head.append(copy)
    }
    pop.document.body.append(root)
    pop.addEventListener('pagehide',()=>{document.body.append(root);pop=null},{once:true})
    return true
  }
  editor=mount(root,host,core)
  const recovered=savedPrefs.saveMode!=='manual'?readStorage(draftKey):null
  if(recovered?.board){
    title=recovered.title||title;format=recovered.format||format
    session.identity=title+'.'+format
    document.title=title+' · Rune Canvas'
    editor.load(recovered.board,title,format,recovered.drafts||{},true)
  }else{
    editor.load(core.parseCanvas(demo),title,format)
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)flushAuto()})
  window.addEventListener('beforeunload',e=>{
    flushAuto()
    if(editor.isDirty()||editor.isRecording()){e.preventDefault();e.returnValue=''}
  })
  window.addEventListener('pagehide',e=>{if(!e.persisted){cancelAuto();editor.destroy();core.dispose();session.dispose()}})
}
