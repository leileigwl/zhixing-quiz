import { useCallback, useState } from 'react'
import { Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { getCachedUser, isDemoAccount, waitForLogin } from '../../services/api'
import { getReviewSummary, listSets } from '../../services/study/studyApi'
import { go, studyUrl } from '../../services/study/routes'
import { setSubtitle } from '../../services/study/reviewModel'
import type { LearningSetItem, ReviewSummary } from '../../services/study/types'
import { setNavDueCount } from '../../components/SideNav/navBadge'
import ResponsiveNav from '../../components/ResponsiveNav'
import IcpFooter from '../../components/IcpFooter'
import GradingNotice from '../../components/GradingNotice'
import LineIcon from '../../components/LineIcon'
import EmptyState from '../../components/EmptyState'
import { usePageEnter, useStaggerIn } from '../../components/motion'
import { SkelRows } from '../../components/Skeleton'

/** Tab 1「今日」：全局 Anki 待复习置顶 + 最近续练 + 快捷导入 + 最近学习集 */
export default function TodayPage() {
  const [summary, setSummary] = useState<ReviewSummary | null>(null)
  const [sets, setSets] = useState<LearningSetItem[] | null>(null)
  const [dockVisible, setDockVisible] = useState(true)
  const nickname = getCachedUser()?.nickname || '同学'
  // V4.4：体验账号不提供导入入口
  const demo = isDemoAccount()
  const rootRef = usePageEnter<HTMLDivElement>(summary !== null || sets !== null)
  const draftsRef = useStaggerIn<HTMLDivElement>(summary !== null)
  const setsRef = useStaggerIn<HTMLDivElement>(sets !== null)

  const load = useCallback(async () => {
    await waitForLogin()
    try {
      const [s, list] = await Promise.all([getReviewSummary(), listSets()])
      setSummary(s)
      setSets(list)
      setNavDueCount(s.due)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
    }
  }, [])

  useDidHide(() => setDockVisible(false))
  useDidShow(() => {
    setDockVisible(true)
    Taro.eventCenter.trigger('zx:tab-change', 'index')
    void load()
  })

  const due = summary?.due ?? 0
  const drafts = summary?.recent_drafts ?? []

  return (
    <View ref={rootRef} className='zx-rpage zx-with-sidenav wb-page'>
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-eyebrow'>今日</Text>
          <Text className='wb-title'>{`${nickname}，今天讲出来几道？`}</Text>
        </View>
      </View>

      <GradingNotice active={dockVisible} />

      <View className='wb-grid is-split'>
        <View className='wb-col'>
          <View className='wb-card wb-card-hero'>
            <Text className='wb-eyebrow'>重错题间隔复习</Text>
            <View className='wb-row' style={{ marginTop: '12px' }}>
              <View className='wb-col'>
                <Text className='wb-big'>{summary ? due : '—'}</Text>
                <Text className='wb-sub'>
                  {due > 0
                    ? '道题到了复习时间，闭卷讲一遍'
                    : summary && summary.active > 0
                      ? `今天没有到期的题，池子里还有 ${summary.active} 道在排队`
                      : '答错或标为重错的题会按遗忘曲线回来'}
                </Text>
              </View>
              {due > 0 ? (
                <View className='wb-btn is-light' onClick={() => go(studyUrl.anki())}>
                  <Text>开始复习</Text>
                </View>
              ) : null}
            </View>
            {summary && summary.mastered > 0 ? (
              <Text className='wb-sub'>{`已毕业 ${summary.mastered} 道`}</Text>
            ) : null}
          </View>

          <View className='wb-section-title'>
            <LineIcon name='pen' size={18} />
            <Text>接着练</Text>
          </View>
          {summary === null ? (
            <SkelRows rows={1} />
          ) : drafts.length === 0 ? (
            <View className='wb-card'>
              <Text className='wb-sub'>没有未交卷的章节。进入任意学习集的章节开始一轮盲答。</Text>
            </View>
          ) : (
            <View ref={draftsRef} className='wb-card'>
              {drafts.map((d) => (
                <View key={d.round_id} className='wb-list-item zx-press' onClick={() => go(studyUrl.chapter(d.chapter_id))}>
                  <View className='wb-col'>
                    <Text className='wb-item-title'>{d.chapter_title}</Text>
                    <Text className='wb-item-meta'>{`${d.set_title} · 第 ${d.round_number} 轮${d.status === 'grading' ? ' · 批改中' : ' · 草稿已保存'}`}</Text>
                  </View>
                  <Text className='wb-chip is-brand'>续练</Text>
                </View>
              ))}
            </View>
          )}
        </View>

        <View className='wb-col'>
          {demo ? null : (
            <View className='wb-card wb-card-sky today-import'>
              <View className='wb-row'>
                <View className='wb-col'>
                  <Text className='wb-item-title'>导入新资料</Text>
                  <Text className='wb-item-meta'>一篇文章、一本书，或讲义 + 配套答案</Text>
                </View>
                <View className='wb-btn is-small' onClick={() => go(studyUrl.importPage())}>
                  <Text>导入</Text>
                </View>
              </View>
            </View>
          )}

          <View className='wb-section-title'>
            <LineIcon name='layers' size={18} />
            <Text>最近学习集</Text>
          </View>
          {sets === null ? (
            <SkelRows rows={2} />
          ) : sets.length === 0 ? (
            demo ? (
              <EmptyState icon='layers' title='还没有学习集' desc='示例学习集正在准备，稍后刷新看看' />
            ) : (
              <EmptyState icon='upload' title='还没有学习集' desc='导入一份资料，就能开始闭卷练习' actionText='去导入' onAction={() => go(studyUrl.importPage())} />
            )
          ) : (
            <View ref={setsRef} className='wb-card'>
              {sets.slice(0, 4).map((s) => (
                <View key={s.set_id} className='wb-list-item zx-press' onClick={() => go(studyUrl.setDetail(s.set_id))}>
                  <View className='wb-col'>
                    <Text className='wb-item-title'>{s.title}</Text>
                    <Text className='wb-item-meta'>{setSubtitle(s.ready_chapters, s.chapter_count, s.error_count)}</Text>
                  </View>
                  {s.is_starter ? <Text className='wb-chip is-butter'>官方指南</Text> : null}
                </View>
              ))}
              {sets.length > 4 ? (
                <View className='wb-list-item zx-press' onClick={() => Taro.switchTab({ url: studyUrl.sets() })}>
                  <Text className='wb-item-meta'>{`查看全部 ${sets.length} 个学习集 →`}</Text>
                </View>
              ) : null}
            </View>
          )}
        </View>
      </View>

      <IcpFooter />
      {process.env.TARO_ENV === 'h5' && dockVisible ? <ResponsiveNav activeKey='index' /> : null}
    </View>
  )
}
