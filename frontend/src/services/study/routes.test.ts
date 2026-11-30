import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { __setRouterParams } from '../../../test/mocks/taro'
import { pageParam, usePageParam } from './routes'

describe('页面参数（V4.2）', () => {
  it('pageParam 解码；坏编码原样返回；缺省为空', () => {
    __setRouterParams({ setId: 'a%20b', bad: '%E0%A4%A' })
    expect(pageParam('setId')).toBe('a b')
    expect(pageParam('bad')).toBe('%E0%A4%A')
    expect(pageParam('none')).toBe('')
  })

  it('usePageParam 第一次渲染读到后固定：navigateBack 回到本页时 Current 指向别的页也不会变成空', () => {
    __setRouterParams({ setId: 's1' })
    const { result, rerender } = renderHook(() => usePageParam('setId'))
    expect(result.current).toBe('s1')
    __setRouterParams({ roundId: 'r1' })
    rerender()
    expect(result.current).toBe('s1')
  })
})
