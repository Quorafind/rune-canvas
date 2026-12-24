// 三端采用相同的交互语义。浏览器和 Obsidian 各自绘制菜单（均支持子菜单）。
import { DEFAULT_CSM_EDGE_CONFIG, edgeAttrValue } from '../edge-style-menu.js'

export function canvasMenuItems({edge,edgeStyle,edgeMenuConfig,target,count,selectedNodes=0,selectedInk=0,selectedInkGroup=false,canGroupInk=false,hasHidden=false,layersOpen=false,groupFolded=false,groups,canPaste,canEdit,vault,canReveal,mindmap,dynamicCard=null,aiActions=null},invoke) {
  const item=(title,icon,key,flags={})=>({title,icon,run:()=>invoke(key,flags.value),...flags})
  const group=(title,icon,submenu)=>({title,icon,submenu})
  const aiEntry=Array.isArray(aiActions)&&aiActions.length
    ? group('AI 助手','sparkles',aiActions.map(a=>item(a.title,a.icon||'sparkles','ai-run',{value:a.key})))
    : null
  const remove=item('删除所选','trash-2','delete',{danger:true})
  if(edge){
    const cfg=edgeMenuConfig||DEFAULT_CSM_EDGE_CONFIG
    const mark=(on,text)=>(on?'✓ ':'')+text
    const styleEntries=[]
    for(const m of cfg.menuItems||[]){
      const subs=cfg.subMenuItems?.[m.type]||[]
      const currentVal=edgeAttrValue(edge,m.type)
      if(subs.length){
        const children=[
          item(mark(!currentVal,'默认'),'edge-curve','edge-csm-style',{value:{type:m.type,className:'',toggle:false}}),
          ...subs.map(sub=>item(mark(currentVal===sub.class,sub.name),sub.icon||m.icon||'edge-curve','edge-csm-style',{value:{type:m.type,className:sub.class,toggle:true}})),
        ]
        styleEntries.push(group(m.name,m.icon||'edge-curve',children))
      }else{
        styleEntries.push(item(mark(currentVal===m.class,m.name),m.icon||'edge-curve','edge-csm-style',{value:{type:m.type,className:m.class,toggle:true}}))
      }
    }
    return [
      item('编辑连线标签','pencil','edit'),
      ...styleEntries,
      group('箭头','arrow-right',[
        item(edge.fromEnd==='arrow'?'移除起点箭头':'添加起点箭头','arrow-left','start'),
        item(edge.toEnd==='none'?'添加终点箭头':'移除终点箭头','arrow-right','end'),
      ]),
      item('连线颜色','palette','palette'),null,remove,
    ]
  }
  if(!count)return [
    item('新建卡片','file-plus-2','note'),
    item('新建分组','square-dashed','group'),
    group('插入','plus',[
      item('链接','link','link'),
      item('外部附件','image','import'),
      ...(vault?[item('库内文件','file-text','vault-file'),item('Bases 数据库','database','base')]:[]),
      null,
      item('LaTeX 公式','sigma','formula'),
      item('Mermaid 图表','workflow','mermaid'),
      item('PDF 页面','file-text','pdf'),
    ]),
    ...(aiEntry?[null,aiEntry]:[]),
    null,
    group('脑图模式','git-fork',[
      item(mindmap?.enabled?'关闭脑图模式':'开启脑图模式','git-fork','mindmap-toggle'),
      item('一键整理脑图布局','workflow','mindmap-layout'),
      item('导出脑图为 Markdown 大纲','file-text','mindmap-export-md'),
    ]),
    group('画布工具','layers',[
      item(layersOpen?'收起图层面板 (Alt+L)':'打开图层与分层面板 (Alt+L)','layers','layers'),
      ...(hasHidden?[item('显示全部隐藏图层','eye','show-all-hidden')]:[]),
      null,
      item('画布内搜索 (Ctrl+F)','scan','search'),
      item('按双链自动连线','link','auto-link'),
      null,
      item('折叠全部卡片','list-checks','card-fold-all'),
      item('展开全部卡片','list-checks','card-expand-all'),
    ]),
    null,
    item('粘贴','clipboard-paste','paste',{disabled:!canPaste}),
    item('全部选择','scan','select-all'),
    item('适合窗口','maximize','fit'),
    item('画板快捷设置','settings','settings'),
  ]
  const menu=[]
  if(canEdit&&count===1)menu.push(item(target?.type==='group'?'重命名分组':
    vault&&/\.base$/i.test(target?.file)?'打开 Bases 数据库':'编辑','pencil','edit'))
  if((canReveal||vault)&&count===1&&target?.type==='file'&&target.file){
    menu.push(item('在文件列表中显示','folder-search','reveal-file',{value:target.file}))
  }
  if(count===1&&target&&target.type!=='group'){
    const mmOps=[
      item('创建子节点 (Tab)','git-fork','mindmap-child'),
      ...(mindmap?.hasParent?[item('创建兄弟节点 (Enter)','plus','mindmap-sibling')]:[]),
      ...(mindmap?.hasChildren?[
        item(mindmap.collapsed?'展开子树 (Ctrl+/)':'折叠子树 (Ctrl+/)','list-checks','mindmap-collapse'),
        item('选中整棵子树','scan','mindmap-select-subtree'),
      ]:[]),
      null,
      item('重新整理脑图布局','layout-grid','mindmap-layout'),
      ...(mindmap?.canSplitHeadings?[item('按 Markdown 标题拆分为脑图','workflow','mindmap-split-headings')]:[]),
      item('导出子树为 Markdown 大纲','file-text','mindmap-export-md',{value:'subtree'}),
    ]
    menu.push(group('脑图操作','git-fork',mmOps))
    menu.push(group('卡片增强','layers',[
      item(target.runeFolded?'展开此卡片':'折叠此卡片','list-checks','card-fold'),
      item('贴合内容尺寸','maximize','fit-content'),
      item('连接到画布节点… (Ctrl+Shift+K)','link','quick-link'),
      item('按双链自动连线','link','auto-link'),
    ]))
    if(dynamicCard?.connected){
      menu.push(group('动态数据 (Base)','database',[
        ...(dynamicCard.active?[
          item('固化当前动态结果为静态文本','file-text','dynamic-freeze'),
          item('刷新 Base 动态数据','workflow','dynamic-refresh'),
          null,
        ]:[]),
        item('填入 Base 动态模板示例','database','dynamic-fill-sample'),
      ]))
    }
  } else if(count>1&&!groups) {
    menu.push(group('批量卡片增强','layers',[
      item('折叠 / 展开所选卡片','list-checks','card-fold'),
      item('贴合内容尺寸','maximize','fit-content'),
      item('按双链自动连线','link','auto-link'),
    ]))
  }
  if(count===1&&target?.excalidraw&&['line','arrow'].includes(target.excalidraw.type)){
    const raw=target.excalidraw
    const shapeOps=[]
    if(raw.type==='line'){
      shapeOps.push(item(raw.polygon?'取消闭合多边形':'闭合为多边形','hexagon','shape-style',{value:{polygon:!raw.polygon}}))
    }
    if(raw.type==='arrow'){
      shapeOps.push(item(raw.elbowed?'切换为自由折线':'切换为直角折线','elbow-arrow','shape-style',{value:{elbowed:!raw.elbowed}}))
    }
    shapeOps.push(item(raw.roundness?'切换为锐角折线':'切换为平滑曲线','curve-arrow','shape-style',{value:{roundness:raw.roundness?null:{type:2}}}))
    menu.push(group('折线样式','line',shapeOps))
  }
  const layoutItems=[]
  if(groups===1&&count===1){
    layoutItems.push(item(groupFolded?'展开群组并显示内部卡片':'折叠群组并隐藏内部卡片','layers','fold-group'))
    layoutItems.push(item('选择组内对象','list-checks','select-contents'))
  }
  if(groups||count>=2)layoutItems.push(item('排列与布局','layout-grid','arrange'))
  if(groups)layoutItems.push(item('取消分组，保留内容','ungroup','ungroup'))
  else if(selectedInkGroup)layoutItems.push(item('拆散笔迹组合 (Ctrl+Shift+G)','ungroup','ungroup'))
  if(canGroupInk)layoutItems.push(item('将所选笔迹组合为一幅图 (Ctrl+G)','group','group-selection'))
  if(selectedInk>0&&selectedNodes===0)layoutItems.push(item('用画布分组框住笔迹','square-dashed','group-frame'))
  else if(count>=2&&!canGroupInk&&(!selectedInk||selectedNodes>0))layoutItems.push(item('将所选对象编组 (Ctrl+G)','group','group-selection'))
  if(layoutItems.length>1)menu.push(group('编组与排列','layout-grid',layoutItems))
  else if(layoutItems.length===1)menu.push(layoutItems[0])
  if(aiEntry)menu.push(aiEntry)
  return [
    ...menu,
    item('隐藏所选图层','eye-off','hide-selection'),
    item('颜色和笔触','palette','palette'),null,
    item('复制','copy','copy'),
    item('创建副本','copy-plus','duplicate'),
    group('层级','layers',[
      item('移到最上层','bring-to-front','front'),
      item('移到最下层','send-to-back','back'),
    ]),
    null,remove,
  ]
}

