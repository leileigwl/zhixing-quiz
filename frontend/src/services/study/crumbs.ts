/**
 * 面包屑 / 返回（V4.1 polish）：学习集详情、章节工作台、复盘页顶部统一用同一套「‹ 学习集 › 某学习集 › 某章」。
 * 纯函数决定点了之后怎么走：
 * - Tab 页（学习集）→ switchTab；
 * - 页面栈里正好有这一页（同路由、同参数）→ navigateBack 回去，不在栈上越摞越深；
 * - 否则（分享链接 / 刷新后直接打开）→ navigateTo 新开。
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

export type CrumbNav = { kind: 'tab'; url: string } | { kind: 'back'; delta: number } | { kind: 'go'; url: string }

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

/** stack：当前页面栈（最后一项是当前页） */
export function crumbNav(target: Crumb, stack: StackPage[]): CrumbNav | null {
  if (!target.url) return null
  if (target.tab) return { kind: 'tab', url: target.url }
  for (let i = stack.length - 2; i >= 0; i -= 1) {
    if (samePage(target.url, stack[i])) return { kind: 'back', delta: stack.length - 1 - i }
  }
  return { kind: 'go', url: target.url }
}

/** 「‹ 返回」指向的上一级：最后一个可点的面包屑 */
export function parentCrumb(items: Crumb[]): Crumb | null {
  for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].url) return items[i]
  return null
}
