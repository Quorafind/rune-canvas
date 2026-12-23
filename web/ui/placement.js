import { bounds, clamp, curve } from './geometry.js'
import { buildEdgeGeometry } from './edge-path.js'

// 旋转后的外接矩形仍以世界坐标表示，平移与缩放不需要重新查询 DOM。
function outline(rect, angle) {
  if (!angle || !Number.isFinite(angle)) return rect
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle))
  const width = rect.width * cos + rect.height * sin
  const height = rect.width * sin + rect.height * cos
  return {
    x: rect.x + (rect.width - width) / 2,
    y: rect.y + (rect.height - height) / 2,
    width, height,
  }
}

function wireCurve(s, view, edge) {
  const g = s.gesture
  if (g?.kind !== 'wire' || g.edge !== edge) return view.getCurve(edge)
  const fixed = view.resolve(g.fixed)
  if (!fixed) return null
  const magnet = g.magnet && view.resolve(g.magnet.id)
  const free = magnet ? s.display(magnet) : { ...g.to, width: 0, height: 0 }
  return g.end === 'from'
    ? curve(free, s.display(fixed), g.magnet?.side, g.side)
    : curve(s.display(fixed), free, g.side, g.magnet?.side)
}

export function selectionBounds(s, view) {
  if (s.edge != null) {
    const edge = s.edges.find(item => item.id === s.edge)
    const path = edge && wireCurve(s, view, edge)
    if (!path) return null
    const geo = buildEdgeGeometry(path, edge)
    const {p,q} = path
    const mid = geo.mid || path.mid
    const label = edge.label ? 11 : 0
    return { x:mid.x, y:mid.y - label, width:0, height:label * 2, ports:[p,q] }
  }
  const boxes = []
  for (const id of s.selected) {
    if (s.hidden.has(id)) continue
    const node = view.resolve(id)
    if (node) boxes.push(outline(s.display(node), node.excalidraw?.angle))
  }
  if (s.selectedInk.size) {
    for (const stroke of s.strokes) {
      if (s.selectedInk.has(stroke.id)) boxes.push(view.ink.bounds(stroke))
    }
  }
  return bounds(boxes)
}

function intersects(a, b, margin = 0) {
  return a.x < b.x + b.width + margin && a.x + a.width + margin > b.x &&
    a.y < b.y + b.height + margin && a.y + a.height + margin > b.y
}

// 操作栏固定为屏幕字号。候选位置只取目标和已有浮栏的边缘。
// 优先贴近上沿；顶端不足时选择下沿或两侧；选区盖满窗口时保留可操作入口。
export function placeSelection(box, camera, viewport, size, obstacles = []) {
  if (!box) return null
  const { w, h } = viewport
  const margin = 8, gap = 14
  if (w <= margin * 2 || h <= margin * 2) return null
  const { x, y } = camera.screen(box)
  const target = { x, y, width:box.width * camera.z, height:box.height * camera.z }
  if (!intersects(target, {x:0, y:0, width:w, height:h}, 1)) return null

  // 端口连描边的半径约 6 个屏幕像素。将它们单独作为障碍，长斜线的
  // 远端不会推远菜单，短斜线仅在端口实际靠近菜单时才让位。
  if (box.ports) {
    obstacles = obstacles.concat(box.ports.map(point => {
      const port = camera.screen(point)
      return { x:port.x-6, y:port.y-6, width:12, height:12 }
    }))
  }

  const width = Math.min(size.width, w - margin * 2)
  const height = Math.min(size.height, h - margin * 2)
  const maxX = w - margin - width, maxY = h - margin - height
  const cx = (Math.max(0,x) + Math.min(w,x + target.width)) / 2
  const desiredX = clamp(cx - width / 2, margin, maxX)
  const above = y - height - gap, below = y + target.height + gap
  const ideal = { x:desiredX, y:above, width, height }
  const free = candidate => obstacles.every(r => !intersects(candidate, r, margin))
  if (above >= margin && above <= maxY && free(ideal)) return ideal

  const left = x - width - gap, right = x + target.width + gap
  const xs = new Set([desiredX, margin, maxX])
  const ys = new Set([margin, maxY, clamp(above,margin,maxY), clamp(below,margin,maxY)])
  if (left >= margin && left <= maxX) xs.add(left)
  if (right >= margin && right <= maxX) xs.add(right)
  for (const r of obstacles) {
    xs.add(clamp(r.x - width - margin, margin, maxX))
    xs.add(clamp(r.x + r.width + margin, margin, maxX))
    ys.add(clamp(r.y - height - margin, margin, maxY))
    ys.add(clamp(r.y + r.height + margin, margin, maxY))
  }
  let best = null, score = Infinity
  for (const vy of ys) for (const vx of xs) {
    const candidate = { x:vx, y:vy, width, height }
    if (!free(candidate)) continue
    const dx = Math.abs(vx - desiredX)
    let cost
    // 插槽附近的 4px 余量可收紧，避免拖至上边缘时过早跳到对象下方。
    if (vy <= above+4) cost = dx + Math.abs(above-vy)
    else if (vy >= below-4) cost = dx + 44 + Math.abs(vy-below)
    else if (vx <= left || vx >= right) cost = dx + 60 + Math.abs(vy - y)
    else cost = 4 * (w + h) + dx + Math.abs(vy - above)
    if (cost < score) { score=cost; best=candidate }
  }
  return best
}

