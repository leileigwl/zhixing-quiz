import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({
  request: vi.fn(),
  ensureAuthToken: vi.fn(async () => 'tok'),
  ensureLogin: vi.fn(async () => true),
  clearToken: vi.fn(),
  handleDemoEnded: vi.fn(),
  DEMO_EXPIRED_CODE: 4015,
}))

import * as api from '../api'
import {
  answeredCount,
  clearLocalDraft,
  createDraftSyncer,
  draftKey,
  mergeDrafts,
  readLocalDraft,
  type KVStorage,
} from './draftStore'
import {
  countByStatus,
  formatScore,
  missingHints,
  progressText,
  scorePercent,
  setSubtitle,
} from './reviewModel'
import {
  buildImportForm,
  confirmPreview,
  extractSetChapters,
  getSetProgress,
  importSet,
  listSets,
  pollStudyTask,
  settleReview,
  startRound,
} from './studyApi'
import type { RubricCheckView, StudyTask } from './types'

function memoryStorage(): KVStorage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  return {
    data,
    get: (k) => data.get(k),
    set: (k, v) => void data.set(k, v),
    remove: (k) => void data.delete(k),
  }
}

describe('draftStore', () => {
  it('merges server and local drafts, local wins per question', () => {
    const merged = mergeDrafts(
      { a: '服务端A', b: '服务端B', x: '不在本轮' },
      { answers: { a: '本地A', c: '' }, updatedAt: 1 },
      ['a', 'b', 'c'],
    )
    expect(merged).toEqual({ a: '本地A', b: '服务端B' })
  })

  it('reads only valid local drafts', () => {
    const s = memoryStorage()
    expect(readLocalDraft(s, 'r1')).toBeNull()
    s.set(draftKey('r1'), { answers: null })
    expect(readLocalDraft(s, 'r1')).toBeNull()
    s.set(draftKey('r1'), { answers: { a: '1' }, updatedAt: 5 })
    expect(readLocalDraft(s, 'r1')).toEqual({ answers: { a: '1' }, updatedAt: 5 })
    clearLocalDraft(s, 'r1')
    expect(readLocalDraft(s, 'r1')).toBeNull()
  })

  it('writes local on every keystroke and throttles server sync', async () => {
    const s = memoryStorage()
    const save = vi.fn(async () => undefined)
    const timers: (() => void)[] = []
    const syncer = createDraftSyncer({
      roundId: 'r1',
      initial: {},
      storage: s,
      save,
      now: () => 42,
      setTimer: (fn) => {
        timers.push(fn)
        return timers.length
      },
      clearTimer: () => undefined,
    })
    syncer.update('a', '进')
    syncer.update('a', '进程')
    expect(readLocalDraft(s, 'r1')).toEqual({ answers: { a: '进程' }, updatedAt: 42 })
    expect(timers).toHaveLength(1)
    expect(save).not.toHaveBeenCalled()
    timers[0]()
    await Promise.resolve()
    expect(save).toHaveBeenCalledWith({ a: '进程' })
    await syncer.flush()
    expect(save).toHaveBeenCalledTimes(1) // 无新改动不重复保存
    expect(answeredCount(syncer.current(), ['a', 'b'])).toBe(1)
  })

  it('keeps dirty after failed save and retries on flush', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('net')).mockResolvedValue(undefined)
    const syncer = createDraftSyncer({ roundId: 'r', initial: {}, storage: memoryStorage(), save })
    syncer.update('a', 'x')
    await syncer.flush()
    await syncer.flush()
    expect(save).toHaveBeenCalledTimes(2)
    syncer.dispose()
    syncer.update('a', 'y')
    expect(syncer.current()).toEqual({ a: 'x' })
  })
})

describe('reviewModel', () => {
  const checks: RubricCheckView[] = [
    { id: 'r1', text: 'A', score: 1, status: 'full', missing_hint: '' },
    { id: 'r2', text: 'B', score: 1, status: 'partial', missing_hint: '少了B的后半句' },
    { id: 'r3', text: 'C', score: 1, status: 'missed', missing_hint: '' },
  ]
  it('formats scores', () => {
    expect(scorePercent(1.5, 2)).toBe(75)
    expect(scorePercent(1, 0)).toBe(0)
    expect(formatScore(1.5, 3)).toBe('1.5 / 3')
  })
  it('summarizes checks', () => {
    expect(countByStatus(checks)).toEqual({ full: 1, partial: 1, missed: 1 })
    expect(missingHints(checks)).toEqual(['少了B的后半句', 'C'])
  })
  it('renders progress and subtitles', () => {
    expect(progressText(3, 8, '')).toBe('已完成 3/8')
    expect(progressText(0, 0, '')).toBe('排队中')
    expect(progressText(1, 2, 'AI 正在批改第 2/2 题')).toBe('AI 正在批改第 2/2 题')
    expect(setSubtitle(2, 5, 0)).toBe('2/5 章可练')
    expect(setSubtitle(2, 5, 3)).toBe('2/5 章可练 · 3 道重错')
  })
})

