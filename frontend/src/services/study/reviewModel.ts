/** 采分点批改结果的展示模型（纯函数）。 */
import type { CheckStatus, ExtractStatus, ReviewRating, RubricCheckView } from './types'

export const CHECK_LABEL: Record<CheckStatus, string> = {
  full: '命中',
  partial: '部分命中',
  missed: '遗漏',
}

export const RATING_LABEL: Record<ReviewRating, string> = {
  again: '没想起来',
  hard: '模糊，再巩固',
  good: '清晰讲出',
}

export const EXTRACT_STATUS_LABEL: Record<ExtractStatus, string> = {
  outlined: '未解析',
  extracting: '解析中',
  preview: '待确认',
  ready: '可练习',
  failed: '解析失败',
}

export const GRANULARITY_LABEL = {
  coarse: '粗 · 每节 1~3 题',
  medium: '中 · 每节 3~8 题',
  fine: '细 · 逐段考点',
} as const

export function scorePercent(score: number, max: number): number {
  if (!max || max <= 0) return 0
  return Math.round((score / max) * 100)
}

export function formatScore(score: number, max: number): string {
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))
  return `${fmt(score)} / ${fmt(max)}`
}

export function countByStatus(checks: RubricCheckView[]): Record<CheckStatus, number> {
  const result: Record<CheckStatus, number> = { full: 0, partial: 0, missed: 0 }
  for (const c of checks) result[c.status] += 1
  return result
}

/** 复盘页提示：只列遗漏/部分命中的采分点，最多 3 条 */
export function missingHints(checks: RubricCheckView[], limit = 3): string[] {
  return checks
    .filter((c) => c.status !== 'full')
    .map((c) => c.missing_hint || c.text)
    .slice(0, limit)
}

export function progressText(done: number, total: number, message: string): string {
  if (message) return message
  if (total <= 0) return '排队中'
  return `已完成 ${Math.min(done, total)}/${total}`
}

/** 学习集卡片副标题，例如「3/5 章可练 · 2 道重错」 */
export function setSubtitle(ready: number, total: number, errors: number): string {
  const parts = [`${ready}/${total} 章可练`]
  if (errors > 0) parts.push(`${errors} 道重错`)
  return parts.join(' · ')
}

/**
 * 学习集卡片上的「已练 N/M 章」进度（V4.1 polish）：按「至少完整练过一轮」的章节数算，
 * 旧后端 / 缓存里没有 practiced_chapters 时按 0 处理（只显示 0/M，不报错）。
 */
export function setPracticeProgress(item: { chapter_count: number; practiced_chapters?: number | null }): {
  done: number
  total: number
  percent: number
  label: string
} {
  const total = Math.max(0, item.chapter_count || 0)
  const done = Math.min(total, Math.max(0, item.practiced_chapters || 0))
  const percent = total ? Math.round((done / total) * 100) : 0
  return { done, total, percent, label: `已练 ${done}/${total} 章` }
}
