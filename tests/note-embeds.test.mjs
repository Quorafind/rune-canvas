import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const stub = "data:text/javascript," + encodeURIComponent([
  "export class TFile { constructor(path){this.path=path; this.name=path.split('/').at(-1); this.extension=path.split('.').at(-1)} }",
  "export const normalizePath=p=>p, arrayBufferToBase64=null, base64ToArrayBuffer=null;",
].join("\n"));
const { TFile } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) { return name === "obsidian" ? { url: stub, shortCircuit: true } : next(name, context); },
});
const { installNoteEmbeds } = await import("../obsidian/note-embeds.js").finally(() => hooks.deregister());
const settle = () => new Promise(resolve => setImmediate(resolve));

// 仅模拟测试中用到的树结构与观察事件。生产路径解析使用实际 vaultLink。
class Element extends EventTarget {
  children = [];
  attrs = new Map();
  classList = new Set();
  style = {
    setProperty: (key,value) => { this.style[key]=value; },
    removeProperty: key => { delete this.style[key]; },
  };
  constructor(doc, cls = "") {
    super();
    this.ownerDocument = doc;
    this.classList.remove = (...keys) => keys.forEach(key => this.classList.delete(key));
    this.className = cls;
  }
  set className(names) {
    this.classList.clear();
    for (const name of names.split(" ")) if (name) this.classList.add(name);
  }
  setAttribute(name,value) { this.attrs.set(name,value); }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  get isConnected() { return this.connected || !!this.parentElement?.isConnected; }
  append(...items) { for(const item of items){ item.remove(); item.parentElement=this; this.children.push(item); } }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this);
    this.parentElement = null;
  }
  matches(selector) {
    return selector.split(/,\s*/).some(part => {
      if(part.startsWith("details"))return false;
      for(const [,cls] of part.matchAll(/\.([\w-]+)/g)) if (!this.classList.has(cls)) return false;
      for(const [,name,value] of part.matchAll(/\[([\w-]+)(?:='([^']*)')?\]/g)) {
        if (!this.attrs.has(name) || value && this.attrs.get(name)!==value) return false;
      }
      return true;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector); }
  contains(node) { return node===this || this.children.some(child => child.contains(node)); }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) {return this.querySelectorAll(selector)[0];}
}

function fixture(t) {
  let watcher, destroy, processor;
  class MutationObserver {
    constructor(callback){this.send=callback; watcher=this;}
    observe(root,options){this.root=root;this.options=options;}
    disconnect(){this.disconnected=true;}
  }
  const doc = { defaultView: { MutationObserver }, createElement:()=>new Element(doc) };
  function add(parent,cls){const el=new Element(doc,cls);parent.append(el);return el;}
  const root = new Element(doc);
  root.connected=true;
  const reading=add(root,"markdown-reading-view");
  const live=add(root,"markdown-source-view is-live-preview");
  const shell=(parent,src="A.canvas",kind="canvas-embed")=>{
    const el=add(parent,"internal-embed is-loaded "+kind);
    el.setAttribute("src",src);
    add(el,"embed-title");
    if(kind==="canvas-embed")add(el,"canvas-minimap");
    return el;
  };
  const board = new TFile("库/A.canvas"), other = new TFile("库/B.canvas");
  const files=new Map([[board.path,board],[other.path,other]]);
  const view={contentEl:root,getViewType:()=>"markdown",file:new TFile("库/文章.md")};
  const events=new Map();
  const on=(name,fn)=>events.set(name,fn);
  const workspace={on,getLeavesOfType:()=>workspace.leaves,leaves:[{view}], onLayoutReady:fn=>fn()};
  const vault={on,getFileByPath:p=>files.get(p)};
  const cache={getFirstLinkpathDest:t.mock.fn((ref,source)=>
    files.get(source.slice(0,source.lastIndexOf("/")+1)+ref) || files.get(ref))};
  const app={vault,workspace,metadataCache:cache};
  Object.defineProperty(app,"embedRegistry",{get(){throw new Error("不能操作内置注册表");}});
  const plugin={
    app, openTab:t.mock.fn(async()=>{}), register:fn=>{destroy=fn;},registerEvent(){},
    registerMarkdownPostProcessor:fn=>{processor=fn;},
  };
  const release=t.mock.fn();
  const renderer=t.mock.fn(async()=>release);
  const install=(render=renderer)=>installNoteEmbeds(plugin,render);
  const changes=(target,addedNodes=[],removedNodes=[],type="childList")=>
    watcher.send([{target,type,addedNodes,removedNodes}]);
  const attr=target=>changes(target,[],[],"attributes");
  const emit=(name,file)=>events.get(name)?.(file);
  return {app,root,view,reading,live,board,other,files,shell,add,plugin,install,renderer,release,
    emit,changes,attr,watcher:()=>watcher,stop:()=>destroy(),post:(el,path)=>processor(el,{sourcePath:path})};
}

