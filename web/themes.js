/**
 * Rune Canvas 统一配色主题注册表（Web / Obsidian 插件单一真相源，与 Rust 桌面端保持 1:1 映射）。
 * - 除 `default`（跟随宿主默认 / 经典森绿）外，每套主题均内置亮色与暗色双态表面变量及和谐 6 色盘。
 * - 切换主题仅影响渲染层，绝不改写 JSON Canvas 源文件中的 "1"–"6" 预设色号。
 */
export const DEFAULT_PALETTE = Object.freeze([
  '#d45151', '#dc8746', '#c69b29', '#43916c', '#348eaf', '#8a64c1',
])

export const THEMES = Object.freeze([
  Object.freeze({
    id: 'default',
    name: '默认跟随',
    desc: 'Obsidian 下继承当前外观，独立端为经典森绿',
    palette: DEFAULT_PALETTE,
    light: Object.freeze({
      paper: '#f6f7f4', card: '#ffffff', ink: '#213130', dim: '#6c7976',
      accent: '#22675e', accentHover: '#1a544e', line: '#dadfdb', hover: '#e9f0ed', dot: '#bdc9c4',
    }),
    dark: Object.freeze({
      paper: '#1a1f1e', card: '#232928', ink: '#e7efec', dim: '#9aa9a4',
      accent: '#4eb8a3', accentHover: '#3fa18e', line: '#394442', hover: '#2f3a38', dot: '#556662',
    }),
  }),
  Object.freeze({
    id: 'parchment',
    name: '羊皮暖纸',
    desc: '护眼温润暖纸与复古手账配色',
    palette: Object.freeze(['#c7564b', '#d48244', '#c59c36', '#5f8d58', '#4c7f99', '#8c668f']),
    light: Object.freeze({
      paper: '#f5efe4', card: '#fffdf8', ink: '#30261e', dim: '#78695a',
      accent: '#a65b3d', accentHover: '#8d4a30', line: '#e2d7c5', hover: '#efe6d8', dot: '#c8baa4',
    }),
    dark: Object.freeze({
      paper: '#1e1a16', card: '#29231d', ink: '#f0e7da', dim: '#a89988',
      accent: '#d98d66', accentHover: '#c57952', line: '#3f362d', hover: '#342c24', dot: '#5e5144',
    }),
  }),
  Object.freeze({
    id: 'morandi',
    name: '柔雾莫兰迪',
    desc: '低饱和柔雾高级灰与柔和分支色',
    palette: Object.freeze(['#c87d7d', '#cfa07a', '#ccb87c', '#7fa68a', '#7498b3', '#9d8bb3']),
    light: Object.freeze({
      paper: '#f1f0ed', card: '#faf9f7', ink: '#323539', dim: '#757a80',
      accent: '#5b7689', accentHover: '#496274', line: '#dedcd7', hover: '#e7e8ea', dot: '#c2c0ba',
    }),
    dark: Object.freeze({
      paper: '#1e2023', card: '#272a2e', ink: '#e6e7ea', dim: '#979ca3',
      accent: '#769ab3', accentHover: '#6387a0', line: '#3a3e44', hover: '#31353b', dot: '#585d66',
    }),
  }),
  Object.freeze({
    id: 'nord',
    name: '北欧霜雪',
    desc: '极地霜雪白与 Nord 极夜极光色',
    palette: Object.freeze(['#bf616a', '#d08770', '#d8b263', '#81a970', '#5e81ac', '#b48ead']),
    light: Object.freeze({
      paper: '#eceff4', card: '#f8fafc', ink: '#2e3440', dim: '#647082',
      accent: '#5e81ac', accentHover: '#4c6f99', line: '#d8dee9', hover: '#e5e9f0', dot: '#b6c0d0',
    }),
    dark: Object.freeze({
      paper: '#242933', card: '#2e3440', ink: '#eceff4', dim: '#a5b1c2',
      accent: '#6faec2', accentHover: '#5b9db2', line: '#434c5e', hover: '#3b4252', dot: '#5c687e',
    }),
  }),
  Object.freeze({
    id: 'blueprint',
    name: '工程蓝图',
    desc: '制图浅蓝 / 经典深蓝工程架构风',
    palette: Object.freeze(['#e05263', '#eb8a3e', '#d9a426', '#2ea885', '#3b82f6', '#8b5cf6']),
    light: Object.freeze({
      paper: '#edf3fb', card: '#ffffff', ink: '#1a2b45', dim: '#5c7191',
      accent: '#2563eb', accentHover: '#1d4ed8', line: '#cfe0f5', hover: '#e2ecf9', dot: '#a7c2e4',
    }),
    dark: Object.freeze({
      paper: '#122036', card: '#182b47', ink: '#e8f1ff', dim: '#93aed1',
      accent: '#4a98f7', accentHover: '#3584e4', line: '#2a446b', hover: '#213757', dot: '#416394',
    }),
  }),
  Object.freeze({
    id: 'botanical',
    name: '抹茶森语',
    desc: '淡苔绿自然底与植物森林色系',
    palette: Object.freeze(['#cc5c5c', '#d98952', '#c8a33a', '#4b9968', '#3c8f96', '#846cb8']),
    light: Object.freeze({
      paper: '#eef4ef', card: '#fafdfb', ink: '#1f3327', dim: '#5e7667',
      accent: '#3b7a57', accentHover: '#2e6446', line: '#d3e2d7', hover: '#e3eee6', dot: '#aec4b5',
    }),
    dark: Object.freeze({
      paper: '#15201b', card: '#1d2c24', ink: '#e3efe8', dim: '#91a89a',
      accent: '#54b07f', accentHover: '#439c6d', line: '#2e4438', hover: '#26392f', dot: '#476656',
    }),
  }),
  Object.freeze({
    id: 'sakura',
    name: '樱花绯雪',
    desc: '轻盈绯樱暖粉与和风柔和配色',
    palette: Object.freeze(['#d96277', '#e09168', '#d4b157', '#6da682', '#6498c4', '#a67cc7']),
    light: Object.freeze({
      paper: '#faf2f5', card: '#fffcfd', ink: '#3b262d', dim: '#856a73',
      accent: '#c85577', accentHover: '#ad4162', line: '#ecd8df', hover: '#f5e6eb', dot: '#d4b5c0',
    }),
    dark: Object.freeze({
      paper: '#22181c', card: '#2d2026', ink: '#f7e8ed', dim: '#b395a0',
      accent: '#dc7191', accentHover: '#c95c7d', line: '#46333b', hover: '#3a2930', dot: '#674d58',
    }),
  }),
  Object.freeze({
    id: 'minimal',
    name: '极简墨白',
    desc: '极致纯净中性灰白与克制高对比',
    palette: Object.freeze(['#dc4c4c', '#e0823d', '#ca9a24', '#38986b', '#3680d6', '#875fd1']),
    light: Object.freeze({
      paper: '#f4f4f5', card: '#ffffff', ink: '#18181b', dim: '#71717a',
      accent: '#27272a', accentHover: '#111113', line: '#e4e4e7', hover: '#ebebee', dot: '#c4c4cc',
    }),
    dark: Object.freeze({
      paper: '#111113', card: '#1b1b1e', ink: '#f4f4f5', dim: '#a1a1aa',
      accent: '#5b6ee1', accentHover: '#4c5fd1', line: '#2e2e33', hover: '#26262a', dot: '#52525b',
    }),
  }),
])

