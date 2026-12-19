// 通过同一交换核心生成纯本地的多页 PDF、公式和 Mermaid 回归样本。
import {writeFile} from 'node:fs/promises'
import {createCore} from '../web/core.js'
const core=await createCore()
try{
  const diagram=(id,type,source,x,y,width,height)=>({id,type:'text',text:source,x,y,width,height,runeEmbed:{type,source}})
  const file='media/pages.pdf'
  const board={nodes:[
    {id:'intro001',x:0,y:0,width:382,height:129,type:'text',text:'# 山谷里的光线\n\n选一页观测图，比较光照变化。',color:'#31796f'},
    diagram('latex001','latex',String.raw`\overline{I}=\frac{1}{T}\int_{0}^{T} I(t)\,dt`,0,188,382,156),
    diagram('chart001','mermaid','flowchart LR\n    A[采样] --> B[积分]\n    B --> C[比较]',0,408,382,129),
    {id:'pdfpage2',x:486,y:0,width:594,height:396,type:'file',file,subpath:'#page=2',runeEmbed:{type:'pdf',file,page:2,rect:null}},
    {id:'pdfcrop3',x:486,y:424,width:594,height:113,type:'file',file,subpath:'#page=3&rect=28,281,571,384',runeEmbed:{type:'pdf',file,page:3,rect:[28,281,571,384]}}
  ],edges:[
    {id:'average1',fromNode:'intro001',fromSide:'bottom',toNode:'latex001',toSide:'top',color:'#427e75'},
    {id:'average2',fromNode:'chart001',fromSide:'top',toNode:'latex001',toSide:'bottom',color:'#427e75'},
    {id:'reading1',fromNode:'latex001',fromSide:'right',toNode:'pdfpage2',toSide:'left',color:'#427e75',label:'对照'}
  ]}
  await writeFile(new URL('../examples/Embeds.canvas',import.meta.url),core.stringifyCanvas(board))
  const md=core.toExcalidrawMarkdown(board,{},true)
  const back=core.fromExcalidrawMarkdown(md)
  if(back.nodes.filter(n=>n.runeEmbed).length!==4 || back.edges.length!==3)throw Error('示例交换失败')
  await writeFile(new URL('../examples/Embeds.excalidraw.md',import.meta.url),md)
} finally {core.dispose()}
