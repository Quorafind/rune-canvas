// 独立于数据 Worker 编译 Rune，避免媒体和 Markdown 线程重复初始化 WebGPU。
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const local=join(root,'target/rust-1.100.1/bin/cargo.exe')
const configured=existsSync(local)&&existsSync(join(root,'target/local.toml'))
const cargo=configured?local:'cargo'
const args=configured?['--config','target/local.toml','--offline']:[]
const run=(bin,args,read=false)=>execFileSync(bin,args,{cwd:root,windowsHide:true,stdio:['ignore',read?'pipe':'inherit','inherit'],encoding:'utf8'})
const base=JSON.parse(run(cargo,[...args,'metadata','--format-version','1','--locked','--no-deps'],true)).target_directory
const target=join(base,'web-target'),stage=join(target,'surface-bindgen'),out=join(root,'web/generated')
mkdirSync(out,{recursive:true})
run(cargo,[...args,'build','-p','rune-surface','--release','--locked','--target','wasm32-unknown-unknown','--target-dir',target])
run('wasm-bindgen',['--target','web','--no-typescript','--omit-default-module-path','--remove-name-section','--remove-producers-section','--out-dir',stage,'--out-name','surface',join(target,'wasm32-unknown-unknown/release/rune_surface.wasm')])
const binding=join(stage,'entry.js')
writeFileSync(binding,"export {default as initSurface,initSync,RuneCpu,RuneGpu} from './surface.js'\n")
const bundle=await Bun.build({entrypoints:[binding],root,format:'esm',target:'browser',splitting:false,minify:true})
if(!bundle.success||bundle.outputs.length!==1)throw Error(bundle.logs.join('\n')||'Rune 视图绑定打包失败')
const wasm=readFileSync(join(stage,'surface_bg.wasm'))
const packed=gzipSync(wasm,{level:7})
await WebAssembly.compile(wasm)
const body=await bundle.outputs[0].text()
writeFileSync(join(out,'surface.js'),body+'\nexport const compressedSurface='+JSON.stringify(packed.toString('base64'))+'\n')
console.log('Rune WebGPU 与 CPU 表面构建完成',wasm.length,packed.length)
