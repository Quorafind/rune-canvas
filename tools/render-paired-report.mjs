// node tools/render-paired-report.mjs [输入.json] [输出.html]
// 只把数值、分类与可见状态带入离线报告，不嵌入进程标识、文件路径或错误原文。
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const input=process.argv[2]||fileURLToPath(new URL('../docs/paired-results.json',import.meta.url))
const output=process.argv[3]||fileURLToPath(new URL('../docs/paired-report.html',import.meta.url))
const variants=['100','500','2000','5000','5000-shared']
let records=[]
try{
  records=JSON.parse((await readFile(input,'utf8')).replace(/^\uFEFF/,''))
}catch(err){
  if(err.code!=='ENOENT')throw err
}
if(!Array.isArray(records))throw new Error('输入需要是测试记录数组')
const lookup=new Map()
const numeric=value=>Number.isFinite(value)?value:null
for(const item of records){
  if(!['native','rune'].includes(item?.kind)||!variants.includes(String(item.variant))||![1,2].includes(+item.round))continue
  const row={kind:item.kind,variant:String(item.variant),round:+item.round}
  for(const key of ['ready','full','loaded','visible','heap','fps','frames','p50','p95','max','over33','changed','panRange','after'])row[key]=numeric(item[key])
  for(const key of ['base','settled','end','peak','initial','scaleRange','size']){
    row[key]=Array.from({length:key==='initial'?3:2},(_,i)=>numeric(item[key]?.[i]))
  }
  row.docVisible=typeof item.docVisible==='boolean'?item.docVisible:null
  const id=[row.variant,row.round,row.kind].join('/')
  if(lookup.has(id))throw new Error('同一样本、轮次与实现出现多条记录，请先核对 '+id)
  lookup.set(id,row)
}

