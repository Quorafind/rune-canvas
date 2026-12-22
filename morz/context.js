let currentContext = null;

/** 供打包别名的渲染器读取当前激活的 Morz 插件上下文；停用时置空。 */
export function setMorzContext(ctx) {
  currentContext = ctx ?? null;
}

export function getMorzContext() {
  return currentContext;
}

/** 每次调用实时走 ctx.i18n.t，不在模块顶层缓存界面语言。 */
export function tr(ctx, key, en, zh) {
  const api = ctx ?? currentContext;
  if (typeof api?.i18n?.t === "function") {
    return api.i18n.t(key, { en, zh });
  }
  const lang = typeof api?.i18n?.language === "function" ? String(api.i18n.language() || "") : "";
  return lang.toLowerCase().startsWith("zh") ? zh : en;
}
