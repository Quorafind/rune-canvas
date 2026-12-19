// 只使用项目自己的素材，生成可在三个宿主共同编辑的图形与媒体示例。
import {writeFile} from 'node:fs/promises'
import {createCore} from '../web/core.js'

const core=await createCore()
try {
  const title=(id,x,y,width,height,text,color)=>({id,type:'text',x,y,width,height,text,color})
  const media=(id,x,y,width,height,file)=>({id,type:'file',x,y,width,height,file})
  const frame=core.makeShape('card0001','rectangle',0,0,350,210,'#247167')
  Object.assign(frame.excalidraw,{fillStyle:'hachure',backgroundColor:'#e5f3ed',roughness:1.25})
  const arrow=core.makeShape('line0001','arrow',365,104,104,84,'#267469')
  const board={
    nodes:[
      frame, title('note0001',28,38,288,54,'山野手记','#154a43'),
      title('note0002',28,115,285,58,'灯光 · 构图 · 现场录音','#32615b'),
      arrow, media('pic00001',492,18,520,325,'media/summit.png'),
      media('clip0001',0,260,352,198,'media/lake.mp4'),
      title('note0003',492,385,520,74,'从雪线上的晨光，到湖边的月色。','#344c49')
    ],
    runeInk:[{
      id:'mark0001',brush:'highlighter',width:15,opacity:0.43,color:'#f2a443',
      samples:[[523,435],[560,434],[645,433],[730,436],[795,434],[831,437]].map(([x,y],i)=>({x,y,time:i/30,pressure:0.7}))
    }]
  }
  const md=core.toExcalidrawMarkdown(board,{},true)
  const reloaded=core.fromExcalidrawMarkdown(md)
  if(reloaded.nodes.length!==board.nodes.length||reloaded.runeInk.length!==1)throw new Error('示例未通过读写校验')
  await writeFile(new URL('../examples/Interchange.excalidraw.md',import.meta.url),md)
} finally {core.dispose()}
