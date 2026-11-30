import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useSubmitLock } from './useSubmitLock'

describe('useSubmitLock', () => {
  it('在途时再点直接忽略，结束后可以再提交', async () => {
    const { result } = renderHook(() => useSubmitLock())
    let calls = 0
    let release: () => void = () => undefined
    const slow = () =>
      new Promise<string>((resolve) => {
        calls += 1
        release = () => resolve('ok')
      })
    let first: Promise<string | undefined> = Promise.resolve(undefined)
    let second: Promise<string | undefined> = Promise.resolve(undefined)
    act(() => {
      first = result.current(slow)
      second = result.current(slow)
    })
    expect(calls).toBe(1)
    await expect(second).resolves.toBeUndefined()
    release()
    await expect(first).resolves.toBe('ok')
    await act(async () => {
      const third = result.current(async () => 'again')
      await expect(third).resolves.toBe('again')
    })
  })

  it('提交抛错也会解锁', async () => {
    const { result } = renderHook(() => useSubmitLock())
    await expect(result.current(async () => Promise.reject(new Error('x')))).rejects.toThrow('x')
    await expect(result.current(async () => 1)).resolves.toBe(1)
  })
})
