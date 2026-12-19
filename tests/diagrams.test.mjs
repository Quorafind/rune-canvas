// node --test --test-timeout=60000 tests/diagrams.test.mjs
// 使用实际 KaTeX 和 Mermaid 模块。仅替身 DOM、XML 树遍历、字体尺寸，不创建浏览器或网络连接。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {renderDiagram} from '../web/diagrams.js'

const ns = 'http://www.w3.org/2000/svg'

class Element {
  children = []
  attrs = new Map()
  className = ''
  style = {setProperty(name, value) {this[name] = value}}
  offsetHeight = 60
  offsetWidth = 210
  scrollHeight = 58
  scrollWidth = 217
  constructor(ownerDocument, localName, namespaceURI) {
    Object.assign(this, {ownerDocument, localName, namespaceURI})
  }
  get classList() {return {contains: name => this.className.split(' ').includes(name)}}
  get attributes() {return [...this.attrs].map(([name, value]) => ({name, value}))}
  get textContent() {return this.value ?? this.children.map(el => el.textContent).join('')}
  set textContent(text) {this.children = []; this.value = text}
  setAttribute(name, value) {this.attrs.set(name, String(value))}
  getAttribute(name) {return this.attrs.get(name) ?? null}
  removeAttribute(name) {this.attrs.delete(name)}
  querySelectorAll() {return this.children.flatMap(el => [el, ...el.querySelectorAll()])}
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(el => el !== this)
    this.parent = null
  }
  appendChild(child) {
    child.remove()
    this.children.push(child)
    this.value = null
    child.parent = this
    return child
  }
  append(...nodes) {for (const child of nodes) this.appendChild(child)}
  replaceChildren(...nodes) {this.children = []; this.append(...nodes)}
}

function host(t, dark = false) {
  const doc = {
    createElement(name) {return new Element(doc, name)},
    createElementNS(ns, name) {return new Element(doc, name, ns)},
    createTextNode(text) {
      const node = new Element(doc, '#text')
      node.textContent = text
      return node
    },
    createDocumentFragment() {return new Element(doc, '#fragment')},
    importNode(el) {return el},
    defaultView: {
      DOMParser: class {
        // Mermaid 13 给出纯 SVG，把实际输出中的标签与属性交给正式的过滤逻辑。
        parseFromString(markup, mime) {
          assert.equal(mime, 'image/svg+xml')
          doc.markup = markup
          const nodes = Array.from(markup.matchAll(/<([\w-]+)\b([^>]*)>/g), ([,tag,attrs]) => {
            const el = doc.createElementNS(ns,tag)
            for (const [,name,value] of attrs.matchAll(/([\w:-]+)="([^"]*)"/g)) el.setAttribute(name, value)
            return el
          })
          const root = nodes.shift()
          root.append(...nodes)
          doc.transform?.(root)
          return {documentElement:root}
        }
      },
    },
  }
  doc.body = doc.createElement('body')
  if (dark) doc.body.className = 'theme-dark'
  const parent = doc.createElement('section')
  const old = globalThis.document
  globalThis.document = doc
  t.after(() => {
    if (old === undefined) delete globalThis.document
    else globalThis.document = old
  })
  return {parent, doc}
}

const latex = source => ({type:'latex', source})
const mermaid = source => ({type:'mermaid', source})

test('公式以原生 HTML 与 MathML 输出，测量结束后只保留一个预览', async t => {
  const {parent, doc} = host(t)
  const formula = String.raw`$$\frac{1}{\sqrt{x^2+y^2}} + \text{迁移量}$$`
  const size = await renderDiagram(parent, latex(formula))
  assert.deepEqual(size, {width:217, height:60})
  assert.equal(doc.body.children.length,0)
  const [root] = parent.children
  const all = root.querySelectorAll()
  assert.ok(all.some(node => node.localName === 'math'))
  assert.ok(all.some(node => node.classList.contains('mfrac')))
  assert.match(root.textContent, /迁移量/)
  assert.match(root.style['--rc-math-x'], /cqw$/)
  assert.match(root.style['--rc-math-y'], /cqh$/)
  await renderDiagram(parent, latex('$a^2+b^2=c^2$'))
  assert.equal(parent.children.length,1)
  assert.notEqual(parent.children[0],root)
})

test('不共享自定义宏，拒绝危险命令和递归宏，出错保留上一次公式', async t => {
  const {parent, doc} = host(t)
  await renderDiagram(parent,latex('\\gdef\\rcvalue{123}\\rcvalue'))
  const [old] = parent.children
  for (const invalid of [
    '\\rcvalue', '\\sqrt{', '\\def\\a{\\a}\\a', '\\includegraphics{file:///p.png}',
    '\\href{https://example.invalid}{A}', '\\url{javascript:bad}', '\\htmlStyle{color:red}{X}',
    'x'.repeat(16_001), '$$$$', '',
  ]) {
    await assert.rejects(renderDiagram(parent, latex(invalid)))
    assert.equal(parent.children[0],old)
  }
  doc.fonts = {status:'loading',ready:Promise.reject(new Error('字体模拟失败'))}
  await assert.rejects(renderDiagram(parent, latex('42')), /字体模拟失败/)
  assert.equal(doc.body.children.length,0)
})

