import {adaptDarkColor, colorOf, isDarkSurface} from './geometry.js'
import {svg} from './chrome.js'

export const isDrawing=n=>['file','draw'].includes(n?.type)&&/\.draw\.json$/i.test(n.file)
const finite=x=>Number.isFinite(x)&&Math.abs(x)<=1e8
function arrowhead(surface,doc,from,to,color,width){
  const x=to[0],y=to[1],angle=Math.atan2(y-from[1],x-from[0])
  const size=Math.min(Math.hypot(y-from[1],x-from[0])*.5,Math.max(9,4*width))
  const wing=a=>(x-size*Math.cos(a))+' '+(y-size*Math.sin(a))
  surface.append(svg(doc,'path',{d:'M'+wing(angle-.48)+' L'+x+' '+y+' L'+wing(angle+.48),
    stroke:color,'stroke-width':width}))
}

// 宿主画笔文件只是数据。只接受本地路径和数值坐标，绝不把原文插入 SVG。
export function drawFile(doc,raw,container=null){
  if(typeof raw!=='string'||raw.length>16777216)throw Error('笔迹文件超过限制')
  const data=JSON.parse(raw.replace(/^\uFEFF/,''))
  if(data?.type!=='draw'||!Array.isArray(data.elements)||data.elements.length>20000||
    ![data.width,data.height].every(n=>finite(n)&&n>0))throw Error('笔迹格式无效')
  const dark=isDarkSurface(container||doc?.body)
  const surface=svg(doc,'svg',{class:'rc-draw-file',viewBox:'0 0 '+data.width+' '+data.height,
    preserveAspectRatio:'none',width:'100%',height:'100%',fill:'none','stroke-linecap':'round','stroke-linejoin':'round'})
  let budget=500000,painted=0
  for(const pen of data.elements){
    const color=adaptDarkColor(colorOf(pen?.stroke,'#223432'),dark,'stroke')
    if(pen?.type==='text'&&typeof pen.text==='string'&&finite(pen.x)&&finite(pen.y)){
      const size=Math.min(1024,Math.max(1,finite(pen.fontSize)?pen.fontSize:18))
      const text=svg(doc,'text',{x:pen.x,y:pen.y,'font-size':size,fill:color,'dominant-baseline':'text-before-edge',
        'xml:space':'preserve'})
      if((budget-=pen.text.length)<0)throw Error('绘图文字超出限制')
      for(const line of pen.text.split(/\r?\n/)){
        const part=svg(doc,'tspan',{x:pen.x,dy:text.childNodes.length?1.22*size:0})
        part.textContent=line||' '
        text.append(part)
      }
      surface.append(text)
      painted++
      continue
    }
    if(!Array.isArray(pen?.points)||!pen.points.length)continue
    if((budget-=pen.points.length)<0)throw Error('笔迹点数超过限制')
    const points=pen.points.filter(p=>Array.isArray(p)&&finite(p[0])&&finite(p[1]))
    if(!points.length)continue
    const path=points.map((p,i)=>(i?'L':'M')+p[0]+' '+p[1]).join(' ')+(points.length===1?'l0.001 0':'')
    const width=Math.max(.1,Math.min(2048,finite(pen.strokeWidth)?pen.strokeWidth:2))
    surface.append(svg(doc,'path',{d:path,stroke:color,'stroke-width':width}))
    if(points.length>1){
      if(pen.startArrowhead==='arrow')arrowhead(surface,doc,points[1],points[0],color,width)
      if(pen.endArrowhead==='arrow')arrowhead(surface,doc,points.at(-2),points.at(-1),color,width)
    }
    painted++
  }
  if(!painted&&data.elements.length)throw Error('未识别到可显示的笔迹')
  return surface
}
