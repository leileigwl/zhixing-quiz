import { describe, expect, it, vi } from 'vitest'
import type { KVStorage } from './draftStore'
import {
  addPending,
  createRoundPoller,
  gradingText,
  nextPollDelay,
  readPending,
  refreshPending,
  removePending,
  updatePending,
  type RoundStatus,
} from './gradingWatch'

function memStorage(): KVStorage & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {}
  return {
    data,
    get: (k) => data[k] as never,
    set: (k, v) => {
      data[k] = v
    },
    remove: (k) => {
      delete data[k]
    },
  }
}

const st = (phase: RoundStatus['phase'], extra: Partial<RoundStatus> = {}): RoundStatus => ({
  round_id: 'rd1', chapter_id: 'ch1', round_number: 1, status: phase === 'done' ? 'completed' : phase,
  phase, progress_done: 0, progress_total: 3, stage_message: '', error_message: '', ...extra,
})

describe('nextPollDelay：1s → 3s 退避', () => {
  it('每次 +0.5s，封顶 3s', () => {
    expect([0, 1, 2, 3, 4, 5, 20].map(nextPollDelay)).toEqual([1000, 1500, 2000, 2500, 3000, 3000, 3000])
    expect(nextPollDelay(-1)).toBe(1000)
  })
})

describe('gradingText', () => {
  it('排队 / 批改中 / 完成 / 失败 的友好文案', () => {
    expect(gradingText(null)).toContain('排队')
    expect(gradingText(st('queued'), 9000)).toContain('马上轮到你')
    expect(gradingText(st('grading'))).toContain('逐题批改')
    expect(gradingText(st('grading', { progress_done: 2 }))).toContain('2/3')
    expect(gradingText(st('done'))).toBe('批改完成')
    expect(gradingText(st('failed'))).toContain('没成功')
    expect(gradingText(st('draft'))).toBe('')
  })
})

describe('pending 清单', () => {
  it('add / update / remove，最新在前、去重、过期剔除', () => {
    const s = memStorage()
    const now = Date.now()
    addPending(s, 'rd1', '第 1 章', now - 3000)
    addPending(s, 'rd2', '第 2 章', now - 2000)
    addPending(s, 'rd1', '第 1 章', now - 1000)
    expect(readPending(s, now).map((p) => p.roundId)).toEqual(['rd1', 'rd2'])
    updatePending(s, 'rd2', { failed: true })
    updatePending(s, 'nope', { failed: true })
    expect(readPending(s, now).find((p) => p.roundId === 'rd2')?.failed).toBe(true)
    removePending(s, 'rd1')
    removePending(s, 'rd2')
    expect(readPending(s)).toEqual([])
    expect('zx_pending_grades_v1' in s.data).toBe(false)
  })

  it('超过 24 小时的记录忽略；坏数据不炸', () => {
    const s = memStorage()
    addPending(s, 'old', 'x', 0)
    expect(readPending(s, 25 * 3600 * 1000)).toEqual([])
    s.set('zx_pending_grades_v1', '{bad json')
    expect(readPending(s)).toEqual([])
    s.set('zx_pending_grades_v1', JSON.stringify([{ nope: 1 }, null]))
    expect(readPending(s)).toEqual([])
    const throwing: KVStorage = { get: () => { throw new Error('x') }, set: () => { throw new Error('full') }, remove: () => undefined }
    expect(readPending(throwing)).toEqual([])
    expect(() => addPending(throwing, 'rd', 't')).not.toThrow()
  })

  it('refreshPending：完成的只提示一次；失败标记；草稿 / 404 移除；网络错误保留', async () => {
    const s = memStorage()
    for (const id of ['rdDone', 'rdBusy', 'rdFail', 'rdGone', 'rdNet', 'rdDraft']) addPending(s, id, id)
    const fetch = vi.fn(async (id: string) => {
      if (id === 'rdDone') return st('done')
      if (id === 'rdBusy') return st('grading')
      if (id === 'rdFail') return st('failed')
      if (id === 'rdDraft') return st('draft')
      if (id === 'rdGone') throw Object.assign(new Error('ENDPOINT_NOT_FOUND'), {})
      throw new Error('network')
    })
    const first = await refreshPending(s, fetch)
    expect(first.justDone.map((p) => p.roundId)).toEqual(['rdDone'])
    expect(first.list.map((p) => p.roundId).sort()).toEqual(['rdBusy', 'rdDone', 'rdFail', 'rdNet'])
    expect(first.list.find((p) => p.roundId === 'rdFail')?.failed).toBe(true)
    fetch.mockClear()
    const second = await refreshPending(s, fetch)
    expect(second.justDone).toEqual([])
    // 已完成 / 已失败的不再请求
    expect(fetch.mock.calls.map((c) => c[0]).sort()).toEqual(['rdBusy', 'rdNet'])
  })
})

