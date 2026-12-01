/** V4.0 学习工作台接口封装（/api/v1/study/*）。 */
import { ensureAuthToken, ensureLogin, clearToken, handleDemoEnded, request, DEMO_EXPIRED_CODE } from '../api'
import { friendlyHttpError } from '../onboarding/fileHints'
import { resolveApiBase } from '../../utils/apiBase'
import type { RoundStatus } from './gradingWatch'
import type {
  ChapterPreview,
  DueReviewItem,
  ExtractMode,
  Granularity,
  ImportResult,
  LearningSetItem,
  PreviewQuestion,
  ReviewGradeResult,
  ReviewRating,
  ReviewSummary,
  RoundMode,
  RoundReport,
  RoundView,
  StudyChapter,
  StudyTask,
  ChapterBrief,
  SetProgress,
  BulkExtractResult,
} from './types'

declare const API_BASE_URL: string

const S = '/study'

export const listSets = () => request<{ items: LearningSetItem[] }>(`${S}/sets`).then((d) => d.items)

export const getSet = (setId: string) =>
  request<LearningSetItem & { chapters: ChapterBrief[] }>(`${S}/sets/${encodeURIComponent(setId)}`)

export const deleteSet = (setId: string) =>
  request(`${S}/sets/${encodeURIComponent(setId)}`, { method: 'DELETE' })

export interface ImportParams {
  material: File
  answer?: File | null
  title?: string
  mode?: ExtractMode
  granularity?: Granularity
  requirements?: string
  extract?: 'first' | 'all' | 'none'
}

export function buildImportForm(params: ImportParams): FormData {
  const form = new FormData()
  form.append('material', params.material, params.material.name)
  if (params.answer) form.append('answer', params.answer, params.answer.name)
  form.append('title', params.title ?? '')
  form.append('mode', params.mode ?? 'auto')
  if (params.granularity) form.append('granularity', params.granularity)
  form.append('requirements', params.requirements ?? '')
  form.append('extract', params.extract ?? 'first')
  return form
}

