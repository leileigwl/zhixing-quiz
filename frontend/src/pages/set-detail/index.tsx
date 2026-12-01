import { useCallback, useEffect, useState } from 'react'
import { Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { isDemoAccount, waitForLogin } from '../../services/api'
import {
  deleteSet,
  extractChapter,
  extractSetChapters,
  getSet,
  getSetProgress,
  pollStudyTask,
} from '../../services/study/studyApi'
import { go, pageParam, usePageParam, studyUrl } from '../../services/study/routes'
import { EXTRACT_STATUS_LABEL } from '../../services/study/reviewModel'
import {
  POLL_MS,
  reusedNoticeText,
  canPick,
  isSetProgress,
  defaultPick,
  extractResultMessage,
  progressDetail,
  progressPercent,
  shouldPoll,
  togglePick,
} from '../../services/study/bookProgress'
import type { ChapterBrief, ExtractStatus, LearningSetItem, SetProgress } from '../../services/study/types'
import IcpFooter from '../../components/IcpFooter'
import './index.scss'
import Crumbs, { goTab } from '../../components/workbench/Crumbs'
import { ProgressFill, usePageEnter, useStaggerIn } from '../../components/motion'
import { SkelLine, SkelRows } from '../../components/Skeleton'
import { useSubmitLock } from '../../hooks/useSubmitLock'

const STATUS_CLS: Record<ExtractStatus, string> = {
  outlined: '',
  extracting: 'is-sky',
  preview: 'is-butter',
  ready: 'is-ok',
  failed: 'is-warn',
}

/**
 * 学习集详情：章节目录 + 各章状态，按需拆题 / 去预览确认 / 开始学习。
 * V4.1：多章节（整本书）显示「整本书进度」并轮询；「挑几章来拆」默认勾前 2 个没拆的章节，一次提交；
 * 重复上传同一份资料时（?reused=1）顶部提示「这份资料之前传过，已直接打开」。
 */
export default function SetDetailPage() {
  const setId = usePageParam('setId')
  const [reusedNotice, setReusedNotice] = useState(() => reusedNoticeText(pageParam('reused')))
  const [data, setData] = useState<(LearningSetItem & { chapters: ChapterBrief[] }) | null>(null)
  const [busy, setBusy] = useState<string>('')
  const [progress, setProgress] = useState<SetProgress | null>(null)
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [notice, setNotice] = useState('')
  const [visible, setVisible] = useState(true)
  const rootRef = usePageEnter<HTMLDivElement>(data !== null)
  const listRef = useStaggerIn<HTMLDivElement>(data !== null)
  const lock = useSubmitLock()

  const isBook = (data?.chapters.length || 0) > 1 && !data?.is_starter

  const load = useCallback(async () => {
    await waitForLogin()
    try {
      // 先取进度再取目录：目录至少和进度一样新，轮询结束那一刻章节状态不会停在「解析中」
      const p = await getSetProgress(setId).catch(() => null)
      const detail = await getSet(setId)
      setData(detail)
      // 旧后端没有 /progress（或返回结构不对）、单章 / 官方指南：不显示进度卡
      setProgress((detail.chapters?.length || 0) > 1 && !detail.is_starter && isSetProgress(p) ? p : null)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
    }
  }, [setId])

  useDidShow(() => {
    setVisible(true)
    void load()
  })
  useDidHide(() => setVisible(false))

  // 有章节在排队 / 在拆时每 3 秒刷新一次；页面藏起来就停
  const polling = visible && shouldPoll(progress)
  useEffect(() => {
    if (!polling) return undefined
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [polling, load])

  const startPicking = () => {
    setNotice('')
    setPicked(defaultPick(data?.chapters || []))
    setPicking(true)
  }

  const submitPicked = async () => {
    if (!picked.length || submitting) return
    setSubmitting(true)
    try {
      const res = await extractSetChapters(setId, { chapter_ids: picked })
      setNotice(extractResultMessage(res))
      setPicking(false)
      setPicked([])
      await load()
    } catch (err) {
      setNotice((err as Error).message || '没有开始拆，请稍后再试')
    } finally {
      setSubmitting(false)
    }
  }

  const onChapter = async (ch: ChapterBrief) => {
    if (picking) {
      if (canPick(ch.extract_status)) setPicked((p) => togglePick(p, ch.chapter_id))
      return
    }
    if (ch.extract_status === 'ready') return go(studyUrl.chapter(ch.chapter_id))
    if (ch.extract_status === 'preview') return go(studyUrl.preview(ch.chapter_id, setId))
    if (busy) return
    if (ch.extract_status === 'extracting') {
      Taro.showToast({ title: '正在解析，稍等片刻', icon: 'none' })
      return
    }
    setBusy(ch.chapter_id)
    try {
      const { task_id } = await extractChapter(ch.chapter_id)
      await pollStudyTask(task_id)
      go(studyUrl.preview(ch.chapter_id, setId))
    } catch (err) {
      Taro.showModal({ title: '解析失败', content: (err as Error).message, showCancel: false })
    } finally {
      setBusy('')
      void load()
    }
  }

  const onDelete = async () => {
    const res = await Taro.showModal({
      title: '删除学习集',
      content: '章节、练习记录和重错卡都会一起删除，且无法恢复。',
      confirmText: '删除',
      confirmColor: '#d4462f',
    })
    if (!res.confirm) return
    await deleteSet(setId)
    goTab(studyUrl.sets(), '学习集')
  }

  const chapters = data?.chapters || []
  // V4.4：体验账号不显示删除（后端同样 403）
  const demo = isDemoAccount()
  const firstReady = chapters.find((c) => c.extract_status === 'ready')
  const pickableCount = chapters.filter((c) => canPick(c.extract_status)).length

  return (
    <View ref={rootRef} className='zx-rpage wb-page'>
      <Crumbs items={[{ label: '学习集', url: studyUrl.sets(), tab: true }]} />
      <View className='wb-head'>
        <View className='wb-col'>
          {data?.is_starter ? <Text className='wb-eyebrow'>官方指南</Text> : null}
          {data ? (
            <>
              <Text className='wb-title'>{data.title}</Text>
              <Text className='wb-sub'>{`${chapters.length} 章 · ${chapters.filter((c) => c.extract_status === 'ready').length} 章可练`}</Text>
            </>
          ) : (
            <View role='status' aria-label='正在加载'>
              <SkelLine width='62%' size='title' />
              <SkelLine width='36%' size='sm' />
            </View>
          )}
        </View>
      </View>

      {reusedNotice ? (
        <View className='sd-notice' role='status'>
          <Text className='sd-notice-text'>{reusedNotice}</Text>
          <Text className='sd-notice-close zx-press' onClick={() => setReusedNotice('')}>
            知道了
          </Text>
        </View>
      ) : null}

      {isBook && progress ? (
        <View className='wb-card sd-progress'>
          <Text className='wb-eyebrow'>整本书进度</Text>
          <View className='sd-progress-row'>
            <Text className='sd-progress-big'>{`${progress.done} / ${progress.total}`}</Text>
            <Text className='sd-progress-unit'>章拆好了</Text>
          </View>
          <View className='wb-progress' aria-label={`已拆好 ${progressPercent(progress)}%`}>
            <ProgressFill className='wb-progress-bar' percent={progressPercent(progress)} />
          </View>
          <Text className='wb-item-meta sd-progress-detail'>{progressDetail(progress)}</Text>
          {notice ? <Text className='sd-progress-notice'>{notice}</Text> : null}
          {pickableCount > 0 && !picking ? (
            <View className='wb-btn is-small sd-pick-btn' onClick={startPicking}>
              <Text>挑几章来拆题</Text>
            </View>
          ) : null}
          {picking ? (
            <Text className='wb-item-meta sd-pick-tip'>点下面的章节来勾选。一次挑几章就好，拆好一章就能先练一章。</Text>
          ) : null}
        </View>
      ) : null}

      {firstReady && !picking ? (
        <View className='wb-btn is-block' onClick={() => go(studyUrl.chapter(firstReady.chapter_id))}>
          <Text>{`从「${firstReady.title}」开始`}</Text>
        </View>
      ) : null}

      {data === null ? (
        <>
          <View className='zx-skel zx-skel-btn' />
          <SkelRows rows={3} />
        </>
      ) : null}

      {data === null ? null : (
      <View ref={listRef} className='wb-card' style={{ marginTop: '12px' }}>
        {chapters.map((ch) => (
          <View
            key={ch.chapter_id}
            className={`wb-list-item zx-press ${picking && !canPick(ch.extract_status) ? 'sd-unpickable' : ''}`}
            onClick={() => void lock(() => onChapter(ch))}
          >
            {picking && canPick(ch.extract_status) ? (
              <View
                className={`sd-check ${picked.includes(ch.chapter_id) ? 'is-on' : ''}`}
                role='checkbox'
                aria-checked={picked.includes(ch.chapter_id)}
                aria-label={`选择 ${ch.title}`}
              >
                <Text>{picked.includes(ch.chapter_id) ? '✓' : ''}</Text>
              </View>
            ) : (
              <Text className='wb-chip'>{ch.order_index}</Text>
            )}
            <View className='wb-col'>
              <Text className='wb-item-title'>{ch.title}</Text>
              <Text className='wb-item-meta'>
                {[
                  `${ch.char_count} 字`,
                  ch.question_count ? `${ch.question_count} 题` : '',
                  ch.rounds_completed ? `已练 ${ch.rounds_completed} 轮` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </View>
            <Text className={`wb-chip ${STATUS_CLS[ch.extract_status]}`}>
              {busy === ch.chapter_id ? '解析中…' : ch.extract_status === 'outlined' ? '点此拆题' : EXTRACT_STATUS_LABEL[ch.extract_status]}
            </Text>
          </View>
        ))}
      </View>
      )}

      {picking ? (
        <View className='wb-sticky-bar sd-pick-bar'>
          <View className='wb-btn is-ghost sd-pick-cancel' onClick={() => setPicking(false)}>
            <Text>取消</Text>
          </View>
          <View
            className={`wb-btn sd-pick-go ${!picked.length || submitting ? 'is-disabled' : ''}`}
            onClick={() => void submitPicked()}
          >
            <Text>{submitting ? '正在开始…' : picked.length ? `拆选中的 ${picked.length} 章` : '先勾选章节'}</Text>
          </View>
        </View>
      ) : null}

      {data && !picking && !demo ? (
        <View className='wb-btn is-danger is-small sd-delete' onClick={() => void onDelete()}>
          <Text>删除学习集</Text>
        </View>
      ) : null}
      <IcpFooter />
    </View>
  )
}
