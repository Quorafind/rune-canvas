import { colorOf } from './geometry.js'
import { delayCall, stopDelay } from '../timers.js'
import { attachPlacement } from './placement.js'
import { canArrange, createArrangement } from './arrange.js'
import { quickSettings } from './quick-settings.js'
import { historyPanel } from './history-panel.js'

const glyphs = {
  brand:'M4 17V7L12 3L20 7V17L12 21Z M4 7L12 11L20 7 M12 11V21 M8 5L16 9',
  select:'M4 3L21 11L13.4 13.4L11 21Z',
  hand:'M7 11V6a1.7 1.7 0 0 1 3.4 0v5 M10.4 7V4a1.7 1.7 0 0 1 3.4 0v7 M13.8 6a1.7 1.7 0 0 1 3.4 0v6 M17.2 9a1.7 1.7 0 0 1 3.4 0v5.8C20.6 19 18 22 14 22H12C9.5 22 8.6 21 7 19L3 13.5C1.5 11.5 3.5 9.5 5.3 11.2L7 13v-3',
  pen:'M3 21L5 15L17 3Q18 2 19 3L21 5Q22 6 21 7L9 19Z M15 5L19 9 M5 15L9 19',
  pencil:'M4 19L4 14L15 3L20 8L9 19Z M3 21H21 M12 6L17 11',
  highlighter:'M5 13L14 4L20 10L11 19Z M7 15L3 19L6 19L8 17 M2 22H22',
  eraser:'M5 18L2 15L14 3Q15 2 16 3L21 8Q22 9 21 10L11 20H7Z M7 10L14 17 M10 20H21',
  rectangle:'M4 4H20Q21 4 21 5V19Q21 20 20 20H4Q3 20 3 19V5Q3 4 4 4Z',
  'rounded-rectangle':'M7 4H17Q21 4 21 8V16Q21 20 17 20H7Q3 20 3 16V8Q3 4 7 4Z',
  diamond:'M12 2L22 12L12 22L2 12Z', ellipse:'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0',
  arrow:'M4 20L20 4M9 4H20V15', line:'M4 18L10 8L15 15L20 6',
  'elbow-arrow':'M4 18H12V6H20 M15 2L20 6L15 10',
  'curve-arrow':'M4 19Q9 4 20 6 M14 3L20 6L16 11',
  polygon:'M6 5L18 4L21 13L13 20L4 15Z',
  triangle:'M12 3L21 19H3Z',
  parallelogram:'M6 5H21L18 19H3Z',
  hexagon:'M7 3H17L22 12L17 21H7L2 12Z',
  star:'M12 2.5L14.9 8.6L21.5 9.5L16.7 14.1L17.9 20.7L12 17.5L6.1 20.7L7.3 14.1L2.5 9.5L9.1 8.6Z',
  'block-arrow':'M3 9H13V5L21 12L13 19V15H3Z',
  cloud:'M7 18H17.5A4.2 4.2 0 0 0 18.2 9.7A5.5 5.5 0 0 0 7.6 8.3A4.3 4.3 0 0 0 7 18Z',
  stickynote:'M4 4H20V15L15 20H4Z M15 20V15H20',
  text:'M5 19L12 5L19 19 M7.8 14H16.2',
  shapes:'M4 4H11V11H4Z M17.5 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7 M7.5 14L12 21H3Z M14 14L21 21',
  note:'M4 8V5H20V8 M12 5V20 M9 20H15',
  group:'M8 3H5Q3 3 3 5V8 M16 3H19Q21 3 21 5V8 M3 16V19Q3 21 5 21H8 M21 16V19Q21 21 19 21H16 M8 8H16V16H8Z',
  arrange:'M3 3H10V13H3Z M14 3H21V8H14Z M3 17H10V21H3Z M14 12H21V21H14Z',
  'select-contents':'M8 3H3V8 M16 3H21V8 M3 16V21H8 M21 16V21H16 M8 8L17 12L13 13L12 17Z',
  ungroup:'M3 3H10V10H3Z M14 14H21V21H14Z M15 9L21 3 M16 3H21V8 M9 15L3 21 M3 16V21H8',
  undo:'M9 4L3 10L9 16 M3 10H14C19 10 21 14 21 19',redo:'M15 4L21 10L15 16 M21 10H10C5 10 3 14 3 19',
  fit:'M3 9V4H8 M16 4H21V9 M3 15V20H8 M16 20H21V15 M8 9H16V15H8Z',
  save:'M5 3H16L21 8V19Q21 21 19 21H5Q3 21 3 19V5Q3 3 5 3Z M8 3V9H16V3 M7 20V14H17V20',
  plus:'M12 5V19 M5 12H19',minus:'M5 12H19',down:'M6 9L12 15L18 9',right:'M9 6L15 12L9 18',
  link:'M10 13Q12 16 15 13L19 9A4.2 4.2 0 0 0 13 3L10.5 5.5 M14 11Q12 8 9 11L5 15A4.2 4.2 0 0 0 11 21L13.5 18.5',
  file:'M5 3H14L19 8V21H5Z M14 3V8H19 M8.5 12H15.5 M8.5 16H13',
  formula:'M17 5V3H5L12 12L5 21H17V19 M15 10L21 15 M21 10L15 15',
  mermaid:'M8 3H16V8H8Z M3 16H10V21H3Z M14 16H21V21H14Z M12 8V12 M6.5 16V12H17.5V16',
  pdf:'M5 3H14L19 8V12 M5 12V3 M14 3V8H19 M3 21V15H5A1.5 1.5 0 0 1 5 18H3 M10 15H11A3 3 0 0 1 11 21H10Z M18 21V15H21 M18 18H20',
  import:'M3 4H21V20H3Z M3 16L9 10L14 15L17 12L21 16 M15 8a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0 -2.4 0',
  pin:'M12 3L21 12M13 4L6 10L3 10L14 21L14 18L20 11M8 16L3 21',
  record:'M9 6A3 3 0 0 1 15 6V11A3 3 0 0 1 9 11Z M5 10A7 7 0 0 0 19 10 M12 17V21 M9 21H15',
  history:'M3 12a9 9 0 1 0 3-6.7L3 8 M3 3v5h5 M12 7v5l3.2 2',
  settings:'M10 2H14L14.7 4.9L17 6.2L19.8 5.4L22 9.1L19.9 11.1V13L22 14.9L19.8 18.6L17 17.8L14.7 19.1L14 22H10L9.3 19.1L7 17.8L4.2 18.6L2 14.9L4.1 13V11.1L2 9.1L4.2 5.4L7 6.2L9.3 4.9Z M15.3 12a3.3 3.3 0 1 1-6.6 0a3.3 3.3 0 1 1 6.6 0',
  help:'M2.5 12a9.5 9.5 0 1 0 19 0a9.5 9.5 0 1 0 -19 0 M9 9C9.4 5.8 15.3 5.6 15.1 9.4C15 11.5 12 11.4 12 14 M12 17H12.01',
  close:'M6 6L18 18 M18 6L6 18', check:'M5 12L10 17L19 7',
  new:'M12 5V19 M5 12H19',open:'M3 17V5H10L12 7H20V10 M3 19L6 10H22L19 19Z',
  export:'M4 14V20H20V14M12 15V3M7 8L12 3L17 8',
  delete:'M3 6H21 M9 6V3H15V6 M5 6L6 21H18L19 6 M10 10V17 M14 10V17',
  duplicate:'M9 9H20V20H9Z M5 15H3V3H15V5',
  front:'M5 15L12 8L19 15 M5 4H19 M12 8V21',back:'M5 9L12 16L19 9 M5 20H19 M12 16V3',
  start:'M4 12H20M11 5L4 12L11 19', end:'M4 12H20M13 5L20 12L13 19',
  reveal:'M3 6H10L12 8H21V19H3Z M10.5 13.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0 M14.8 15.3L17 17.5',
  more:'M5 12h.5 M12 12h.5 M19 12h.5',
}