describe('studyApi', () => {
  const request = vi.mocked(api.request)
  beforeEach(() => request.mockReset())

  it('calls study endpoints', async () => {
    request.mockResolvedValueOnce({ items: [{ set_id: 's1' }] })
    expect(await listSets()).toEqual([{ set_id: 's1' }])
    expect(request).toHaveBeenLastCalledWith('/study/sets')

    request.mockResolvedValue({})
    await startRound('ch 1')
    expect(request).toHaveBeenLastCalledWith('/study/chapters/ch%201/rounds', {
      method: 'POST',
      data: { mode: 'errors_only' },
    })
    await confirmPreview('c1')
    expect(request).toHaveBeenLastCalledWith('/study/chapters/c1/preview/confirm', { method: 'POST' })
    await settleReview('q1', 'good')
    expect(request).toHaveBeenLastCalledWith('/study/reviews/q1/grade-and-settle', {
      method: 'POST',
      data: { rating: 'good' },
    })
    // V4.1 整书进度 / 挑章节拆题
    await getSetProgress('set 1')
    expect(request).toHaveBeenLastCalledWith('/study/sets/set%201/progress')
    await extractSetChapters('set_1', { chapter_ids: ['c1', 'c2'] })
    expect(request).toHaveBeenLastCalledWith('/study/sets/set_1/extract', { method: 'POST', data: { chapter_ids: ['c1', 'c2'] } })
    await extractSetChapters('set_1')
    expect(request).toHaveBeenLastCalledWith('/study/sets/set_1/extract', { method: 'POST', data: {} })
  })

  it('builds import form', () => {
    const material = new File(['# 标题'], 'a.md')
    const form = buildImportForm({ material, answer: new File(['问：x'], 'b.txt'), granularity: 'fine' })
    expect((form.get('material') as File).name).toBe('a.md')
    expect((form.get('answer') as File).name).toBe('b.txt')
    expect(form.get('granularity')).toBe('fine')
    expect(form.get('mode')).toBe('auto')
    expect(form.get('extract')).toBe('first')
  })

  it('imports via fetch and retries once on 4010', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ json: async () => ({ code: 4010, message: 'x', data: null }) })
      .mockResolvedValueOnce({ json: async () => ({ code: 0, message: 'ok', data: { set_id: 's9' } }) })
    vi.stubGlobal('fetch', fetchMock)
    const result = await importSet({ material: new File(['t'], 'a.txt') })
    expect(result).toEqual({ set_id: 's9' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/v1/study/sets/import')

    fetchMock.mockResolvedValueOnce({ json: async () => ({ code: 4002, message: '不支持的文件格式', data: null }) })
    await expect(importSet({ material: new File(['t'], 'a.xlsx') })).rejects.toThrow('不支持的文件格式')
    // V4.1：网关直接拦下（413 / 502，没有 JSON）与断网都给友好提示
    fetchMock.mockResolvedValueOnce({ status: 413, json: async () => { throw new SyntaxError('Unexpected token <') } })
    await expect(importSet({ material: new File(['t'], 'a.pdf') })).rejects.toThrow('一个文件最多 20MB')
    fetchMock.mockResolvedValueOnce({ status: 502, json: async () => { throw new SyntaxError('bad') } })
    await expect(importSet({ material: new File(['t'], 'a.pdf') })).rejects.toThrow('服务器开小差了')
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(importSet({ material: new File(['t'], 'a.pdf') })).rejects.toThrow('网络断开了')
    // V4.2：体验账号结束（4015）→ 去「体验结束了」页，不静默重登
    fetchMock.mockResolvedValueOnce({ json: async () => ({ code: 4015, message: '体验时间到了', data: null }) })
    await expect(importSet({ material: new File(['t'], 'a.pdf') })).rejects.toThrow('体验时间到了')
    expect(api.handleDemoEnded).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('polls tasks until done or failed', async () => {
    const base: StudyTask = {
      task_id: 't', task_type: 'grade_round', target_id: 'r', status: 'running',
      progress_done: 0, progress_total: 2, stage_message: '', error_message: null,
    }
    const fetchTask = vi
      .fn()
      .mockResolvedValueOnce(base)
      .mockResolvedValueOnce({ ...base, status: 'completed', progress_done: 2 })
    const seen: number[] = []
    const done = await pollStudyTask('t', {
      fetchTask, sleep: async () => undefined, onProgress: (t) => seen.push(t.progress_done),
    })
    expect(done.status).toBe('completed')
    expect(seen).toEqual([0, 2])

    await expect(
      pollStudyTask('t', {
        fetchTask: async () => ({ ...base, status: 'failed', error_message: '未配置 AI 模型' }),
        sleep: async () => undefined,
      }),
    ).rejects.toThrow('未配置 AI 模型')
    await expect(
      pollStudyTask('t', { fetchTask: async () => base, sleep: async () => undefined, maxAttempts: 2 }),
    ).rejects.toThrow('超时')
  })
})

describe('setPracticeProgress（学习集卡片「已练 N/M 章」）', () => {
  it('按练过的章节数算百分比和文案', async () => {
    const { setPracticeProgress } = await import('./reviewModel')
    expect(setPracticeProgress({ chapter_count: 3, practiced_chapters: 1 })).toEqual({ done: 1, total: 3, percent: 33, label: '已练 1/3 章' })
    expect(setPracticeProgress({ chapter_count: 2, practiced_chapters: 2 }).percent).toBe(100)
  })
  it('旧后端没有 practiced_chapters、0 章、越界都安全', async () => {
    const { setPracticeProgress } = await import('./reviewModel')
    expect(setPracticeProgress({ chapter_count: 4 })).toEqual({ done: 0, total: 4, percent: 0, label: '已练 0/4 章' })
    expect(setPracticeProgress({ chapter_count: 0, practiced_chapters: 3 })).toEqual({ done: 0, total: 0, percent: 0, label: '已练 0/0 章' })
    expect(setPracticeProgress({ chapter_count: 2, practiced_chapters: 9 }).done).toBe(2)
  })
})
