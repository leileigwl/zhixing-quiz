import { useCallback, useEffect, useRef, useState } from 'react'
import { Text, Textarea, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow, useUnload } from '@tarojs/taro'
import { waitForLogin } from '../../services/api'
import {
  getChapter,
  listRounds,
  pollStudyTask,
  saveDraft,
  startRound,
  submitRound,
  type RoundSummary,
} from '../../services/study/studyApi'
import {
  answeredCount,
  clearLocalDraft,
  createDraftSyncer,
  mergeDrafts,
  readLocalDraft,
  type DraftSyncer,
} from '../../services/study/draftStore'
import { taroStorage } from '../../services/study/taroStorage'
import { usePageParam, replaceTo, studyUrl } from '../../services/study/routes'
import { formatScore, progressText } from '../../services/study/reviewModel'
import type { RoundMode, RoundView, StudyChapter } from '../../services/study/types'
import MarkdownView from '../../components/workbench/MarkdownView'
import IcpFooter from '../../components/IcpFooter'
import InlineText from '../../components/workbench/InlineText'
import Crumbs from '../../components/workbench/Crumbs'
import { usePageEnter } from '../../components/motion'
import { PageSkeleton } from '../../components/Skeleton'
import { useSubmitLock } from '../../hooks/useSubmitLock'

type Stage = 'read' | 'answer'