// 从工具栏相邻边向两侧试放。每一列按固定工具栏切分成可用竖向区间，
// 小窗口缩短滚动区，大窗口优先让出选中对象。始终让出当前操作栏。
export function placeArrangement(target, anchor, viewport, blockers = []) {
  if(!anchor)return null
  const {w,h}=viewport
  const gap=8, idealWidth=316, idealHeight=492
  const available=w-2*gap
  if(available<=0||h<=2*gap)return null
  const obstacles=[anchor,...blockers]
  const widths=new Set([Math.min(idealWidth,available),Math.min(266,available)])
  let best=null,score=Infinity
  for(const width of widths) {
    const xs=new Set()
    const add=x=>xs.add(clamp(x,gap,w-width-gap))
    for(const rect of [target,anchor,...blockers]) {
      add(rect.x+rect.width+gap)
      add(rect.x-width-gap)
    }
    add(anchor.x+(anchor.width-width)/2)
    add(gap);add(w-width-gap)
    for(const x of xs){
      const blocked=obstacles.filter(r=>x<r.x+r.width+gap && x+width+gap>r.x)
        .sort((a,b)=>a.y-b.y)
      function consider(top,bottom) {
        const height=Math.min(idealHeight,bottom-top)
        if(height<(blockers.length?80:46))return
        const y=clamp(anchor.y,top,bottom-height)
        const dx=Math.max(0,anchor.x-x-width,x-anchor.x-anchor.width)
        const dy=Math.max(0,anchor.y-y-height,y-anchor.y-anchor.height)
        const overlapX=Math.max(0,Math.min(x+width,target.x+target.width)-Math.max(x,target.x))
        const overlapY=Math.max(0,Math.min(y+height,target.y+target.height)-Math.max(y,target.y))
        const covered=overlapX*overlapY/(width*height)
        const loss=(idealWidth-width)*1.7+(idealHeight-height)*1.1
        const cost=Math.hypot(dx,dy)+Math.abs(anchor.y-y)*.15+loss+(covered>0?120+covered*530:0)
        if(cost<score){score=cost;best={x,y,width,height}}
      }
      let top=gap
      for(const rect of blocked){
        consider(top,Math.min(h-gap,rect.y-gap))
        top=Math.max(top,rect.y+rect.height+gap)
      }
      consider(top,h-gap)
    }
  }
  // 极矮的停靠栏没有足够空间并列所有面板时，保留关闭入口与当前操作栏。
  if(!best && blockers.length)return placeArrangement(target,anchor,viewport,[])
  return best
}

// ResizeObserver 在布局完成后更新有限个浮栏的碰撞框。动画帧只写 transform，
// 不读取 offset* / getBoundingClientRect，避免拖拽时强制同步布局。
export function attachPlacement(root, choice, blockers, flyout) {
  let obstacles = []
  let size = { width:200, height:40 }
  let worldBox = null, state = null, invalid = true
  let lastTransform = ''
  function arrange(anchor){
    if(!flyout || flyout.hidden)return
    const target=anchor&&{
      ...state.camera.screen(worldBox),
      width:worldBox.width*state.camera.z,
      height:worldBox.height*state.camera.z,
    }
    const rect=placeArrangement(target,anchor,state,obstacles)
    flyout.style.visibility=rect?'visible':'hidden'
    if(!rect)return
    flyout.dataset.condensed=String(rect.height<158)
    flyout.style.width=rect.width+'px'
    flyout.style.maxHeight=rect.height+'px'
    flyout.style.transform='translate3d('+rect.x+'px,'+rect.y+'px,0)'
  }
  function position() {
    if (!state || choice.hidden) return
    const result = placeSelection(worldBox, state.camera, state, size, obstacles)
    choice.style.visibility = result ? 'visible' : 'hidden'
    arrange(result)
    if (!result) return
    const transform = 'translate3d(' + result.x + 'px,' + result.y + 'px,0)'
    if (transform !== lastTransform) {
      choice.style.transform = transform
      lastTransform = transform
    }
  }
  const measure = new root.ownerDocument.defaultView.ResizeObserver(() => {
    const base = root.getBoundingClientRect()
    if (!base.width || !base.height) return
    const sx = root.clientWidth / base.width, sy = root.clientHeight / base.height
    const relative = element => {
      const r = element.getBoundingClientRect()
      return { x:(r.left-base.left)*sx, y:(r.top-base.top)*sy, width:r.width*sx, height:r.height*sy }
    }
    const measured = relative(choice)
    if (measured.width && measured.height) size = measured
    obstacles = blockers.filter(el => !el.hidden).map(relative).filter(r => r.width && r.height)
    position()
  })
  for (const element of [root, choice, ...blockers]) measure.observe(element)
  return {
    invalidate(){ invalid=true },
    refresh:position,
    place(s,view){
      state=s
      if (choice.hidden) return
      if (invalid || s.gesture?.kind === 'wire') {
        worldBox=selectionBounds(s,view)
        invalid=false
      }
      position()
    },
    destroy(){ measure.disconnect(); state=null }
  }
}
