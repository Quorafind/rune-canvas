import {transform} from './ink.js'
import {contains} from './ui/geometry.js'

// 旋转图形按可见边缘判断是否在组内。仅在用户触发命令时执行。
function enclosed(group, item, outside, inside) {
  if(group===item)return false
  if(item.type==='group' && outside>inside && group.x===item.x && group.y===item.y &&
    group.width===item.width && group.height===item.height)return false
  const angle = item.excalidraw?.angle
  if (!angle) return contains(group,item)
  const c=Math.abs(Math.cos(angle)), s=Math.abs(Math.sin(angle))
  const width=c*item.width+s*item.height, height=c*item.height+s*item.width
  return contains(group,{x:item.x+(item.width-width)/2,y:item.y+(item.height-height)/2,width,height})
}

export function contents(s,groups,ink) {
  const selected = new Set(), strokes = new Set()
  for (const group of groups) {
    const outer = s.nodes.indexOf(group), stored = s.collapsed.get(group.id)
    for(const [i,n] of s.nodes.entries()){
      if(stored ? stored.has(n.id) : enclosed(group,n,outer,i))selected.add(n.id)
    }
    for(const stroke of s.strokes)if(contains(group,ink.bounds(stroke)))strokes.add(stroke.id)
  }
  return {selected,strokes}
}

function linksFor(nodes,edges) {
  const map=new Map(nodes.map((n,i)=>[n.id,i]))
  const table=new Uint32Array(edges.length*2)
  let i=0
  for(const edge of edges){
    const a=map.get(edge.fromNode),b=map.get(edge.toNode)
    if(a==null||b==null||a===b)continue
    table[i++]=a;table[i++]=b
  }
  return table.subarray(0,i)
}

const sameSet=(first,second)=>first.size===second.size && [...first].every(id=>second.has(id))

// 只有六个标量进入 Worker，绘图、Markdown 与媒体数据不离开原对象。
export async function arrangeSelection(s,ink,core,options,valid) {
  const before=s.board
  const selected=new Set(s.selected), chosenInk=new Set(s.selectedInk)
  const count=s.nodes.length
  const rows=new Float64Array(6*(count+s.strokes.length))
  for(let i=0;i<count;i++){
    const n=s.nodes[i], at=i*6
    rows[at]=Math.round(n.x);rows[at+1]=Math.round(n.y)
    rows[at+2]=Math.max(1,Math.round(n.width));rows[at+3]=Math.max(1,Math.round(n.height))
    rows[at+4]=n.excalidraw?.angle||0
    rows[at+5]=(selected.has(n.id)?1:0)|(n.type==='group'?2:0)|(n.excalidraw?.locked||n.locked?4:0)
  }
  for(let i=0;i<s.strokes.length;i++){
    const st=s.strokes[i], b=ink.bounds(st), at=6*(count+i)
    rows[at]=Math.floor(b.x);rows[at+1]=Math.floor(b.y)
    rows[at+2]=Math.max(1,Math.ceil(b.x+b.width)-rows[at])
    rows[at+3]=Math.max(1,Math.ceil(b.y+b.height)-rows[at+1])
    rows[at+5]=8|(chosenInk.has(st.id)?1:0)|(st.excalidraw?.locked||st.locked?4:0)
  }
  const links=options.mode.startsWith('flow-')?linksFor(s.nodes,s.edges):new Uint32Array()
  const changes=await core.arrange(rows,links,options)
  if(!valid()||s.board!==before||s.gesture||s.active!=null||!sameSet(selected,s.selected)||!sameSet(chosenInk,s.selectedInk))return null
  if(!changes.length)return null
  // 原数组延迟到第一次真正变更时浅复制，历史与当前文档共享其余所有对象。
  const patch={}
  for(let k=0;k<changes.length;k+=5){
    const i=changes[k],x=changes[k+1],y=changes[k+2]
    if(i<count){
      patch.nodes??=s.nodes.slice()
      const n=s.nodes[i]
      // 未改变的轴沿用原版小数，不受其他轴重新排列影响。
      const keep=(old,next)=>Math.round(old)===next?old:next
      patch.nodes[i]={...n,x:keep(n.x,x),y:keep(n.y,y),width:keep(n.width,changes[k+3]),height:keep(n.height,changes[k+4])}
    } else {
      const j=i-count, stroke=s.strokes[j], b=ink.bounds(stroke)
      patch.runeInk??=s.strokes.slice()
      patch.runeInk[j]=transform(stroke,{x:x-Math.floor(b.x),y:y-Math.floor(b.y)})
    }
  }
  return patch
}
