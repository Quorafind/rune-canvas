import {renderDiagram} from './diagrams.js'
import {renderPdf} from './pdf.js'
import {delayCall,stopDelay} from './timers.js'

export function specOf(node) {
  const prior=node?.runeEmbed
  if(node?.type==='text' && ['latex','mermaid'].includes(prior?.type))
    return {...prior,source:node.text??prior.source}
  if(node?.type!=='file'||!node.file?.toLowerCase().endsWith('.pdf'))return null
  const args=new URLSearchParams((node.subpath||'').replace(/^#/,''))
  const page=Number(args.get('page')??(node.subpath?1:prior?.page??1))
  const rect=args.has('rect')?args.get('rect').split(',').map(Number):node.subpath?null:prior?.rect||null
  return {...prior,type:'pdf',file:node.file,page,rect}
}

export function withSpec(node,spec) {
  const runeEmbed={...node.runeEmbed,...spec}
  if(spec.type!=='pdf')return {...node,type:'text',text:spec.source,runeEmbed}
  // 保留原生 PDF 的查找、选区等附加字段，不吞掉不属于 Rune 的部分。
  const rest=(node.subpath||'').replace(/^#/,'').split('&').filter(s=>s&&!/^(page|rect)=/i.test(s))
  const {page,rect,file}=runeEmbed
  const subpath='#'+['page='+page,...rest,...(rect?['rect='+rect.join(',')]:[])].join('&')
  return {...node,type:'file',file,subpath,runeEmbed}
}

export async function renderEmbedPreview(parent,spec,host,options={}) {
  options.signal?.throwIfAborted()
  if(spec.type==='pdf')return renderPdf(parent,spec,host,options)
  return renderDiagram(parent,spec)
}

// 画布一直持有上次成功的 DOM。滚轮、拖动和编辑不清除现有 SVG、公式或 PDF 纹理。
export function createEmbed(parent,host) {
  const doc=parent.ownerDocument
  const caption=doc.createElement('span')
  caption.className='rc-embed-caption'
  const content=doc.createElement('div')
  content.className='rc-embed-surface'
  const status=doc.createElement('span')
  status.className='rc-embed-status'
  status.textContent='正在渲染…'
  parent.append(content,caption,status)
  let spec,token=0,active=null,requested=0,last=null,controller,timer,dead=false

  function queue(side,immediate){
    stopDelay(doc, timer)
    requested=side
    const current=++token
    controller?.abort()
    controller=new AbortController()
    const selected=spec
    const signal=controller.signal
    async function render(){
      if(dead||current!==token)return
      const next=doc.createElement('div')
      next.className='rc-embed-render'
      try{
        const result=await renderEmbedPreview(next,selected,host,{side,signal})
        if(dead||signal.aborted||current!==token){result.destroy?.();return}
        content.replaceChildren(next)
        last?.destroy?.()
        last=result
        active=selected
        status.hidden=true
        caption.textContent=spec.type==='pdf'?'PDF   '+spec.page+' / '+result.pageCount:spec.type==='latex'?'LaTeX':'Mermaid'
      }catch(e){
        if(dead||signal.aborted||current!==token)return
        status.hidden=false
        status.textContent=(active?'显示上次预览 · ':'')+(e.message||'渲染失败')
        status.title=status.textContent
      }
    }
    timer=delayCall(doc, render, immediate?0:75)
  }
  return {
    set(next){
      if(spec&&spec.type===next.type&&spec.source===next.source&&spec.page===next.page&&
        spec.file===next.file&&String(spec.rect)===String(next.rect))return
      spec=next
      parent.dataset.embed=next.type
      caption.textContent=next.type==='pdf'?'PDF   '+next.page:next.type==='latex'?'LaTeX':'Mermaid'
      requested=0
      ++token;controller?.abort();stopDelay(doc, timer)
    },
    update(visible,side,targetSide=side){
      if(!visible||dead||!spec)return
      const effectiveSide=Math.max(side,Number.isFinite(targetSide)?targetSide:side)
      const px=effectiveSide*(doc.defaultView.devicePixelRatio||1)
      const size=spec.type==='pdf'?[384,768,1280,1920,2560,4096].find(n=>n>=px)||4096:1
      if(!requested)queue(size,true)
      else if(size!==requested&&(size>requested||px<requested*.44))queue(size,false)
    },
    refreshTheme(){
      if(dead||!spec||spec.type==='pdf')return
      requested=0
      queue(1,true)
    },
    destroy(){
      dead=true; ++token;stopDelay(doc, timer);controller?.abort()
      last?.destroy?.()
    }
  }
}
