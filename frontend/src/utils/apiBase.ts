/**
 * V4.4：同一份 H5 同时挂在 zhixing.leileigwl.cn 与 study.leileigwl.cn（两个站点的 Nginx 都把 /api 反代到同一个 V4 后端）。
 * 构建时的 API 基址只能写一个域名；页面在另一个域名上打开时改走「当前域名 + 同一路径」，
 * 请求保持同源（不依赖 CORS 预检，体验 / 登录态也各自留在本域的 localStorage 里）。
 * 只对白名单里的域名生效；本地调试、小程序、其他域名一律用构建时的基址。
 */
export const SAME_ORIGIN_API_HOSTS = ['zhixing.leileigwl.cn', 'study.leileigwl.cn'] as const

interface LocationLike {
  protocol: string
  hostname: string
  origin: string
}

export function runtimeApiBase(base: string, loc: LocationLike | null | undefined): string {
  if (!loc || loc.protocol !== 'https:') return base
  if (!(SAME_ORIGIN_API_HOSTS as readonly string[]).includes(loc.hostname)) return base
  let parsed: URL
  try {
    parsed = new URL(base)
  } catch {
    return base
  }
  if (parsed.hostname === loc.hostname) return base
  if (!(SAME_ORIGIN_API_HOSTS as readonly string[]).includes(parsed.hostname)) return base
  return `${loc.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

/** 当前运行环境下的 API 基址（H5 才看 window.location） */
export function resolveApiBase(base: string): string {
  if (process.env.TARO_ENV !== 'h5' || typeof window === 'undefined') return base
  return runtimeApiBase(base, window.location)
}
