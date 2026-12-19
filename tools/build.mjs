// bun tools/build.mjs。Web 页和 Obsidian 共用离线运行时，两份包都无需下载 WASM 或第三方脚本。
import {mkdir,readFile,writeFile,copyFile,readdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('../', import.meta.url))
const file=path=>resolve(root,path)
const out=file('dist/web')
const plugin=file('dist/obsidian/rune-canvas')
const read=path=>readFile(file(path),'utf8')
for(const path of [out,plugin,file('target')])await mkdir(path,{recursive:true})
// 字体仅用于本应用，避免在 Obsidian 中替换其它插件的 KaTeX 样式。
async function mathCss(){
  let src=await read('node_modules/katex/dist/katex.css')
  for(const [rule,name] of src.matchAll(/src: url\(fonts\/([\w-]+\.woff2)\)[^;]*;/g)){
    const data=await readFile(file('node_modules/katex/dist/fonts/'+name))
    src=src.replace(rule,'src: url(data:font/woff2;base64,'+data.toString('base64')+') format("woff2");')
  }
  if(src.includes('url(fonts/'))throw new Error('KaTeX 字体未完整打包')
  return src.replaceAll('KaTeX_','RuneKaTeX_').replace(/^(\s*)(\.katex|body\b)/gm,
    (_,space,k)=>space+'.rc-diagram'+(k==='body'?'':' '+k))
}
async function pdfAssets(){
  const base='node_modules/pdfjs-dist/'
  const files=Object.create(null)
  for(const folder of ['cmaps','standard_fonts','wasm','iccs']){
    for(const name of await readdir(file(base+folder))){
      if(!/\.(bcmap|pfb|ttf|icc)$/.test(name)&&!['jbig2.wasm','openjpeg.wasm','qcms_bg.wasm'].includes(name))continue
      const ref=folder+'/'+name
      files[ref]=(await readFile(file(base+ref))).toString('base64')
    }
  }
  return JSON.stringify(JSON.stringify({files,worker:await read(base+'legacy/build/pdf.worker.min.mjs')}))
}
const define={'import.meta.url':JSON.stringify('file:///rune-canvas/main.js'),__RUNE_PDF_ASSETS__:await pdfAssets()}
const css=(await Promise.all([mathCss(),...['studio','media','notes','diagrams','embedded-editor','embedded','arrange','quick-settings','history','nested','context-menu','tooltips','rune'].map(k=>read('web/'+k+'.css'))])).join('\n')
async function bundledDemo(title){
  const body=JSON.parse(await read('examples/'+title+'.canvas'))
  const embedded=Object.create(null)
  const addAssets=async(board,depth)=>{
    for(const node of board.nodes){
      if(node.type!=='file'||embedded[node.file])continue
      if(!/^(media\/)?[^\\/:]+$/u.test(node.file)||node.file.startsWith('.'))throw Error('示例附件必须在 examples 或 media 目录')
      const data=await readFile(file('examples/'+node.file))
      const type=node.file.endsWith('.md')?'text/markdown':node.file.endsWith('.mp4')?'video/mp4':
        node.file.endsWith('.pdf')?'application/pdf':node.file.endsWith('.canvas')?'application/json':'image/png'
      embedded[node.file]='data:'+type+';base64,'+data.toString('base64')
      if(type==='application/json'&&depth<5)await addAssets(JSON.parse(data.toString('utf8')),depth+1)
    }
  }
  await addAssets(body,0)
  return JSON.stringify([body,embedded,title])
}
await writeFile(file('target/browser-entry.js'),
  'import {start} from "../web/browser.js";start(...(location.hash==="#nested"?'+await bundledDemo('Navigator')+
  ':location.hash==="#arrange"?'+await bundledDemo('Arrange')+
  ':location.hash==="#embeds"?'+await bundledDemo('Embeds')+':'+await bundledDemo('Studio')+')'+
  ').catch(e=>{document.getElementById("app").textContent="画布启动失败　"+e.message;console.error(e)})')
await writeFile(file('target/plugin-entry.js'),
  'import Plugin from "../obsidian/main.js";module.exports=Plugin;')
async function bundle(entry,format,filename,external=[]){
  const result=await Bun.build({entrypoints:[file(entry)],format,target:'browser',external,define,
    minify:{whitespace:true,syntax:true,identifiers:false},sourcemap:'none',splitting:false})
  if(!result.success||result.outputs.length!==1)throw new Error(result.logs.join('\n')||'打包输出不完整')
  const data=await result.outputs[0].text()
  if(!data.includes('AGFzbQ'))throw new Error('未嵌入 WASM')
  if(!data.includes('LiberationSans-Regular.ttf')||!data.includes('PDFWorker'))throw new Error('未嵌入 PDF 引擎')
  new Function(data) // 只校验打包后脚本语法，禁止 IIFE/CJS 遗留 import.meta 访问。
  await writeFile(filename,data)
  console.log(filename,Buffer.byteLength(data))
}
await bundle('target/browser-entry.js','iife',out+'/app.js')
await bundle('target/plugin-entry.js','cjs',plugin+'/main.js',['obsidian','electron','@codemirror/view','@codemirror/state'])
await copyFile(file('web/index.html'),out+'/index.html')
await writeFile(out+'/styles.css','html,body,#app{width:100%;height:100%;margin:0;overflow:hidden;background:#f6f7f4;color:#213130;font:14px system-ui,sans-serif}\n'+css)
await writeFile(plugin+'/styles.css',css+'\n'+await read('web/note-embeds.css'))
await copyFile(file('manifest.json'),plugin+'/manifest.json')
