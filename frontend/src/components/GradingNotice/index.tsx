import { useEffect, useRef, useState } from 'react'
import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { getRoundStatus } from '../../services/study/studyApi'
import { readPending, refreshPending, removePending, type PendingGrade } from '../../services/study/gradingWatch'
import { taroStorage } from '../../services/study/taroStorage'
import { go, studyUrl } from '../../services/study/routes'

const BUSY_POLL_MS = 4000

/**
 * V4.3「今日」「学习集」顶部的小提示：交卷后离开复盘页去看别的，这里显示「N 章批改中」；
 * 批改好了弹一次「批改完成」并变成可点的徽标（点开复盘页）；失败显示「批改没成功，点开重试」。
 * active = 页面当前可见（页面的 useDidShow / useDidHide 传进来）：只在可见时轮询。
 */
export default function GradingNotice({ active }: { active: boolean }) {
  const [list, setList] = useState<PendingGrade[]>(() => readPending(taroStorage))
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!active) return
    let cancelled = false
    const tick = async () => {
      if (!readPending(taroStorage).length) {
        setList([])
        return
      }
      const { list: next, justDone } = await refreshPending(taroStorage, getRoundStatus)
      if (cancelled) return
      setList(next)
      if (justDone.length) {
        Taro.showToast({ title: justDone.length > 1 ? `${justDone.length} 章批改完成` : '批改完成', icon: 'success' })
      }
      if (next.some((p) => !p.done && !p.failed)) timer.current = setTimeout(() => void tick(), BUSY_POLL_MS)
    }
    void tick()
    return () => {
      cancelled = true
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }
  }, [active])

  if (!list.length) return null
  const done = list.filter((p) => p.done)
  const failed = list.filter((p) => p.failed)
  const busy = list.filter((p) => !p.done && !p.failed)

  const open = (p: PendingGrade) => {
    if (p.done) {
      removePending(taroStorage, p.roundId)
      setList(readPending(taroStorage))
    }
    void go(studyUrl.report(p.roundId))
  }

  const first = done[0] || failed[0] || busy[0]
  const tone = done.length ? '' : failed.length ? 'is-failed' : 'is-busy'
  const text = done.length
    ? `批改完成 · ${first.title || '本章'}${done.length > 1 ? ` 等 ${done.length} 章` : ''}`
    : failed.length
      ? `批改没成功 · ${first.title || '本章'}`
      : `${busy.length} 章正在批改，好了会提醒你`
  const action = done.length ? '看结果 ›' : failed.length ? '去重试 ›' : '查看 ›'

  return (
    <View
      className={`wb-grade-notice zx-press ${tone}`}
      role='status'
      aria-live='polite'
      data-testid='grade-notice'
      onClick={() => open(first)}
    >
      <View className='wb-grade-notice-dot' />
      <Text className='wb-grade-notice-text'>{text}</Text>
      <Text className='wb-grade-notice-go'>{action}</Text>
    </View>
  )
}
