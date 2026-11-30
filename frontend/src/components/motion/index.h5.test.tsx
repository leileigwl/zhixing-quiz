import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { useState } from 'react'
import {
  CountUp,
  DockIndicator,
  MotionRoot,
  ProgressFill,
  __resetDockMemory,
  installOverlaySpring,
  noteDockSwitch,
  usePageEnter,
  useStaggerIn,
} from './index.h5'
import * as Fallback from './index'

let animateSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  animateSpy = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }))
  ;(HTMLElement.prototype as unknown as { animate: unknown }).animate = animateSpy
  window.localStorage.removeItem('zx_motion')
  __resetDockMemory()
})

afterEach(() => {
  delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  document.documentElement.classList.remove('zx-no-motion')
})

function Page({ ready }: { ready: boolean }) {
  const ref = usePageEnter<HTMLDivElement>(ready)
  return (
    <div ref={ref}>
      <div className='head'>标题</div>
      <div className='card'>卡片</div>
      <div className='zx-motion-skip'>Dock</div>
    </div>
  )
}

describe('usePageEnter', () => {
  it('数据到了才播，只动非 fixed / 非 skip 的子元素，fill: backwards 不留内联样式', () => {
    const { rerender } = render(<Page ready={false} />)
    expect(animateSpy).not.toHaveBeenCalled()
    rerender(<Page ready />)
    expect(animateSpy).toHaveBeenCalledTimes(2)
    const [keyframes, opts] = animateSpy.mock.calls[0] as [Keyframe[], KeyframeAnimationOptions]
    expect(keyframes[0]).toMatchObject({ opacity: 0, transform: 'translateY(8px)' })
    expect(keyframes[1]).toMatchObject({ opacity: 1, transform: 'none' })
    expect(opts).toMatchObject({ duration: 200, fill: 'backwards' })
    expect((animateSpy.mock.calls[1][1] as KeyframeAnimationOptions).delay).toBe(30)
    // 再渲染（返回页面 / 刷新数据）不重播
    rerender(<Page ready={false} />)
    rerender(<Page ready />)
    expect(animateSpy).toHaveBeenCalledTimes(2)
  })

  it('关动效（zx_motion=off）时什么都不播', () => {
    window.localStorage.setItem('zx_motion', 'off')
    render(<Page ready />)
    expect(animateSpy).not.toHaveBeenCalled()
  })
})

function List() {
  const [items, setItems] = useState<string[] | null>(null)
  const ref = useStaggerIn<HTMLDivElement>(items !== null)
  return (
    <>
      <button onClick={() => setItems(['a', 'b', 'c'])}>load</button>
      <button onClick={() => setItems(['a', 'b', 'c', 'd'])}>reload</button>
      <div ref={ref}>{(items || []).map((i) => <div key={i}>{i}</div>)}</div>
    </>
  )
}

describe('useStaggerIn', () => {
  it('首次有数据时逐项错开 40ms，之后刷新不重播', () => {
    render(<List />)
    act(() => screen.getByText('load').click())
    expect(animateSpy).toHaveBeenCalledTimes(3)
    expect((animateSpy.mock.calls[2][1] as KeyframeAnimationOptions).delay).toBe(80)
    act(() => screen.getByText('reload').click())
    expect(animateSpy).toHaveBeenCalledTimes(3)
  })
})