function report(variants,data){
  const $=id=>document.getElementById(id)
  const kinds=['native','rune']
  const names={native:'原生画布',rune:'Rune Canvas'}
  const number=(n,d=1)=>Number.isFinite(n)?n.toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d}):'—'
  const sign=n=>Number.isFinite(n)?(n>0?'+':'')+number(n):'—'
  const count=v=>Number.parseInt(v,10)
  const label=v=>number(count(v),0)+(v.endsWith('-shared')?' 共享':'')
  const key=(v,r,k)=>[v,r,k].join('/')
  const rows=new Map(data.map(row=>[key(row.variant,row.round,row.kind),row]))
  const pair=(v,r)=>kinds.map(k=>rows.get(key(v,r,k)))
  let sample='all',round=0,memory=0
  const complete=r=>r&&r.docVisible!==false&&r.loaded===count(r.variant)&&r.visible===count(r.variant)
    &&[r.full,r.ready,r.fps,r.p95,r.after,...r.base,...r.settled,...r.end].every(Number.isFinite)
  const loaded=r=>Number.isFinite(r.full)&&r.loaded===count(r.variant)
  const valid=r=>loaded(r)&&r.docVisible!==false&&r.visible===count(r.variant)
  const read=(r,f)=>r?f(r):null
  const mean=(group,f)=>{
    const values=group.map(r=>read(r,f))
    return values.length&&values.every(Number.isFinite)?values.reduce((total,x)=>total+x,0)/values.length:null
  }
  const mem=(group,field)=>mean(group,r=>field==='settled'&&!loaded(r)?null:r[field][memory])
  const diff=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)?a-b:null
  const item=(v,r,k)=>rows.get(key(v,r,k))
  const options=(id,choices,field,update)=>{
    const parent=$(id)
    parent.replaceChildren()
    for(const [value,title] of choices){
      const button=document.createElement('button')
      button.textContent=title
      button.type='button'
      button.setAttribute('aria-pressed',String(field()===value))
      button.onclick=()=>{
        update(value)
        for(const el of parent.children)el.setAttribute('aria-pressed',String(el===button))
        refresh()
      }
      parent.append(button)
    }
  }
  options('samples',[['all','全部样本'],...variants.map(v=>[v,label(v)])],()=>sample,v=>sample=v)
  options('rounds',[[0,'两轮均值'],[1,'第 1 轮'],[2,'第 2 轮']],()=>round,v=>round=v)
  options('memory',[[0,'私有内存'],[1,'RSS 驻留集']],()=>memory,v=>memory=v)

  function metric(id,groups,field,digits){
    const series=groups.map(({v,sets})=>({v,values:sets.map(set=>mean(set,r=>
      (field==='fps'||field==='p95')&&!valid(r)||field==='full'&&!loaded(r)?null:r[field]))}))
    const max=Math.max(1,...series.flatMap(a=>a.values).filter(Number.isFinite))
    $(id).innerHTML=series.map(({v,values})=>
      '<div class="band"><strong>'+label(v)+'</strong><div>'+
      values.map((value,k)=>{
        const missing=!Number.isFinite(value)
        return '<div class="measure '+kinds[k]+'"><span class="sr">'+names[kinds[k]]+'</span><div class="track">'+
          (missing?'':'<i style="width:'+Math.max(0,value/max*100)+'%"></i>')+
          '</div><b class="'+(missing?'missing':'')+'">'+(missing?'未完成':number(value,digits))+'</b></div>'
      }).join('')+'</div></div>').join('')
    $(id+'-max').textContent='0 – '+number(max,digits)
    if(!series.some(a=>a.values.some(Number.isFinite)))$(id+'-max').textContent='未完成'
  }
  function memoryChart(groups){
    const series=groups.flatMap(({v,sets})=>sets.map((set,k)=>({
      v,k,values:['base','settled','end'].map(field=>mem(set,field))
    })))
    const max=Math.max(1,...series.flatMap(a=>a.values).filter(Number.isFinite))
    $('memory-rows').innerHTML=series.map(({v,k,values})=>{
      const cells=values.map((value,index)=>{
        const delta=diff(value,values[0])
        if(!Number.isFinite(value))return '<td class="missing">未完成</td>'
        return '<td><div class="mem"><span>'+number(value)+'</span>'+
          (index?'<small>Δ '+sign(delta)+'</small>':'')+'</div><div class="track"><i style="width:'+Math.max(0,value/max*100)+'%"></i></div></td>'
      }).join('')
      return '<tr class="'+kinds[k]+'"><th scope="row">'+label(v)+'</th><td class="name"><em></em>'+names[kinds[k]]+'</td>'+cells+'</tr>'
    }).join('')
    $('mem-name').textContent=memory?'RSS 驻留集':'私有内存'
    $('mem-head').textContent=memory?'RSS':'私有内存'
  }
  function rawTable(selected){
    const columns=['样本','轮次','画布','状态','就绪 ms','全加载 ms','已加载','可见','交互后可见','平均 FPS','P50 ms','P95 ms','最长 ms','超过 33.5 ms','回调间隔数','相机变化次数','缩放范围','横移 px','打开前','加载后','交互后','采样峰值','JS 堆','标签可见','视口 px','初始相机 x / y / 倍率']
    $('details-header').innerHTML='<tr>'+columns.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr>'
    $('details-data').innerHTML=selected.map(({v,r,k,row})=>{
      const full=complete(row)
      const status=!full?'未完成':row.after!==count(v)?'复核可见数':'完成'
      const head='<th scope="row">'+label(v)+'</th><td>'+r+'</td><td class="name"><em></em>'+names[k]+'</td><td class="'+(full?'':'missing')+'">'+status+'</td>'
      const num=(key,d=1)=>number(row?.[key],d)
      const range=row?.scaleRange.every(Number.isFinite)?row.scaleRange.map(x=>number(x,3)).join(' – '):'—'
      const cells=[num('ready',0),num('full',0),num('loaded',0),num('visible',0),num('after',0),num('fps'),num('p50'),num('p95'),num('max'),num('over33',0),num('frames',0),num('changed',0),range,num('panRange'),
        ...['base','settled','end','peak'].map(f=>number(row?.[f][memory])),num('heap'),
        row?.docVisible==null?'—':row.docVisible?'是':'否',
        row?.size.every(Number.isFinite)?row.size.join(' × '):'—',
        row?.initial.every(Number.isFinite)?row.initial.map(n=>number(n,3)).join(' / '):'—']
      return '<tr class="'+k+'">'+head+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>'
    }).join('')
  }
  function refresh(){
    const levels=sample==='all'?variants:[sample], rounds=round?[round]:[1,2]
    const selected=levels.flatMap(v=>rounds.flatMap(r=>kinds.map(k=>({v,r,k,row:item(v,r,k)}))))
    const groups=levels.map(v=>({v,sets:kinds.map(k=>rounds.map(r=>item(v,r,k)))}))
    const pairs=levels.flatMap(v=>rounds.map(r=>pair(v,r)))
    const done=pairs.filter(group=>group.every(complete)).length
    $('coverage').textContent=done+' / '+pairs.length+' 组配对完成'
    $('coverage').classList.toggle('pending',done!==pairs.length)
    $('scope').textContent=(sample==='all'?'全部样本':label(sample)+' 个节点')+' · '+(round?'第 '+round+' 轮':'两轮算术均值')
    $('incomplete').hidden=done===pairs.length
    for(const field of ['ready','full','fps','p95'])metric(field,groups,field,1)
    memoryChart(groups)
    rawTable(selected)
  }
  refresh()
}

