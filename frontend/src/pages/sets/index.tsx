import { useCallback, useState } from 'react'
import { Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { isDemoAccount, waitForLogin } from '../../services/api'
import { listSets } from '../../services/study/studyApi'
import { go, studyUrl } from '../../services/study/routes'
import { setPracticeProgress, setSubtitle } from '../../services/study/reviewModel'
import type { LearningSetItem, SourceMode } from '../../services/study/types'
import ResponsiveNav from '../../components/ResponsiveNav'
import IcpFooter from '../../components/IcpFooter'
import GradingNotice from '../../components/GradingNotice'
import EmptyState from '../../components/EmptyState'
import StatusTag, { type TagTone } from '../../components/workbench/StatusTag'
import { ProgressFill, usePageEnter } from '../../components/motion'
import { SkelCard } from '../../components/Skeleton'

const MODE_LABEL: Record<SourceMode, { text: string; tone: TagTone }> = {
  single_article: { text: '单篇文章', tone: 'sky' },
  book_mixed: { text: '书 / 课程', tone: 'ink' },
  paired: { text: '讲义 + 答案', tone: 'ok' },
  starter_guide: { text: '官方指南', tone: 'butter' },
}

/** Tab 2「学习集」：所有学习集（不做文件夹分类），按最近学习排序 */
export default function SetsPage() {
  const [sets, setSets] = useState<LearningSetItem[] | null>(null)
  const [dockVisible, setDockVisible] = useState(true)
  // V4.4：体验账号不提供导入入口
  const demo = isDemoAccount()
  const rootRef = usePageEnter<HTMLDivElement>(sets !== null)

  const load = useCallback(async () => {
    await waitForLogin()
    try {
      setSets(await listSets())
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
    }
  }, [])

  useDidHide(() => setDockVisible(false))
  useDidShow(() => {
    setDockVisible(true)
    Taro.eventCenter.trigger('zx:tab-change', 'sets')
    void load()
  })

  return (
    <View ref={rootRef} className='zx-rpage zx-with-sidenav wb-page'>
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-eyebrow'>学习集</Text>
          <Text className='wb-title'>{sets ? `${sets.length} 个学习集` : '学习集'}</Text>
        </View>
        {demo ? null : (
          <View className='wb-btn is-small sets-import' onClick={() => go(studyUrl.importPage())}>
            <Text>+ 导入</Text>
          </View>
        )}
      </View>

      <GradingNotice active={dockVisible} />

      {sets === null ? (
        <>
          <SkelCard lines={3} tag />
          <SkelCard lines={3} tag />
        </>
      ) : null}

      {sets && sets.length === 0 ? (
        <EmptyState
          icon='upload'
          title='还没有学习集'
          desc='一篇背诵稿、一本书，或讲义加配套答案，都可以导入'
          actionText={demo ? undefined : '导入第一份资料'}
          onAction={demo ? undefined : () => go(studyUrl.importPage())}
        />
      ) : null}

      {(sets || []).map((s) => {
        const mode = MODE_LABEL[s.source_mode] || MODE_LABEL.single_article
        const practice = setPracticeProgress(s)
        return (
          <View key={s.set_id} className='wb-card zx-press' onClick={() => go(studyUrl.setDetail(s.set_id))}>
            <View className='wb-row'>
              <StatusTag tone={mode.tone}>{mode.text}</StatusTag>
              {s.error_count > 0 ? <StatusTag tone='warn'>{`${s.error_count} 道重错`}</StatusTag> : null}
            </View>
            <Text className='wb-item-title' style={{ marginTop: '12px' }}>{s.title}</Text>
            <Text className='wb-item-meta'>{setSubtitle(s.ready_chapters, s.chapter_count, 0)}</Text>
            <View className='wb-set-progress'>
              <View className='wb-set-progress-head'>
                <Text className='wb-set-progress-label'>{practice.label}</Text>
                {practice.total ? <Text className='wb-set-progress-pct'>{`${practice.percent}%`}</Text> : null}
              </View>
              <View
                className='wb-set-progress-track'
                role='progressbar'
                aria-label={practice.label}
                aria-valuemin={0}
                aria-valuemax={practice.total}
                aria-valuenow={practice.done}
              >
                <ProgressFill className='wb-set-progress-fill' percent={practice.percent} />
              </View>
            </View>
          </View>
        )
      })}

      <IcpFooter />
      {process.env.TARO_ENV === 'h5' && dockVisible ? <ResponsiveNav activeKey='sets' /> : null}
    </View>
  )
}