/** 章节工作台：阶段① 读讲义（不显示答案）→ 阶段② 整章闭卷盲答（自动存草稿）→ 交卷批改 → 复盘 */
export default function ChapterStudyPage() {
  const chapterId = usePageParam('chapterId')
  const [chapter, setChapter] = useState<StudyChapter | null>(null)
  const [rounds, setRounds] = useState<RoundSummary[]>([])
  const [stage, setStage] = useState<Stage>('read')
  const [round, setRound] = useState<RoundView | null>(null)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [mode, setMode] = useState<RoundMode>('errors_only')
  const [peek, setPeek] = useState(false)
  const [busy, setBusy] = useState('')
  const syncer = useRef<DraftSyncer | null>(null)
  const rootRef = usePageEnter<HTMLDivElement>(chapter !== null)
  const lock = useSubmitLock()

  const load = useCallback(async () => {
    await waitForLogin()
    try {
      const data = await getChapter(chapterId)
      if (data.extract_status !== 'ready') {
        replaceTo(studyUrl.preview(chapterId, data.set_id))
        return
      }
      setChapter(data)
      const history = await listRounds(chapterId)
      setRounds(history)
      const open = history.find((r) => r.status === 'draft' || r.status === 'grading')
      if (open && !round) void enterAnswer('errors_only')
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId])

  useDidShow(() => {
    if (!chapter) void load()
  })
  useDidHide(() => void syncer.current?.flush())
  useUnload(() => {
    void syncer.current?.flush()
    syncer.current?.dispose()
  })
  useEffect(() => () => syncer.current?.dispose(), [])

  async function enterAnswer(requested: RoundMode) {
    setBusy('准备中…')
    try {
      const view = await startRound(chapterId, requested)
      if (view.status === 'grading') {
        setBusy('')
        return void waitGrading(view.round_id)
      }
      const uids = view.questions.map((q) => q.question_uid)
      const merged = mergeDrafts(view.draft, readLocalDraft(taroStorage, view.round_id), uids)
      syncer.current?.dispose()
      syncer.current = createDraftSyncer({
        roundId: view.round_id,
        initial: merged,
        storage: taroStorage,
        save: (a) => saveDraft(view.round_id, a),
      })
      setRound(view)
      setAnswers(merged)
      setStage('answer')
      setPeek(false)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '无法开始', icon: 'none' })
    } finally {
      setBusy('')
    }
  }

  async function waitGrading(roundId: string, taskId?: string) {
    setBusy('AI 正在按采分点批改…')
    try {
      if (taskId) {
        await pollStudyTask(taskId, { onProgress: (t) => setBusy(progressText(t.progress_done, t.progress_total, t.stage_message)) })
      } else {
        // 恢复中的批改：轮询轮次状态
        for (let i = 0; i < 200; i += 1) {
          const history = await listRounds(chapterId)
          const r = history.find((x) => x.round_id === roundId)
          if (r?.status === 'completed') break
          if (r?.status === 'failed') throw new Error('批改失败，请稍后重试')
          await new Promise((resolve) => setTimeout(resolve, 1500))
        }
      }
      clearLocalDraft(taroStorage, roundId)
      replaceTo(studyUrl.report(roundId))
    } catch (err) {
      Taro.showModal({ title: '批改未完成', content: (err as Error).message, showCancel: false })
      setBusy('')
    }
  }

  const onInput = (uid: string, text: string) => {
    setAnswers((prev) => ({ ...prev, [uid]: text }))
    syncer.current?.update(uid, text)
  }

  const onPeek = async () => {
    if (peek) return setPeek(false)
    const res = await Taro.showModal({
      title: '偷看讲义？',
      content: '闭卷提取才有效果。偷看后这一轮的分数就没那么可信了。',
      confirmText: '仍要看',
      cancelText: '继续闭卷',
    })
    if (res.confirm) setPeek(true)
  }

  const onSubmit = async () => {
    if (!round) return
    const uids = round.questions.map((q) => q.question_uid)
    const done = answeredCount(answers, uids)
    if (done < uids.length) {
      const res = await Taro.showModal({
        title: '还有题没写',
        content: `已答 ${done}/${uids.length} 题，空着的题会按 0 分计入重错。确定交卷？`,
        confirmText: '交卷',
      })
      if (!res.confirm) return
    }
    setBusy('提交中…')
    try {
      await syncer.current?.flush()
      const { task_id } = await submitRound(round.round_id, answers)
      syncer.current?.dispose()
      await waitGrading(round.round_id, task_id)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '交卷失败', icon: 'none' })
      setBusy('')
    }
  }

  const completed = rounds.filter((r) => r.status === 'completed')
  const lastWrong = completed[0]?.wrong_count ?? 0

  if (!chapter) {
    return (
      <View ref={rootRef} className='zx-rpage wb-page'>
        <PageSkeleton variant='chapter' />
      </View>
    )
  }

  return (
    <View ref={rootRef} className='zx-rpage wb-page'>
      <Crumbs
        items={[
          { label: '学习集', url: studyUrl.sets(), tab: true },
          { label: chapter.set_title, url: studyUrl.setDetail(chapter.set_id) },
        ]}
      />
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-title'>{chapter.title}</Text>
          <Text className='wb-sub'>
            {stage === 'read'
              ? `阶段① 读讲义 · ${chapter.questions.length} 道题等你讲出来`
              : `阶段② 闭卷盲答 · 第 ${round?.round_number} 轮${round?.mode === 'errors_only' ? '（只练上轮错题）' : ''} · 已答 ${answeredCount(answers, round?.questions.map((q) => q.question_uid) || [])}/${round?.questions.length}`}
          </Text>
        </View>
      </View>

      {stage === 'read' ? (
        <View className='wb-grid is-split'>
          <View className='wb-col'>
            <View className='wb-card'>
              <MarkdownView source={chapter.handout_markdown} />
            </View>
          </View>
          <View className='wb-col wb-sticky-col'>
            <View className='wb-card'>
              <Text className='wb-eyebrow'>读完后要回答的题（答案已隐藏）</Text>
              {chapter.questions.map((q) => (
                <View key={q.question_uid} className='wb-list-item'>
                  <Text className='wb-chip'>{q.order_index}</Text>
                  <InlineText className='wb-col' text={q.stem} />
                </View>
              ))}
            </View>
            {completed.length > 0 ? (
              <View className='wb-card'>
                <Text className='wb-eyebrow'>历史轮次</Text>
                {completed.map((r) => (
                  <View key={r.round_id} className='wb-list-item zx-press' onClick={() => replaceTo(studyUrl.report(r.round_id))}>
                    <Text className='wb-col'>{`第 ${r.round_number} 轮 · ${r.mode === 'errors_only' ? '错题' : '全章'}`}</Text>
                    <Text className='wb-chip'>{formatScore(r.total_score ?? 0, r.max_score ?? 0)}</Text>
                    {r.wrong_count ? <Text className='wb-chip is-warn'>{`${r.wrong_count} 错`}</Text> : null}
                  </View>
                ))}
                {lastWrong > 0 ? (
                  <View className='wb-segment' style={{ marginTop: '12px' }}>
                    <View className={`wb-seg-item ${mode === 'errors_only' ? 'is-active' : ''}`} onClick={() => setMode('errors_only')}>
                      <Text>{`只练错题（${lastWrong}）`}</Text>
                    </View>
                    <View className={`wb-seg-item ${mode === 'full' ? 'is-active' : ''}`} onClick={() => setMode('full')}>
                      <Text>重刷全章</Text>
                    </View>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      ) : (
        <View className='wb-grid is-split'>
          <View className='wb-col'>
            {round?.questions.map((q) => (
              <View key={q.question_uid} className='wb-card'>
                <Text className='wb-chip is-brand'>{`第 ${q.order_index} 题`}</Text>
                <View style={{ margin: '12px 0' }}>
                  <InlineText className='wb-item-title' text={q.stem} />
                </View>
                <Textarea
                  className='wb-textarea is-tall'
                  value={answers[q.question_uid] || ''}
                  maxlength={20000}
                  placeholder='闭卷，用你自己的话把它讲出来'
                  onInput={(e) => onInput(q.question_uid, e.detail.value)}
                />
              </View>
            ))}
          </View>
          <View className='wb-col wb-sticky-col'>
            <View className='wb-card'>
              <View className='wb-row'>
                <Text className='wb-eyebrow'>草稿每次输入都会自动保存</Text>
                <Text className='wb-chip zx-press' onClick={() => void onPeek()}>{peek ? '收起讲义' : '偷看讲义'}</Text>
              </View>
              {peek ? <MarkdownView source={chapter.handout_markdown} /> : null}
            </View>
          </View>
        </View>
      )}

      <View className='wb-sticky-bar'>
        {stage === 'read' ? (
          <View
            className={`wb-btn is-block ${busy ? 'is-disabled is-loading' : ''}`}
            aria-busy={!!busy}
            onClick={() => {
              if (!busy) void lock(() => enterAnswer(completed.length ? mode : 'full'))
            }}
          >
            <Text>{busy || '我已读完，开始闭卷盲答'}</Text>
          </View>
        ) : (
          <View
            className={`wb-btn is-block ${busy ? 'is-disabled is-loading' : ''}`}
            aria-busy={!!busy}
            onClick={() => {
              if (!busy) void lock(onSubmit)
            }}
          >
            <Text>{busy || '整章交卷批改'}</Text>
          </View>
        )}
      </View>
      <IcpFooter />
    </View>
  )
}
