import { useCallback, useState } from 'react'
import { Text, Textarea, View } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { waitForLogin } from '../../services/api'
import { getDueReviews, gradeReview, settleReview } from '../../services/study/studyApi'
import { go, studyUrl } from '../../services/study/routes'
import { RATING_LABEL, formatScore } from '../../services/study/reviewModel'
import type { DueReviewItem, ReviewGradeResult, ReviewRating } from '../../services/study/types'
import RubricChecklist from '../../components/workbench/RubricChecklist'
import MarkdownView from '../../components/workbench/MarkdownView'
import IcpFooter from '../../components/IcpFooter'
import ProgressLine from '../../components/workbench/ProgressLine'
import InlineText from '../../components/workbench/InlineText'
import Crumbs, { goTab } from '../../components/workbench/Crumbs'
import { usePageEnter } from '../../components/motion'
import { PageSkeleton } from '../../components/Skeleton'
import { useSubmitLock } from '../../hooks/useSubmitLock'

const RATINGS: ReviewRating[] = ['again', 'hard', 'good']

/** 全局 Anki 混刷：跨学习集到期单题，盲答 → 采分点批改 → 自评推进 SM-2 */
export default function AnkiReviewPage() {
  const [queue, setQueue] = useState<DueReviewItem[] | null>(null)
  const [index, setIndex] = useState(0)
  const [answer, setAnswer] = useState('')
  const [result, setResult] = useState<ReviewGradeResult | null>(null)
  const [busy, setBusy] = useState('')
  const [doneCount, setDoneCount] = useState(0)
  const rootRef = usePageEnter<HTMLDivElement>(queue !== null)
  const lock = useSubmitLock()

  const load = useCallback(async () => {
    await waitForLogin()
    try {
      const data = await getDueReviews()
      setQueue(data.items)
      setIndex(0)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
    }
  }, [])

  useDidShow(() => {
    if (!queue) void load()
  })

  const card = queue?.[index]

  const onGrade = async () => {
    if (!card) return
    setBusy('AI 正在批改…')
    try {
      setResult(await gradeReview(card.question_uid, answer))
    } catch (err) {
      Taro.showToast({ title: (err as Error).message, icon: 'none' })
    } finally {
      setBusy('')
    }
  }

  const onRate = async (rating: ReviewRating) => {
    if (!card) return
    setBusy('记录中…')
    try {
      await settleReview(card.question_uid, rating)
      setDoneCount((n) => n + 1)
      setIndex((i) => i + 1)
      setAnswer('')
      setResult(null)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message, icon: 'none' })
    } finally {
      setBusy('')
    }
  }

  if (!queue) {
    return (
      <View ref={rootRef} className='zx-rpage wb-page'>
        <PageSkeleton variant='review' />
      </View>
    )
  }

  if (!card) {
    return (
      <View ref={rootRef} className='zx-rpage wb-page'>
        <View className='wb-card wb-card-hero'>
          <Text className='wb-title'>{doneCount ? `今天复习了 ${doneCount} 道` : '今天没有到期的题'}</Text>
          <Text className='wb-sub'>答得越顺，下次回来的间隔越长；连续三次清晰讲出就毕业。</Text>
        </View>
        <View className='wb-btn is-block' onClick={() => goTab('/pages/index/index', '今日')}>
          <Text>回到今日</Text>
        </View>
        <IcpFooter />
      </View>
    )
  }

  return (
    <View ref={rootRef} className='zx-rpage wb-page'>
      <Crumbs items={[{ label: '今日', url: '/pages/index/index', tab: true }]} />
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-eyebrow'>{`重错复习 · ${index + 1}/${queue.length}`}</Text>
          <Text className='wb-chip is-sky zx-press' onClick={() => go(studyUrl.chapter(card.chapter_id))}>
            {`《${card.set_title}》· ${card.chapter_title}`}
          </Text>
        </View>
      </View>
      <ProgressLine percent={(index / queue.length) * 100} />

      <View className='wb-card' style={{ marginTop: '20px' }}>
        <InlineText className='wb-item-title' text={card.stem} />
        <Textarea
          className='wb-textarea is-tall'
          style={{ marginTop: '16px' }}
          value={answer}
          disabled={!!result}
          maxlength={20000}
          placeholder='闭卷讲一遍'
          onInput={(e) => setAnswer(e.detail.value)}
        />
      </View>

      {result ? (
        <View className='wb-card'>
          <View className='wb-row'>
            <Text className='wb-item-title'>{`得分 ${formatScore(result.score, result.max_score)}`}</Text>
            <Text className='wb-chip is-brand'>{`建议：${RATING_LABEL[result.suggested_rating]}`}</Text>
          </View>
          <RubricChecklist rubrics={result.rubric_checks} />
          <Text className='wb-field-label'>标准答案</Text>
          <View className='wb-answer-box is-standard'>
            <InlineText text={result.standard_answer} />
          </View>
          {result.source_anchor ? (
            <>
              <Text className='wb-field-label'>讲义原文</Text>
              <MarkdownView source={result.source_anchor} />
            </>
          ) : null}
        </View>
      ) : null}

      <View className='wb-sticky-bar'>
        {result ? (
          RATINGS.map((r) => (
            <View
              key={r}
              className={`wb-btn is-block is-small ${r === result.suggested_rating ? '' : 'is-ghost'} ${busy ? 'is-disabled' : ''}`}
              aria-busy={!!busy}
              onClick={() => {
                if (!busy) void lock(() => onRate(r))
              }}
            >
              <Text>{RATING_LABEL[r]}</Text>
            </View>
          ))
        ) : (
          <View
            className={`wb-btn is-block ${busy ? 'is-disabled is-loading' : ''}`}
            aria-busy={!!busy}
            onClick={() => {
              if (!busy) void lock(onGrade)
            }}
          >
            <Text>{busy || '提交，看采分点'}</Text>
          </View>
        )}
      </View>
      <IcpFooter />
    </View>
  )
}