describe('MotionRoot / CountUp / ProgressFill / DockIndicator', () => {
  it('CountUp：读屏拿到最终分数', () => {
    render(
      <MotionRoot>
        <CountUp className='wb-big' value={75} suffix='%' />
      </MotionRoot>,
    )
    expect(screen.getByLabelText('75%')).toBeTruthy()
  })

  it('CountUp：关动效时直接显示最终值；MotionRoot 给 html 打上 zx-no-motion', () => {
    window.localStorage.setItem('zx_motion', 'off')
    render(
      <MotionRoot>
        <CountUp value={60} suffix='%' />
      </MotionRoot>,
    )
    expect(screen.getByText('60%')).toBeTruthy()
    expect(document.documentElement.classList.contains('zx-no-motion')).toBe(true)
  })

  it('ProgressFill：宽度恒 100%，以 scaleX 从左侧长出', () => {
    const { container } = render(
      <MotionRoot>
        <ProgressFill className='fill' percent={40} />
      </MotionRoot>,
    )
    const fill = container.querySelector('.fill') as HTMLElement
    expect(fill.style.width).toBe('100%')
    expect(fill.style.transform).toContain('scaleX(0)')
  })

  it('DockIndicator：点 Tab 时记下位置，新 Dock 的选中底从上一个 Tab 滑过来；过期 / 别的目标不滑', () => {
    const offsets = [10, 110, 210]
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      const row = this.parentElement
      return row ? offsets[Array.from(row.children).indexOf(this)] ?? 0 : 0
    })
    const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(() => [{}] as unknown as DOMRectList)
    const pill = document.createElement('div')
    pill.className = 'zx-dock-pill'
    for (let i = 0; i < 3; i += 1) {
      const t = document.createElement('div')
      t.className = 'zx-dock-tab'
      pill.appendChild(t)
    }
    document.body.appendChild(pill)
    noteDockSwitch(0, 2)
    pill.remove()
    const moved = render(
      <MotionRoot>
        <DockIndicator activeIndex={2} />
      </MotionRoot>,
    )
    // 从「今日」(10) 滑到「我的」(210)：初始 x = -200px
    expect((moved.container.querySelector('.zx-dock-indicator') as HTMLElement).style.transform).toContain('translateX(-200px)')
    moved.unmount()
    const other = render(
      <MotionRoot>
        <DockIndicator activeIndex={1} />
      </MotionRoot>,
    )
    const still = (other.container.querySelector('.zx-dock-indicator') as HTMLElement).style.transform
    expect(still === '' || still === 'none').toBe(true)
    noteDockSwitch(1, 1)
    spy.mockRestore()
    rects.mockRestore()
  })
})

describe('installOverlaySpring', () => {
  it('Taro 弹窗插进 body 时给内容框播弹簧进场，复用节点再次显示时再播', async () => {
    const stop = installOverlaySpring()
    const modal = document.createElement('div')
    modal.className = 'taro__modal'
    const content = document.createElement('div')
    content.className = 'taro-modal__content'
    modal.append(document.createElement('div'), content)
    document.body.appendChild(modal)
    await new Promise((r) => setTimeout(r, 0))
    expect(animateSpy).toHaveBeenCalled()
    const calls = animateSpy.mock.calls.length
    modal.style.display = 'none'
    await new Promise((r) => setTimeout(r, 0))
    modal.style.display = 'block'
    await new Promise((r) => setTimeout(r, 0))
    expect(animateSpy.mock.calls.length).toBeGreaterThan(calls)

    const toast = document.createElement('div')
    toast.className = 'taro__toast'
    toast.append(document.createElement('div'), document.createElement('div'))
    const before = animateSpy.mock.calls.length
    document.body.appendChild(toast)
    await new Promise((r) => setTimeout(r, 0))
    expect(animateSpy.mock.calls.length).toBeGreaterThan(before)
    stop()
    modal.remove()
    toast.remove()
  })
})

describe('小程序替身（index.tsx）', () => {
  it('同样的接口，直接渲染最终状态', () => {
    const { container } = render(
      <Fallback.MotionRoot>
        <Fallback.CountUp value={9} suffix='%' />
        <Fallback.ProgressFill className='f' percent={30} />
        <Fallback.DockIndicator activeIndex={0} />
      </Fallback.MotionRoot>,
    )
    expect(screen.getByText('9%')).toBeTruthy()
    expect((container.querySelector('.f') as HTMLElement).style.width).toBe('30%')
    expect(container.querySelector('.zx-dock-indicator')).toBeTruthy()
    expect(Fallback.installOverlaySpring()).toBeTypeOf('function')
    Fallback.__resetDockMemory()
    Fallback.noteDockSwitch(0, 1)
  })
})
