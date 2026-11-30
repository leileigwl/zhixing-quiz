/**
 * V4.2 动效层（H5 实现，motion / framer-motion）。小程序走同目录 index.tsx 的静态替身（Taro 多端文件按平台挑选）。
 *
 * 约定：
 * - 只动 transform / opacity；系统「减少动态效果」或自动化浏览器（E2E）下全部关掉（见 env.ts）。
 * - LazyMotion + domAnimation（只加载动画特性，不加载布局 / 拖拽；domAnimation 异步 chunk 懒加载），MotionConfig reducedMotion="user"。
 * - 页面进场 / 列表错开用原生 WAAPI（element.animate，fill: backwards）：动画结束或被打断时不在元素上留任何内联样式，
 *   元素永远回到 CSS 本来的样子——不会重演「返回后上一页空白」那类卡在 opacity:0 的问题，也不覆盖按压态的 transform。
 */
import { useEffect, useRef, useState, type PropsWithChildren, type RefObject } from 'react'
import { LazyMotion, MotionConfig, spring, useMotionValue, useReducedMotion, useSpring, useTransform } from 'motion/react'
// m 组件从 motion/react-m 单独引：从 motion/react 主入口引 m 时 webpack 摇不掉整套 motion 组件（实测 +20KB gz）
import * as m from 'motion/react-m'
import { animate } from 'motion/mini'
import { motionDisabled, progressScale, shouldAnimateChild, staggerDelay } from './env'

const EASE_OUT = 'cubic-bezier(0.2, 0.7, 0.3, 1)'

function enterEach(els: HTMLElement[], opts: { rise: number; duration: number; step: number; cap: number }) {
  els.forEach((el, i) => {
    if (typeof el.animate !== 'function') return
    el.animate(
      [
        { opacity: 0, transform: `translateY(${opts.rise}px)` },
        { opacity: 1, transform: 'none' },
      ],
      { duration: opts.duration, delay: staggerDelay(i, opts.step, opts.cap), easing: EASE_OUT, fill: 'backwards' },
    )
  })
}

function animatableChildren(root: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = []
  for (const child of Array.from(root.children)) {
    const el = child as HTMLElement
    const position = typeof getComputedStyle === 'function' ? getComputedStyle(el).position : ''
    if (shouldAnimateChild(el, position)) out.push(el)
  }
  return out
}

const loadFeatures = () => import('./features').then((mod) => mod.default)

/** 根组件：动效特性懒加载 + 跟随系统减少动态；挂上 Taro 弹窗 / 轻提示的弹簧进场 */
export function MotionRoot({ children }: PropsWithChildren) {
  const [disabled] = useState(() => motionDisabled())
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    document.documentElement.classList.toggle('zx-no-motion', disabled)
    if (disabled) return undefined
    return installOverlaySpring()
  }, [disabled])
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig reducedMotion={disabled ? 'always' : 'user'}>{children}</MotionConfig>
    </LazyMotion>
  )
}

/**
 * 页面进场：页面根节点的直接子元素淡入 + 上移 8px（200ms，前几个轻微错开 = 首屏列表的错开）。
 * ready=false 时先显示静止的骨架，数据第一次到了再播；只播一次，返回 / 切 Tab 回来不重播。
 */
export function usePageEnter<T extends HTMLElement = HTMLElement>(ready = true): RefObject<T> {
  const ref = useRef<T>(null)
  const played = useRef(false)
  useEffect(() => {
    if (!ready || played.current) return
    played.current = true
    const root = ref.current
    if (!root || motionDisabled()) return
    enterEach(animatableChildren(root), { rise: 8, duration: 200, step: 30, cap: 6 })
  }, [ready])
  return ref
}

/** 列表首次有数据时，子项依次淡入上移（每项错开 40ms，最多错开 8 项）；之后刷新数据不再重播 */
export function useStaggerIn<T extends HTMLElement = HTMLElement>(ready: boolean): RefObject<T> {
  const ref = useRef<T>(null)
  const played = useRef(false)
  useEffect(() => {
    if (!ready || played.current) return
    played.current = true
    const root = ref.current
    if (!root || motionDisabled()) return
    enterEach(animatableChildren(root), { rise: 10, duration: 220, step: 40, cap: 8 })
  }, [ready])
  return ref
}

/** 分数从 0 数到目标值（无回弹的弹簧，约 0.8s）；读屏直接读最终值 */
export function CountUp({ value, suffix = '', className }: { value: number; suffix?: string; className?: string }) {
  const reduce = useReducedMotion()
  const [off] = useState(() => motionDisabled())
  const still = off || !!reduce
  const target = useMotionValue(still ? value : 0)
  const spring = useSpring(target, { stiffness: 90, damping: 22, restDelta: 0.5 })
  const text = useTransform(spring, (v) => `${Math.round(v)}${suffix}`)
  useEffect(() => {
    target.set(value)
  }, [target, value])
  if (still) {
    return <span className={className}>{`${value}${suffix}`}</span>
  }
  return (
    <m.span className={className} aria-label={`${value}${suffix}`}>
      {text}
    </m.span>
  )
}

