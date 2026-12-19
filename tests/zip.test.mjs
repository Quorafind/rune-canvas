import test from 'node:test'
import assert from 'node:assert/strict'
import { projectZip, safeName } from '../web/zip.js'

test('ZIP 仅接收项目内相对路径，拒绝同名项', async () => {
  for(const name of ['D:/项目/a','../notes','/tmp/log','test\\note','x/nul.md','./a','.. /t','/','a/b.']) {
    assert.throws(()=>safeName(name),/无效/)
  }
  const f=new Blob(['a'])
  await assert.rejects(projectZip([['a.md',f],['A.md',f]]),/重名/)
})
test('ZIP 保存中文文件名、校验值、内容与中央目录',async()=>{
  const path='附件/笔记.md'
  const blob=await projectZip([[path,new Blob(['123456789'])]])
  const bytes=await blob.arrayBuffer()
  const view=new DataView(bytes)
  const get=(p)=>view.getUint32(p,true)
  assert.equal(get(0),0x04034b50)
  assert.equal(get(14),0xcbf43926)
  const end=bytes.byteLength-22
  assert.equal(get(end),0x06054b50)
  const central=get(end+16)
  assert.equal(get(central),0x02014b50)
  assert.equal(get(central+16),0xcbf43926)
  assert.equal(new TextDecoder().decode(bytes.slice(central+46,end)),path)
  assert.equal(new TextDecoder().decode(bytes.slice(30+view.getUint16(26,true),central)),'123456789')
})
