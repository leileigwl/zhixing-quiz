import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PageSkeleton, SkelCard, SkelLine, SkelRows } from './index'

describe('Skeleton', () => {
  it('整页骨架带「正在加载」读屏标签，各形状都能渲染', () => {
    for (const variant of ['report', 'chapter', 'review', 'detail'] as const) {
      const { unmount, container } = render(<PageSkeleton variant={variant} />)
      expect(screen.getByRole('status', { name: '正在加载' })).toBeTruthy()
      expect(container.querySelectorAll('.zx-skel').length).toBeGreaterThan(2)
      unmount()
    }
  })

  it('卡片 / 行 / 单行骨架按参数生成', () => {
    const { container } = render(
      <>
        <SkelCard lines={3} tag />
        <SkelRows rows={2} />
        <SkelLine width='50%' size='big' />
      </>,
    )
    expect(container.querySelectorAll('.zx-skel-row')).toHaveLength(2)
    expect(container.querySelector('.zx-skel-big')?.getAttribute('style')).toContain('50%')
    // 卡片：标签 + 标题 + 2 行
    expect(container.querySelector('.zx-skel-card')?.querySelectorAll('.zx-skel')).toHaveLength(4)
  })
})
