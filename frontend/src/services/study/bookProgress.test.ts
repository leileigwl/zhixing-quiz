import { describe, expect, it } from 'vitest'
import {
  REUSED_NOTICE,
  STATE_LABEL,
  canPick,
  isSetProgress,
  defaultPick,
  extractResultMessage,
  progressDetail,
  progressPercent,
  shouldPoll,
  togglePick,
} from './bookProgress'
import type { SetProgress } from './types'

const ch = (id: string, order: number, status: 'outlined' | 'extracting' | 'preview' | 'ready' | 'failed') => ({
  chapter_id: id,
  order_index: order,
  extract_status: status,
})

const progress = (over: Partial<SetProgress>): SetProgress => ({
  set_id: 's', total: 6, done: 0, failed: 0, running: 0, queued: 0, not_started: 6, chapters: [], ...over,
})

describe('整本书进度 / 挑章节拆题', () => {
  it('默认勾选前 2 个还没拆（或拆失败）的章节，按章节顺序', () => {
    const list = [ch('c3', 3, 'outlined'), ch('c1', 1, 'ready'), ch('c2', 2, 'failed'), ch('c4', 4, 'outlined'), ch('c5', 5, 'extracting')]
    expect(defaultPick(list)).toEqual(['c2', 'c3'])
    expect(defaultPick(list, 5)).toEqual(['c2', 'c3', 'c4'])
    expect(defaultPick([ch('a', 1, 'ready')])).toEqual([])
    expect(canPick('preview')).toBe(false)
  })

  it('togglePick 勾上 / 取消', () => {
    expect(togglePick(['a'], 'b')).toEqual(['a', 'b'])
    expect(togglePick(['a', 'b'], 'a')).toEqual(['b'])
  })

  it('有章节排队或在拆时才轮询', () => {
    expect(shouldPoll(null)).toBe(false)
    expect(shouldPoll(progress({ running: 1 }))).toBe(true)
    expect(shouldPoll(progress({ queued: 2 }))).toBe(true)
    expect(shouldPoll(progress({ done: 6, not_started: 0 }))).toBe(false)
  })

  it('进度百分比与一句话说明', () => {
    expect(progressPercent({ done: 2, total: 6 })).toBe(33)
    expect(progressPercent({ done: 0, total: 0 })).toBe(0)
    expect(progressDetail(progress({ done: 1, running: 1, queued: 2, failed: 1, not_started: 1 }))).toBe(
      '正在拆 1 章 · 排队 2 章 · 没拆成 1 章 · 还有 1 章没开始',
    )
    expect(progressDetail(progress({ done: 6, not_started: 0 }))).toBe('全部章节都拆好了')
    expect(STATE_LABEL.not_started).toBe('还没拆')
  })

  it('提交结果的提示', () => {
    const q = (id: string) => ({ chapter_id: id, job_id: 'j', task_id: 't' })
    expect(extractResultMessage({ queued: [q('a'), q('b')], skipped: [] })).toBe('开始拆 2 章啦，拆好一章就能先练一章')
    expect(extractResultMessage({ queued: [q('a')], skipped: [{ chapter_id: 'b', reason: 'ready' }] })).toBe('开始拆 1 章，另外 1 章不用再拆')
    expect(extractResultMessage({ queued: [], skipped: [{ chapter_id: 'b', reason: 'ready' }] })).toBe('这几章不用再拆：已经可以练了')
    expect(extractResultMessage({ queued: [], skipped: [{ chapter_id: 'b', reason: 'weird' }] })).toContain('已经处理过了')
    expect(extractResultMessage({ queued: [], skipped: [] })).toBe('没有选中要拆的章节')
    expect(isSetProgress(progress({}))).toBe(true)
    expect(isSetProgress({})).toBe(false)
    expect(isSetProgress(null)).toBe(false)
    expect(REUSED_NOTICE).toBe('这份资料之前传过，已直接打开')
  })
})

describe('reusedNoticeText（V4.1 polish）', () => {
  it('普通资料 / 示例资料 / 没有参数', async () => {
    const { reusedNoticeText } = await import('./bookProgress')
    expect(reusedNoticeText('1')).toBe('这份资料之前传过，已直接打开')
    expect(reusedNoticeText('sample')).toBe('示例已经在你的学习集里，直接打开')
    expect(reusedNoticeText('')).toBe('')
  })
  it('studyUrl.setDetail 带 reused=sample', async () => {
    const { studyUrl } = await import('./routes')
    expect(studyUrl.setDetail('s1', 'sample')).toBe('/pages/set-detail/index?setId=s1&reused=sample')
    expect(studyUrl.setDetail('s1', true)).toBe('/pages/set-detail/index?setId=s1&reused=1')
    expect(studyUrl.setDetail('s1')).toBe('/pages/set-detail/index?setId=s1')
  })
})
