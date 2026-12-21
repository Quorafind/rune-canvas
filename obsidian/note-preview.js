import { Component } from 'obsidian'
import { createCore } from '../web/core.js'
import { mount } from '../web/studio.js'
import { VaultDocument } from './vault.js'
import { mountBase } from './bases.js'
import { mountNativeNote } from './native-note.js'
import { nestedHost } from './nested.js'

// 普通笔记预览只读，不与编辑视图共享草稿、相机或保存调度器。
export async function renderNoteCanvas(plugin,container,file,signal){
  const core=await createCore()
  const doc=new VaultDocument(plugin.app,core,'canvas')
  const component=new Component()
  let studio,disposed=false
  const view={app:plugin.app,document:doc,core,plugin,closed:false,
    addChild:child=>component.addChild(child),removeChild:child=>component.removeChild(child)}
  function dispose(){
    if(disposed)return
    disposed=view.closed=true
    signal.removeEventListener('abort',dispose)
    studio?.destroy()
    component.unload()
    core.dispose()
  }
  signal.addEventListener('abort',dispose,{once:true})
  try{
    signal.throwIfAborted()
    component.load()
    const {board,title}=await doc.read(file)
    signal.throwIfAborted()
    const host={preferences:plugin.preferences,resolve:path=>doc.resolve(path),
      readText:path=>doc.readText(path),readBinary:path=>doc.readBinary(path),
      pdfPath:ref=>doc.pdfResource(ref).path,mountBase:(el,n)=>mountBase(view,el,n),
      mountNote:(el,n,initial,hooks)=>mountNativeNote(view,el,n,initial,hooks,{readOnly:true})}
    host.openNested=nestedHost(view,host)
    const el=container.ownerDocument.createElement('div')
    el.inert=true
    container.replaceChildren(el)
    studio=mount(el,host,core,{inline:true,ancestors:[file.path]})
    studio.load(board,title,'canvas')
    dispose.refreshTheme=()=>studio?.refreshTheme?.()
    return dispose
  }catch(e){dispose();throw e}
}
