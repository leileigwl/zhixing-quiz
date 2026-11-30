/**
 * 面包屑 / 返回（V4.1 polish，V4.2 重写导航规则）：所有子页面顶部同一套「‹ 学习集 › 某学习集 › 某章」。
 * 纯函数决定点了之后怎么走，原则是「页面栈 / 浏览器历史只减不增」：
 * - 目标页已经在页面栈里（同路由、同参数；Tab 页只看路由）→ navigateBack 回去（浏览器历史同步弹出，
 *   之后按系统返回键不会回到刚离开的页面，也不会原地打转）；
 * - 目标是 Tab 页但不在栈里（分享链接 / 刷新后直接打开）→ switchTab；
 * - 其他不在栈里的上级页 → redirectTo 替换当前页（不再 navigateTo 往上摞一层）。
 *
 * V4.2 修复：Taro H5 的 getCurrentPages() 里 options 不带 query，参数只在 path 的 ?a=b 里；
 * 之前按 options 比较永远对不上，「回到目录」于是又 navigateTo 了一层，返回键要按很多次。
 */
export interface Crumb {
  label: string
  /** 目标页面，如 /pages/set-detail/index?setId=x；当前页（最后一项）不传 */
  url?: string
  /** 目标是 Tab 页 */
  tab?: boolean
}

export interface StackPage {
  route: string
  params?: Record<string, string | undefined>
}

export type CrumbNav = { kind: 'tab'; url: string } | { kind: 'back'; delta: number } | { kind: 'replace'; url: string }

function splitUrl(url: string): { path: string; params: Record<string, string> } {
  const [rawPath, query = ''] = url.split('?')
  const params: Record<string, string> = {}
  for (const pair of query.split('&').filter(Boolean)) {
    const [k, v = ''] = pair.split('=')
    try {
      params[k] = decodeURIComponent(v)
    } catch {
      params[k] = v
    }
  }
  return { path: rawPath.replace(/^\/+/, ''), params }
}

export function samePage(url: string, page: StackPage): boolean {
  const target = splitUrl(url)
  if (target.path !== page.route.replace(/^\/+/, '').split('?')[0]) return false
  const params = page.params || {}
  return Object.entries(target.params).every(([k, v]) => params[k] === v)
}

function routeOf(path: string): string {
  return path.replace(/^\/+/, '').split('?')[0]
}

/** stack：当前页面栈（最后一项是当前页） */
export function crumbNav(target: Crumb, stack: StackPage[]): CrumbNav | null {
  if (!target.url) return null
  const targetRoute = routeOf(target.url)
  for (let i = stack.length - 2; i >= 0; i -= 1) {
    const hit = target.tab ? routeOf(stack[i].route) === targetRoute : samePage(target.url, stack[i])
    if (hit) return { kind: 'back', delta: stack.length - 1 - i }
  }
  if (target.tab) return { kind: 'tab', url: target.url }
  return { kind: 'replace', url: target.url }
}

/** Taro 页面对象 → StackPage：H5 的参数在 path 的 query 里，小程序在 options 里，两边合并 */
export function toStackPage(page: { route?: string; path?: string; options?: Record<string, string>; $taroParams?: Record<string, string> }): StackPage {
  const raw = page.path || page.route || ''
  const { path, params } = splitUrl(raw.startsWith('/') ? raw : `/${raw}`)
  return {
    route: page.route ? routeOf(page.route) : path,
    params: { ...params, ...(page.$taroParams || {}), ...(page.options || {}) },
  }
}

/** 「‹ 返回」指向的上一级：最后一个可点的面包屑 */
export function parentCrumb(items: Crumb[]): Crumb | null {
  for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].url) return items[i]
  return null
}
