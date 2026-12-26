import { colorOf, visualBounds } from './geometry.js'
import { isShape } from '../shapes.js'
import { mediaKind } from '../media.js'
import {isDrawing} from './drawing-file.js'
import { themeTokens } from '../themes.js'
import { hasCustomEdgeStyle } from './edge-path.js'
import { edgeStyleClasses } from '../edge-style-menu.js'

// 与 Rune 侧按相同顺序读取。RGB24 与标志按整数值存放，均可由 f32 精确表示。
const NODE=8, EDGE=10, EMPTY=new Float32Array(0)
const GROUP=1, SELECTED=2, HOVER=4, OUTLINE=8, ACCENT=16, EDIT=32
const START_ARROW=1, END_ARROW=2, EDGE_SELECTED=4
const CARD_BORDER=0xdadfdb, GROUP_COLOR=0x478881, WIRE_COLOR=0x899d99
const SHADOW=40, ARROW=24
const colors=new Map()
let colorCacheKey=''

// Worker 转移的是完整 ArrayBuffer。稀疏场景只保留有数据的部分，
// 避免少数可见对象连带传输画布中全部屏外对象的预留容量。
function compact(data, used) {
  return used===data.length ? data : data.slice(0,used)
}

function parseRgb(hex, fallback) {
  if (!hex || typeof hex !== 'string' || hex[0] !== '#') return fallback
  const short = hex.length < 6
  const digits = short ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1)
  const rgb = Number.parseInt(digits.slice(0, 6), 16)
  return Number.isFinite(rgb) ? rgb : fallback
}

function surfaceTheme(s) {
  const themeId = s.themeId || 'default'
  const dark = Boolean(s.dark)
  const key = `${themeId}:${dark ? 1 : 0}`
  if (key !== colorCacheKey) {
    colors.clear()
    colorCacheKey = key
  }
  if (themeId === 'default' && !dark) {
    return {
      palette: s.palette,
      cardFill: 0xffffff,
      cardBorder: CARD_BORDER,
      groupColor: GROUP_COLOR,
      wireColor: WIRE_COLOR,
      mixRatio: 0.05,
    }
  }
  const tokens = themeTokens(themeId, dark)
  return {
    palette: s.palette,
    cardFill: parseRgb(tokens.card, dark ? 0x232928 : 0xffffff),
    cardBorder: parseRgb(tokens.line, CARD_BORDER),
    groupColor: parseRgb(tokens.accent, GROUP_COLOR),
    wireColor: parseRgb(tokens.dim, WIRE_COLOR),
    mixRatio: dark ? 0.1 : 0.05,
  }
}

function tint(value, theme) {
  if (!value) return null
  const found=colors.get(value)
  if (found) return found
  const hex=colorOf(value,null,theme.palette)
  if (!hex) return null
  const short=hex.length<6
  const digits=short ? hex.slice(1).replace(/./g,'$&$&') : hex.slice(1)
  const rgb=Number.parseInt(digits.slice(0,6),16)
  const alpha=digits.length===8 ? Number.parseInt(digits.slice(6),16)/255 : 1
  const br=(theme.cardFill>>16)&255, bg=(theme.cardFill>>8)&255, bb=theme.cardFill&255
  const mix=(base,v)=>Math.round(base+(v-base)*theme.mixRatio*alpha)
  const fill=(mix(br,rgb>>16)<<16)|(mix(bg,(rgb>>8)&255)<<8)|mix(bb,rgb&255)
  const result={rgb,fill,alpha}
  // 跨帧复用调色板，又不因长时间打开不同文档而保留所有自定义色。
  if (colors.size>=256) colors.clear()
  colors.set(value,result)
  return result
}