const BY_ID = new Map(THEMES.map(t => [t.id, t]))
export const THEME_IDS = Object.freeze(THEMES.map(t => t.id))

export function normalizeTheme(raw, fallback = 'default') {
  if (typeof raw === 'string' && BY_ID.has(raw)) return raw
  return BY_ID.has(fallback) ? fallback : 'default'
}

export function getTheme(id) {
  return BY_ID.get(normalizeTheme(id)) || THEMES[0]
}

export function resolveThemeId(boardTheme, prefTheme) {
  if (typeof boardTheme === 'string' && BY_ID.has(boardTheme)) return boardTheme
  return normalizeTheme(prefTheme, 'default')
}

export function themePalette(id) {
  return getTheme(id).palette
}

export function themeTokens(id, dark = false) {
  const theme = getTheme(id)
  return dark ? theme.dark : theme.light
}

const CSS_VAR_KEYS = [
  ['paper', '--rc-paper'],
  ['card', '--rc-card'],
  ['ink', '--rc-ink'],
  ['dim', '--rc-dim'],
  ['accent', '--rc-accent'],
  ['accentHover', '--rc-accent-hover'],
  ['line', '--rc-line'],
  ['hover', '--rc-hover'],
  ['dot', '--rc-dot'],
]

/**
 * 将生效主题写入画布根元素：
 * - `default` 时清除行内变量覆盖，100% 回归 Obsidian 宿主主题或默认森绿样式；
 * - 自定义主题时设置 `data-rc-theme` 并写入高优先级行内 `--rc-*` 变量，自动联动全部浮层面板。
 */
export function applyThemeToRoot(root, id, dark = false) {
  if (!root) return
  const themeId = normalizeTheme(id)
  if (themeId === 'default') {
    root.removeAttribute?.('data-rc-theme')
    if (root.dataset) delete root.dataset.rcTheme
    for (const [, cssVar] of CSS_VAR_KEYS) root.style?.removeProperty?.(cssVar)
    return
  }
  root.setAttribute?.('data-rc-theme', themeId)
  if (root.dataset) root.dataset.rcTheme = themeId
  const tokens = themeTokens(themeId, dark)
  for (const [key, cssVar] of CSS_VAR_KEYS) {
    if (tokens[key]) root.style?.setProperty?.(cssVar, tokens[key])
  }
}