/** 进度条填充：宽度恒 100%，用 scaleX 表示进度（只动 transform），首次从 0 长出来，之后数值变化平滑过渡 */
export function ProgressFill({ percent, className }: { percent: number; className?: string }) {
  return (
    <m.div
      className={className}
      style={{ width: '100%', originX: 0 }}
      initial={{ scaleX: 0 }}
      animate={{ scaleX: progressScale(percent) }}
      transition={{ duration: 0.6, ease: [0.2, 0.7, 0.3, 1] }}
    />
  )
}

/**
 * Dock 选中底：每个 Tab 页各有一个 Dock 实例，切 Tab 时新实例挂载。
 * 点 Tab 的那一刻（noteDockSwitch）记下各 Tab 的位置和从哪个 Tab 来；新实例的白色圆底从上一个 Tab 的位置滑到当前 Tab（弹簧），
 * 视觉上是同一个底在滑动。1 秒内同一目标的重复挂载复用同一起点；直接打开 / 浏览器返回切 Tab 不滑。
 */
let pendingSlide: { from: number; to: number; offsets: number[]; at: number } | null = null

export function noteDockSwitch(fromIndex: number, toIndex: number) {
  if (typeof document === 'undefined' || fromIndex === toIndex) return
  const pill = Array.from(document.querySelectorAll<HTMLElement>('.zx-dock-pill')).find((el) => el.getClientRects().length)
  if (!pill) return
  const offsets = (Array.from(pill.children) as HTMLElement[]).filter((el) => el.classList.contains('zx-dock-tab')).map((el) => el.offsetLeft)
  pendingSlide = { from: fromIndex, to: toIndex, offsets, at: Date.now() }
}

function slideOffset(activeIndex: number): number {
  const p = pendingSlide
  if (!p || p.to !== activeIndex || Date.now() - p.at > 1000) return 0
  const a = p.offsets[p.from]
  const b = p.offsets[p.to]
  return typeof a === 'number' && typeof b === 'number' ? a - b : 0
}

export function DockIndicator({ activeIndex }: { activeIndex: number }) {
  const [from] = useState(() => slideOffset(activeIndex))
  return (
    <m.div
      className='zx-dock-indicator'
      aria-hidden
      initial={from ? { x: from } : false}
      animate={{ x: 0 }}
      transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.9 }}
    />
  )
}

/** 测试用：清掉 Dock 位置记忆 */
export function __resetDockMemory() {
  pendingSlide = null
}

/**
 * Taro.showModal / showToast 是 Taro 自己插进 body 的 DOM（居中靠 transform: translate(-50%,-50%)），
 * 这里观察它们出现，给内容框加一个轻微的弹簧放大进场（保留原有的居中位移）。
 */
const OVERLAY_CENTER = 'translate(-50%, -50%)'

function springIn(el: HTMLElement | null) {
  if (!el || typeof el.animate !== 'function') return
  animate(
    el,
    { opacity: [0, 1], transform: [`${OVERLAY_CENTER} scale(0.9)`, `${OVERLAY_CENTER} scale(1)`] },
    { type: spring, stiffness: 460, damping: 30 },
  )
}

function overlayContent(wrapper: HTMLElement): HTMLElement | null {
  if (wrapper.classList.contains('taro__modal')) return wrapper.querySelector<HTMLElement>('.taro-modal__content')
  if (wrapper.classList.contains('taro__toast')) {
    // toast 内容框是第二个子元素（第一个是遮罩）
    return (wrapper.children[1] as HTMLElement | undefined) ?? null
  }
  return null
}

export function installOverlaySpring(): () => void {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => undefined
  const shown = new WeakMap<HTMLElement, boolean>()
  const visible = (el: HTMLElement) => el.style.display !== 'none'
  const watch = (wrapper: HTMLElement) => {
    shown.set(wrapper, visible(wrapper))
    if (visible(wrapper)) springIn(overlayContent(wrapper))
    // Taro 复用同一个节点再次弹出时只改 display，跟着再播一次
    const attrObserver = new MutationObserver(() => {
      const now = visible(wrapper)
      if (now && !shown.get(wrapper)) springIn(overlayContent(wrapper))
      shown.set(wrapper, now)
    })
    attrObserver.observe(wrapper, { attributes: true, attributeFilter: ['style'] })
  }
  const bodyObserver = new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach((node) => {
        if (node instanceof HTMLElement && (node.classList.contains('taro__modal') || node.classList.contains('taro__toast'))) {
          watch(node)
        }
      })
    }
  })
  bodyObserver.observe(document.body, { childList: true })
  return () => bodyObserver.disconnect()
}
