import { colorOf } from './geometry.js'
import { delayCall, stopDelay } from '../timers.js'
import { detectMac, formatShortcut } from '../input/modifiers.js'
import { attachPlacement } from './placement.js'
import { canArrange, createArrangement } from './arrange.js'
import { quickSettings } from './quick-settings.js'
import { historyPanel } from './history-panel.js'
import { createMinimap } from './minimap.js'
import { DEFAULT_CSM_EDGE_CONFIG, edgeAttrValue } from '../edge-style-menu.js'

const glyphs = {
  brand:'M6 20V4L14 8.5L6 13 M14 8.5H17 M19 6.7A1.8 1.8 0 1 0 19 10.3A1.8 1.8 0 1 0 19 6.7 M7.5 12.2C11.5 12.2 11.5 18 15.5 18 M16.5 15.5H19.5Q20.5 15.5 20.5 16.5V19.5Q20.5 20.5 19.5 20.5H16.5Q15.5 20.5 15.5 19.5V16.5Q15.5 15.5 16.5 15.5Z',
  canvas:'M3 5Q3 3 5 3H19Q21 3 21 5V19Q21 21 19 21H5Q3 21 3 19Z M7 8H12V12H7Z M14 13H17V16H14Z',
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
  plus:'M12 5V19 M5 12H19',minus:'M5 12H19',down:'M6 9L12 15L18 9',right:'M9 6L15 12L9 18',left:'M15 6L9 12L15 18',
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
  search:'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14Z M20 20L16 16',
  'fold-card':'M4 7H20 M4 17H20 M12 10L9 13H15Z',
  'fit-content':'M4 9V4H9 M20 9V4H15 M4 15V20H9 M20 15V20H15 M9 9L4 4 M15 9L20 4 M9 15L4 20 M15 15L20 20',
  brush:'M18.37 2.63L14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3Z M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7',
  help:'M2.5 12a9.5 9.5 0 1 0 19 0a9.5 9.5 0 1 0 -19 0 M9 9C9.4 5.8 15.3 5.6 15.1 9.4C15 11.5 12 11.4 12 14 M12 17H12.01',
  close:'M6 6L18 18 M18 6L6 18', check:'M5 12L10 17L19 7',
  new:'M12 5V19 M5 12H19',open:'M3 17V5H10L12 7H20V10 M3 19L6 10H22L19 19Z',
  export:'M4 14V20H20V14M12 15V3M7 8L12 3L17 8',
  delete:'M3 6H21 M9 6V3H15V6 M5 6L6 21H18L19 6 M10 10V17 M14 10V17',
  duplicate:'M9 9H20V20H9Z M5 15H3V3H15V5',
  front:'M5 15L12 8L19 15 M5 4H19 M12 8V21',back:'M5 9L12 16L19 9 M5 20H19 M12 16V3',
  start:'M4 12H20M11 5L4 12L11 19', end:'M4 12H20M13 5L20 12L13 19',
  'edge-curve':'M4 18C10 18 14 6 20 6',
  'edge-straight':'M4 18L20 6',
  'edge-elbow':'M4 18H12V6H20',
  'edge-wavy':'M3 12Q6 6 9 12T15 12T21 12',
  'edge-dash-solid':'M4 12H20',
  'edge-dash-dashed':'M4 12H8.5 M10.5 12H14.5 M16.5 12H20',
  'edge-dash-dotted':'M5 12H5.5 M9.5 12H10 M14 12H14.5 M18.5 12H19',
  'edge-thick':'M4 9H20 M4 15H20',
  'edge-thicker':'M4 7H20 M4 12H20 M4 17H20',
  camera:'M4 8H7L9 5H15L17 8H20Q21 8 21 9V19Q21 20 20 20H4Q3 20 3 19V9Q3 8 4 8Z M12 10.5A3.5 3.5 0 1 0 12 17.5A3.5 3.5 0 1 0 12 10.5',
  download:'M12 3V15 M7 10L12 15L17 10 M4 17V20H20V17',
  reveal:'M3 6H10L12 8H21V19H3Z M10.5 13.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0 M14.8 15.3L17 17.5',
  'drag-out':'M15 3H21V9 M10 14L21 3 M18 13V19Q18 21 16 21H5Q3 21 3 19V8Q3 6 5 6H11',
  mindmap:'M4 12H9 M9 12C11 12 11 6 14 6H18 M9 12C11 12 11 18 14 18H18 M2.5 10.5A1.5 1.5 0 1 0 2.5 13.5A1.5 1.5 0 1 0 2.5 10.5 M19.5 4.5A1.5 1.5 0 1 0 19.5 7.5A1.5 1.5 0 1 0 19.5 4.5 M19.5 16.5A1.5 1.5 0 1 0 19.5 19.5A1.5 1.5 0 1 0 19.5 16.5',
  layers:'M12 2L2 7L12 12L22 7L12 2Z M2 12L12 17L22 12 M2 17L12 22L22 17',
  backlinks:'M10 14L14 10 M8 12L6 14A4 4 0 0 0 12 18L14 16 M16 12L18 10A4 4 0 0 0 10 6L8 8',
  eye:'M2 12S5.5 6 12 6S22 12 22 12S18.5 18 12 18S2 12 2 12Z M12 9A3 3 0 1 0 12 15A3 3 0 1 0 12 9Z',
  'eye-off':'M3 3L21 21 M10.6 10.6A2.5 2.5 0 0 0 13.4 13.4 M9.4 6.3A10.7 10.7 0 0 1 12 6C18.5 6 22 12 22 12A18 18 0 0 1 18.7 15.8 M6.6 8.3A17.7 17.7 0 0 0 2 12S5.5 18 12 18A10.4 10.4 0 0 0 15.3 17.4',
  sparkles:'M12 3L13.9 8.1L19 10L13.9 11.9L12 17L10.1 11.9L5 10L10.1 8.1Z M19 15L19.8 17.2L22 18L19.8 18.8L19 21L18.2 18.8L16 18L18.2 17.2Z M5 3L5.6 4.4L7 5L5.6 5.6L5 7L4.4 5.6L3 5L4.4 4.4Z',
  minimap:'M3 6.5L8.8 4L15.2 6.5L21 4V17.5L15.2 20L8.8 17.5L3 20Z M8.8 4V17.5 M15.2 6.5V20',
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
  'shape-tool':'形状工具（点击使用 / 再次点击展开） · R/O/D',
  'connector-tool':'线条与箭头（点击使用 / 再次点击展开） · A/L',
  note:'文本卡片 · T',group:'新建分组 · G','mindmap-toggle':'脑图模式 · Alt+M',
  'mode-canvas':'自由画布模式 · Alt+M','mode-mindmap':'脑图模式 · Alt+M',
  search:'搜索画布 · Ctrl+F','color-brush':'连续刷色模式（单击或框选统一着色）',
  'card-fold':'折叠 / 展开卡片','fit-content':'贴合内容尺寸',
  undo:'撤销 · Ctrl+Z',redo:'重做 · Ctrl+Shift+Z',help:'操作指南 · ?',save:'保存 · Ctrl+S',palette:'颜色和笔触 · C',
  plus:'放大 · +',minus:'缩小 · -',fit:'适合窗口 · F',one:'回到 100% · 0',minimap:'收起小地图',import:'插入附件 · Ctrl+I',pin:'切换置顶',record:'录音',
  new:'新建画布 · Ctrl+N',open:'打开画布 · Ctrl+O',link:'添加链接 · Ctrl+K',menu:'文档菜单',history:'历史记录',settings:'画布设置',duplicate:'复制所选 · Ctrl+D',delete:'删除所选 · Delete',
  edit:'编辑 · F2','drag-out':'拖出到编辑器或文件树（按住拖动，Shift 移动）',front:'置于顶层',back:'置于底层',start:'切换起点箭头',end:'切换终点箭头',
  'edge-shape-curve':'连线形状：曲线','edge-shape-straight':'连线形状：直线','edge-shape-elbow':'连线形状：折线','edge-shape-wavy':'连线形状：波浪线',
  'edge-dash':'切换连线线型（实线 / 虚线 / 点线）',
  'group-selection':'将所选对象组合 · Ctrl+G',ungroup:'取消组合 · Ctrl+Shift+G',
  layers:'图层与分层面板 · Alt+L','fold-group':'折叠 / 展开群组','hide-selection':'隐藏所选图层',
  backlinks:'反向链接与关联卡片 · Alt+B',
  'toggle-ui':'隐藏 / 显示界面 · Ctrl+\\',
  'ai-menu':'AI 助手','ai-cancel':'取消 AI 生成',
  close:'关闭',more:'更多操作',
}