// 从节点端口拉线松手在空白处时弹出的创建/引入节点菜单。
export function wireDropMenuItems({ vault = false, hasExisting = false }, invoke) {
  const item = (title, icon, key) => ({ title, icon, run: () => invoke(key) })
  return [
    item('新建文本卡片', 'file-plus-2', 'note'),
    item('新建分组', 'square-dashed', 'group'),
    item('添加链接', 'link', 'link'),
    null,
    ...(vault ? [
      item('引入库内文件…', 'file-text', 'vault-file'),
      item('引入 Bases 数据库…', 'database', 'base'),
    ] : []),
    item('导入外部附件…', 'image', 'import'),
    ...(hasExisting ? [item('连接到画布已有卡片…', 'git-fork', 'existing')] : []),
    null,
    item('插入 LaTeX 公式', 'sigma', 'formula'),
    item('插入 Mermaid 图表', 'workflow', 'mermaid'),
    item('插入 PDF 页面', 'file-text', 'pdf'),
  ]
}

// 按住 Ctrl/Cmd 拖动拉框松手后弹出的区域操作菜单：支持直接导出该区域高清截图，或按所拉方框尺寸创建/引入节点。
export function regionBoxMenuItems({ vault = false }, invoke) {
  const item = (title, icon, key) => ({ title, icon, run: () => invoke(key) })
  return [
    item('复制选中区域截图 (PNG)', 'camera', 'region-copy-png'),
    item('保存选中区域截图 (PNG)', 'download', 'region-save-png'),
    null,
    item('新建文本卡片', 'file-plus-2', 'note'),
    item('新建分组', 'square-dashed', 'group'),
    item('添加链接', 'link', 'link'),
    null,
    ...(vault ? [
      item('引入库内文件…', 'file-text', 'vault-file'),
      item('引入 Bases 数据库…', 'database', 'base'),
    ] : []),
    item('导入外部附件…', 'image', 'import'),
    null,
    item('插入 LaTeX 公式', 'sigma', 'formula'),
    item('插入 Mermaid 图表', 'workflow', 'mermaid'),
    item('插入 PDF 页面', 'file-text', 'pdf'),
  ]
}
