import mermaid from 'mermaid'

/** 独立 Web 与 Node 单元测试使用内置打包的 Mermaid 13。 */
export async function renderMermaidSvg(id, source, dark, limits, font) {
  return mermaid.render(id, source, {
    config: {
      startOnLoad: false,
      securityLevel: 'stricter',
      linkSchemes: [],
      imageLabels: false,
      limits,
      deterministic: true,
      fontFamily: font,
      output: { cssVariables: false, dataAst: false },
      theme: dark ? 'dark' : 'base',
      ...(!dark && {
        themeVariables: {
          primaryColor: '#e4f1ec',
          primaryTextColor: '#213130',
          primaryBorderColor: '#4a8178',
          lineColor: '#397469',
          secondaryColor: '#fff0dc',
          tertiaryColor: '#f3f7f5',
          noteBkgColor: '#fff2de',
          noteTextColor: '#4b4238',
          noteBorderColor: '#c59059',
        },
      }),
    },
  })
}