/** H5 多文件上传（fetch + FormData），4010 静默重登重试一次 */
export async function importSet(params: ImportParams, _retried = false): Promise<ImportResult> {
  const token = await ensureAuthToken()
  let resp: Response
  try {
    resp = await fetch(`${resolveApiBase(API_BASE_URL)}${S}/sets/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: buildImportForm(params),
    })
  } catch {
    throw new Error('网络断开了，检查一下网络再试。')
  }
  let body: { code: number; message: string; data: ImportResult }
  try {
    body = (await resp.json()) as { code: number; message: string; data: ImportResult }
  } catch {
    // 网关直接拦下（如 nginx 413 文件过大、502）时没有 JSON 业务码
    throw new Error(friendlyHttpError(resp.status))
  }
  if (body.code === DEMO_EXPIRED_CODE) {
    handleDemoEnded()
    throw new Error(body.message || '体验已经结束了')
  }
  if (body.code === 4010) {
    if (!_retried && (await ensureLogin(true))) return importSet(params, true)
    clearToken()
    throw new Error('登录状态已过期，请刷新页面重试')
  }
  if (body.code !== 0) throw new Error(body.message || '导入失败')
  return body.data
}

/** V4.1 整书拆题进度（可轮询） */
export const getSetProgress = (setId: string) =>
  request<SetProgress>(`${S}/sets/${encodeURIComponent(setId)}/progress`)

/** V4.1 挑章节拆题：chapter_ids 指定章节；都不传时后端默认前 2 章 */
export const extractSetChapters = (setId: string, body: { chapter_ids?: string[]; first_n?: number } = {}) =>
  request<BulkExtractResult>(`${S}/sets/${encodeURIComponent(setId)}/extract`, { method: 'POST', data: body })

export const getChapter = (chapterId: string) =>
  request<StudyChapter>(`${S}/chapters/${encodeURIComponent(chapterId)}`)

export const extractChapter = (
  chapterId: string,
  body: { mode?: ExtractMode; granularity?: Granularity; requirements?: string } = {},
) =>
  request<{ task_id: string }>(`${S}/chapters/${encodeURIComponent(chapterId)}/extract`, {
    method: 'POST',
    data: body,
  })

export const getPreview = (chapterId: string) =>
  request<ChapterPreview>(`${S}/chapters/${encodeURIComponent(chapterId)}/preview`)

export const savePreview = (chapterId: string, questions: Omit<PreviewQuestion, 'order_index'>[]) =>
  request<{ extract_status: string; question_count: number }>(
    `${S}/chapters/${encodeURIComponent(chapterId)}/preview`,
    { method: 'PUT', data: { questions } },
  )

export const confirmPreview = (chapterId: string) =>
  request<{ extract_status: string; question_count: number }>(
    `${S}/chapters/${encodeURIComponent(chapterId)}/preview/confirm`,
    { method: 'POST' },
  )

export const getTask = (taskId: string) => request<StudyTask>(`${S}/tasks/${encodeURIComponent(taskId)}`)

export const startRound = (chapterId: string, mode: RoundMode = 'errors_only') =>
  request<RoundView>(`${S}/chapters/${encodeURIComponent(chapterId)}/rounds`, {
    method: 'POST',
    data: { mode },
  })

export const saveDraft = (roundId: string, answers: Record<string, string>) =>
  request(`${S}/rounds/${encodeURIComponent(roundId)}/draft`, { method: 'PUT', data: { answers } })

/** V4.3 异步交卷：后端 202 立即返回 queued，批改在 worker 里跑；结果用 getRoundStatus 轮询 */
export interface SubmitRoundResult {
  round_id: string
  task_id?: string | null
  job_id?: string | null
  status: 'queued' | 'completed' | 'failed' | string
}

export const submitRound = (roundId: string, answers: Record<string, string>) =>
  request<SubmitRoundResult>(`${S}/rounds/${encodeURIComponent(roundId)}/submit`, {
    method: 'POST',
    data: { answers },
  })

export const getRoundStatus = (roundId: string) =>
  request<RoundStatus>(`${S}/rounds/${encodeURIComponent(roundId)}/status`)

export const retryRound = (roundId: string) =>
  request<SubmitRoundResult>(`${S}/rounds/${encodeURIComponent(roundId)}/retry`, { method: 'POST' })

export const getRoundReport = (roundId: string) =>
  request<RoundReport>(`${S}/rounds/${encodeURIComponent(roundId)}/report`)

export const flagAnswer = (roundId: string, questionUid: string, flagged: boolean) =>
  request<{ is_error: boolean }>(
    `${S}/rounds/${encodeURIComponent(roundId)}/answers/${encodeURIComponent(questionUid)}/flag`,
    { method: 'POST', data: { flagged } },
  )

export const getDueReviews = () =>
  request<{ items: DueReviewItem[]; count: number }>(`${S}/reviews/due`)

export const gradeReview = (questionUid: string, userAnswer: string) =>
  request<ReviewGradeResult>(`${S}/reviews/${encodeURIComponent(questionUid)}/grade-and-settle`, {
    method: 'POST',
    data: { user_answer: userAnswer },
  })

export const settleReview = (questionUid: string, rating: ReviewRating) =>
  request<{ status: string; interval_days: number }>(
    `${S}/reviews/${encodeURIComponent(questionUid)}/grade-and-settle`,
    { method: 'POST', data: { rating } },
  )

export const getReviewSummary = () => request<ReviewSummary>(`${S}/reviews/summary`)

export interface StudyPreferences {
  default_granularity: Granularity
  review_reminder_enabled: boolean
  /** V4.2：体验账号（不显示偏好 / 提醒，后端也拒绝修改） */
  is_demo?: boolean
  /** V4.2：只有绑了邮箱的正式账号能开邮件复习提醒（旧后端不返回时按「有登录邮箱」判断） */
  reminder_available?: boolean
}

export const getPreferences = () => request<StudyPreferences>(`${S}/preferences`)

export const setPreferences = (next: { granularity?: Granularity; reminder?: boolean }) =>
  request<StudyPreferences>(`${S}/preferences`, {
    method: 'PUT',
    data: {
      ...(next.granularity ? { default_granularity: next.granularity } : {}),
      ...(typeof next.reminder === 'boolean' ? { review_reminder_enabled: next.reminder } : {}),
    },
  })

/** 轮询异步任务直到完成/失败；sleep 可注入以便单测 */
export async function pollStudyTask(
  taskId: string,
  opts: {
    onProgress?: (task: StudyTask) => void
    intervalMs?: number
    maxAttempts?: number
    fetchTask?: (id: string) => Promise<StudyTask>
    sleep?: (ms: number) => Promise<void>
  } = {},
): Promise<StudyTask> {
  const fetchTask = opts.fetchTask ?? getTask
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const max = opts.maxAttempts ?? 300
  for (let i = 0; i < max; i += 1) {
    const task = await fetchTask(taskId)
    opts.onProgress?.(task)
    if (task.status === 'completed') return task
    if (task.status === 'failed') throw new Error(task.error_message || task.stage_message || '任务失败')
    await sleep(opts.intervalMs ?? 1500)
  }
  throw new Error('任务处理超时，请稍后在学习集里查看')
}

export interface RoundSummary {
  round_id: string
  round_number: number
  mode: RoundMode
  status: string
  total_score: number | null
  max_score: number | null
  wrong_count: number
  question_count: number
  completed_at: string | null
}

export const listRounds = (chapterId: string) =>
  request<{ items: RoundSummary[] }>(`${S}/chapters/${encodeURIComponent(chapterId)}/rounds`).then((d) => d.items)
