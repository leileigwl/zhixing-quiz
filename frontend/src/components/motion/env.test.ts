import { describe, expect, it } from 'vitest'
import { motionDisabled, progressScale, shouldAnimateChild, staggerDelay } from './env'

const win = (opts: { flag?: string | null; webdriver?: boolean; reduce?: boolean; throws?: boolean } = {}) => ({
  localStorage: {
    getItem: () => {
      if (opts.throws) throw new Error('blocked')
      return opts.flag ?? null
    },
  },
  navigator: { webdriver: opts.webdriver },
  matchMedia: () => ({ matches: !!opts.reduce }),
})

describe('motionDisabled', () => {
  it('H5 普通浏览器：开', () => {
    expect(motionDisabled(win(), 'h5')).toBe(false)
  })
  it('小程序 / 没有 window：关', () => {
    expect(motionDisabled(win(), 'weapp')).toBe(true)
    expect(motionDisabled(null, 'h5')).toBe(true)
  })
  it('系统减少动态效果：关，zx_motion=on 也压不过', () => {
    expect(motionDisabled(win({ reduce: true }), 'h5')).toBe(true)
    expect(motionDisabled(win({ reduce: true, flag: 'on' }), 'h5')).toBe(true)
  })
  it('自动化浏览器（E2E）：关；zx_motion=on 可强制打开（录帧序列）', () => {
    expect(motionDisabled(win({ webdriver: true }), 'h5')).toBe(true)
    expect(motionDisabled(win({ webdriver: true, flag: 'on' }), 'h5')).toBe(false)
  })
  it('zx_motion=off 手动关；localStorage 不可用时按默认', () => {
    expect(motionDisabled(win({ flag: 'off' }), 'h5')).toBe(true)
    expect(motionDisabled(win({ throws: true }), 'h5')).toBe(false)
  })
  it('没有 matchMedia 的老浏览器按可以动处理', () => {
    expect(motionDisabled({ navigator: {} }, 'h5')).toBe(false)
    expect(
      motionDisabled(
        {
          matchMedia: () => {
            throw new Error('x')
          },
        },
        'h5',
      ),
    ).toBe(false)
  })
})

describe('staggerDelay / progressScale / shouldAnimateChild', () => {
  it('错开延迟封顶，负数按 0', () => {
    expect(staggerDelay(0)).toBe(0)
    expect(staggerDelay(3)).toBe(120)
    expect(staggerDelay(30)).toBe(320)
    expect(staggerDelay(-2)).toBe(0)
    expect(staggerDelay(5, 30, 2)).toBe(60)
  })
  it('进度换成 0~1 的 scaleX', () => {
    expect(progressScale(50)).toBe(0.5)
    expect(progressScale(140)).toBe(1)
    expect(progressScale(-5)).toBe(0)
    expect(progressScale(Number.NaN)).toBe(0)
  })
  it('fixed / sticky / 标了 zx-motion-skip 的子元素不参与入场', () => {
    const el = document.createElement('div')
    expect(shouldAnimateChild(el, 'static')).toBe(true)
    expect(shouldAnimateChild(el, 'fixed')).toBe(false)
    expect(shouldAnimateChild(el, 'sticky')).toBe(false)
    el.classList.add('zx-motion-skip')
    expect(shouldAnimateChild(el, 'relative')).toBe(false)
  })
})
