import {safeName} from '../zip.js'

export const EXCALIDRAW_MD = 'excalidraw.md'
const mime = {
  pdf:'application/pdf',base:'text/yaml',canvas:'application/json',
  png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',avif:'image/avif',
  svg:'image/svg+xml',bmp:'image/bmp',mp4:'video/mp4',webm:'video/webm',weba:'audio/webm',
  wav:'audio/wav',m4a:'audio/mp4',ogg:'audio/ogg',mp3:'audio/mpeg',md:'text/markdown',markdown:'text/markdown'
}
const documentExt = /\.(canvas|excalidraw(?:\.md)?)$/i
const extension = path => path.slice(path.lastIndexOf('.')+1).toLowerCase()
export const formatOf = name => documentExt.exec(name)?.[1].toLowerCase()
export const stem = name => name.replace(documentExt,'')
export const key = path => path.replaceAll('\\','/').replace(/^\.\//,'')
const references = board => new Set((board.nodes||[]).map(n=>n.type==='file'||n.type==='draw'?n.file:n.type==='group'?n.background:null).filter(Boolean))
const basename = path => path.split('/').at(-1)
const isCanvas = path => formatOf(path)==='canvas'
const fileName = file => safeName(key(file.webkitRelativePath||file.name))
const generatedInk = new WeakMap()

// 所有路径都只在用户选入的虚拟目录中解析，不把它们转换成 URL 或磁盘路径。
export function assetPath(source,ref) {
  if(typeof ref!=='string'||!ref)throw new Error('无效附件路径')
  const parts=source.split('/').slice(0,-1)
  for(const part of ref.replaceAll('\\','/').split('/')){
    if(part==='.')continue
    if(part==='..'){
      if(!parts.length)throw new Error('附件路径超出项目目录 '+ref)
      parts.pop()
    }else parts.push(safeName(part))
  }
  return safeName(parts.join('/'))
}

export function checkNested(path,ancestors,offset=0){
  if(ancestors.includes(path))throw new Error('画布循环引用 '+path)
  if(ancestors.length+offset>5)throw new Error('嵌套画布最多支持 5 层')
}

export function noteFiles(source,drafts) {
  const notes=new Map()
  for(const [ref,text] of Object.entries(drafts||{})){
    const path=assetPath(source,ref)
    if(formatOf(path)||!/\.(md|markdown|base)$/i.test(path)||typeof text!=='string')throw new Error('不允许作为笔记写入 '+path)
    if(notes.has(path)&&notes.get(path)!==text)throw new Error('同一笔记有不同版本，请统一内容后再保存 '+path)
    notes.set(path,text)
  }
  return new Map(Array.from(notes,([path,text])=>[path,new Blob([text],{type:mime[extension(path)]})]))
}

export function dataBlob(uri) {
  const prefix = /^data:([a-z0-9/+.~-]+);base64,/i.exec(uri)
  if(!prefix)throw new Error('附件格式无效')
  const payload = uri.slice(prefix[0].length)
  if(Uint8Array.fromBase64) return new Blob([Uint8Array.fromBase64(payload)],{type:prefix[1]})
  const decoded = atob(payload), array = new Uint8Array(decoded.length)
  for(let i=0;i<array.length;i++)array[i]=decoded.charCodeAt(i)
  return new Blob([array],{type:prefix[1]})
}

async function fileData(blob, fallbackType = '') {
  const expected = fallbackType || blob.type || 'application/octet-stream'
  if (blob.size === 0) return 'data:' + expected + ';base64,'
  if(typeof FileReader!=='undefined')return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(reader.error)
    reader.onload=()=>{
      let result = String(reader.result || '')
      // 某些浏览器对特殊或小 Blob 输出 application/octet-stream，按已知扩展名类型纠正。
      if (fallbackType && result.startsWith('data:application/octet-stream;base64,')) {
        result = 'data:' + fallbackType + ';base64,' + result.slice('data:application/octet-stream;base64,'.length)
      }
      resolve(result)
    }
    reader.readAsDataURL(blob)
  })
  const bytes=new Uint8Array(await blob.arrayBuffer())
  const base64=[]
  // 片段长度取三的倍数，避免中间片段产生 Base64 填充符。
  for(let i=0;i<bytes.length;i+=24576)base64.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))))
  return 'data:'+expected+';base64,'+base64.join('')
}

