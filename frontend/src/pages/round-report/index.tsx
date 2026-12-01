import { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow, useUnload } from '@tarojs/taro'
import { waitForLogin } from '../../services/api'
import { flagAnswer, getRoundReport, getRoundStatus, retryRound } from '../../services/study/studyApi'
import {
  createRoundPoller,
  gradingText,
  removePending,
  updatePending,
  type RoundPoller,
  type RoundStatus,
} from '../../services/study/gradingWatch'
import { clearLocalDraft } from '../../services/study/draftStore'
import { taroStorage } from '../../services/study/taroStorage'
import { usePageParam, replaceTo, studyUrl } from '../../services/study/routes'
import { countByStatus, formatScore, scorePercent } from '../../services/study/reviewModel'
import type { RoundReport } from '../../services/study/types'
import RubricChecklist from '../../components/workbench/RubricChecklist'
import MarkdownView from '../../components/workbench/MarkdownView'
import IcpFooter from '../../components/IcpFooter'
import InlineText from '../../components/workbench/InlineText'
import Crumbs, { goTab, navigateCrumb } from '../../components/workbench/Crumbs'
import { CountUp, usePageEnter } from '../../components/motion'
import { PageSkeleton, SkelCard } from '../../components/Skeleton'
import { optimistic } from '../../services/study/optimistic'

/**
 * 分轮复盘：我的作答 + 采分点打勾 + 标准答案 + 原文锚点；可手动标 / 取消重错。
 * V4.3 异步批改：交卷后直接进这里，先显示「批改中」（骨架 + 进度文案），轮询 /status（1s→3s 退避，
 * 页面隐藏暂停、回来续上）；用户随时可以离开去看别的页面，回来自动接上；失败可「重试」。
 */