test('中文流程图、时序图由本地 Mermaid 布局，使用唯一实例标识与可缩放视口', async t => {
  const {parent, doc} = host(t,true)
  const flow = mermaid('flowchart LR\n A[输入数据] --> B{允许？}\n B -->|通过| C[完成]\nclassDef done fill:#aaffee\nclass C done')
  const size = await renderDiagram(parent,flow)
  assert.ok(size.width>100 && size.height>20)
  assert.match(doc.markup,/输入数据/)
  assert.match(doc.markup,/完成/)
  assert.match(doc.markup,/#aaffee/i)
  const [root] = parent.children
  const [svg] = root.children
  assert.equal(root.getAttribute('data-tone'),'dark')
  assert.match(svg.getAttribute('viewBox'),/^0 0 /)
  assert.equal(svg.getAttribute('width'),'100%')
  assert.equal(svg.getAttribute('height'),'100%')
  assert.equal(svg.getAttribute('preserveAspectRatio'),'xMidYMid meet')
  assert.equal(svg.getAttribute('style'),null)
  const second = doc.createElement('section')
  await renderDiagram(second,flow)
  assert.notEqual(svg.getAttribute('id'),second.children[0].children[0].getAttribute('id'))
  await renderDiagram(second,mermaid('sequenceDiagram\n participant Data as 笔记库\n App->>Data: 保存\n Data-->>App: 完成'))
  assert.match(doc.markup,/笔记库/)
  assert.match(doc.markup,/保存/)
  assert.ok(second.children[0].children[0].children.some(node => node.localName === 'line'))
})

test('禁止 Mermaid 配置越权、外链、脚本、图像和资源滥用', async t => {
  const {parent} = host(t)
  const old = parent.ownerDocument.createElement('aside')
  parent.append(old)
  for (const bad of [
    '%%{init: {"securityLevel":"loose"}}%%\ngraph LR\nA-->B',
    '---\nconfig:\n  themeCSS: body{}\n---\ngraph TD\nA-->B',
    'graph LR;A-->B;click A "docs/file"',
    'flowchart TD\n A@{ img: "test.png" }',
    'graph LR\nA["<img src=relative>"]',
    'sequenceDiagram\n A->>B: <script>text</script>',
    'flowchart LR\nA-->B\nstyle A fill:url(https://example.invalid/image)',
    'flowchart LR\nA["javascript:bad"]',
    'classDiagram\n' + 'class A\n'.repeat(4500),
    'flowchart TD\n' + Array.from({length:401},(_,i)=>'Z'+i).join('-->'),
    'invalid-diagram',
  ]) {
    await assert.rejects(renderDiagram(parent, mermaid(bad)))
    assert.equal(parent.children[0],old)
  }
  await assert.rejects(renderDiagram(parent,{type:'html',source:'abc'}))
})

test('多种图表可以同时排版，局部主题及样式不会覆盖宿主', async t => {
  const {doc} = host(t)
  const sources = [
    '%% 说明\ngraph TD\nE[日出<br/>清晨]-->F[日落]',
    'stateDiagram-v2\n[*] --> Idle\nIdle --> Done\nDone --> [*]',
    'classDiagram\nclass Entry\nclass Note\nNote --> Entry',
    'pie title 分布\n "记录": 45\n "归档": 55',
  ]
  const views = sources.map(() => doc.createElement('div'))
  await Promise.all(views.map((view,i)=>renderDiagram(view,mermaid(sources[i]))))
  const ids = new Set()
  for (const view of views) {
    const svg = view.children[0].children[0]
    ids.add(svg.getAttribute('id'))
    assert.equal(svg.getAttribute('style'),null)
    assert.equal(svg.getAttribute('class'),'rc-diagram-svg')
    assert.ok(svg.children.every(node => node.getAttribute('class') === null))
  }
  assert.equal(ids.size, views.length)
})

test('挂载前仅保留绘图属性和同一 SVG 内的渐变引用', async t => {
  const {parent,doc} = host(t)
  doc.transform = svg => {
    const def = doc.createElementNS(ns, 'linearGradient')
    def.setAttribute('id','gradient')
    const rect = doc.createElementNS(ns, 'rect')
    rect.setAttribute('class','rc-popup')
    rect.setAttribute('fill','url(#gradient)')
    rect.setAttribute('onclick','bad')
    rect.setAttribute('style','bad')
    rect.setAttribute('href','outside')
    svg.append(def,rect,doc.createElementNS(ns,'foreignObject'))
  }
  const src = mermaid('flowchart LR\nA-->B')
  await renderDiagram(parent,src)
  const svg = parent.children[0].children[0]
  const [def,rect] = svg.children.slice(-2)
  assert.equal(rect.localName,'rect')
  assert.notEqual(def.getAttribute('id'),'gradient')
  assert.deepEqual(rect.attributes,[{name:'fill',value:'url(#'+def.getAttribute('id')+')'}])
  doc.transform = svg => svg.setAttribute('fill','url(https://example.invalid)')
  await assert.rejects(renderDiagram(parent,src),/外部绘制资源/)
})