// 普通 .md 可能是附件，也可能是早期 Obsidian Excalidraw 文档。已有主文件时不扫描其余笔记。
async function candidates(core,list) {
  const explicit=list.filter(file=>formatOf(file.name))
  if(explicit.length)return explicit
  const marked=[]
  for(const f of list){
    if(/\.md$/i.test(f.name)&&core.isExcalidrawMarkdown(await f.text()))marked.push(f)
  }
  return marked
}
export async function hasDocument(core,list) { return (await candidates(core,list)).length>0 }

function takeInline(meta,files) {
  if(meta?.runeBrowser?.version!==1)return
  for(const [path,value] of Object.entries(meta.runeBrowser.files||{})) {
    files.set(safeName(key(path)),dataBlob(value))
  }
  delete meta.runeBrowser
}

async function readBytes(file,signal){
  if(!signal)return file.arrayBuffer()
  signal.throwIfAborted()
  const stopped=Promise.withResolvers()
  const cancel=()=>stopped.reject(signal.reason)
  signal.addEventListener('abort',cancel,{once:true})
  try{return await Promise.race([file.arrayBuffer(),stopped.promise])}
  finally{signal.removeEventListener('abort',cancel)}
}

export async function decodeDocument(core,file,format='canvas',signal) {
  const bytes=await readBytes(file,signal)
  signal?.throwIfAborted()
  const raw=new TextDecoder('utf-8',{ignoreBOM:true,fatal:true}).decode(bytes)
  const files=new Map()
  let loaded,inline=false
  if(format===EXCALIDRAW_MD){
    // 交给 Worker 解析整个文档，保留原始头部、压缩方式、链接与换行。
    loaded=await core.fromExcalidrawMarkdownAsync(raw)
  }else{
    const json=format==='canvas'&&!raw.trim()?{nodes:[],edges:[]}:JSON.parse(raw.replace(/^\uFEFF/,''))
    inline=json?.runeBrowser?.version===1
    takeInline(json,files)
    loaded=format==='excalidraw'?core.fromExcalidraw(json):core.parseCanvas(json)
  }
  takeInline(loaded,files)
  const board=core.removeSvgProxy(loaded)
  for(const [ref,url] of Object.entries(core.embeddedImages(board)))files.set(key(ref),dataBlob(url))
  return {board:core.stripEmbeddedImages(board),files,format,loaded,inline}
}

// 一个目录或多选列表可能包含多张画布。优先匹配目录后缀，只有一个候选时才按文件名推断。
function catalog(list){
  const index=new Map()
  for(const file of list){
    const name=basename(fileName(file))
    if(!index.has(name))index.set(name,[])
    index.get(name).push(file)
  }
  return (path,source)=>{
    const options=index.get(basename(path))||[]
    if(options.length<2)return options[0]
    if(source){
      const location=assetPath(source,path)
      const exact=options.filter(file=>fileName(file)===location)
      if(exact.length===1)return exact[0]
    }
    const exact=options.filter(file=>fileName(file)===path||fileName(file).endsWith('/'+path))
    if(exact.length===1)return exact[0]
    throw new Error('多个附件引用同名文件，无法判断归属 '+path)
  }
}