// 底部居中精简创作 Dock（9 槽）：导航 | 内容 | 形状/线条 | 画笔/橡皮/样式
const dockKeys = ['select','hand','|','note','group','|','shape-tool','connector-tool','|','pen','eraser','palette']
const historyKeys = ['undo','redo','|','search','help']
const shapeTools = ['rectangle','rounded-rectangle','ellipse','diamond','triangle','parallelogram','hexagon','star','block-arrow','cloud','stickynote','text']
const connectorTools = ['arrow','line','elbow-arrow','curve-arrow','polygon']
const drawBrushTools = ['pen','pencil','highlighter']

export function chrome(root, dispatch, canPin, canPackage, settings, historyHooks, canReveal = false, extraObstacles = [], onDragOut = null, hasAi = false) {
  const doc = root.ownerDocument
  const isMac = detectMac(doc?.defaultView)
  const fmtKey = text => formatShortcut(text, isMac)
  const refs = new Map()
  const register = (k, el) => { el.dataset.action=k; refs.set(k,el); return el }
  const button = (parent,k,alias=k,title=labels[k],addClass='') => {
    const el = register(k,append(parent,'rc-btn '+addClass,null,'button'))
    el.type='button'
    el.title = title
    el.setAttribute('aria-label',title)
    if (alias==='palette') append(el,'rc-paint-dot')
    else if (alias==='mindmap-toggle') el.append(icon(doc,'mindmap'))
    else if (glyphs[alias]) el.append(icon(doc,alias))
    return el
  }
  const strip = (parent,keys) => {
    for(const k of keys) {
      if (k==='|') append(parent, 'rc-divider')
      else if (k==='shape-tool') {
        const b = button(parent, 'shape-tool', 'rectangle', labels['shape-tool'], 'rc-has-flyout')
        append(b, 'rc-flyout-caret', null, 'span')
      } else if (k==='connector-tool') {
        const b = button(parent, 'connector-tool', 'arrow', labels['connector-tool'], 'rc-has-flyout')
        append(b, 'rc-flyout-caret', null, 'span')
      } else if (k==='pen') {
        const b = button(parent, 'pen', 'pen', labels.pen, 'rc-has-flyout rc-brush-trigger')
        append(b, 'rc-brush-bar', null, 'span')
        append(b, 'rc-flyout-caret', null, 'span')
      } else {
        button(parent,k)
      }
    }
  }
  const panel = (role,...names) => {
    const item = append(root,'rc-chrome rc-'+role+' '+names.join(' '))
    item.dataset.interactive = ''
    return item
  }

  // 1) 左上文档栏
  const docbar = panel('document','rc-glass')
  const trigger = button(docbar,'menu','',labels.menu,'rc-doc-trigger')
  trigger.setAttribute('aria-haspopup','menu')
  trigger.setAttribute('aria-expanded','false')
  if (canPackage) trigger.dataset.canPackage = 'true'
  if (canReveal) trigger.dataset.canReveal = 'true'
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
  append(docbar,'rc-divider')
  const layersBtn = button(docbar,'layers','layers',labels.layers)
  layersBtn.setAttribute('aria-expanded','false')
  const backlinksBtn = button(docbar,'backlinks','backlinks',labels.backlinks)
  backlinksBtn.setAttribute('aria-expanded','false')

  // 2) 顶部居中：独立双态模式分段胶囊（画布 | 脑图），彻底与画笔工具分离
  const modeSwitch = panel('mode-switch','rc-glass')
  modeSwitch.setAttribute('role','tablist')
  modeSwitch.setAttribute('aria-label','画布模式切换')
  const modeCanvasBtn = button(modeSwitch,'mode-canvas','canvas',labels['mode-canvas'],'rc-mode-seg')
  modeCanvasBtn.setAttribute('role','tab')
  append(modeCanvasBtn,'rc-mode-label','画布','span')
  const modeMindmapBtn = button(modeSwitch,'mode-mindmap','mindmap',labels['mode-mindmap'],'rc-mode-seg')
  modeMindmapBtn.setAttribute('role','tab')
  append(modeMindmapBtn,'rc-mode-label','脑图','span')

  // 脑图模式下在模式胶囊正下方展开的紧凑控制条
  const mmBar = panel('mm-bar','rc-glass')
  mmBar.hidden = true
  const mmDirs = [['LR','向右'],['RL','向左'],['BI','双向'],['TB','向下'],['BT','向上']]
  const mmDirBtns = new Map()
  for (const [dir, caption] of mmDirs) {
    const b = button(mmBar, 'mm-dir-' + dir, '', '切换脑图方向：' + caption + ' (' + dir + ')', 'rc-mm-dir')
    b.textContent = caption
    mmDirBtns.set(dir, b)
  }
  append(mmBar, 'rc-divider')
  const mmLayoutBtn = button(mmBar, 'mindmap-layout', '', '按当前方向重新整理脑图布局', 'rc-mm-act')
  mmLayoutBtn.textContent = '整理'
  const mmSplitBtn = button(mmBar, 'mindmap-split-headings', '', '将选中笔记/卡片的 Markdown 标题拆分为多级脑图', 'rc-mm-act')
  mmSplitBtn.textContent = '拆标题'
  const mmExportBtn = button(mmBar, 'mindmap-export-md', '', '将脑图导出为 Markdown 大纲', 'rc-mm-act')
  mmExportBtn.textContent = '导大纲'

  // 2.5) 连续刷色模式醒目提示条（避免用户遗忘刷色态导致误点着色）
  const brushBanner = panel('brush-banner', 'rc-glass')
  brushBanner.hidden = true
  brushBanner.append(icon(doc, 'brush', 15))
  append(brushBanner, 'rc-brush-banner-text', '连续刷色中 · 单击或框选着色 · 双击仍可编辑', 'span')
  const brushExitBtn = button(brushBanner, 'brush-banner-exit', 'close', '退出连续刷色模式 · Esc', 'rc-brush-banner-exit')
  append(brushExitBtn, '', '退出', 'span')

  // 2.6) AI 生成流式进度条（仅当宿主注入 host.ai 时挂载，不影响 Obsidian / Web 端）
  let aiBanner = null, aiBannerTitle = null, aiBannerModel = null, aiBannerDetail = null
  if (hasAi) {
    aiBanner = panel('ai-banner', 'rc-glass')
    aiBanner.setAttribute('role', 'status')
    aiBanner.setAttribute('aria-live', 'polite')
    aiBanner.hidden = true
    aiBanner.append(icon(doc, 'sparkles', 15))
    aiBannerTitle = append(aiBanner, 'rc-ai-banner-title', '', 'span')
    aiBannerModel = append(aiBanner, 'rc-ai-banner-model', '', 'span')
    aiBannerDetail = append(aiBanner, 'rc-ai-banner-detail', '', 'span')
    const aiCancelBtn = button(aiBanner, 'ai-cancel', 'close', '取消 AI 生成 · Esc', 'rc-ai-banner-cancel')
    append(aiCancelBtn, '', '取消', 'span')
  }

  // 3) 右上管理栏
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

  // 4) 底部三段式悬浮岛：左下（历史与搜索/帮助） + 居中（9 槽创作 Dock） + 右下（缩放）
  const historyIsland = panel('history-island','rc-glass')
  historyIsland.setAttribute('role','toolbar')
  historyIsland.setAttribute('aria-label','历史与辅助')
  strip(historyIsland, historyKeys)

  const tools = panel('tools','rc-glass')
  tools.setAttribute('role','toolbar')
  tools.setAttribute('aria-label','画布创作工具')
  strip(tools, dockKeys)

  const zoom = panel('zoom','rc-glass')
  strip(zoom,['minimap','|','minus','one','plus','|','fit'])
  const minimapBtn = refs.get('minimap')
  minimapBtn?.setAttribute('aria-pressed','true')
  minimapBtn?.setAttribute('aria-expanded','true')
  const minimap = createMinimap(root, {
    onNavigate: pt => dispatch('minimap-pan', pt),
    onZoom: factor => dispatch('minimap-zoom', factor),
  })
  const count = panel('count')

  // 5) 选中对象悬浮操作栏（按功能大类以竖线分区，同类次级操作悬浮在上方弹出独立小横条）
  const choice = panel('choice','rc-glass')
  choice.setAttribute('role','toolbar')
  choice.setAttribute('aria-label','选中对象操作')
  // 防止点击悬浮栏按钮后焦点滞留在样式按钮上，导致双击或按 Enter 时误触按钮
  const preventChoiceFocus = ev => {
    if (ev.target?.closest?.('[data-action="drag-out"]')) return
    ev.preventDefault()
  }
  choice.addEventListener('pointerdown', preventChoiceFocus)
  choice.addEventListener('mousedown', preventChoiceFocus)

  const choiceGroups = []
  function createChoiceGroup(groupKey, glyphName, titleText, defaultAction = null) {
    const wrap = append(choice, 'rc-choice-group')
    const triggerBtn = append(wrap, 'rc-btn rc-has-flyout rc-choice-group-btn', null, 'button')
    triggerBtn.type = 'button'
    triggerBtn.dataset.action = groupKey
    triggerBtn.title = titleText
    triggerBtn.setAttribute('aria-label', titleText)
    triggerBtn.setAttribute('aria-haspopup', 'toolbar')
    triggerBtn.append(icon(doc, glyphName, 17))
    append(triggerBtn, 'rc-flyout-caret', null, 'span')
    const sub = append(wrap, 'rc-choice-sub rc-glass')
    sub.setAttribute('role', 'toolbar')
    sub.setAttribute('aria-label', titleText)
    const updateFlip = () => {
      const rootRect = root.getBoundingClientRect?.()
      const choiceRect = choice.getBoundingClientRect?.()
      if (rootRect && choiceRect && (choiceRect.top - rootRect.top) < 54) {
        wrap.dataset.flip = 'below'
      } else {
        delete wrap.dataset.flip
      }
    }
    wrap.addEventListener('pointerenter', updateFlip)
    wrap.addEventListener('focusin', updateFlip)
    wrap.addEventListener('pointerleave', () => { delete wrap.dataset.open })
    triggerBtn.onclick = () => {
      updateFlip()
      if (defaultAction) {
        delete wrap.dataset.open
        dispatch(defaultAction)
      } else if (wrap.dataset.open === 'true') {
        delete wrap.dataset.open
      } else {
        for (const other of choiceGroups) {
          if (other.wrap !== wrap) delete other.wrap.dataset.open
        }
        wrap.dataset.open = 'true'
      }
    }
    const entry = { wrap, trigger: triggerBtn, sub, items: [] }
    choiceGroups.push(entry)
    return entry
  }
  function syncChoiceGroup(entry) {
    const visible = entry.items.filter(el => el && !el.hidden).length
    entry.wrap.hidden = visible === 0
    if (visible === 1) entry.wrap.dataset.single = 'true'
    else delete entry.wrap.dataset.single
    if (visible <= 1) delete entry.wrap.dataset.open
    return visible > 0
  }

  // 分区 1：外观颜色与编辑
  button(choice,'choice-color','palette','选择颜色 · C')
  let aiTrigger = null
  if (hasAi) {
    aiTrigger = button(choice, 'ai-menu', 'sparkles', 'AI 助手', 'rc-ai-trigger')
    aiTrigger.setAttribute('aria-haspopup', 'menu')
    aiTrigger.hidden = true
  }
  button(choice,'edit','pen')
  const choiceDiv1 = append(choice, 'rc-divider')

  // 分区 2：布局、编组与卡片尺寸折叠（或连线样式与箭头）
  const arrangeTrigger=button(choice,'arrange','arrange','排列与布局 · Ctrl+Shift+L')
  arrangeTrigger.setAttribute('aria-haspopup','dialog')
  arrangeTrigger.setAttribute('aria-expanded','false')
  arrangeTrigger.hidden=true
  for (const [k, alias] of [['fold-group','fold-card'],['group-selection','group'],['ungroup','ungroup']]) {
    button(choice,k,alias)
  }
  const cardOpsGroup = createChoiceGroup('choice-group-card', 'fit-content', '卡片尺寸与折叠（悬浮展开）', 'fit-content')
  cardOpsGroup.items.push(
    button(cardOpsGroup.sub, 'card-fold', 'fold-card'),
    button(cardOpsGroup.sub, 'fit-content', 'fit-content'),
  )
  // 动态 Canvas Style Menu 连线样式分组按钮容器
  const csmWrap = append(choice, 'rc-csm-group')
  csmWrap.hidden = true
  const choiceDivEdge = append(choice, 'rc-divider')
  choiceDivEdge.hidden = true
  for (const [k, alias] of [['start','start'],['end','end']]) button(choice,k,alias)
  const choiceDiv2 = append(choice, 'rc-divider')

  // 分区 3：复制流转与图层层级（悬浮上方弹出小横条）
  const copyOpsGroup = createChoiceGroup('choice-group-copy', 'duplicate', '复制与拖出（悬浮展开，点击创建副本）', 'duplicate')
  copyOpsGroup.items.push(button(copyOpsGroup.sub, 'duplicate', 'duplicate'))
  let dragOutBtn = null
  if (typeof onDragOut === 'function') {
    dragOutBtn = button(copyOpsGroup.sub, 'drag-out', 'drag-out', labels['drag-out'], 'rc-drag-out')
    dragOutBtn.hidden = true
    dragOutBtn.addEventListener('pointerdown', ev => {
      if ((ev.button ?? 0) !== 0) return
      ev.stopPropagation()
      onDragOut(ev)
    })
    copyOpsGroup.items.push(dragOutBtn)
  }
  const layerOpsGroup = createChoiceGroup('choice-group-layer', 'layers', '层级与图层显示（悬浮展开）')
  const frontBtn = button(layerOpsGroup.sub, 'front', 'front')
  const backBtn = button(layerOpsGroup.sub, 'back', 'back')
  const layerSubDiv = append(layerOpsGroup.sub, 'rc-divider')
  const hideSelBtn = button(layerOpsGroup.sub, 'hide-selection', 'eye-off')
  layerOpsGroup.items.push(frontBtn, backBtn, hideSelBtn)
  const choiceDiv3 = append(choice, 'rc-divider')

  // 分区 4：危险操作（删除）
  button(choice,'delete','delete')

  // 连线 CSM 分组下拉弹出面板
  const csmPop = panel('csm-pop', 'rc-glass')
  csmPop.setAttribute('role', 'menu')
  csmPop.setAttribute('aria-label', '连线样式选项')
  csmPop.hidden = true
  csmPop.addEventListener('pointerdown', ev => ev.preventDefault())
  csmPop.addEventListener('mousedown', ev => ev.preventDefault())

  // 6) 文档菜单已改为按需动态弹出（Obsidian 下使用原生 Menu API，Web/Morz 下使用分层弹出菜单）。

  // 7) 颜色与笔触/样式面板（锚定在颜色按钮正上方）
  const colors = panel('colors','rc-glass')
  const heading = append(colors,'rc-panel-title','颜色与笔触')
  const brushModeBtn = button(heading,'color-brush','brush',labels['color-brush'],'rc-color-brush-btn')
  append(brushModeBtn,'','刷色','span')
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

  // 8) 形状弹出气泡（锚定在 shape-tool 正上方）
  const shapesPanel = panel('shapes', 'rc-glass')
  const shapesHead = append(shapesPanel, 'rc-panel-title', '几何形状与便签')
  button(shapesHead, 'shapes-close', 'close', '关闭')
  const shapeGrid = append(shapesPanel, 'rc-shape-grid')
  for (const [key, caption] of [
    ['rectangle', '矩形 R'], ['rounded-rectangle', '圆角矩形'], ['ellipse', '椭圆 O'], ['diamond', '菱形 D'],
    ['triangle', '三角形'], ['parallelogram', '平行四边形'], ['hexagon', '六边形'], ['star', '五角星'],
    ['block-arrow', '宽箭头'], ['cloud', '云朵'], ['stickynote', '便签'], ['text', '自由文本'],
  ]) {
    const b = button(shapeGrid, 'shape-pick-' + key, key, labels[key] || caption, 'rc-shape-tile')
    append(b, 'rc-shape-caption', caption, 'span')
  }

  // 9) 线条与箭头弹出气泡（锚定在 connector-tool 正上方）
  const connectorsPanel = panel('connectors', 'rc-glass')
  const connHead = append(connectorsPanel, 'rc-panel-title', '线条与多边形')
  button(connHead, 'conn-close', 'close', '关闭')
  const connGrid = append(connectorsPanel, 'rc-shape-grid rc-conn-grid')
  for (const [key, caption] of [
    ['arrow', '箭头 A'], ['line', '折线 L'], ['elbow-arrow', '直角折线'], ['curve-arrow', '曲线箭头'], ['polygon', '多边形'],
  ]) {
    const b = button(connGrid, 'shape-pick-' + key, key, labels[key] || caption, 'rc-shape-tile')
    append(b, 'rc-shape-caption', caption, 'span')
  }
  append(connectorsPanel, 'rc-shape-tip', '单击可逐点绘制，双击或 Enter 结束，Backspace 撤点；拖动两点则直连。')

  // 10) 画笔类型迷你弹出气泡（锚定在 pen 按钮正上方）
  const brushPop = panel('brush-pop', 'rc-glass')
  for (const [key, caption] of [['pen','钢笔 P'],['pencil','铅笔 B'],['highlighter','荧光笔 M']]) {
    const b = button(brushPop, 'draw-pick-' + key, key, labels[key], 'rc-brush-tile')
    append(b, 'rc-shape-caption', caption, 'span')
  }

  // 11) 帮助弹窗（双列分组式快捷键与画布操作指南）
  const tips=panel('help','rc-glass')
  const tipHead=append(tips,'rc-panel-title','画布操作与快捷键')
  button(tipHead,'tips-close','close','关闭')
  const helpGrid=append(tips,'rc-help-grid')
  for (const [groupTitle, rows] of [
    ['视图与导航', [
      ['上下与左右滚动','滚轮上下滚动 · Shift+滚轮左右滚动 · 空格/中键/右键拖动'],
      ['定点缩放与复位','Ctrl+滚轮缩放(+/-/0/F) · 双指捏合缩放'],
      ['隐藏 / 显示界面','Ctrl+\\（无干扰专注模式，角落按钮可恢复）'],
      ['退出编辑 / 返回上层','Esc（子画布可按 Alt+← 返回）'],
    ]],
    ['选择、移动与缩放', [
      ['框选与加减选','拖空白 · Alt 反转相交 · Shift/Ctrl 点选'],
      ['正交移动与复制','Shift 正交锁定 · Alt 拖拽复制'],
      ['节点自由缩放','拖四边/四角或右下角（Shift 等比 · Alt 禁吸附）'],
      ['拉框建卡与截图','Ctrl+拖空白 弹出建卡与区域截图菜单'],
    ]],
    ['卡片编辑与绘图', [
      ['直接定位编辑','选中后单击目标行 · 双击 · Enter / F2'],
      ['画笔与橡皮擦','P 钢笔 · B 铅笔 · M 荧光笔 · E 橡皮(Shift 整笔)'],
      ['几何形状与折线','R 矩形 · O 椭圆 · D 菱形 · A 箭头 · L 折线'],
      ['折线顶点与样式','单击逐点 · Enter 结束 · Backspace 撤点 · C 样式'],
    ]],
    ['连线与子画布', [
      ['拉线与端口重连','拖四边圆点连线 · Shift+拖端口重连'],
      ['靠近连线与断线','Ctrl+拖动自动连线 · Ctrl+Shift+拖动断线'],
      ['进出子画布 / 禁吸附','Ctrl+Alt 拖入或拖出子画布（+Shift 复制）'],
    ]],
    ['编组、排列与剪贴', [
      ['编组与取消编组','Ctrl+G 编组 · Ctrl+Shift+G 解组'],
      ['排列与优化布局','Ctrl+Shift+L 打开排列与避障优化'],
      ['贴边对齐与分布','Ctrl+Shift+方向对齐 · Alt+H/V 等距分布'],
      ['全选与剪贴副本','Ctrl+A · Ctrl+X/C/V · Ctrl+D 创建副本'],
    ]],
    ['脑图、检索与文档', [
      ['脑图模式（Alt+M）','Tab 子节点 · Enter 兄弟 · Ctrl+Shift+方向建子'],
      ['脑图导航与折叠','Alt+方向导航 · Alt+Shift+方向移序 · Ctrl+/ 折叠'],
      ['搜索 / 图层 / 反链 / 快连','Ctrl+F / Alt+L / Alt+B / Ctrl+Shift+K'],
      ['保存与另存格式','Ctrl+S / Ctrl+Shift+S / Ctrl+Shift+M'],
    ]],
  ]) {
    const grp=append(helpGrid,'rc-help-group')
    append(grp,'rc-help-group-title',groupTitle)
    for (const [left,right] of rows) {
      const row=append(grp,'rc-help-row')
      append(row,'',left,'span')
      append(row,'',fmtKey(right),'span')
    }
  }
  const notice=panel('notice')
  notice.setAttribute('role','status')
  const restoreUiBtn=register('toggle-ui',append(root,'rc-chrome rc-glass rc-btn rc-ui-restore',null,'button'))
  restoreUiBtn.type='button'
  restoreUiBtn.dataset.interactive=''
  restoreUiBtn.hidden=true
  const restoreTip=fmtKey('显示界面 · Ctrl+\\')
  restoreUiBtn.title=restoreTip
  restoreUiBtn.setAttribute('aria-label',restoreTip)
  restoreUiBtn.append(icon(doc,'eye',16))
  append(restoreUiBtn,'rc-ui-restore-label','显示界面','span')
  let timer
  notice.hidden=tips.hidden=colors.hidden=choice.hidden=shapesPanel.hidden=connectorsPanel.hidden=brushPop.hidden=true
  const arrangement=createArrangement(root,dispatch,closeArrange,{append,icon,svg})
  const externalSettings = Boolean(settings?.external)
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
  const obstacles = [
    docbar,modeSwitch,mmBar,brushBanner,admin,historyIsland,count,tools,zoom,minimap.element,
    colors,shapesPanel,connectorsPanel,brushPop,csmPop,tips,notice,
    ...extraObstacles,
  ]
  if (aiBanner) obstacles.push(aiBanner)
  if (historyUi) obstacles.push(historyUi.element)
  const placement=attachPlacement(root,choice,obstacles,arrangement.element)
  const pressed = (k,v) => refs.get(k)?.setAttribute('aria-pressed',String(Boolean(v)))
  const panes={help:tips,palette:colors,shapes:shapesPanel,connectors:connectorsPanel,brushes:brushPop,csm:csmPop}
  let open='',current=null,paletteAnchor=null,csmAnchor=null,csmOpenType='',csmConfigSig='',csmButtons=new Map(),lastEdgeConfig=DEFAULT_CSM_EDGE_CONFIG,lastEdgeObj=null
  let lastShape='rectangle', lastConnector='arrow', lastBrush='pen', currentTool='select'

  function resolveGlyphName(name, fallback = 'edge-curve') {
    if (typeof name === 'string' && Object.hasOwn(glyphs, name)) return name
    return fallback
  }

  function clearChildren(el) {
    if (!el) return
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren()
      return
    }
    while (el.firstChild) el.firstChild.remove()
  }

  function renderCsmPopover(type) {
    const cfg = lastEdgeConfig || DEFAULT_CSM_EDGE_CONFIG
    const item = (cfg.menuItems || []).find(m => m.type === type)
    const subs = cfg.subMenuItems?.[type] || []
    if (!item || !subs.length) return false
    const currentVal = lastEdgeObj ? edgeAttrValue(lastEdgeObj, type) : ''
    clearChildren(csmPop)
    append(csmPop, 'rc-csm-pop-title', item.name)
    const addOption = (caption, glyphName, active, onClick) => {
      const btn = append(csmPop, 'rc-btn rc-csm-option', null, 'button')
      btn.type = 'button'
      btn.setAttribute('role', 'menuitemradio')
      btn.setAttribute('aria-checked', String(Boolean(active)))
      btn.setAttribute('aria-pressed', String(Boolean(active)))
      btn.append(icon(doc, resolveGlyphName(glyphName, 'edge-curve'), 16))
      append(btn, 'rc-csm-option-label', caption, 'span')
      if (active) btn.append(icon(doc, 'check', 14))
      btn.onclick = () => {
        onClick()
        toggle('')
      }
      return btn
    }
    addOption('默认', 'edge-curve', !currentVal, () => {
      dispatch('edge-csm-style', { type, className: '', toggle: false, label: '默认' })
    })
    for (const sub of subs) {
      addOption(sub.name, sub.icon || item.icon, currentVal === sub.class, () => {
        dispatch('edge-csm-style', { type, className: sub.class, toggle: true, label: sub.name })
      })
    }
    return true
  }

  function syncCsmButtons(cfg, edge) {
    const safeCfg = cfg || DEFAULT_CSM_EDGE_CONFIG
    lastEdgeConfig = safeCfg
    lastEdgeObj = edge || null
    const items = safeCfg.menuItems || []
    const sig = JSON.stringify(items.map(m => [m.type, m.class, m.name, m.icon, (safeCfg.subMenuItems?.[m.type] || []).length]))
    if (sig !== csmConfigSig) {
      csmConfigSig = sig
      csmButtons.clear()
      clearChildren(csmWrap)
      for (const m of items) {
        const subs = safeCfg.subMenuItems?.[m.type] || []
        const hasSub = subs.length > 0
        const btn = append(csmWrap, 'rc-btn rc-csm-btn' + (hasSub ? ' rc-has-flyout' : ''), null, 'button')
        btn.type = 'button'
        btn.dataset.csmType = m.type
        btn.append(icon(doc, resolveGlyphName(m.icon, 'edge-curve'), 17))
        if (hasSub) {
          btn.setAttribute('aria-haspopup', 'menu')
          btn.setAttribute('aria-expanded', 'false')
          append(btn, 'rc-flyout-caret', null, 'span')
        }
        btn.onclick = () => {
          const curSubs = (lastEdgeConfig.subMenuItems?.[m.type]) || []
          if (curSubs.length) {
            if (open === 'csm' && csmOpenType === m.type) {
              toggle('')
            } else {
              csmAnchor = btn
              csmOpenType = m.type
              if (renderCsmPopover(m.type)) {
                open = ''
                toggle('csm')
              }
            }
          } else {
            toggle('')
            dispatch('edge-csm-style', { type: m.type, className: m.class, toggle: true, label: m.name })
          }
        }
        btn.oncontextmenu = ev => {
          ev.preventDefault()
          ev.stopPropagation()
          toggle('')
          dispatch('edge-csm-style', { type: m.type, className: '', toggle: false, label: '默认' })
        }
        csmButtons.set(m.type, btn)
      }
    }
    if (!edge) return
    for (const m of items) {
      const btn = csmButtons.get(m.type)
      if (!btn) continue
      const subs = safeCfg.subMenuItems?.[m.type] || []
      const currentVal = edgeAttrValue(edge, m.type)
      const activeSub = subs.find(sub => sub.class === currentVal)
      const glyphName = resolveGlyphName(activeSub?.icon || m.icon, 'edge-curve')
      if (btn.dataset.csmGlyph !== glyphName) {
        btn.dataset.csmGlyph = glyphName
        swapButtonGlyph(btn, glyphName)
      }
      const activeLabel = activeSub ? activeSub.name : (currentVal ? m.name : '默认')
      const tip = `${m.name}：${activeLabel}（左键切换，右键恢复默认）`
      if (btn.title !== tip) {
        btn.title = tip
        btn.setAttribute('aria-label', tip)
      }
      btn.setAttribute('aria-pressed', String(Boolean(currentVal)))
      if (subs.length) btn.setAttribute('aria-expanded', String(open === 'csm' && csmOpenType === m.type))
    }
    if (open === 'csm' && csmOpenType) renderCsmPopover(csmOpenType)
  }

  function swapButtonGlyph(btn, glyphName) {
    if (!btn || !glyphs[glyphName]) return
    const existingSvgs = Array.from(btn.childNodes || []).filter(
      n => String(n.nodeName || n.tagName || '').toLowerCase() === 'svg'
    )
    const firstSvg = existingSvgs[0] || null
    const nextSvg = icon(doc, glyphName)
    if (firstSvg && btn.insertBefore) {
      btn.insertBefore(nextSvg, firstSvg)
      for (const old of existingSvgs) old.remove()
    } else {
      for (const old of existingSvgs) old.remove()
      if (btn.firstChild && btn.insertBefore) btn.insertBefore(nextSvg, btn.firstChild)
      else btn.append(nextSvg)
    }
  }

  function positionFlyout(pane, anchorEl, fallbackWidth = 252, fallbackHeight = 240, allowBelow = false) {
    if (!pane || pane.hidden) return
    const rootRect = root.getBoundingClientRect?.()
    if (!rootRect || !rootRect.width || !rootRect.height) return
    const anchorRect = anchorEl?.getBoundingClientRect?.()
    if (!anchorRect || (!anchorRect.width && !anchorRect.height)) return
    const panelW = pane.offsetWidth || fallbackWidth
    const panelH = pane.offsetHeight || fallbackHeight
    const pad = 12, gap = 10
    const centerX = anchorRect.left - rootRect.left + anchorRect.width / 2
    const left = Math.max(pad, Math.min(rootRect.width - panelW - pad, Math.round(centerX - panelW / 2)))
    const spaceAbove = anchorRect.top - rootRect.top - gap - pad
    const above = !allowBelow || spaceAbove >= Math.min(panelH, 220) || anchorEl === refs.get('palette')
    if (pane === colors) {
      pane.classList.toggle('rc-colors-above', above)
      pane.classList.toggle('rc-colors-below', !above)
    }
    pane.style.left = left + 'px'
    if (above) {
      pane.style.removeProperty?.('top')
      pane.style.bottom = Math.max(pad, Math.round(rootRect.bottom - anchorRect.top + gap)) + 'px'
      pane.style.maxHeight = Math.max(140, Math.round(spaceAbove)) + 'px'
    } else {
      const top = Math.max(pad, Math.min(rootRect.height - panelH - pad, Math.round(anchorRect.bottom - rootRect.top + gap)))
      pane.style.removeProperty?.('bottom')
      pane.style.top = top + 'px'
      pane.style.maxHeight = Math.max(140, Math.round(rootRect.height - top - pad)) + 'px'
    }
  }

  function positionOpenFlyout() {
    if (open === 'palette') {
      const anchor = (paletteAnchor && !paletteAnchor.closest?.('[hidden]') ? paletteAnchor : null) || refs.get('palette')
      positionFlyout(colors, anchor, 252, 360, true)
    } else if (open === 'shapes') {
      positionFlyout(shapesPanel, refs.get('shape-tool'), 332, 240, false)
    } else if (open === 'connectors') {
      positionFlyout(connectorsPanel, refs.get('connector-tool'), 332, 160, false)
    } else if (open === 'brushes') {
      positionFlyout(brushPop, refs.get('pen'), 196, 76, false)
    } else if (open === 'csm') {
      const anchor = (csmAnchor && !csmAnchor.closest?.('[hidden]') ? csmAnchor : null) || choice
      positionFlyout(csmPop, anchor, 168, 220, true)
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
    if(name==='settings'&&externalSettings)return
    open = name === open ? '' : name
    for(const [key,p] of Object.entries(panes)) { p.hidden = key !== open; pressed(key, key === open) }
    if (open !== 'csm') {
      csmOpenType = ''
      csmAnchor = null
      for (const btn of csmButtons.values()) btn.setAttribute('aria-expanded', 'false')
    }
    if (open) positionOpenFlyout()
    else paletteAnchor = null
    const expanded=open==='arrange'
    const settingsOpen=open==='settings'
    const historyOpen=open==='history'
    if (!externalSettings) {
      gear.setAttribute('aria-expanded',String(settingsOpen))
      pressed('settings',settingsOpen)
      quick.setOpen(settingsOpen)
    }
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

  // 右键点击带气泡的 Dock 按钮可直接展开选择菜单
  for (const [btnKey, paneName] of [['shape-tool','shapes'], ['connector-tool','connectors'], ['pen','brushes']]) {
    const el = refs.get(btnKey)
    if (el) {
      el.oncontextmenu = ev => {
        ev.preventDefault()
        ev.stopPropagation()
        toggle(paneName)
      }
    }
  }

  for(const [key,b] of refs) {
    b.onclick=()=>{
      if (key==='arrange'||key==='history'||(key==='settings'&&!externalSettings)) toggle(key)
      else if (key==='shapes-close'||key==='conn-close'||key==='close'||key==='tips-close') toggle('')
      else if (key==='brush-banner-exit') dispatch('color-brush')
      else if (key==='mode-canvas') dispatch('mindmap-toggle', false)
      else if (key==='mode-mindmap') dispatch('mindmap-toggle', true)
      else if (key==='shape-tool') {
        if (shapeTools.includes(currentTool)) toggle('shapes')
        else { toggle(''); dispatch(lastShape) }
      } else if (key==='connector-tool') {
        if (connectorTools.includes(currentTool)) toggle('connectors')
        else { toggle(''); dispatch(lastConnector) }
      } else if (key==='pen') {
        if (drawBrushTools.includes(currentTool)) toggle('brushes')
        else { toggle(''); dispatch(lastBrush) }
      }
      else if (key.startsWith('mm-dir-')) dispatch('mindmap-direction', key.slice(7))
      else if (key.startsWith('shape-pick-')) { toggle(''); dispatch(key.slice(11)) }
      else if (key.startsWith('draw-pick-')) { toggle(''); dispatch(key.slice(10)) }
      else if (key.startsWith('color-')) {
        if (key === 'color-brush') dispatch('color-brush')
        else dispatch('color',key==='color-reset'?null:key.slice(6))
      }
      else if(key==='minimap') dispatch('minimap')
      else if(key==='drag-out') { /* 按住拖动通过 pointerdown 发起宿主拖拽 */ }
      else if(key==='choice-color'){ paletteAnchor=b; dispatch('palette') }
      else if(key==='ai-menu'){ dispatch('ai-menu', b) }
      else if(key==='palette'){ paletteAnchor=b; dispatch('palette') }
      else if(key.startsWith('menu-'))dispatch(key.slice(5))
      else if(key.startsWith('brush-')) dispatch(key.slice(6))
      else {
        for (const g of choiceGroups) delete g.wrap.dataset.open
        dispatch(key)
      }
    }
  }

  return {
    toggle,
    closeArrange,
    history: historyUi,
    arrangeOptions:arrangement.values,
    aiButton: () => aiTrigger,
    docTrigger: () => trigger,
    setDocMenuOpen(active) {
      trigger.setAttribute('aria-expanded', String(Boolean(active)))
      pressed('menu', Boolean(active))
    },
    setSettingsOpen(active) {
      gear.setAttribute('aria-expanded', String(Boolean(active)))
      pressed('settings', Boolean(active))
    },
    resetArrangementPreferences() {
      arrangement.resetPreferences()
    },
    setAiStatus(state) {
      if (!aiBanner) return
      const active = Boolean(state?.active)
      aiBanner.hidden = !active
      if (!active) return
      aiBannerTitle.textContent = state.title || 'AI 生成中'
      aiBannerModel.textContent = state.model || ''
      aiBannerModel.hidden = !state.model
      aiBannerDetail.textContent = state.detail || ''
      aiBannerDetail.hidden = !state.detail
    },
    place(s,view,full=false){
      current=s
      arrangement.track(s)
      positionOpenFlyout()
      placement.place(s,view)
      minimap.place(s,view,full)
    },
    get opened(){return open},
    update(s) {
      currentTool = s.tool || 'select'
      if (shapeTools.includes(currentTool) && currentTool !== lastShape) {
        lastShape = currentTool
        swapButtonGlyph(refs.get('shape-tool'), lastShape)
      }
      if (connectorTools.includes(currentTool) && currentTool !== lastConnector) {
        lastConnector = currentTool
        swapButtonGlyph(refs.get('connector-tool'), lastConnector)
      }
      if (drawBrushTools.includes(currentTool) && currentTool !== lastBrush) {
        lastBrush = currentTool
        swapButtonGlyph(refs.get('pen'), lastBrush)
      }
      if(s.preferences)quick.update(s.preferences, { themeId: s.themeId, boardTheme: s.boardTheme })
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
      pressed('select', currentTool === 'select')
      pressed('hand', currentTool === 'hand')
      pressed('shape-tool', shapeTools.includes(currentTool) || open === 'shapes')
      pressed('connector-tool', connectorTools.includes(currentTool) || open === 'connectors')
      pressed('pen', drawBrushTools.includes(currentTool) || open === 'brushes')
      pressed('eraser', currentTool === 'eraser')
      pressed('palette', open === 'palette')
      pressed('search', Boolean(s.searchOpen))
      pressed('layers', Boolean(s.layersOpen))
      layersBtn.setAttribute('aria-expanded', String(Boolean(s.layersOpen)))
      const minimapOn = s.preferences?.minimapVisible !== false
      if (minimap.isOpen() !== minimapOn) {
        minimap.setOpen(minimapOn)
        placement.invalidate()
      }
      pressed('minimap', minimapOn)
      if (minimapBtn) {
        minimapBtn.setAttribute('aria-expanded', String(minimapOn))
        const mmTip = minimapOn ? '收起小地图' : '展开小地图'
        if (minimapBtn.title !== mmTip) {
          minimapBtn.title = mmTip
          minimapBtn.setAttribute('aria-label', mmTip)
        }
      }
      pressed('backlinks', Boolean(s.backlinksOpen))
      backlinksBtn.setAttribute('aria-expanded', String(Boolean(s.backlinksOpen)))
      const layersTip = s.hiddenCount > 0
        ? `图层与分层面板（${s.hiddenCount} 个已隐藏） · Alt+L`
        : labels.layers
      if (layersBtn.title !== layersTip) {
        layersBtn.title = layersTip
        layersBtn.setAttribute('aria-label', layersTip)
      }
      pressed('color-brush', Boolean(s.colorBrush))

      const mmOn = Boolean(s.mindmap?.enabled)
      const uiHidden = Boolean(s.uiHidden)
      pressed('mode-canvas', !mmOn)
      pressed('mode-mindmap', mmOn)
      modeCanvasBtn.setAttribute('aria-selected', String(!mmOn))
      modeMindmapBtn.setAttribute('aria-selected', String(mmOn))
      mmBar.hidden = !mmOn
      brushBanner.hidden = !s.colorBrush
      restoreUiBtn.hidden = !uiHidden
      root.classList.toggle('rc-ui-hidden', uiHidden)
      root.classList.toggle('rc-mindmap-mode', mmOn)
      root.classList.toggle('rc-color-brush-mode', Boolean(s.colorBrush))
      if (mmOn) {
        const dir = s.mindmap?.direction || 'LR'
        for (const [k, btn] of mmDirBtns) btn.setAttribute('aria-pressed', String(k === dir))
      }

      for(const key of [...shapeTools,...connectorTools]) pressed('shape-pick-'+key, key===currentTool)
      for(const key of drawBrushTools) pressed('draw-pick-'+key, key===currentTool)
      for(const key of ['pen','pencil','eraser','highlighter']) pressed('brush-'+key,key===currentTool)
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
      if (choice.hidden && open === 'csm') toggle('')
      arrangeTrigger.hidden=!canArrange(s)
      arrangement.update(s)
      placement.invalidate()
      const groupBtn=refs.get('group-selection')
      groupBtn.hidden=!s.canGroupSelection
      const groupTitle=s.isPureInkGroup?'将所选笔迹组合为一幅图 · Ctrl+G':'将所选对象编组 · Ctrl+G'
      if(groupBtn.title!==groupTitle){groupBtn.title=groupTitle;groupBtn.setAttribute('aria-label',groupTitle)}
      refs.get('ungroup').hidden=!s.canUngroupSelection
      const delBtn=refs.get('delete')
      if(delBtn){
        const delTip=!s.edge&&s.selectedGroups>0
          ? (s.preferences?.deleteGroupContents!==false
            ? '删除分组及组内内容 · Delete'
            : '仅删除分组框（保留内容） · Delete')
          : labels.delete
        if(delBtn.title!==delTip){
          delBtn.title=delTip
          delBtn.setAttribute('aria-label',delTip)
        }
      }
      if (dragOutBtn) dragOutBtn.hidden = !(s.selectedNodes > 0 && !s.edge)
      if (aiTrigger) aiTrigger.hidden = !s.hasAiActions
      const foldGroupBtn=refs.get('fold-group')
      foldGroupBtn.hidden=!s.canFoldGroup
      if(s.canFoldGroup){
        const fgTip=s.singleGroupFolded?'展开群组并显示内部卡片':'折叠群组并隐藏内部卡片'
        if(foldGroupBtn.title!==fgTip){foldGroupBtn.title=fgTip;foldGroupBtn.setAttribute('aria-label',fgTip)}
        pressed('fold-group',Boolean(s.singleGroupFolded))
      }
      refs.get('hide-selection').hidden=!s.canHideSelection
      const foldableTarget = s.selectedNodes > 0 && !s.edge && !s.selectedInk && s.canFoldCard
      refs.get('card-fold').hidden = !foldableTarget
      refs.get('fit-content').hidden = !foldableTarget
      for(const key of ['front','back','duplicate']) refs.get(key).hidden=Boolean(s.edge)
      const attachment=s.target?.runeEmbed || /\.pdf(?:[#?]|$)/i.test(s.target?.file||'')
      refs.get('edit').hidden=!(s.canEdit || s.selection===1 && attachment)
      csmWrap.hidden=!s.edge
      syncCsmButtons(s.edgeMenuConfig, s.edge)
      if (!s.edge && open === 'csm') toggle('')
      for(const key of ['start','end']) refs.get(key).hidden=!s.edge
      pressed('start',s.edge?.fromEnd==='arrow')
      pressed('end',s.edge && s.edge.toEnd!=='none')
      const hasCardOps = syncChoiceGroup(cardOpsGroup)
      const hasCopyOps = syncChoiceGroup(copyOpsGroup)
      layerSubDiv.hidden = !((!frontBtn.hidden || !backBtn.hidden) && !hideSelBtn.hidden)
      const hasLayerOps = syncChoiceGroup(layerOpsGroup)
      choiceDivEdge.hidden = !s.edge || csmButtons.size === 0
      const hasSec1 = !refs.get('choice-color').hidden || Boolean(aiTrigger && !aiTrigger.hidden) || !refs.get('edit').hidden
      const hasSec2 = Boolean(s.edge) || !arrangeTrigger.hidden || !foldGroupBtn.hidden || !groupBtn.hidden || !refs.get('ungroup').hidden || hasCardOps
      const hasSec3 = hasCopyOps || hasLayerOps
      const hasSec4 = Boolean(delBtn && !delBtn.hidden)
      choiceDiv1.hidden = !(hasSec1 && (hasSec2 || hasSec3 || hasSec4))
      choiceDiv2.hidden = !(hasSec2 && (hasSec3 || hasSec4))
      choiceDiv3.hidden = !(hasSec3 && hasSec4)
      count.textContent = s.selection ? '已选择 '+s.selection+' 项' :
        s.nodeCount+' 个节点　·　'+s.edgeCount+' 条连线'+(s.inkCount?'　·　'+s.inkCount+' 笔':'')
      const activePal=s.palette
      const brushColor=colorOf(s.color,'#22675e',activePal)
      root.style.setProperty('--rc-current',brushColor)
      const choiceBtn=refs.get('choice-color')
      const reflectSelection=currentTool==='select'&&!s.colorBrush&&Boolean(s.selection)
      const selState=reflectSelection?(s.selectionColorState||'none'):'solid'
      const effectiveColor=reflectSelection
        ?(selState==='solid'?colorOf(s.selectionColor,brushColor,activePal):null)
        :brushColor
      if(choiceBtn){
        choiceBtn.dataset.colorState=selState
        if(selState==='solid'&&effectiveColor)choiceBtn.style.setProperty('--rc-choice-color',effectiveColor)
        else choiceBtn.style.removeProperty?.('--rc-choice-color')
      }
      for(const p of presets){
        const sw=colorOf(p,'#22675e',activePal)
        if(/^[1-6]$/.test(p))refs.get('color-'+p)?.style.setProperty('--swatch',sw)
        pressed('color-'+p,Boolean(effectiveColor)&&effectiveColor.toLowerCase()===sw.toLowerCase())
      }
      pressed('color-reset',reflectSelection&&selState==='none')
      const displayHex=effectiveColor||brushColor
      if(doc.activeElement!==hex) hex.value=effectiveColor?effectiveColor.toUpperCase():''
      hex.placeholder=brushColor.toUpperCase()
      if(doc.activeElement!==pick) pick.value=displayHex.length>=7 ? displayHex.slice(0,7) : '#22675e'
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
    destroy(){stopDelay(doc, timer);minimap.destroy();placement.destroy();quick.destroy();historyUi?.destroy();current=null}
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
