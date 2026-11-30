import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CoachMarks from './index'

const STEPS = [
  { target: 't1', title: '第一步', body: '说明一' },
  { target: 'missing', title: '第二步', body: '说明二' },
]

describe('CoachMarks', () => {
  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
  })

  it('目标存在：挖空高亮框套住目标，气泡放在下方；窗口变化时重新量', async () => {
    const target = document.createElement('div')
    target.id = 't1'
    target.scrollIntoView = vi.fn()
    target.getBoundingClientRect = () => ({ top: 100, left: 20, width: 300, height: 60, right: 320, bottom: 160, x: 20, y: 100, toJSON: () => ({}) })
    document.body.appendChild(target)
    const { container } = render(<CoachMarks steps={STEPS} index={0} onNext={vi.fn()} onPrev={vi.fn()} onSkip={vi.fn()} />)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(target.scrollIntoView).toHaveBeenCalled()
    const hole = container.querySelector('.cm-hole') as HTMLElement
    expect(hole.style.top).toBe('94px')
    expect(hole.style.width).toBe('312px')
    const tip = container.querySelector('.cm-tip') as HTMLElement
    expect(tip.className).toContain('is-below')
    expect(parseInt(tip.style.top, 10)).toBeGreaterThan(160)
    target.getBoundingClientRect = () => ({ top: 300, left: 20, width: 300, height: 60, right: 320, bottom: 360, x: 20, y: 300, toJSON: () => ({}) })
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
    })
    expect((container.querySelector('.cm-hole') as HTMLElement).style.top).toBe('294px')
  })

  it('目标不存在：整屏压暗，气泡居中可用；按钮回调', async () => {
    const onNext = vi.fn()
    const onPrev = vi.fn()
    const onSkip = vi.fn()
    const { container, getByText } = render(<CoachMarks steps={STEPS} index={1} onNext={onNext} onPrev={onPrev} onSkip={onSkip} />)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(container.querySelector('.cm-dim')).toBeTruthy()
    expect(container.querySelector('.cm-hole')).toBeNull()
    expect(getByText('2 / 2')).toBeTruthy()
    fireEvent.click(getByText('知道了'))
    fireEvent.click(getByText('上一步'))
    fireEvent.click(getByText('跳过'))
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onNext).toHaveBeenCalledTimes(2)
    expect(onPrev).toHaveBeenCalledTimes(1)
    expect(onSkip).toHaveBeenCalledTimes(1)
  })

  it('越界的步骤不渲染', () => {
    const { container } = render(<CoachMarks steps={STEPS} index={5} onNext={vi.fn()} onPrev={vi.fn()} onSkip={vi.fn()} />)
    expect(container.querySelector('.cm-root')).toBeNull()
  })
})