test("阅读视图及实时预览保留宿主图层，去重、调整尺寸、打开与卸载",async t=>{
  const f=fixture(t);
  const shell=f.shell(f.reading);
  const title=shell.children[0],mini=shell.children[1];
  shell.setAttribute("width","480");
  shell.setAttribute("height","260");
  const live=f.shell(f.live,"./B.canvas");
  f.install();
  await settle();
  assert.equal(f.renderer.mock.callCount(),2);
  assert.equal(f.watcher().root,f.root);
  assert.equal(f.renderer.mock.calls[0].arguments[1],f.board);
  assert.equal(f.renderer.mock.calls[1].arguments[1],f.other);
  const frame=shell.querySelector(".rc-note-frame");
  assert.equal(frame.style["--rc-note-width"],"480px");
  assert.equal(frame.style["--rc-note-height"],"260px");
  assert.ok(shell.classList.has("rc-note-ready"));
  assert.equal(shell.children[0],title);
  assert.equal(shell.children[1],mini);
  assert.ok(live.classList.has("rc-note-ready"));
  shell.setAttribute("width","70%");
  f.attr(shell);
  f.emit("layout-change");
  f.emit("active-leaf-change");
  await settle();
  assert.equal(frame.style["--rc-note-width"],"70%");
  assert.equal(f.renderer.mock.callCount(),2);
  frame.querySelector(".rc-note-open").dispatchEvent(new Event("click"));
  assert.equal(f.plugin.openTab.mock.calls[0].arguments[0],f.board);
  f.stop();f.stop();
  assert.equal(f.release.mock.callCount(),2);
  assert.equal(f.watcher().disconnected,true);
  assert.deepEqual(shell.children,[title,mini]);
  assert.equal(shell.classList.has("rc-note-host"),false);
  assert.equal(live.classList.has("rc-note-ready"),false);
  f.emit("layout-change");
  await settle();
  assert.equal(f.renderer.mock.callCount(),2);
});

test("只接入 Markdown 中已解析且属于本库的画布，忽略普通笔记、源码和递归嵌入",async t=>{
  const f=fixture(t);
  f.shell(f.root);
  f.shell(f.add(f.root,"markdown-source-view"));
  for(const cls of ["rc-studio","canvas-node","canvas-wrapper","bases-embed","rc-note-frame"]) f.shell(f.add(f.reading,cls));
  for(const src of ["other.md","A.excalidraw","missing.canvas","/A.canvas","../../A.canvas","http://x/A.canvas"])f.shell(f.reading,src);
  f.files.set("库/B.canvas",Object.assign(f.other,{vault:{}}));
  f.shell(f.reading,"B.canvas");
  const pending=f.shell(f.reading,"A.canvas","file-embed mod-empty");
  f.install();
  await settle();
  assert.equal(f.renderer.mock.callCount(),0);
  pending.className="internal-embed canvas-embed is-loaded";
  f.attr(pending);
  await settle();
  assert.equal(f.renderer.mock.callCount(),1);
  const nested=f.shell(f.add(pending.querySelector(".rc-note-surface"),"rc-studio"));
  f.changes(nested.parentElement,[nested]);
  f.emit("layout-change");
  await settle();
  assert.equal(f.renderer.mock.callCount(),1);
  f.stop();
});

test("折叠、源码切换、嵌入移除以及视图关闭都释放渲染器",async t=>{
  const f=fixture(t);
  const parent=f.add(f.live,"callout");
  const shell=f.shell(parent);
  f.install();await settle();
  parent.classList.add("is-collapsed");f.attr(parent);await settle();
  assert.equal(f.release.mock.callCount(),1);
  parent.classList.delete("is-collapsed");f.attr(parent);await settle();
  f.live.classList.delete("is-live-preview");f.attr(f.live);await settle();
  assert.equal(f.release.mock.callCount(),2);
  f.live.classList.add("is-live-preview");f.attr(f.live);await settle();
  shell.remove();f.changes(parent,[],[shell]);await settle();
  assert.equal(f.release.mock.callCount(),3);
  parent.append(shell);f.changes(parent,[shell]);await settle();
  f.app.workspace.leaves=[];f.emit("layout-change");await settle();
  assert.equal(f.release.mock.callCount(),4);
  assert.ok(f.watcher().disconnected);
  f.stop();
});

