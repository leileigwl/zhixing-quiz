import { useCallback, useRef } from 'react'

/**
 * V4.2 防重复提交：同一时刻只让一个提交在途，在途时再点直接忽略（返回 undefined）。
 * 用 ref 而不是 state：两次点击落在同一帧里、state 还没更新时也拦得住。
 */
export function useSubmitLock() {
  const inflight = useRef(false)
  return useCallback(async <R>(fn: () => Promise<R>): Promise<R | undefined> => {
    if (inflight.current) return undefined
    inflight.current = true
    try {
      return await fn()
    } finally {
      inflight.current = false
    }
  }, [])
}