/** 手动推进的计时器：拿到排队的回调与延时 */
function manualTimers() {
  const queue: { fn: () => void; ms: number; id: number }[] = []
  let id = 0
  return {
    queue,
    setTimer: (fn: () => void, ms: number) => {
      id += 1
      queue.push({ fn, ms, id })
      return id
    },
    clearTimer: (h: unknown) => {
      const i = queue.findIndex((t) => t.id === h)
      if (i >= 0) queue.splice(i, 1)
    },
    async fire() {
      const t = queue.shift()
      t?.fn()
      await flush()
      return t?.ms
    },
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('createRoundPoller', () => {
  it('queued → grading → done：按 1s→3s 退避，完成即停', async () => {
    const t = manualTimers()
    const phases: RoundStatus['phase'][] = ['queued', 'grading', 'grading', 'grading', 'grading', 'grading', 'done']
    const fetchStatus = vi.fn(async () => st(phases.shift()!))
    const seen: string[] = []
    const p = createRoundPoller({ fetchStatus, onStatus: (s) => seen.push(s.phase), setTimer: t.setTimer, clearTimer: t.clearTimer })
    p.start()
    await flush()
    const delays: (number | undefined)[] = []
    while (t.queue.length) delays.push(await t.fire())
    expect(delays).toEqual([1000, 1500, 2000, 2500, 3000, 3000])
    expect(seen[seen.length - 1]).toBe('done')
    expect(fetchStatus).toHaveBeenCalledTimes(7)
    p.resume() // 已完成：resume 不再请求
    await flush()
    expect(fetchStatus).toHaveBeenCalledTimes(7)
  })

  it('页面隐藏暂停、回来立刻续查（离开去看别的页面不影响）', async () => {
    const t = manualTimers()
    const fetchStatus = vi.fn(async () => st('grading'))
    const p = createRoundPoller({ fetchStatus, onStatus: () => undefined, setTimer: t.setTimer, clearTimer: t.clearTimer })
    p.start()
    await flush()
    expect(t.queue.length).toBe(1)
    p.pause()
    expect(t.queue.length).toBe(0)
    p.pause()
    p.resume()
    await flush()
    expect(fetchStatus).toHaveBeenCalledTimes(2)
    expect(t.queue.length).toBe(1)
    p.resume() // 已在跑：不重复
    await flush()
    expect(fetchStatus).toHaveBeenCalledTimes(2)
    p.stop()
    expect(t.queue.length).toBe(0)
  })

  it('失败即停；重试后 start 重新开始；请求出错继续退避', async () => {
    const t = manualTimers()
    const replies: (RoundStatus | Error)[] = [st('failed'), new Error('net'), st('grading'), st('done')]
    const errors: unknown[] = []
    const seen: string[] = []
    const p = createRoundPoller({
      fetchStatus: async () => {
        const r = replies.shift()!
        if (r instanceof Error) throw r
        return r
      },
      onStatus: (s) => seen.push(s.phase),
      onError: (e) => errors.push(e),
      setTimer: t.setTimer,
      clearTimer: t.clearTimer,
    })
    p.start()
    await flush()
    expect(seen).toEqual(['failed'])
    expect(t.queue.length).toBe(0)
    p.start() // 用户点了「重试」
    await flush()
    expect(errors.length).toBe(1)
    while (t.queue.length) await t.fire()
    expect(seen).toEqual(['failed', 'grading', 'done'])
  })

  it('暂停期间在途的请求回来不触发回调', async () => {
    const t = manualTimers()
    let release: (v: RoundStatus) => void = () => undefined
    const onStatus = vi.fn()
    const p = createRoundPoller({
      fetchStatus: () => new Promise<RoundStatus>((r) => { release = r }),
      onStatus, setTimer: t.setTimer, clearTimer: t.clearTimer,
    })
    p.start()
    p.pause()
    release(st('grading'))
    await flush()
    expect(onStatus).not.toHaveBeenCalled()
    expect(t.queue.length).toBe(0)
  })

  it('默认计时器可用', async () => {
    vi.useFakeTimers()
    try {
      const fetchStatus = vi.fn().mockResolvedValueOnce(st('grading')).mockResolvedValueOnce(st('done'))
      const p = createRoundPoller({ fetchStatus, onStatus: () => undefined })
      p.start()
      await vi.advanceTimersByTimeAsync(1000)
      expect(fetchStatus).toHaveBeenCalledTimes(2)
      p.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
