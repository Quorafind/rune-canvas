// 画板覆盖值只保留在当前会话，插件持久化仅接受下列公开字段。
import { THEME_IDS } from './themes.js'

export const defaults=Object.freeze({
  gridVisible:true,gridStyle:'dots',gridSnap:true,gridSize:20,smartGuides:true,snapObjects:true,
  guideTolerance:6,snapPorts:true,zoomToPointer:true,wheelMode:'pan',wheelSpeed:100,minimapVisible:true,
  saveMode:'idle',saveDelay:2,saveOnClose:true,newFormat:'canvas',openCanvasByDefault:false,
  newNoteLocation:'obsidian-default',newNoteFolder:'',newNoteSubfolder:'cards',
  gap:24,padding:24,columns:0,fit:true,order:'visual',deleteGroupContents:true,
  dropArrangeMode:'grid',dropGroupMode:'folder',dropAutoLink:true,
  mindmapMode:false,mindmapDirection:'LR',mindmapAutoLayout:true,
  mindmapHorizontalGap:180,mindmapVerticalGap:36,mindmapInheritColor:true,
  mindmapNodeWidth:240,mindmapNodeHeight:84,
  autoResizeNodes:false,highlightConnected:true,compactEdgeLabels:false,
  marqueeMode:'contain',resizeMode:'all',
  editEnterMode:'newline',pasteViaObsidianEditor:true,
  colorTheme:'default',
  syncCanvasStyleMenu:true,edgeStyleMenuJson:'',
})

export const PREFERENCE_RANGES=Object.freeze({
  gridSize:Object.freeze([4,160]),
  guideTolerance:Object.freeze([2,24]),
  wheelSpeed:Object.freeze([40,250]),
  saveDelay:Object.freeze([2,120]),
  gap:Object.freeze([0,512]),
  padding:Object.freeze([0,512]),
  columns:Object.freeze([0,100]),
  mindmapHorizontalGap:Object.freeze([40,480]),
  mindmapVerticalGap:Object.freeze([12,240]),
  mindmapNodeWidth:Object.freeze([120,640]),
  mindmapNodeHeight:Object.freeze([48,420]),
})

export const PREFERENCE_CHOICES=Object.freeze({
  gridStyle:Object.freeze(['dots','lines','blueprint','cross','ruled']),
  wheelMode:Object.freeze(['pan','zoom']),
  saveMode:Object.freeze(['manual','idle','blur']),
  newFormat:Object.freeze(['canvas','excalidraw.md','excalidraw']),
  newNoteLocation:Object.freeze(['obsidian-default','canvas-folder','canvas-subfolder','custom-folder']),
  order:Object.freeze(['visual','layer','reverse']),
  dropArrangeMode:Object.freeze(['none','grid','masonry','flow-right','flow-down','row','column']),
  dropGroupMode:Object.freeze(['none','folder','always']),
  mindmapDirection:Object.freeze(['LR','RL','BI','TB','BT']),
  marqueeMode:Object.freeze(['contain','intersect','direction']),
  resizeMode:Object.freeze(['all','corner']),
  editEnterMode:Object.freeze(['newline','mindmap-finish','finish']),
  colorTheme:THEME_IDS,
})

function normalizeFolderPref(raw, fallback = '') {
  const clean = Array.from(String(raw ?? '').replaceAll('\\', '/'))
    .filter(ch => ch.charCodeAt(0) >= 32)
    .join('')
    .replace(/^\/+|\/+$/g, '')
    .trim()
  return clean || fallback
}

const ranges=PREFERENCE_RANGES
const choices=PREFERENCE_CHOICES
export function normalizePreferences(input) {
  const prefs={...defaults}
  if(!input||typeof input!=='object')return prefs
  for(const [key,base] of Object.entries(defaults)){
    const value=input[key]
    if(typeof value!==typeof base)continue
    if(typeof base==='boolean')prefs[key]=value
    else if(ranges[key]&&Number.isFinite(value)){
      const [min,max]=ranges[key]
      prefs[key]=Math.max(min,Math.min(max,Math.round(value)))
    }else if(key==='edgeStyleMenuJson'){
      if(typeof value==='string')prefs[key]=value
    }else if(key==='newNoteFolder'){
      prefs[key]=normalizeFolderPref(value,'')
    }else if(key==='newNoteSubfolder'){
      prefs[key]=normalizeFolderPref(value,'cards')
    }else if(choices[key]?.includes(value))prefs[key]=value
  }
  return prefs
}
