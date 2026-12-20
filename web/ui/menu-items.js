// 三端采用相同的交互语义。浏览器和 Obsidian 各自绘制菜单（均支持子菜单）。
export function canvasMenuItems({edge,target,count,groups,canPaste,canEdit,vault,canReveal},invoke) {
  const item=(title,icon,key,flags={})=>({title,icon,run:()=>invoke(key,flags.value),...flags})
  const group=(title,icon,submenu)=>({title,icon,submenu})
  const remove=item('删除所选','trash-2','delete',{danger:true})
  if(edge)return [
    item('编辑连线标签','pencil','edit'),
    group('箭头','arrow-right',[
      item(edge.fromEnd==='arrow'?'移除起点箭头':'添加起点箭头','arrow-left','start'),
      item(edge.toEnd==='none'?'添加终点箭头':'移除终点箭头','arrow-right','end'),
    ]),
    item('连线颜色','palette','palette'),null,remove,
  ]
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
  const layoutItems=[]
  if(groups===1&&count===1)layoutItems.push(item('选择组内对象','list-checks','select-contents'))
  if(groups||count>=2)layoutItems.push(item('排列与布局','layout-grid','arrange'))
  if(groups)layoutItems.push(item('取消分组，保留内容','ungroup','ungroup'))
  if(count>=2)layoutItems.push(item('将所选节点组合','group','group-selection'))
  if(layoutItems.length>1)menu.push(group('编组与排列','layout-grid',layoutItems))
  else if(layoutItems.length===1)menu.push(layoutItems[0])
  return [
    ...menu,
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