export function svg(doc,name,attrs={}) {
  const el = doc.createElementNS('http://www.w3.org/2000/svg',name)
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,String(v))
  return el
}
export function icon(doc,name,size=19) {
  const ico = svg(doc,'svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})
  ico.append(svg(doc,'path',{d:glyphs[name] || ''}))
  return ico
}

export function append(parent, className, text, tag='div') {
  const el = parent.ownerDocument.createElement(tag)
  el.className = className
  if (text != null) el.textContent = text
  parent.appendChild(el)
  return el
}

const labels = {
  select:'选择与框选 · V',hand:'平移 · H',pen:'钢笔 · P',pencil:'铅笔 · B',highlighter:'荧光笔 · M',eraser:'橡皮擦 · E',
  rectangle:'矩形 · R','rounded-rectangle':'圆角矩形',ellipse:'椭圆 · O',diamond:'菱形 · D',
  arrow:'箭头（支持点击逐点折线） · A',line:'折线 / 直线（点击逐点，拖动两点） · L',
  'elbow-arrow':'直角折线箭头','curve-arrow':'曲线箭头',polygon:'自由多边形（点击逐点闭合）',
  triangle:'三角形',parallelogram:'平行四边形',hexagon:'六边形',star:'五角星',
  'block-arrow':'方向宽箭头',cloud:'云朵',stickynote:'便签',text:'自由纯文本',
  shapes:'更多 Excalidraw 形状',
  note:'文本 · T',group:'分组 · G',
  undo:'撤销 · Ctrl+Z',redo:'重做 · Ctrl+Shift+Z',help:'操作指南 · ?',save:'保存 · Ctrl+S',palette:'颜色和笔触 · C',
  plus:'放大',minus:'缩小',fit:'适合窗口 · F',one:'回到 100%',import:'插入附件 · Ctrl+I',pin:'切换置顶',record:'录音',
  new:'新建画布',open:'打开画布',link:'添加链接',menu:'文档菜单',history:'历史记录',settings:'画布设置',duplicate:'复制所选 · Ctrl+D',delete:'删除所选',
  edit:'编辑 · Enter',front:'置于顶层',back:'置于底层',start:'切换起点箭头',end:'切换终点箭头',
  'group-selection':'将所选节点组合 · Ctrl+G',close:'关闭',more:'更多操作',
}
const toolKeys = ['select','hand','|','pen','eraser','palette','|','rectangle','ellipse','diamond','arrow','line','shapes','|','note','group','|','undo','redo','help']
const extraShapeTools = ['rounded-rectangle','elbow-arrow','curve-arrow','polygon','triangle','parallelogram','hexagon','star','block-arrow','cloud','stickynote','text']

export function chrome(root, dispatch, canPin, canPackage, settings, historyHooks, canReveal = false) {
  const doc = root.ownerDocument
  const refs = new Map()
  const register = (k, el) => { el.dataset.action=k; refs.set(k,el); return el }
  const button = (parent,k,alias=k,title=labels[k],addClass='') => {
    const el = register(k,append(parent,'rc-btn '+addClass,null,'button'))
    el.type='button'
    el.title = title
    el.setAttribute('aria-label',title)
    if (alias==='palette') append(el,'rc-paint-dot')
    else if (glyphs[alias]) el.append(icon(doc,alias))
    return el
  }
  const strip = (parent,keys) => {
    for(const k of keys) {
      if (k==='|') append(parent, 'rc-divider')
      else button(parent,k)
    }
  }
  const panel = (role,...names) => {
    const item = append(root,'rc-chrome rc-'+role+' '+names.join(' '))
    item.dataset.interactive = ''
    return item
  }

  const docbar = panel('document','rc-glass')
  const trigger = button(docbar,'menu','',labels.menu,'rc-doc-trigger')
  const brand = append(trigger,'rc-brand')
  brand.append(icon(doc,'brand',23))
  const title = append(trigger,'rc-name')
  const formatLabel = append(trigger,'rc-format')
  trigger.append(icon(doc,'down',14))
  append(docbar,'rc-divider')
  const status = append(docbar,'rc-status',null,'button')
  status.type='button'
  status.dataset.action='save-status'
  status.title='画布保存状态'
  status.setAttribute('aria-label','画布保存状态')
  refs.set('save-status', status)
  const admin = panel('admin','rc-glass')
  const adminKeys = ['import','record']
  if (canPin) adminKeys.push('pin')
  if (historyHooks) adminKeys.push('history')
  adminKeys.push('settings','|')
  strip(admin, adminKeys)
  const historyBtn = refs.get('history')
  if (historyBtn) {
    historyBtn.setAttribute('aria-haspopup','dialog')
    historyBtn.setAttribute('aria-expanded','false')
  }
  const gear=refs.get('settings')
  gear.setAttribute('aria-haspopup','dialog')
  gear.setAttribute('aria-expanded','false')
  button(admin,'save','save', labels.save,'rc-save')
  const tools = panel('tools','rc-glass')
  strip(tools,toolKeys)
  const zoom = panel('zoom','rc-glass')
  strip(zoom,['minus','one','plus','|','fit'])
  const count = panel('count')
  const choice = panel('choice','rc-glass')
  choice.setAttribute('role','toolbar')
  choice.setAttribute('aria-label','选中对象操作')
  button(choice,'choice-color','palette','选择颜色 · C')
  const arrangeTrigger=button(choice,'arrange','arrange','排列与布局 · Ctrl+Shift+L')
  arrangeTrigger.setAttribute('aria-haspopup','dialog')
  arrangeTrigger.setAttribute('aria-expanded','false')
  arrangeTrigger.hidden=true
  for (const [k, alias] of [['edit','pen'],['duplicate','duplicate'],['group-selection','group'],['front','front'],['back','back'],['start','start'],['end','end'],['delete','delete']]) button(choice,k,alias)
  const menu = panel('menu','rc-glass')
  for (const [k,g,name,hint] of [
    ['new','new','新建画布','Ctrl+N'],['open','open','打开画布','Ctrl+O'],
    ...(canReveal ? [['reveal-file','reveal','在文件列表中显示','定位']] : []),
    ['save-canvas','export','另存为 JSON Canvas','.canvas'],['save-excalidraw','export','另存为 Excalidraw','.excalidraw'],
    ['save-excalidraw.md','file','另存为 Excalidraw MD','.excalidraw.md'],
    ...(canPackage ? [['package','export','下载含附件的 ZIP','.zip']] : []),
    ['menu-import','import','插入附件','Ctrl+I'],['link','link','添加链接','Ctrl+K'],
    ['formula','formula','插入公式','LaTeX'],['mermaid','mermaid','插入 Mermaid','图表'],
    ['pdf','pdf','插入 PDF 页面','.pdf'],['menu-help','help','操作指南','?']
  ]) {
    const b = button(menu,k,g,name,'rc-menu-item')
    append(b,'',name,'span')
    append(b,'',hint,'kbd')
  }
  const colors = panel('colors','rc-glass')
  const heading = append(colors,'rc-panel-title','颜色与笔触')
  button(heading,'close','close')
  const brushes = append(colors,'rc-brushes')
  for(const k of ['pen','pencil','highlighter','eraser']) button(brushes,'brush-'+k,k,labels[k])
  const swatchRow = append(colors,'rc-swatches')
  const presets = ['1','2','3','4','5','6','#223432','#8e9c9b','#ffffff','#a7477d','#5a6fd0','#2d7168',
    '#ef8865','#eeb64d','#fff296','#99d7ae','#79d5de','#bb94dc']
  for(const v of presets) {
    const b=button(swatchRow,'color-'+v,'', v.startsWith('#')?v:'预设色 '+v,'rc-swatch')
    b.style.setProperty('--swatch',colorOf(v))
  }
  const custom=append(colors,'rc-custom')
  const pick=append(custom,'rc-picker',null,'input')
  pick.type='color'
  pick.setAttribute('aria-label','自定义颜色')
  pick.onchange=()=>dispatch('color',pick.value)
  const hex=append(custom,'rc-hex',null,'input')
  hex.maxLength=9
  hex.setAttribute('aria-label','十六进制颜色')
  hex.onchange=()=>{
    let value=hex.value.trim()
    if(!value.startsWith('#'))value='#'+value
    if(colorOf(value,null)) dispatch('color',value)
    else hex.value=pick.value
  }
  hex.onkeydown=e=>{ if(e.key==='Enter') hex.blur() }
  const clear = button(custom,'color-reset','','清除颜色','rc-reset')
  clear.textContent = '重置'
  function slider(name, title, min,max,step) {
    const box=append(colors,'rc-slider',null,'label')
    append(box,'',title,'span')
    const input = append(box,'',null,'input')
    input.type='range'; input.min=min; input.max=max; input.step=step
    const value = append(box,'',null,'output')
    input.oninput=()=>{ value.textContent=input.value+(name==='opacity'?'%':'') }
    input.onchange=()=>dispatch(name,Number(input.value))
    return {input,value}
  }
  const width=slider('width','粗细',.5,48,.5)
  const opacity=slider('opacity','透明度',5,100,1)

  // 扩展图形样式区（仅在选中形状或使用形状工具时显示）
  const shapeStyleBox = append(colors, 'rc-shape-style')
  const fillRow = append(shapeStyleBox, 'rc-style-group')
  append(fillRow, 'rc-style-label', '填充颜色')
  const fillSwatches = append(fillRow, 'rc-fill-swatches')
  const fillColors = ['transparent','#e9ecef','#ffc9c9','#ffd8a8','#fff3bf','#b2f2bb','#a5d8ff','#d0bfff']
  const fillRefs = new Map()
  for (const bg of fillColors) {
    const b = append(fillSwatches, 'rc-btn rc-fill-swatch' + (bg === 'transparent' ? ' rc-fill-none' : ''), null, 'button')
    b.type = 'button'
    b.title = bg === 'transparent' ? '无填充（透明）' : '填充色 ' + bg
    b.setAttribute('aria-label', b.title)
    if (bg !== 'transparent') b.style.setProperty('--swatch', bg)
    b.onclick = () => dispatch('shape-style', { backgroundColor: bg })
    fillRefs.set(bg, b)
  }
  const styleButtons = new Map()
  function optionRow(labelText, key, choices) {
    const row = append(shapeStyleBox, 'rc-style-group')
    append(row, 'rc-style-label', labelText)
    const seg = append(row, 'rc-seg-row')
    const map = new Map()
    for (const [val, caption] of choices) {
      const b = append(seg, 'rc-btn rc-seg-btn', caption, 'button')
      b.type = 'button'
      b.onclick = () => dispatch('shape-style', { [key]: val })
      map.set(String(val), b)
    }
    styleButtons.set(key, map)
    return row
  }
  optionRow('填充风格', 'fillStyle', [['solid','实心'],['hachure','斜线'],['cross-hatch','交叉']])
  optionRow('线条样式', 'strokeStyle', [['solid','实线'],['dashed','虚线'],['dotted','点线']])
  optionRow('拐角与手绘', 'roughness', [[0,'工整'],[1,'自然'],[2,'手绘']])
  const cornerRow = optionRow('圆角', 'roundness', [['sharp','锐角'],['round','圆角']])
  const lineExtras = append(shapeStyleBox, 'rc-style-group rc-line-extras')
  append(lineExtras, 'rc-style-label', '折线与箭头')
  const lineSeg = append(lineExtras, 'rc-seg-row')
  const togglePolygonBtn = append(lineSeg, 'rc-btn rc-seg-btn', '闭合', 'button')
  togglePolygonBtn.type = 'button'
  togglePolygonBtn.onclick = () => dispatch('shape-style', { togglePolygon: true })
  const toggleElbowBtn = append(lineSeg, 'rc-btn rc-seg-btn', '直角', 'button')
  toggleElbowBtn.type = 'button'
  toggleElbowBtn.onclick = () => dispatch('shape-style', { toggleElbowed: true })
  const endHeadBtn = append(lineSeg, 'rc-btn rc-seg-btn', '箭头头', 'button')
  endHeadBtn.type = 'button'
  endHeadBtn.title = '循环切换终点箭头样式（无 / 箭头 / 三角 / 圆点 / 菱形 / 竖线）'
  endHeadBtn.onclick = () => dispatch('shape-style', { cycleEndHead: true })
  const startHeadBtn = append(lineSeg, 'rc-btn rc-seg-btn', '起点头', 'button')
  startHeadBtn.type = 'button'
  startHeadBtn.title = '循环切换起点箭头样式'
  startHeadBtn.onclick = () => dispatch('shape-style', { cycleStartHead: true })

  // 更多 Excalidraw 形状弹出面板
  const shapesPanel = panel('shapes', 'rc-glass')
  const shapesHead = append(shapesPanel, 'rc-panel-title', '更多形状')
  button(shapesHead, 'shapes-close', 'close', '关闭')
  const shapeSections = [
    ['折线与箭头（单击逐点 / 拖动两点）', [
      ['line', '折线'], ['arrow', '折线箭头'], ['elbow-arrow', '直角折线'], ['curve-arrow', '曲线箭头'], ['polygon', '自由多边形'],
    ]],
    ['几何与流程图（Excalidraw 兼容）', [
      ['rounded-rectangle', '圆角矩形'], ['triangle', '三角形'], ['parallelogram', '平行四边形'],
      ['hexagon', '六边形'], ['star', '五角星'], ['block-arrow', '宽箭头'], ['cloud', '云朵'],
      ['stickynote', '便签'], ['text', '自由文本'],
    ]],
  ]
  for (const [secTitle, items] of shapeSections) {
    append(shapesPanel, 'rc-shape-sec-title', secTitle)
    const grid = append(shapesPanel, 'rc-shape-grid')
    for (const [key, caption] of items) {
      const b = button(grid, 'shape-pick-' + key, key, labels[key] || caption, 'rc-shape-tile')
      append(b, 'rc-shape-caption', caption, 'span')
    }
  }
  append(shapesPanel, 'rc-shape-tip', '提示：选折线或多边形后，单击可逐点绘制，双击或 Enter 结束，Backspace 撤点；选中后可拖动顶点或中点。')

  const tips=panel('help','rc-glass')
  const tipHead=append(tips,'rc-panel-title','画布操作')
  button(tipHead,'tips-close','close','关闭')
  for (const [left,right] of [
    ['缩放 / 平移','滚轮 / 空格拖动 / 中键'],['框选 / 多选','拖空白 / Shift 点选'],
    ['折线与多边形','单击逐点 / 双击或 Enter 结束 / Backspace 撤点'],
    ['编辑折线顶点','选中后拖动顶点，拖中点插点，双击顶点删点'],
    ['绘图 / 擦除','P 钢笔  B 铅笔  M 荧光笔  E 橡皮'],['变更颜色或笔宽','C 调色板'],
    ['编辑笔记或折叠组','双击 / Enter'],['添加图片、媒体或笔记','拖入文件 / Ctrl+I'],
    ['创建连线 / 重连','拖圆点 / Shift 拖动端点'],['吸附方形或直线','按住 Shift 绘制'],
    ['全选 / 组合','Ctrl+A / Ctrl+G'],['保存 / 另存为','Ctrl+S / Ctrl+Shift+S'],
    ['另存为 Excalidraw MD','Ctrl+Shift+M'],
    ['退出编辑或取消操作','Esc']
  ]) {
    const row=append(tips,'rc-help-row')
    append(row,'',left,'span')
    append(row,'',right,'span')
  }
  const notice=panel('notice')
  notice.setAttribute('role','status')
  let timer
  notice.hidden=menu.hidden=tips.hidden=colors.hidden=choice.hidden=shapesPanel.hidden=true
  const arrangement=createArrangement(root,dispatch,closeArrange,{append,icon,svg})
  const quick=quickSettings(root,{
    ...settings,
    close(){toggle('');gear.focus?.({preventScroll:true})},
    reset(){arrangement.resetPreferences();settings?.reset?.()},
    global:settings?.global?()=>{toggle('');return settings.global()}:undefined,
  })
  const historyUi = historyHooks ? historyPanel(root, {
    ...historyHooks,
    close(){toggle('');historyBtn?.focus?.({preventScroll:true})},
  }) : null
  const obstacles = [docbar,admin,count,tools,zoom,menu,colors,shapesPanel,tips,notice,quick.element]
  if (historyUi) obstacles.push(historyUi.element)
  const placement=attachPlacement(root,choice,obstacles,arrangement.element)
  const pressed = (k,v) => refs.get(k)?.setAttribute('aria-pressed',String(Boolean(v)))
  const panes={menu,help:tips,palette:colors,shapes:shapesPanel}
  let open='',current=null,paletteAnchor=null
  function positionColors() {
    if(colors.hidden)return
    const rootRect=root.getBoundingClientRect?.()
    if(!rootRect||!rootRect.width||!rootRect.height)return
    const anchor=(paletteAnchor&&!paletteAnchor.closest?.('[hidden]')?paletteAnchor:null)||refs.get('palette')
    const anchorRect=anchor?.getBoundingClientRect?.()
    if(!anchorRect||(!anchorRect.width&&!anchorRect.height))return
    const panelW=colors.offsetWidth||252
    const panelH=colors.offsetHeight||360
    const pad=12, gap=10
    const centerX=anchorRect.left-rootRect.left+anchorRect.width/2
    const left=Math.max(pad,Math.min(rootRect.width-panelW-pad,Math.round(centerX-panelW/2)))
    const spaceAbove=anchorRect.top-rootRect.top-gap-pad
    const above = spaceAbove>=Math.min(panelH,220)||anchor===refs.get('palette')
    colors.classList.toggle('rc-colors-above', above)
    colors.classList.toggle('rc-colors-below', !above)
    colors.style.left=left+'px'
    if(above){
      colors.style.removeProperty?.('top')
      colors.style.bottom=Math.max(pad,Math.round(rootRect.bottom-anchorRect.top+gap))+'px'
      colors.style.maxHeight=Math.max(160,Math.round(spaceAbove))+'px'
    }else{
      const top=Math.max(pad,Math.min(rootRect.height-panelH-pad,Math.round(anchorRect.bottom-rootRect.top+gap)))
      colors.style.removeProperty?.('bottom')
      colors.style.top=top+'px'
      colors.style.maxHeight=Math.max(160,Math.round(rootRect.height-top-pad))+'px'
    }
  }
  function closeArrange(focus=false) {
    if(open!=='arrange')return
    toggle('')
    if(focus)arrangeTrigger.focus?.({preventScroll:true})
  }
  function toggle(name) {
    if(name==='arrange'&&arrangeTrigger.hidden)return
    if(name==='history'&&!historyUi)return
    open = name === open ? '' : name
    for(const [key,p] of Object.entries(panes)) { p.hidden = key !== open; pressed(key, key === open) }
    if(open==='palette') positionColors()
    else paletteAnchor=null
    const expanded=open==='arrange'
    const settingsOpen=open==='settings'
    const historyOpen=open==='history'
    gear.setAttribute('aria-expanded',String(settingsOpen))
    pressed('settings',settingsOpen)
    quick.setOpen(settingsOpen)
    if(historyUi) {
      historyBtn.setAttribute('aria-expanded',String(historyOpen))
      pressed('history',historyOpen)
      historyUi.setOpen(historyOpen)
      if(historyOpen) historyHooks.onOpen?.()
    }
    arrangeTrigger.setAttribute('aria-expanded',String(expanded))
    pressed('arrange',expanded)
    if(expanded) {
      arrangement.open()
      if(current)arrangement.track(current)
      placement.refresh()
      arrangement.element.focus?.({preventScroll:true})
    }else{
      arrangement.element.hidden=true
      arrangement.reset()
    }
  }
  for(const [key,b] of refs) {
    b.onclick=()=>{
      if (key==='arrange'||key==='settings'||key==='history'||key==='shapes')toggle(key)
      else if (key==='shapes-close'||key==='close'||key==='tips-close') toggle('')
      else if (key.startsWith('shape-pick-')) { toggle(''); dispatch(key.slice(11)) }
      else if (key.startsWith('color-')) dispatch('color',key==='color-reset'?null:key.slice(6))
      else if(key==='choice-color'){ paletteAnchor=b; dispatch('palette') }
      else if(key==='palette'){ paletteAnchor=b; dispatch('palette') }
      else if(key.startsWith('menu-'))dispatch(key.slice(5))
      else if(key.startsWith('brush-')) dispatch(key.slice(6))
      else dispatch(key)
    }
  }
  return {
    toggle,
    closeArrange,
    history: historyUi,
    arrangeOptions:arrangement.values,
    place(s,view){
      current=s
      arrangement.track(s)
      if(open==='palette') positionColors()
      placement.place(s,view)
    },
    get opened(){return open},
    update(s) {
      if(s.preferences)quick.update(s.preferences)
      title.textContent = s.title.replace(/\.(canvas|excalidraw(?:\.md)?)$/i,'')
      title.title = title.textContent+'.'+s.format
      formatLabel.textContent=s.format==='excalidraw.md'?'MD':'EX'
      formatLabel.hidden=s.format==='canvas'
      formatLabel.title='.'+s.format
      status.textContent = s.loading ? '读取中' : s.saving ? '保存中' : s.saveError ? '保存失败' : s.dirty ? '未保存' : '已保存'
      status.classList.toggle('rc-dirty', Boolean(s.dirty && !s.saveError))
      status.classList.toggle('rc-save-error', Boolean(s.saveError))
      status.title = s.saveError ? ('保存失败：' + s.saveError.message + '（点击查看详情并重试）') : status.textContent
      status.setAttribute('aria-label', status.title)
      refs.get('save').disabled=s.saving
      pressed('pin',s.pinned)
      pressed('record',s.recording)
      for(const key of toolKeys) if(!['|','help','palette','shapes'].includes(key))
        pressed(key,key===s.tool || key==='pen' && ['pencil','highlighter'].includes(s.tool))
      pressed('shapes', open==='shapes' || extraShapeTools.includes(s.tool))
      for(const key of [...extraShapeTools,'line','arrow']) pressed('shape-pick-'+key, key===s.tool)
      for(const key of ['pen','pencil','eraser','highlighter']) pressed('brush-'+key,key===s.tool)
      const showShapeStyle = Boolean(s.shapeStyleTarget || s.isShapeTool)
      shapeStyleBox.hidden = !showShapeStyle
      if (showShapeStyle) {
        const st = s.shapeStyleTarget || s.shapeStyle || {}
        const bg = (st.backgroundColor || 'transparent').toLowerCase()
        for (const [val, btn] of fillRefs) btn.setAttribute('aria-pressed', String(bg === val))
        for (const [val, btn] of styleButtons.get('fillStyle')) btn.setAttribute('aria-pressed', String((st.fillStyle || 'solid') === val))
        for (const [val, btn] of styleButtons.get('strokeStyle')) btn.setAttribute('aria-pressed', String((st.strokeStyle || 'solid') === val))
        const rough = String(st.roughness ?? 1)
        for (const [val, btn] of styleButtons.get('roughness')) btn.setAttribute('aria-pressed', String(rough === val))
        const roundVal = st.roundness ? 'round' : 'sharp'
        for (const [val, btn] of styleButtons.get('roundness')) btn.setAttribute('aria-pressed', String(roundVal === val))
        cornerRow.hidden = st.type === 'ellipse' || st.type === 'text'
        const isLine = st.type === 'line' || st.type === 'arrow'
        lineExtras.hidden = !isLine
        if (isLine) {
          togglePolygonBtn.hidden = st.type !== 'line'
          togglePolygonBtn.setAttribute('aria-pressed', String(Boolean(st.polygon)))
          toggleElbowBtn.hidden = st.type !== 'arrow'
          toggleElbowBtn.setAttribute('aria-pressed', String(Boolean(st.elbowed)))
          endHeadBtn.setAttribute('aria-pressed', String(Boolean(st.endArrowhead && st.endArrowhead !== 'none')))
          startHeadBtn.setAttribute('aria-pressed', String(Boolean(st.startArrowhead && st.startArrowhead !== 'none')))
        }
      }
      refs.get('undo').disabled=!s.undo
      refs.get('redo').disabled=!s.redo
      choice.hidden=!s.selection || s.editing
      arrangeTrigger.hidden=!canArrange(s)
      arrangement.update(s)
      placement.invalidate()
      refs.get('group-selection').hidden=s.selectedNodes<2
      for(const key of ['front','back','duplicate']) refs.get(key).hidden=Boolean(s.edge)
      const attachment=s.target?.runeEmbed || /\.pdf(?:[#?]|$)/i.test(s.target?.file||'')
      refs.get('edit').hidden=!(s.canEdit || s.selection===1 && attachment)
      for(const key of ['start','end']) refs.get(key).hidden=!s.edge
      pressed('start',s.edge?.fromEnd==='arrow')
      pressed('end',s.edge && s.edge.toEnd!=='none')
      count.textContent = s.selection ? '已选择 '+s.selection+' 项' :
        s.nodeCount+' 个节点　·　'+s.edgeCount+' 条连线'+(s.inkCount?'　·　'+s.inkCount+' 笔':'')
      const currentColor=colorOf(s.color)
      root.style.setProperty('--rc-current',currentColor)
      for(const p of presets)pressed('color-'+p,currentColor.toLowerCase()===colorOf(p).toLowerCase())
      if(doc.activeElement!==hex) hex.value=currentColor.toUpperCase()
      if(doc.activeElement!==pick) pick.value=currentColor.length>=7 ? currentColor.slice(0,7) : '#22675e'
      width.input.value=s.width
      width.input.oninput()
      opacity.input.value=Math.round(s.opacity*100)
      opacity.input.oninput()
      this.zoom(s.zoom)
    },
    zoom(z) { refs.get('one').textContent = Math.round(z*100)+'%' },
    notice(message, options = {}) {
      const isError = Boolean(options?.error)
      stopDelay(doc, timer)
      notice.hidden=false
      notice.classList.toggle('rc-notice-error', isError)
      notice.setAttribute('role', isError ? 'alert' : 'status')
      notice.textContent=message
      timer=delayCall(doc, ()=>{
        notice.hidden=true
        notice.classList.remove('rc-notice-error')
      }, isError ? 9000 : 3800)
    },
    destroy(){stopDelay(doc, timer);placement.destroy();quick.destroy();historyUi?.destroy();current=null}
  }
}

// 弹窗使用实例自己的 DOM，兼容浏览器和 Electron 的工作区标签页。
export function ask(root,title,value,accept='确定',multiline=false) {
  const layer=append(root,'rc-dialog-cover')
  layer.dataset.interactive=''
  const form=append(layer,'rc-popup rc-glass',null,'form')
  form.setAttribute('role','dialog')
  form.setAttribute('aria-label',title)
  append(form,'rc-panel-title',title)
  const input = value===null ? null : append(form,'rc-prompt-input',null,multiline?'textarea':'input')
  if(input) {input.value = value; input.setAttribute('aria-label',title)}
  if(multiline)append(form,'rc-prompt-tip','Enter 换行，Ctrl / ⌘ + Enter 确认')
  const row=append(form,'rc-dialog-actions')
  const cancel=append(row,'rc-btn rc-word','取消','button')
  cancel.type='button'
  append(row,'rc-btn rc-word rc-save',accept,'button').type='submit'
  if(input){input.focus();input.select()} else cancel.focus()
  return new Promise(resolve=>{
    function close(v){ layer.remove(); resolve(v) }
    cancel.onclick=()=>close(null)
    layer.onkeydown=e=>{
      if(e.key==='Escape')close(null)
      if(multiline&&!e.isComposing&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){
        e.preventDefault();form.requestSubmit()
      }
    }
    form.onsubmit=e=>{
      e.preventDefault()
      if(!input)return close(true)
      const normalized=value.replace(/\r\n?/g,'\n')
      if(input.value===normalized)return close(value)
      close(multiline&&value.includes('\r\n')?input.value.replaceAll('\n','\r\n'):input.value)
    }
  })
}