function packNodes(s, theme) {
  const {x:ox,y:oy,z}=s.camera
  // 图集节点由图集与选区层处理。混合场景中仅投影剩下的卡片。
  const items=s.surfaceNodes??s.nodes
  const margin=Math.max(2,SHADOW*z)
  let data=EMPTY, used=0
  for(let i=0;i<items.length;i++){
    const node=items[i]
    if (s.hidden.has(node.id)) continue
    const selected=s.selected.has(node.id)
    const rect=visualBounds(s.display(node))
    const x=rect.x*z+ox, y=rect.y*z+oy
    const width=Math.max(1,rect.width)*z, height=Math.max(1,rect.height)*z
    if (x>s.w+margin || y>s.h+margin || x+width < -margin || y+height < -margin ||
        !Number.isFinite(x+y+width+height)) continue
    if (!s.surfaceNodes && s.imagesBatched && !selected && node.type==='file' && mediaKind(node.file)==='image') continue
    const group=node.type==='group'
    const embed=node.runeEmbed?.type
    const text=node.type==='text' && embed!=='latex' && embed!=='mermaid'
    // Excalidraw 形状与笔迹仍由独立矢量层绘制，只为已选形状提交透明选框。
    const outline=isDrawing(node)||text && isShape(node)
    if (outline && !selected) continue
    const paint=tint(node.color, theme)
    const color=paint?.rgb ?? (group?theme.groupColor:theme.cardBorder)
    const flags=(group?GROUP:0) | (selected?SELECTED:0) |
      (node.id===s.hovered?HOVER:0) | (outline?OUTLINE:0) |
      (text && paint && !outline?ACCENT:0) | (node.id===s.active?EDIT:0)
    if (used===0) data=new Float32Array(items.length*NODE)
    data[used++]=x
    data[used++]=y
    data[used++]=width
    data[used++]=height
    data[used++]=color
    data[used++]=group ? color : paint?.fill ?? theme.cardFill
    data[used++]=flags
    data[used++]=outline ? 0 : group ? .08*(paint?.alpha??1) : 1
  }
  return compact(data,used)
}

function packEdges(s,view,theme) {
  const {x:ox,y:oy,z}=s.camera
  const items=s.edges
  const moving=s.gesture?.kind==='wire' && s.gesture.moved ? s.gesture.edge : null
  let data=EMPTY,used=0
  const emit=(edge,path)=>{
    if (edge===moving || edge.fromNode===edge.toNode || hasCustomEdgeStyle(edge) || edgeStyleClasses(edge, s.edgeMenuConfig).length) return
    const curvePath=path??view.getCurve(edge)
    if (!curvePath) return
    const {p,c,d,q}=curvePath
    const x0=p.x*z+ox,y0=p.y*z+oy,cx0=c.x*z+ox,cy0=c.y*z+oy
    const x1=q.x*z+ox,y1=q.y*z+oy,cx1=d.x*z+ox,cy1=d.y*z+oy
    // 贝塞尔曲线始终落在控制点凸包中。仅检查端点会丢失从视口外折回来的连线。
    if (Math.min(x0,x1,cx0,cx1)>s.w+ARROW || Math.max(x0,x1,cx0,cx1) < -ARROW ||
        Math.min(y0,y1,cy0,cy1)>s.h+ARROW || Math.max(y0,y1,cy0,cy1) < -ARROW ||
        !Number.isFinite(x0+y0+x1+y1+cx0+cy0+cx1+cy1)) return
    if (used===0) data=new Float32Array(Math.min(items.length,4096)*EDGE)
    if (used+EDGE>data.length){
      const grown=new Float32Array(Math.min(items.length*EDGE,Math.max(data.length*2,used+EDGE)))
      grown.set(data)
      data=grown
    }
    data[used++]=x0
    data[used++]=y0
    data[used++]=cx0
    data[used++]=cy0
    data[used++]=cx1
    data[used++]=cy1
    data[used++]=x1
    data[used++]=y1
    data[used++]=tint(edge.color, theme)?.rgb ?? theme.wireColor
    data[used++]=(edge.fromEnd==='arrow'?START_ARROW:0) | (edge.toEnd!=='none'?END_ARROW:0) |
      (s.edge===edge.id?EDGE_SELECTED:0)
  }
  if (items.length>512 && !s.gesture?.geometry && typeof view.queryEdgesInBox==='function' && z>0 && s.w>0 && s.h>0) {
    const worldBox={
      x:(-ARROW-ox)/z,
      y:(-ARROW-oy)/z,
      width:(s.w+ARROW*2)/z,
      height:(s.h+ARROW*2)/z,
    }
    view.queryEdgesInBox(worldBox,(idx,cachedPath)=>{
      emit(items[idx],cachedPath)
    })
    return compact(data,used)
  }
  for(let i=0;i<items.length;i++){
    emit(items[i],null)
  }
  return compact(data,used)
}

/** 输入使用世界坐标，输出使用视口 CSS 像素。设备缩放由 Rune 后端统一处理。 */
export function createRuneFrame(s,view) {
  const theme = surfaceTheme(s)
  return {nodes:packNodes(s,theme),edges:packEdges(s,view,theme)}
}
