// 只提供打包后的三个静态文件，不暴露工程、目录列表或本地笔记库。
import {createServer} from 'node:http'
import {createReadStream} from 'node:fs'
const routes=new Map([['/index.html','text/html'],['/app.js','text/javascript'],['/styles.css','text/css']])
const server=createServer((request,response)=>{
  const path=request.url.split('?')[0]
  const file=path==='/'?'/index.html':path
  if(!routes.has(file)||!['GET','HEAD'].includes(request.method)){response.writeHead(404).end();return}
  response.writeHead(200,{'Content-Type':routes.get(file)+'; charset=utf-8','Cache-Control':'no-store'})
  if(request.method==='HEAD'){response.end();return}
  createReadStream(new URL('../dist/web'+file,import.meta.url)).on('error',()=>response.destroy()).pipe(response)
})
const port=process.argv.includes('--alt')?4181:4179
server.listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port+'/'))
if(process.argv.includes('--test'))setTimeout(()=>server.close(),420000).unref()
