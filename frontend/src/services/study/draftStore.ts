/**
 * 整章盲答双层草稿：本地（每次输入防抖写入）+ 服务端（节流同步）。
 * 纯逻辑，存储与时钟可注入，便于单测；页面层用 Taro storage 适配。
 */

export interface KVStorage {
  get(key: string): unknown
  set(key: string, value: unknown): void
  remove(key: string): void
}

export interface LocalDraft {
  answers: Record<string, string>
  updatedAt: number
}

const PREFIX = 'zx_v4_draft_'

export function draftKey(roundId: string): string {
  return `${PREFIX}${roundId}`
}

export function readLocalDraft(storage: KVStorage, roundId: string): LocalDraft | null {
  const raw = storage.get(draftKey(roundId)) as LocalDraft | null | undefined
  if (!raw || typeof raw !== 'object' || typeof raw.answers !== 'object' || raw.answers === null) {
    return null
  }
  return { answers: { ...raw.answers }, updatedAt: Number(raw.updatedAt) || 0 }
}

/**
 * 合并服务端草稿与本地草稿：逐题取非空内容，同一题两边都有时以本地为准
 *（本地是每次输入即写，永远不旧于服务端节流同步的版本）。
 */
export function mergeDrafts(
  server: Record<string, string> | null | undefined,
  local: LocalDraft | null,
  allowedUids: string[],
): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const uid of allowedUids) {
    const l = local?.answers?.[uid]
    const s = server?.[uid]
    if (typeof l === 'string' && l.length > 0) merged[uid] = l
    else if (typeof s === 'string' && s.length > 0) merged[uid] = s
  }
  return merged
}

export function answeredCount(answers: Record<string, string>, uids: string[]): number {
  return uids.filter((uid) => (answers[uid] || '').trim().length > 0).length
}

export interface DraftSyncer {
  /** 每次输入调用：立即写本地，按节流间隔同步服务端 */
  update(uid: string, text: string): void
  /** 立即同步（切后台 / 离开页面 / 交卷前） */
  flush(): Promise<void>
  current(): Record<string, string>
  dispose(): void
}

export function createDraftSyncer(opts: {
  roundId: string
  initial: Record<string, string>
  storage: KVStorage
  save: (answers: Record<string, string>) => Promise<unknown>
  intervalMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}): DraftSyncer {
  const interval = opts.intervalMs ?? 5000
  const now = opts.now ?? (() => Date.now())
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  let answers = { ...opts.initial }
  let dirty = false
  let timer: unknown = null
  let disposed = false

  const writeLocal = () => {
    try {
      opts.storage.set(draftKey(opts.roundId), { answers, updatedAt: now() } satisfies LocalDraft)
    } catch {
      // 存储配额满时忽略，服务端草稿兜底
    }
  }

  const flush = async () => {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
    if (!dirty || disposed) return
    dirty = false
    try {
      await opts.save({ ...answers })
    } catch {
      dirty = true // 失败下次再同步
    }
  }

  return {
    update(uid, text) {
      if (disposed) return
      answers = { ...answers, [uid]: text }
      dirty = true
      writeLocal()
      if (timer === null) {
        timer = setTimer(() => {
          timer = null
          void flush()
        }, interval)
      }
    },
    flush,
    current: () => ({ ...answers }),
    dispose() {
      if (timer !== null) clearTimer(timer)
      timer = null
      disposed = true
    },
  }
}

export function clearLocalDraft(storage: KVStorage, roundId: string): void {
  storage.remove(draftKey(roundId))
}
