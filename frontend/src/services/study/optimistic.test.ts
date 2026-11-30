import { describe, expect, it, vi } from 'vitest'
import { optimistic } from './optimistic'

describe('optimistic', () => {
  it('先改界面再请求，成功返回结果、不回滚', async () => {
    const order: string[] = []
    const rollback = vi.fn()
    const res = await optimistic(
      () => order.push('apply'),
      async () => {
        order.push('commit')
        return 42
      },
      rollback,
    )
    expect(res).toBe(42)
    expect(order).toEqual(['apply', 'commit'])
    expect(rollback).not.toHaveBeenCalled()
  })

  it('请求失败：回滚并把错误抛出去给页面提示', async () => {
    let value = 'old'
    await expect(
      optimistic(
        () => {
          value = 'new'
        },
        async () => {
          throw new Error('网络断了')
        },
        () => {
          value = 'old'
        },
      ),
    ).rejects.toThrow('网络断了')
    expect(value).toBe('old')
  })
})
