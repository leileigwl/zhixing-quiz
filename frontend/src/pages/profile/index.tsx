import { useCallback, useRef, useState } from 'react'
import { Image, Input, Text, View } from '@tarojs/components'
import { Switch } from '@nutui/nutui-react-taro'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import {
  getCachedUser,
  getLoginEmail,
  getUserProfile,
  logout,
  setCachedUser,
  updateUserProfile,
  uploadAvatarWebFile,
  waitForLogin,
  type UserProfile,
} from '../../services/api'
import { compressAvatarImage, validateAvatarFile } from '../../services/avatarImage'
import { getPreferences, getReviewSummary, setPreferences } from '../../services/study/studyApi'
import { GRANULARITY_LABEL } from '../../services/study/reviewModel'
import type { Granularity, ReviewSummary } from '../../services/study/types'
import ResponsiveNav from '../../components/ResponsiveNav'
import IcpFooter from '../../components/IcpFooter'
import DemoBanner from '../../components/DemoBanner'
import LineIcon from '../../components/LineIcon'

/** Tab 3「我的」：账号（头像 / 昵称 / 退出）+ 重错池总览 + 工作台偏好（默认颗粒度、复习提醒）+ AI 接口预留 */
export default function ProfilePage() {
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [summary, setSummary] = useState<ReviewSummary | null>(null)
  const [granularity, setGranularity] = useState<Granularity>('medium')
  const [reminder, setReminder] = useState(false)
  const [nickname, setNickname] = useState('')
  const [dockVisible, setDockVisible] = useState(true)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const email = getLoginEmail()

  const load = useCallback(async () => {
    await waitForLogin()
    const [p, s, prefs] = await Promise.all([
      getUserProfile().catch(() => null),
      getReviewSummary().catch(() => null),
      getPreferences().catch(() => null),
    ])
    if (p) {
      setProfile(p)
      setNickname(p.nickname)
    }
    if (s) setSummary(s)
    if (prefs) {
      setGranularity(prefs.default_granularity)
      setReminder(prefs.review_reminder_enabled)
    }
  }, [])

  useDidHide(() => setDockVisible(false))
  useDidShow(() => {
    setDockVisible(true)
    Taro.eventCenter.trigger('zx:tab-change', 'profile')
    void load()
  })

  const saveNickname = async () => {
    const trimmed = nickname.trim()
    if (!trimmed || trimmed === profile?.nickname) return
    try {
      await updateUserProfile({ nickname: trimmed.slice(0, 20) })
      const cached = getCachedUser()
      if (cached) setCachedUser({ ...cached, nickname: trimmed })
      Taro.showToast({ title: '昵称已保存', icon: 'none' })
    } catch (err) {
      Taro.showToast({ title: (err as Error).message, icon: 'none' })
    }
  }

  const onAvatarFile = async (e: { target: HTMLInputElement }) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const problem = validateAvatarFile({ name: file.name, size: file.size, type: file.type })
    if (problem) {
      Taro.showToast({ title: problem, icon: 'none' })
      return
    }
    try {
      const blob = await compressAvatarImage(file)
      const res = await uploadAvatarWebFile(blob, 'avatar.jpg')
      setProfile((p) => (p ? { ...p, avatar_url: res.avatar_url } : p))
      const cached = getCachedUser()
      if (cached) setCachedUser({ ...cached, avatar_url: res.avatar_url })
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '上传失败', icon: 'none' })
    }
  }

  const savePrefs = async (next: { granularity?: Granularity; reminder?: boolean }) => {
    try {
      const res = await setPreferences(next)
      setGranularity(res.default_granularity)
      setReminder(res.review_reminder_enabled)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message, icon: 'none' })
    }
  }

  const onLogout = async () => {
    const res = await Taro.showModal({ title: '退出登录', content: '退出后需要重新用邮箱验证码登录。', confirmText: '退出' })
    if (res.confirm) logout()
  }

  const name = profile?.nickname || getCachedUser()?.nickname || '同学'

  return (
    <View className='zx-rpage zx-with-sidenav wb-page'>
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-eyebrow'>我的</Text>
          <Text className='wb-title'>学习档案</Text>
        </View>
      </View>

      <DemoBanner />

      <View className='wb-grid is-split'>
        <View className='wb-col'>
          <View className='wb-card'>
            <View className='wb-row'>
              <View className='zx-press' onClick={() => fileRef.current?.click()} aria-label='更换头像'>
                {profile?.avatar_url ? (
                  <Image src={profile.avatar_url} mode='aspectFill' style={{ width: '64px', height: '64px', borderRadius: '50%' }} />
                ) : (
                  <View className='wb-chip is-brand' style={{ width: '64px', height: '64px', borderRadius: '50%', justifyContent: 'center', fontSize: '24px' }}>
                    <Text>{name[0]}</Text>
                  </View>
                )}
              </View>
              <View className='wb-col'>
                <Input className='wb-input' value={nickname} maxlength={20} placeholder='昵称' onInput={(e) => setNickname(e.detail.value)} onBlur={() => void saveNickname()} />
                {email ? <Text className='wb-item-meta'>{email}</Text> : null}
              </View>
            </View>
            {process.env.TARO_ENV === 'h5' ? (
              <input ref={fileRef} type='file' accept='image/*' style={{ display: 'none' }} onChange={onAvatarFile} />
            ) : null}
          </View>

          <View className='wb-section-title'>
            <LineIcon name='target' size={18} />
            <Text>重错池</Text>
          </View>
          <View className='wb-card'>
            <View className='wb-row'>
              <View className='wb-col'>
                <Text className='wb-big'>{summary ? summary.due : '—'}</Text>
                <Text className='wb-item-meta'>今天到期</Text>
              </View>
              <View className='wb-col'>
                <Text className='wb-big'>{summary ? summary.active : '—'}</Text>
                <Text className='wb-item-meta'>在复习中</Text>
              </View>
              <View className='wb-col'>
                <Text className='wb-big'>{summary ? summary.mastered : '—'}</Text>
                <Text className='wb-item-meta'>已毕业</Text>
              </View>
            </View>
          </View>
        </View>

        <View className='wb-col'>
          <View className='wb-section-title'>
            <LineIcon name='layers' size={18} />
            <Text>工作台偏好</Text>
          </View>
          <View className='wb-card'>
            <Text className='wb-field-label'>纯文章默认拆题颗粒度</Text>
            <View className='wb-segment'>
              {(Object.keys(GRANULARITY_LABEL) as Granularity[]).map((g) => (
                <View key={g} className={`wb-seg-item ${granularity === g ? 'is-active' : ''}`} onClick={() => void savePrefs({ granularity: g })}>
                  <Text>{GRANULARITY_LABEL[g].split(' · ')[0]}</Text>
                </View>
              ))}
            </View>
            <Text className='wb-item-meta'>{GRANULARITY_LABEL[granularity]}</Text>
            <View className='wb-list-item'>
              <View className='wb-col'>
                <Text className='wb-item-title'>每日复习邮件提醒</Text>
                <Text className='wb-item-meta'>每天 8 点，有到期重错题时发一封，只写题数不写答案</Text>
              </View>
              <Switch checked={reminder} onChange={(value) => void savePrefs({ reminder: value })} />
            </View>
            <View className='wb-list-item'>
              <View className='wb-col'>
                <Text className='wb-item-title'>自定义 AI 接口</Text>
                <Text className='wb-item-meta'>即将开放：接入你自己的模型来拆题和批改</Text>
              </View>
              <Text className='wb-chip'>预留</Text>
            </View>
          </View>

          {process.env.TARO_ENV === 'h5' ? (
            <View className='wb-btn is-ghost is-block' onClick={() => void onLogout()}>
              <Text>退出登录</Text>
            </View>
          ) : null}
        </View>
      </View>

      <IcpFooter />
      {process.env.TARO_ENV === 'h5' && dockVisible ? <ResponsiveNav activeKey='profile' /> : null}
    </View>
  )
}
