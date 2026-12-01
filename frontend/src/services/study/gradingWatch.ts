/**
 * V4.3 异步批改的前端状态：
 * - 交卷后立即进复盘页，复盘页用 createRoundPoller 轮询 /rounds/{id}/status（1s → 3s 退避，done/failed 停，
 *   页面隐藏暂停、回来续上）；
 * - 交卷的轮次记进本地「在批改」清单（pendingGrades），用户离开去看别的页面也没关系：
 *   「今日」「学习集」展示时检查一次，批改好了弹一次「批改完成」并显示可点的小徽标。
 * 纯逻辑（无 Taro 依赖）便于单测；存储与请求都可注入。
 */
import type { KVStorage } from './draftStore'

export type GradePhase = 'draft' | 'queued' | 'grading' | 'done' | 'failed'

export interface RoundStatus {
  round_id: string
  chapter_id: string
  chapter_title?: string
  set_id?: string
  set_title?: string
  round_number: number
  status: string
  phase: GradePhase
  job_id?: string | null
  job_status?: string | null
  attempts?: number
  max_attempts?: number
  task_id?: string | null
  progress_done: number
  progress_total: number
  stage_message: string
  error_message: string
  total_score?: number | null
  max_score?: number | null
  wrong_count?: number | null
}

export interface PendingGrade {
  roundId: string
  title: string
  submittedAt: number
  /** 批改完成，但用户还没看（徽标显示用） */
  done?: boolean
  failed?: boolean
  /** 已经弹过「批改完成」提示 */
  notified?: boolean
}

const KEY = 'zx_pending_grades_v1'
const MAX_AGE_MS = 24 * 3600 * 1000
const MAX_ITEMS = 10

/** 第 n 次轮询（从 0 开始）之后等多久：1s, 1.5s, 2s, 2.5s, 3s, 3s… */
export function nextPollDelay(attempt: number): number {
  return Math.min(3000, 1000 + 500 * Math.max(0, attempt))
}

/** 给用户看的进度文案（不暴露模型 / 队列细节） */
export function gradingText(s: Pick<RoundStatus, 'phase' | 'progress_done' | 'progress_total'> | null, elapsedMs = 0): string {
  if (!s || s.phase === 'queued') return elapsedMs > 8000 ? '排队的人有点多，马上轮到你…' : '已交卷，正在排队批改…'
  if (s.phase === 'grading') {
    const total = s.progress_total || 0
    if (total > 0 && s.progress_done > 0) return `AI 正在对照采分点批改（${s.progress_done}/${total}）`
    return 'AI 正在对照采分点逐题批改…'
  }
  if (s.phase === 'done') return '批改完成'
  if (s.phase === 'failed') return '这次批改没成功'
  return ''
}

export function readPending(storage: KVStorage, now = Date.now()): PendingGrade[] {
  let raw: unknown
  try {
    raw = storage.get(KEY)
  } catch {
    return []
  }
  let list: unknown = raw
  if (typeof raw === 'string') {
    try {
      list = raw ? JSON.parse(raw) : []
    } catch {
      list = []
    }
  }
  if (!Array.isArray(list)) return []
  return list
    .filter((p): p is PendingGrade => !!p && typeof p.roundId === 'string' && typeof p.submittedAt === 'number')
    .filter((p) => now - p.submittedAt < MAX_AGE_MS)
}

function writePending(storage: KVStorage, list: PendingGrade[]) {
  try {
    if (list.length) storage.set(KEY, JSON.stringify(list.slice(0, MAX_ITEMS)))
    else storage.remove(KEY)
  } catch {
    /* 存储满 / 隐私模式：只是少一个提醒 */
  }
}

export function addPending(storage: KVStorage, roundId: string, title: string, now = Date.now()) {
  const rest = readPending(storage, now).filter((p) => p.roundId !== roundId)
  writePending(storage, [{ roundId, title, submittedAt: now }, ...rest])
}

export function updatePending(storage: KVStorage, roundId: string, patch: Partial<PendingGrade>) {
  const list = readPending(storage)
  if (!list.some((p) => p.roundId === roundId)) return
  writePending(storage, list.map((p) => (p.roundId === roundId ? { ...p, ...patch } : p)))
}

/** 用户已经看到结果（打开过复盘页 / 点了徽标）：从清单移除 */
export function removePending(storage: KVStorage, roundId: string) {
  writePending(storage, readPending(storage).filter((p) => p.roundId !== roundId))
}

/**
 * 检查清单里还在批改的轮次（每轮一次请求）；返回最新清单与「这次刚完成、还没提示过」的轮次。
 * 某轮请求失败（网络抖动 / 轮次已删除 404）：网络错误保留，404 移除。
 */
export async function refreshPending(
  storage: KVStorage,
  fetchStatus: (roundId: string) => Promise<RoundStatus>,
): Promise<{ list: PendingGrade[]; justDone: PendingGrade[] }> {
  const list = readPending(storage)
  const next: PendingGrade[] = []
  const justDone: PendingGrade[] = []
  for (const p of list) {
    if (p.done || p.failed) {
      next.push(p)
      continue
    }
    try {
      const s = await fetchStatus(p.roundId)
      if (s.phase === 'done') {
        const item = { ...p, done: true, notified: true }
        if (!p.notified) justDone.push(item)
        next.push(item)
      } else if (s.phase === 'failed') next.push({ ...p, failed: true })
      else if (s.phase === 'draft') continue
      else next.push(p)
    } catch (err) {
      const e = err as { statusCode?: number; message?: string }
      if (e?.statusCode !== 404 && e?.message !== 'ENDPOINT_NOT_FOUND') next.push(p)
    }
  }
  writePending(storage, next)
  return { list: next, justDone }
}

export interface RoundPoller {
  start: () => void
  /** 页面隐藏：停掉计时器（不丢状态） */
  pause: () => void
  /** 页面重新显示：立即查一次再继续退避 */
  resume: () => void
  stop: () => void
}

/**
 * 轮询一轮的批改状态：done / failed 停；pause/resume 对应 useDidHide / useDidShow。
 * 请求出错不算失败（网络抖动），按同样的退避继续。
 */
export function createRoundPoller(opts: {
  fetchStatus: () => Promise<RoundStatus>
  onStatus: (s: RoundStatus) => void
  onError?: (err: unknown) => void
  delay?: (attempt: number) => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (h: unknown) => void
}): RoundPoller {
  const delay = opts.delay ?? nextPollDelay
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  let attempt = 0
  let timer: unknown = null
  let running = false
  let finished = false
  let inFlight = false

  const schedule = () => {
    if (!running || finished) return
    timer = setTimer(() => void tick(), delay(attempt))
    attempt += 1
  }

  const tick = async () => {
    timer = null
    if (!running || finished || inFlight) return
    inFlight = true
    try {
      const s = await opts.fetchStatus()
      if (!running && !finished) return
      opts.onStatus(s)
      if (s.phase === 'done' || s.phase === 'failed') {
        finished = true
        running = false
        return
      }
    } catch (err) {
      opts.onError?.(err)
    } finally {
      inFlight = false
    }
    schedule()
  }

  const halt = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }

  return {
    start() {
      finished = false
      running = true
      attempt = 0
      halt()
      void tick()
    },
    pause() {
      running = false
      halt()
    },
    resume() {
      if (finished || running) return
      running = true
      halt()
      void tick()
    },
    stop() {
      running = false
      finished = true
      halt()
    },
  }
}