// 通过引用关系确定顶层文档，文件选择器给出的顺序不表示父子关系。
export async function readProjects(core,list,insert=false,offset=0){
  const docs=insert?list.filter(file=>isCanvas(file.name)):await candidates(core,list)
  if(insert&&!docs.length)return {projects:[],rest:list}
  const selected=catalog(list), parsed=new Map(), children=new Set()
  for(const file of docs){
    const data=await decodeDocument(core,file,formatOf(file.name)||EXCALIDRAW_MD)
    parsed.set(file,data)
    for(const ref of references(data.board)){
      if(!isCanvas(ref))continue
      const found=selected(key(ref),file.webkitRelativePath)
      if(found&&found!==file)children.add(found)
    }
  }
  const roots=docs.filter(file=>!children.has(file))
  if(!roots.length&&docs.length)throw new Error('画布循环引用，无法确定主画布')
  if(!insert&&roots.length!==1)throw new Error('请选择一张 .canvas、.excalidraw 或 .excalidraw.md 画布，可同时选取附件')
  const projects=[],used=new Set()
  for(const root of roots){
    const files=new Map(),assigned=new Map(),data=parsed.get(root)
    const identity=safeName(root.name)
    used.add(root)
    function select(path){
      const found=selected(path,root.webkitRelativePath)
      if(!found||found===root)return
      if(assigned.has(found)&&assigned.get(found)!==path)throw new Error('多个附件引用同名文件，无法判断归属 '+path)
      assigned.set(found,path)
      used.add(found)
      return found
    }
    await walkBoards(core,data,identity,files,{select,parsed,offset})
    const title=formatOf(root.name)?stem(root.name):root.name.replace(/\.md$/i,'')
    projects.push({root,board:data.board,format:data.format,title,files})
  }
  if(docs.some(file=>!used.has(file)))throw new Error('所选画布含有无法从主画布访问的循环引用')
  return {projects,rest:list.filter(file=>!used.has(file))}
}

// 每个附件按所在文档目录寻址，分支共享同一份文件，遍历栈只记录当前路径。
async function walkBoards(core,root,identity,files,{select,collect,parsed=new Map(),offset=0,parents=[]}){
  const visited=new Map()
  async function walk(data,ancestors){
    const source=ancestors.at(-1)
    for(const [ref,file] of data.files||[]){
      const path=assetPath(source,ref)
      if(ancestors.includes(path))throw new Error('内嵌附件不能替换画布本身 '+path)
      if(!files.has(path))files.set(path,file)
    }
    for(const ref of references(data.loaded)){
      const path=assetPath(source,ref)
      if(isCanvas(path))checkNested(path,ancestors,offset)
      const selected=select?.(path)
      if(selected)files.set(path,selected)
      const file=files.get(path)
      if(!file)continue
      const direct=source===identity
      if(!isCanvas(path)){
        collect?.(ref,path,file,direct)
        continue
      }
      // 同一文档沿更深路径再次出现时仍需校验剩余层数。
      if(visited.get(path)>=ancestors.length)continue
      visited.set(path,ancestors.length)
      const child=parsed.get(file)||await decodeDocument(core,file)
      parsed.set(file,child)
      // 自含子画布的二进制附件由整个项目统一打包，避免重复 Base64 或把旧草稿带进 ZIP。
      if(collect){
        const plain=child.inline?new Blob([core.stringifyCanvas(child.loaded)],{type:'application/json'}):file
        collect(ref,path,plain,direct)
      }
      await walk(child,[...ancestors,path])
    }
  }
  await walk(root,[...parents,identity])
}

export async function readBrowserFiles(core,list) {
  const {projects:[project],rest}=await readProjects(core,list)
  const {board,title,format,files}=project
  for(const file of rest){
    const path=fileName(file)
    if(files.has(path))throw new Error('所选文件重名 '+path)
    files.set(path,file)
  }
  return {board,title,format,files}
}

