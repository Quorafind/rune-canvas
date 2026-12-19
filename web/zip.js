// ZIP32 的存储模式。媒体本身已编码，逐块计算校验值，避免同时复制所有附件。
const crcTable=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0)
  return n>>>0
})
async function crc32(blob) {
  let c=-1
  for(let pos=0;pos<blob.size;pos+=1048576){
    const chunk=new Uint8Array(await blob.slice(pos,pos+1048576).arrayBuffer())
    for(const b of chunk)c=(c>>>8)^crcTable[(c^b)&255]
  }
  return (c^-1)>>>0
}
function header(len, fields){
  const a=new DataView(new ArrayBuffer(len))
  for(const [offset,value,wide] of fields)
    wide?a.setUint32(offset,value,true):a.setUint16(offset,value,true)
  return a.buffer
}
export function safeName(name) {
  if(typeof name!=='string'||!name||name.includes('\\')||name.startsWith('/')||
    name.split('/').some(p=>!p||p==='.'||p==='..'||/[<>:"|?*]/.test(p)||Array.from(p).some(ch=>ch.charCodeAt(0)<32)
       ||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/i.test(p)))
    throw new Error('无效附件路径 '+String(name))
  return name
}
export async function projectZip(entries){
  const chunks=[],directory=[], names=new Set()
  let offset=0,size=0
  for(const [key,file] of entries){
    const path=safeName(key), name=new TextEncoder().encode(path)
    const normalized=path.toLowerCase()
    if(names.has(normalized))throw new Error('附件重名 '+path)
    names.add(normalized)
    if(name.length>65535||file.size+offset+size>0xfffe0000||names.size>65534)
      throw new Error('项目超出 ZIP32 容量')
    const crc=await crc32(file)
    // 通用标志 bit 11 为 UTF-8，使用固定的合法 DOS 日期。
    const common=[[4,20],[6,2048],[12,33],[14,crc,true],[18,file.size,true],[22,file.size,true],[26,name.length]]
    const local=header(30,[[0,0x04034b50,true],...common])
    const central=header(46,[[0,0x02014b50,true],[4,20],...common.map(([i,x,w])=>[i+2,x,w]),[42,offset,true]])
    chunks.push(local,name,file)
    directory.push(central,name)
    size+=46+name.length
    offset+=30+name.length+file.size
  }
  const end=header(22,[[0,0x06054b50,true],[8,names.size],[10,names.size],[12,size,true],[16,offset,true]])
  return new Blob([...chunks,...directory,end],{type:'application/zip'})
}