test("修改指定画布才触发替换，过期渲染结果和卸载后的返回值均被清理",async t=>{
  const f=fixture(t);
  const shell=f.shell(f.live);
  const jobs=[];
  f.install((el,file,signal)=>new Promise(done=>jobs.push({file,signal,done,el})));
  await settle();
  f.emit("modify",f.other);await settle();
  assert.equal(jobs.length,1);
  f.emit("modify",f.board);await settle();
  assert.ok(jobs[0].signal.aborted);
  const dispose0=t.mock.fn(),dispose1=t.mock.fn(),dispose2=t.mock.fn();
  jobs[1].done(dispose1);await settle();
  jobs[0].done(dispose0);await settle();
  assert.equal(dispose0.mock.callCount(),1);
  assert.equal(dispose1.mock.callCount(),0);
  assert.equal(shell.querySelectorAll(".rc-note-frame").length,1);
  f.emit("modify",f.board);await settle();
  assert.ok(shell.classList.has("rc-note-ready"));
  f.stop();
  jobs[2].done(dispose2);await settle();
  assert.equal(dispose1.mock.callCount(),1);
  assert.equal(dispose2.mock.callCount(),1);
  assert.equal(shell.querySelectorAll(".rc-note-frame").length,0);
});

test("切换源文件时重新校验短链接，嵌套笔记使用 postProcessor 来源，失败可恢复",async t=>{
  const f=fixture(t);
  const sub=f.add(f.reading,"markdown-embed");
  const shell=f.shell(sub);
  const target=new TFile("子目录/A.canvas");
  f.files.set(target.path,target);
  f.install();
  await settle();
  assert.equal(f.renderer.mock.callCount(),0);
  f.post(sub,"子目录/二级.md");
  await settle();
  assert.equal(f.renderer.mock.calls[0].arguments[1],target);
  const outer=f.shell(f.reading);
  f.changes(f.reading,[outer]);await settle();
  f.view.file=new TFile("子目录/另一篇.md");
  f.emit("file-open",f.view.file);await settle();
  assert.equal(f.renderer.mock.calls.at(-1).arguments[1],target);
  f.files.delete(target.path);
  f.emit("delete",target);await settle();
  assert.equal(outer.querySelector(".rc-note-frame"),undefined);
  assert.equal(shell.querySelector(".rc-note-frame"),undefined);
  f.stop();
  const error=t.mock.fn(async()=>{throw new Error("损坏的画布")});
  f.view.file=new TFile("库/原文.md");
  f.install(error);await settle();
  f.attr(outer);await settle();
  assert.equal(error.mock.callCount(),1);
  assert.equal(outer.classList.has("rc-note-ready"),false);
  f.emit("modify",f.board);await settle();
  assert.equal(error.mock.callCount(),2);
  f.stop();
});

test("延迟的原生 SVG 只附加一次，原生重置容器时清理失效的预览", async t => {
  const f = fixture(t);
  const shell = f.shell(f.reading);
  const title = shell.children[0];
  f.install();
  await settle();
  const first = shell.querySelector(".rc-note-frame");
  const late = f.add(shell, "canvas-minimap");
  f.changes(shell, [late]);
  await settle();
  assert.equal(f.renderer.mock.callCount(), 1);
  first.remove();
  f.changes(shell, [], [first]);
  await settle();
  assert.equal(f.renderer.mock.callCount(), 2);
  assert.equal(f.release.mock.callCount(), 1);
  assert.equal(shell.querySelectorAll(".rc-note-frame").length, 1);
  f.stop();
  assert.equal(shell.children[0], title);
  assert.equal(late.parentElement, shell);
});

test("不提供组件清理接口的精简宿主不安装额外钩子", t => {
  const f = fixture(t);
  delete f.plugin.register;
  assert.equal(f.install(), undefined);
  assert.equal(f.watcher(), undefined);
  assert.equal(f.renderer.mock.callCount(), 0);
});