// Excalidraw JSON 只有 fileId 时，解码器会分配 rune-media/excalidraw-* 这一内部名称。
// ZIP 已有实体图片文件，必须在 MD 中写出能被原插件解析的真实 wiki 引用。
function markdownArchive(core,board,files,aliases,nested) {
  const renamed=new Map(), taken=new Set([...files.keys()].map(name=>name.toLowerCase()))
  let serial=0
  for(const [path,refs] of aliases){
    if(!path.startsWith('rune-media/excalidraw-')&&!/[#|[\]]/.test(path))continue
    if(!mime[extension(path)]?.startsWith('image/'))continue
    let next
    do {next='assets/embedded-'+(++serial)+'.'+extension(path)} while(taken.has(next))
    taken.add(next)
    files.set(next,files.get(path))
    if(!nested.has(path))files.delete(path)
    for(const ref of refs)renamed.set(ref,next)
  }
  if(!renamed.size)return board
  const nodes=(board.nodes||[]).map(n=>{
    if((n.type==='file'||n.type==='draw')&&renamed.has(n.file))return {...n,file:renamed.get(n.file)}
    if(n.type==='group'&&renamed.has(n.background))return {...n,background:renamed.get(n.background)}
    return n
  })
  return core.stripEmbeddedImages({...board,nodes},Object.fromEntries(renamed))
}

export async function encodeBrowserDocument(core, board, format, drafts, assets, archive=false,identity='',parents=[]) {
  const files=new Map(), aliases=new Map(),nested=new Set()
  const available=new Map(assets)
  function collect(ref,path,file,direct){
    files.set(path,file)
    if(!direct){nested.add(path);return}
    if(!aliases.has(path))aliases.set(path,[])
    aliases.get(path).push(ref)
  }
  await walkBoards(core,{loaded:board},identity,available,{collect,parents})
  for(const [path,note] of noteFiles(identity,drafts))files.set(path,note)
  const embedded=Object.create(null), images=Object.create(null)
  let budget=0
  for(const [path,blob] of files){
    const type=mime[extension(path)]||blob.type||'application/octet-stream'
    const image=aliases.has(path)&&format!=='canvas' && /^image\/(png|jpeg|gif|webp|bmp|avif|svg\+xml)$/.test(type)
    // .excalidraw 是自含 JSON。MD 包改用 wiki 引用和同目录附件，避免重复压缩媒体。
    if(archive&&!(format==='excalidraw'&&image))continue
    if((budget+=blob.size)>96*1024*1024)throw new Error('内嵌数据超过 96 MiB，请用 JSON Canvas 或 Excalidraw Markdown 格式下载含附件的 ZIP')
    const uri=await fileData(blob.slice(0,blob.size,type), type)
    if(image)for(const ref of aliases.get(path))images[ref]=uri
    if(!image||nested.has(path))embedded[safeName(key(path))]=uri
  }
  const wrapped=payload=>!archive&&Object.keys(embedded).length?
    {...payload,runeBrowser:{version:1,files:embedded}}:payload
  let body,inkPath
  if(format===EXCALIDRAW_MD) {
    const source=archive?markdownArchive(core,board,files,aliases,nested):wrapped(board)
    body=await core.toExcalidrawMarkdownAsync(source,images)
  }else if(format==='excalidraw'){
    body=JSON.stringify(wrapped(core.toExcalidraw(board,images)),null,2)
  }else if(format==='canvas'){
    let svgPath='rune-ink.svg'
    // 重复保存同一子画布可以复用当前会话生成的代理，不能覆盖用户自己的同名 SVG。
    for(let i=2;;i++){
      const path=assetPath(identity,svgPath),old=available.get(path)
      if(!files.has(path)&&(!old||generatedInk.get(old)===identity))break
      svgPath='rune-ink-'+i+'.svg'
    }
    const {canvas,svg}=core.makeSvg(board,svgPath)
    if(svg){
      const blob=new Blob([svg],{type:'image/svg+xml'})
      generatedInk.set(blob,identity)
      inkPath=assetPath(identity,svgPath)
      files.set(inkPath,blob)
      if(!archive)embedded[inkPath]=await fileData(blob, 'image/svg+xml')
    }
    body=core.stringifyCanvas(wrapped(canvas))
  }else throw new Error('不支持的画布文件格式')
  const doc = new Blob([body],{type:format===EXCALIDRAW_MD?'text/markdown;charset=utf-8':'application/json'})
  return {doc,files,inkPath}
}
