/**
 * V4.2 动效开关（纯函数，H5 / weapp / 测试共用）。
 *
 * 关动效的情况：非 H5（小程序没有 DOM 动画层）、系统「减少动态效果」（最优先）、
 * 自动化浏览器（Playwright / WebDriver 下 navigator.webdriver = true，E2E 要稳定），
 * 或 localStorage.zx_motion = 'off'。localStorage.zx_motion = 'on' 强制打开（录动效帧序列时用）。
 */
export const MOTION_FLAG_KEY = 'zx_motion'

type MotionWindow = {
  localStorage?: Pick<Storage, 'getItem'>
  navigator?: { webdriver?: boolean }
  matchMedia?: (query: string) => { matches: boolean }
}

function readFlag(win: MotionWindow): string | null {
  try {
    return win.localStorage?.getItem(MOTION_FLAG_KEY) ?? null
  } catch {
    return null
  }
}

export function motionDisabled(
  win: MotionWindow | null | undefined = typeof window !== 'undefined' ? (window as unknown as MotionWindow) : undefined,
  platform: string | undefined = process.env.TARO_ENV,
): boolean {
  if (platform !== 'h5' || !win) return true
  const flag = readFlag(win)
  if (flag === 'off') return true
  try {
    // 系统「减少动态效果」永远优先，zx_motion=on 也压不过
    if (win.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true
  } catch {
    /* 老浏览器没有 matchMedia：按可以动处理 */
  }
  if (flag === 'on') return false
  return !!win.navigator?.webdriver
}

/** 第 i 个元素的入场延迟（毫秒）：每个 step 毫秒错开，超过 cap 个之后不再加长，长列表不会越等越久 */
export function staggerDelay(index: number, step = 40, cap = 8): number {
  return Math.max(0, Math.min(index, cap)) * step
}

/** 进度百分比 → scaleX（0~1），非法值按 0 */
export function progressScale(percent: number): number {
  if (!Number.isFinite(percent)) return 0
  return Math.max(0, Math.min(100, percent)) / 100
}

/** 不参与入场动画的子元素：fixed / sticky（Dock、侧栏、底部按钮条）或显式标了 zx-motion-skip 的 */
export function shouldAnimateChild(el: Element, position: string): boolean {
  if (position === 'fixed' || position === 'sticky') return false
  if (el.classList.contains('zx-motion-skip')) return false
  return true
}
