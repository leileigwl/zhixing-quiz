/**
 * V4.1 学习集详情「整本书进度」与「挑章节拆题」的纯逻辑（无 Taro 依赖，便于单测）。
 * 文案按小学生能看懂来写。
 */
import type { BulkExtractResult, ChapterBrief, ChapterProgressState, SetProgress } from './types'

export const DEFAULT_PICK = 2
export const POLL_MS = 3000

/** 可以拿来拆题的章节：还没拆过，或上次拆失败了 */
export function canPick(status: ChapterBrief['extract_status']): boolean {
  return status === 'outlined' || status === 'failed'
}

/** 默认勾选：前 2 个还没拆的章节 */
export function defaultPick(chapters: Pick<ChapterBrief, 'chapter_id' | 'extract_status' | 'order_index'>[], n = DEFAULT_PICK): string[] {
  return [...chapters]
    .sort((a, b) => a.order_index - b.order_index)
    .filter((c) => canPick(c.extract_status))
    .slice(0, n)
    .map((c) => c.chapter_id)
}

export function togglePick(selected: string[], chapterId: string): string[] {
  return selected.includes(chapterId) ? selected.filter((id) => id !== chapterId) : [...selected, chapterId]
}

/** 还有章节在拆（排队或进行中）时继续轮询 */
export function shouldPoll(p: Pick<SetProgress, 'running' | 'queued'> | null): boolean {
  return !!p && p.running + p.queued > 0
}

export function progressPercent(p: Pick<SetProgress, 'done' | 'total'>): number {
  if (!p.total) return 0
  return Math.round((p.done / p.total) * 100)
}

/** 「正在拆 1 章 · 排队 2 章 · 没拆成 1 章 · 还有 5 章没开始」，只列非 0 的 */
export function progressDetail(p: SetProgress): string {
  const parts = [
    p.running ? `正在拆 ${p.running} 章` : '',
    p.queued ? `排队 ${p.queued} 章` : '',
    p.failed ? `没拆成 ${p.failed} 章` : '',
    p.not_started ? `还有 ${p.not_started} 章没开始` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : '全部章节都拆好了'
}

export const STATE_LABEL: Record<ChapterProgressState, string> = {
  done: '拆好了',
  running: '正在拆',
  queued: '排队中',
  failed: '没拆成',
  not_started: '还没拆',
}

const SKIP_REASON: Record<string, string> = {
  preview: '已经拆好，等你确认',
  ready: '已经可以练了',
  extracting: '正在拆',
  in_flight: '正在拆',
  not_found: '找不到这一章',
}

/** 提交挑选后给用户的一句话 */
export function extractResultMessage(r: BulkExtractResult): string {
  const n = r.queued.length
  if (n && !r.skipped.length) return `开始拆 ${n} 章啦，拆好一章就能先练一章`
  if (n) return `开始拆 ${n} 章，另外 ${r.skipped.length} 章不用再拆`
  if (r.skipped.length) return `这几章不用再拆：${SKIP_REASON[r.skipped[0].reason] || '已经处理过了'}`
  return '没有选中要拆的章节'
}

/** 进度接口返回的结构是否可用（旧后端 / 网关异常时不显示进度卡） */
export function isSetProgress(p: unknown): p is SetProgress {
  const x = p as SetProgress | null
  return !!x && typeof x.total === 'number' && typeof x.done === 'number' && Array.isArray(x.chapters)
}

export const REUSED_NOTICE = '这份资料之前传过，已直接打开'
/** V4.1 polish：「用示例资料试一试」时示例学习集已经在了（体验账号预置的 / 之前试过的），直接打开不再建一份 */
export const SAMPLE_REUSED_NOTICE = '示例已经在你的学习集里，直接打开'

/** 学习集详情 ?reused= 参数 → 顶部提示文案（'1' 普通资料重复上传，'sample' 示例资料） */
export function reusedNoticeText(param: string): string {
  if (param === 'sample') return SAMPLE_REUSED_NOTICE
  if (param === '1') return REUSED_NOTICE
  return ''
}