export default function RoundReportPage() {
  const roundId = usePageParam('roundId')
  const [report, setReport] = useState<RoundReport | null>(null)
  const [status, setStatus] = useState<RoundStatus | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [startedAt] = useState(() => Date.now())
  const [, setNowTick] = useState(0)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [pendingFlag, setPendingFlag] = useState<Record<string, boolean>>({})
  const rootRef = usePageEnter<HTMLDivElement>(report !== null)
  const poller = useRef<RoundPoller | null>(null)

  const loadReport = useCallback(async () => {
    try {
      setReport(await getRoundReport(roundId))
      removePending(taroStorage, roundId)
      clearLocalDraft(taroStorage, roundId)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
    }
  }, [roundId])

  const onStatus = useCallback((s: RoundStatus) => {
    setStatus(s)
    if (s.phase === 'done') void loadReport()
    else if (s.phase === 'failed') updatePending(taroStorage, roundId, { failed: true })
  }, [loadReport, roundId])

  const ensurePoller = useCallback(() => {
    if (!poller.current) {
      poller.current = createRoundPoller({ fetchStatus: () => getRoundStatus(roundId), onStatus })
    }
    return poller.current
  }, [roundId, onStatus])

  const load = useCallback(async () => {
    await waitForLogin()
    if (report) return
    ensurePoller().start()
  }, [report, ensurePoller])

  useDidShow(() => void load())
  useDidHide(() => poller.current?.pause())
  useUnload(() => poller.current?.stop())
  useEffect(() => () => poller.current?.stop(), [])

  // 「排队有点多」文案需要随时间变化：批改中每 4s 重渲染一次
  const grading = !report && (!status || status.phase === 'queued' || status.phase === 'grading')
  useEffect(() => {
    if (!grading) return
    const h = setInterval(() => setNowTick((n) => n + 1), 4000)
    return () => clearInterval(h)
  }, [grading])

  const onRetry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      await retryRound(roundId)
      updatePending(taroStorage, roundId, { failed: false, done: false, notified: false })
      setStatus((prev) => (prev ? { ...prev, phase: 'queued', error_message: '' } : prev))
      ensurePoller().start()
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '重试失败', icon: 'none' })
    } finally {
      setRetrying(false)
    }
  }

  const withFlag = (prev: RoundReport | null, uid: string, flagged: boolean, isError?: boolean): RoundReport | null => {
    if (!prev) return prev
    const items = prev.items.map((it) =>
      it.question_uid === uid
        ? { ...it, manual_error_flag: flagged, is_error: isError ?? (flagged || it.auto_wrong) }
        : it,
    )
    return { ...prev, items, wrong_count: items.filter((it) => it.is_error).length }
  }

  // V4.2 乐观切换：先显示「已标重错 ✓」，请求失败退回原状态；同一题在途时不重复提交
  const toggleFlag = async (uid: string, flagged: boolean) => {
    if (pendingFlag[uid]) return
    const snapshot = report
    setPendingFlag((p) => ({ ...p, [uid]: true }))
    try {
      const res = await optimistic(
        () => setReport((prev) => withFlag(prev, uid, flagged)),
        () => flagAnswer(roundId, uid, flagged),
        () => setReport(snapshot),
      )
      setReport((prev) => withFlag(prev, uid, flagged, res.is_error))
      Taro.showToast({ title: flagged ? '已加入重错复习' : '已取消重错', icon: 'none' })
    } catch (err) {
      Taro.showToast({ title: (err as Error).message, icon: 'none' })
    } finally {
      setPendingFlag((p) => ({ ...p, [uid]: false }))
    }
  }

  if (!report && status && status.phase !== 'done') {
    const failed = status.phase === 'failed'
    const total = status.progress_total || 0
    const pct = total > 0 ? Math.round((status.progress_done / total) * 100) : 0
    return (
      <View ref={rootRef} className='zx-rpage wb-page'>
        <Crumbs
          items={[
            { label: '学习集', url: studyUrl.sets(), tab: true },
            ...(status.set_id ? [{ label: status.set_title || '学习集详情', url: studyUrl.setDetail(status.set_id) }] : []),
            { label: status.chapter_title || '本章', url: studyUrl.chapter(status.chapter_id) },
          ]}
        />
        <View className='wb-head'>
          <View className='wb-col'>
            <Text className='wb-title'>{`第 ${status.round_number} 轮复盘`}</Text>
          </View>
        </View>
        <View className={`wb-card wb-card-hero wb-grading ${failed ? 'is-failed' : ''}`} role='status' aria-live='polite'>
          <Text className='wb-eyebrow'>{failed ? '批改未完成' : '批改中'}</Text>
          <Text className='wb-grading-text'>{gradingText(status, Date.now() - startedAt)}</Text>
          {failed ? (
            <>
              <Text className='wb-sub'>作答已经保存好了，重试不用重新写。</Text>
              <View className={`wb-btn is-light ${retrying ? 'is-disabled' : ''}`} style={{ marginTop: '12px' }} onClick={() => void onRetry()}>
                <Text>{retrying ? '正在重新提交…' : '重试'}</Text>
              </View>
            </>
          ) : (
            <>
              <View className='wb-grading-bar'>
                <View className='wb-grading-fill' style={{ width: `${Math.max(6, pct)}%` }} />
              </View>
              <Text className='wb-sub'>不用在这里等：去看讲义、刷别的章节都行，批好了会提醒你。</Text>
            </>
          )}
        </View>
        {failed ? null : (
          <>
            <SkelCard lines={4} tag />
            <SkelCard lines={3} tag />
          </>
        )}
        <View className='wb-report-end' />
        <View className='wb-sticky-tray'>
          <View className='wb-sticky-bar'>
            <View className='wb-btn is-ghost is-block' onClick={() => goTab(studyUrl.sets(), '学习集')}>
              <Text>先去学习集</Text>
            </View>
            <View className='wb-btn is-block' onClick={() => goTab('/pages/index/index', '今日')}>
              <Text>回今日</Text>
            </View>
          </View>
        </View>
        <IcpFooter />
      </View>
    )
  }

  if (!report) {
    return (
      <View ref={rootRef} className='zx-rpage wb-page'>
        <PageSkeleton variant='report' />
      </View>
    )
  }

  const pct = scorePercent(report.total_score, report.max_score)

  return (
    <View ref={rootRef} className='zx-rpage wb-page'>
      <Crumbs
        items={[
          { label: '学习集', url: studyUrl.sets(), tab: true },
          { label: report.set_title, url: studyUrl.setDetail(report.set_id) },
          { label: report.chapter_title, url: studyUrl.chapter(report.chapter_id) },
        ]}
      />
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-title'>{`第 ${report.round_number} 轮复盘`}</Text>
        </View>
      </View>

      <View className='wb-card wb-card-hero'>
        <View className='wb-row'>
          <View className='wb-col'>
            <CountUp className='wb-big' value={pct} suffix='%' />
            <Text className='wb-sub'>{`得分 ${formatScore(report.total_score, report.max_score)} · ${report.wrong_count} 道进入重错复习`}</Text>
          </View>
        </View>
      </View>

      {report.items.map((it) => {
        const counts = countByStatus(it.rubric_checks)
        const expanded = open[it.question_uid] ?? it.is_error
        return (
          <View key={it.question_uid} className='wb-card'>
            <View className='wb-row'>
              <Text className={`wb-chip ${it.is_error ? 'is-warn' : 'is-ok'}`}>
                {`第 ${it.order_index} 题 · ${formatScore(it.score, it.max_score)}`}
              </Text>
              <Text
                className={`wb-chip zx-press ${it.manual_error_flag ? 'is-warn' : ''}`}
                onClick={() => void toggleFlag(it.question_uid, !it.manual_error_flag)}
              >
                {it.manual_error_flag ? '已标重错 ✓' : it.auto_wrong ? '自动重错' : '标为重错'}
              </Text>
            </View>
            <View style={{ margin: '12px 0' }}>
              <InlineText className='wb-item-title' text={it.stem} />
            </View>
            <Text className='wb-item-meta'>{`命中 ${counts.full} · 部分 ${counts.partial} · 遗漏 ${counts.missed}${it.grader === 'heuristic' ? ' · 关键词兜底批改' : ''}`}</Text>
            <Text className='wb-field-label'>我的作答</Text>
            <View className='wb-answer-box'>{it.user_answer || '（未作答）'}</View>
            <Text className='wb-field-label'>采分点</Text>
            <RubricChecklist rubrics={it.rubric_checks} />
            <View className='wb-row zx-press' style={{ marginTop: '12px' }} onClick={() => setOpen({ ...open, [it.question_uid]: !expanded })}>
              <Text className='wb-chip is-brand'>{expanded ? '收起标准答案' : '展开标准答案与原文'}</Text>
            </View>
            {expanded ? (
              <>
                <Text className='wb-field-label'>标准答案</Text>
                <View className='wb-answer-box is-standard'>
                  <InlineText text={it.standard_answer} />
                </View>
                {it.source_anchor ? (
                  <>
                    <Text className='wb-field-label'>讲义原文</Text>
                    <MarkdownView source={it.source_anchor} />
                  </>
                ) : null}
              </>
            ) : null}
          </View>
        )
      })}

      <View className='wb-report-end' />
      <View className='wb-sticky-tray'>
        <View className='wb-sticky-bar'>
          <View className='wb-btn is-ghost is-block' onClick={() => navigateCrumb({ label: report.set_title, url: studyUrl.setDetail(report.set_id) })}>
            <Text>回到目录</Text>
          </View>
          <View className='wb-btn is-block' onClick={() => replaceTo(studyUrl.chapter(report.chapter_id))}>
            <Text>{report.wrong_count ? '再练一轮错题' : '再练一轮'}</Text>
          </View>
        </View>
      </View>
      <IcpFooter />
    </View>
  )
}
