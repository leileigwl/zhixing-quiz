import { useCallback, useState } from 'react'
import { Text, View } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { waitForLogin } from '../../services/api'
import { deleteSet, extractChapter, getSet, pollStudyTask } from '../../services/study/studyApi'
import { go, pageParam, studyUrl } from '../../services/study/routes'
import { EXTRACT_STATUS_LABEL } from '../../services/study/reviewModel'
import type { ChapterBrief, ExtractStatus, LearningSetItem } from '../../services/study/types'
import IcpFooter from '../../components/IcpFooter'

const STATUS_CLS: Record<ExtractStatus, string> = {
  outlined: '',
  extracting: 'is-sky',
  preview: 'is-butter',
  ready: 'is-ok',
  failed: 'is-warn',
}

/** 学习集详情：章节目录 + 各章状态，按需拆题 / 去预览确认 / 开始学习 */
export default function SetDetailPage() {
  const setId = pageParam('setId')
  const [data, setData] = useState<(LearningSetItem & { chapters: ChapterBrief[] }) | null>(null)
  const [busy, setBusy] = useState<string>('')

  const load = useCallback(async () => {
    await waitForLogin()
    try {
      setData(await getSet(setId))
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
    }
  }, [setId])

  useDidShow(() => void load())

  const onChapter = async (ch: ChapterBrief) => {
    if (ch.extract_status === 'ready') return go(studyUrl.chapter(ch.chapter_id))
    if (ch.extract_status === 'preview') return go(studyUrl.preview(ch.chapter_id, setId))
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
    Taro.navigateBack().catch(() => Taro.switchTab({ url: studyUrl.sets() }))
  }

  const chapters = data?.chapters || []
  const firstReady = chapters.find((c) => c.extract_status === 'ready')

  return (
    <View className='zx-rpage wb-page'>
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-eyebrow'>{data?.is_starter ? '官方指南' : '学习集'}</Text>
          <Text className='wb-title'>{data?.title || '加载中…'}</Text>
          {data ? (
            <Text className='wb-sub'>{`${chapters.length} 章 · ${chapters.filter((c) => c.extract_status === 'ready').length} 章可练`}</Text>
          ) : null}
        </View>
      </View>

      {firstReady ? (
        <View className='wb-btn is-block' onClick={() => go(studyUrl.chapter(firstReady.chapter_id))}>
          <Text>{`从「${firstReady.title}」开始`}</Text>
        </View>
      ) : null}

      <View className='wb-card' style={{ marginTop: '12px' }}>
        {chapters.map((ch) => (
          <View key={ch.chapter_id} className='wb-list-item zx-press' onClick={() => void onChapter(ch)}>
            <Text className='wb-chip'>{ch.order_index}</Text>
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

      {data ? (
        <View className='wb-btn is-danger is-small' onClick={() => void onDelete()}>
          <Text>删除学习集</Text>
        </View>
      ) : null}
      <IcpFooter />
    </View>
  )
}