const page = String.raw`
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>Rune Canvas · 同场景画布测试</title>
<style>
*{box-sizing:border-box}
:root{--ink:#193936;--muted:#586e6a;--line:#dbe5e1;--paper:#f5f8f6;--teal:#157666;--amber:#d47635}
body{margin:0;color:var(--ink);background:var(--paper);font:14px/1.65 "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1190px;margin:auto;padding:40px 32px 64px}
header{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:10px 2px 25px}
.brand{display:flex;align-items:center;gap:10px;font-size:13px;font-weight:660;letter-spacing:.08em;color:#24635a}
.brand svg{background:#196f61;padding:6px;border-radius:9px}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(26px,4vw,43px);letter-spacing:-.035em;line-height:1.22;margin:20px 0 9px;font-weight:700}
h2{font-size:21px;font-weight:650;line-height:1.4}
h3{font-size:16px;line-height:1.4}
p,small{color:var(--muted)}
#coverage{white-space:nowrap;background:#e3f1eb;color:#136354;padding:7px 14px;border-radius:24px;font-weight:600}
#coverage.pending{background:#fae9d8;color:#94521f}
.filters,.section,.key,.tabs,.head,.bar-foot,.mem{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.filters{border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:16px 0}
.tabs{gap:3px;background:#e6eeeb;border-radius:11px;padding:4px;justify-content:flex-start}
button{font:inherit;font-size:13px;font-weight:570;color:var(--muted);border:0;border-radius:8px;background:transparent;cursor:pointer;padding:6px 13px}
button:hover{color:var(--teal);background:#fafcfb}
button:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
button[aria-pressed=true]{color:#fff;background:#1e6f60;box-shadow:0 1px 4px #0d41341f}
.key{gap:19px;justify-content:flex-start;line-height:1.2;font-size:13px}
.native{--accent:var(--amber)}
.rune{--accent:var(--teal)}
em{display:inline-block;vertical-align:1px;width:9px;height:9px;background:var(--accent);border-radius:3px;margin-right:7px}
.section{margin:30px 0 14px}
.section p{font-size:13px;margin-top:4px}
.panel{background:#fff;min-width:0;border-radius:17px;border:1px solid var(--line);box-shadow:0 2px 5px #122e2604;overflow:hidden}
.grid{display:grid;gap:15px;grid-template-columns:1fr 1fr}
.plot{padding:20px 23px 15px}
.head{margin-bottom:11px}
.head small{font-size:12px;font-weight:500}
.band{display:grid;grid-template-columns:88px minmax(0,1fr);align-items:center;gap:10px;padding:9px 0}
.band+.band{border-top:1px solid #eff3f1}
.band strong{font-weight:560;font-size:13px}
.measure{display:grid;grid-template-columns:minmax(0,1fr) 77px;align-items:center;gap:7px;font-size:12px;color:#31504b;text-align:right;line-height:18px}
.measure b{font-weight:620}
.track{height:8px;border-radius:3px;overflow:hidden;background:#edf2ef}
.track i{display:block;background:var(--accent);border-radius:3px;height:100%}
.bar-foot{border-top:1px solid var(--line);margin-top:7px;padding-top:10px;font-size:12px;color:var(--muted)}
.missing{color:#94521f;font-size:12px}
#incomplete{padding:10px 14px;background:#fff4e9;border-left:3px solid var(--amber);border-radius:5px;margin:12px 0;font-size:13px;color:#854a1a}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;white-space:nowrap;text-align:right;font-size:13px}
th,td{padding:10px 14px;font-weight:460}
thead th{background:#eef4f1;font-weight:610;color:#425f59}
tr th:first-child,.name{text-align:left}
tbody tr:nth-child(2n){border-bottom:1px solid var(--line)}
tbody tr:last-child{border-bottom:none}
tbody tr:hover{background:#f4f9f6}
.memory{min-width:720px}
.memory .mem{gap:7px;font-weight:600;justify-content:flex-end;flex-wrap:nowrap}
.memory .mem small{font-weight:450;margin-left:3px}
.memory .track{height:5px;margin-top:5px}
.memory td:nth-last-child(-n+3){width:24%}
.text{padding:18px 21px;font-size:13px;color:#506863;line-height:1.8}
.text strong{color:var(--ink)}
.notes{display:grid;grid-template-columns:1fr 1fr;gap:20px 28px;padding:23px}
.notes p{margin-top:6px;font-size:13px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
summary{cursor:pointer;font-size:17px;font-weight:630;padding:17px 21px}
details{margin-top:16px}
details .text{padding-top:0}
#scope{color:var(--muted);font-weight:480}
footer{margin-top:21px;color:var(--muted);font-size:12px}
@media(max-width:815px){main{padding:20px 17px 40px}.grid,.notes{grid-template-columns:1fr}header{align-items:flex-start;flex-direction:column;gap:14px}.plot{padding:16px}.band{grid-template-columns:76px minmax(0,1fr);gap:4px}button{padding:6px 10px}.measure{grid-template-columns:minmax(0,1fr) 64px}}
@media print{.filters{display:none}main{padding:0}.panel{break-inside:avoid}body{print-color-adjust:exact}}
</style>
</head>
<body>
<main>
<header>
<div>
<div class="brand"><svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true"><path d="M4 17V7L12 3L20 7V17L12 21Z M4 7L12 11L20 7 M12 11V21 M8 5L16 9" fill="none" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/></svg>RUNE CANVAS　/　性能实验</div>
<h1>同一画布，两种渲染方式</h1>
<p>在 Obsidian 的同一 Electron 进程中比较原生画布与 Rune Canvas。图片尺寸均为 96 × 54 像素。</p>
</div><div role="status" id="coverage"></div>
</header>
<nav class="filters" aria-label="筛选结果"><div id="samples" role="group" aria-label="样本" class="tabs"></div><div id="rounds" role="group" aria-label="轮次" class="tabs"></div></nav>
<noscript>请启用 JavaScript 查看本地数据和交互图表。</noscript>
<div class="section"><div><h2>加载与交互</h2><p id="scope"></p></div>
<div class="key"><span class="native"><em></em>Obsidian 原生</span><span class="rune"><em></em>Rune Canvas</span></div></div>
<p id="incomplete" hidden>部分测试未完成。缺少数据的指标不填零，两轮均值需要两个有效读数。切换到单轮可查看已取得的结果。</p>
<div class="grid">
<section class="panel plot"><div class="head"><h3>节点就绪</h3><small>毫秒 · 越低越好</small></div><div id="ready"></div><div class="bar-foot">从打开到模型就绪<span id="ready-max"></span></div></section>
<section class="panel plot"><div class="head"><h3>图片全部加载</h3><small>毫秒 · 越低越好</small></div><div id="full"></div><div class="bar-foot">从打开到全部图片可用<span id="full-max"></span></div></section>
<section class="panel plot"><div class="head"><h3>平均回调速率</h3><small>FPS · 越高越好</small></div><div id="fps"></div><div class="bar-foot">按 rAF 时间戳计算<span id="fps-max"></span></div></section>
<section class="panel plot"><div class="head"><h3>帧间隔 P95</h3><small>毫秒 · 越低越好</small></div><div id="p95"></div><div class="bar-foot">约 95% 的间隔不超过该值<span id="p95-max"></span></div></section>
</div>
<div class="section"><div><h2>进程内存的三个时点</h2><p>单位 MiB。Δ 表示相对打开前的变化，条长表示绝对值。</p></div>
<div id="memory" role="group" aria-label="内存口径" class="tabs"></div></div>
<section class="panel">
<div class="scroll" tabindex="0"><table class="memory">
<thead><tr><th>样本</th><th class="name" id="mem-name"></th><th>打开前</th><th>全加载后 420 ms</th><th>交互后</th></tr></thead>
<tbody id="memory-rows"></tbody></table></div>
<div class="text"><strong>读数属于同一 Electron 进程。</strong> 私有内存是该进程独占的内存，RSS 是驻留在物理内存中的进程页面，可能包含共享页。缓存复用和垃圾回收（GC）会让增量为负。此处没有隔离插件内存，也没有统计 GPU 显存，无法据此推断插件、整个 Obsidian 或整机的内存占用。</div>
</section>
<details class="panel" open><summary>逐轮数据表</summary><div class="text">可左右滚动查看全部列。末尾内存列以 MiB 计，当前口径为<span id="mem-head"></span>，JS 堆为加载后的独立读数。</div>
<div class="scroll" tabindex="0"><table><thead id="details-header"></thead><tbody id="details-data"></tbody></table></div>
</details>
<div class="section"><h2>如何读这些数字</h2></div>
<section class="panel notes">
<div><h3>样本</h3><p>两种画布打开同一库中的相同图片。常规样本使用不同图片，每张对应一个节点。“5,000 共享”使用 5,000 个节点重复引用同一张图，用于观察资源复用。</p></div>
<div><h3>加载时钟</h3><p>就绪时间取节点模型可用后两次 rAF，全加载时间取所有图片加载后两次 rAF。两者都从打开起算，不可相加。加载检查每 100 ms 轮询一次，短时差应谨慎解释。</p></div>
<div><h3>互动速度</h3><p>滚轮输入以相同的目标缩放与平移量驱动两端，各自缓动曲线不同。FPS 由 requestAnimationFrame 回调间隔计算，未用摄像机实拍显示器。P95 反映较慢的帧间隔，单次长停顿可从最长间隔和超过 33.5 ms 的次数查看。</p></div>
<div><h3>完整性和汇总</h3><p>加载数与交互前可见数均达到目标后才测试交互。请结合交互后可见数和相机变化次数判断结果。两轮均值对同一样本、同一指标的两个读数取算术平均，P95 也按轮次取均值。表中保留每轮原始值。</p></div>
</section>
<footer>离线报告 · 数据来自 paired-results.json · 所有筛选均在本页完成</footer>
</main>
<script>
`
const result=page+'('+report.toString()+')('+JSON.stringify(variants)+','+JSON.stringify([...lookup.values()])+')\n</script></body></html>\n'
await writeFile(output,result,'utf8')
console.log('已生成',output,'有效记录',lookup.size)
