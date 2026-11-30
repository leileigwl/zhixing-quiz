import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { DEMO_ENDING_SOON_HOURS, getDemoSession } from '../../services/api'
import './index.scss'

/** 体验账号「用邮箱注册」入口：登录页的升级模式（保留体验时的学习集与进度） */
export const DEMO_UPGRADE_URL = '/pages/login/index?mode=upgrade'

/** 体验账号剩余小时（向上取整，至少 1） */
export function demoHoursLeft(expiresAt: string, now: number = Date.now(), ttlHours?: number): number {
  const ms = Date.parse(expiresAt) - now
  const hours = Math.max(1, Math.ceil(ms / 3600000))
  // 本机时钟不准时也不显示超过账号寿命的数字
  return ttlHours && ttlHours > 0 ? Math.min(hours, ttlHours) : hours
}

/** 剩余不到 DEMO_ENDING_SOON_HOURS 小时：横幅换成「快结束了」 */
export function demoEndingSoon(expiresAt: string, now: number = Date.now()): boolean {
  const ms = Date.parse(expiresAt) - now
  return Number.isFinite(ms) && ms > 0 && ms < DEMO_ENDING_SOON_HOURS * 3600000
}

export function goUpgrade() {
  void Taro.navigateTo({ url: DEMO_UPGRADE_URL })
}

/**
 * 体验账号提示条（「今日」「我的」顶部）。V4.2：按钮改为「用邮箱注册」——原地升级体验账号，学习集和进度都留下
 * （以前是退出体验再去登录，体验数据会丢）；剩余不到 2 小时换成温和的「快结束了」提醒。
 */
export default function DemoBanner() {
  const session = getDemoSession()
  if (!session) return null
  const soon = demoEndingSoon(session.expires_at)
  const hours = demoHoursLeft(session.expires_at, Date.now(), session.ttl_hours)
  return (
    <View className={`zx-demo-banner ${soon ? 'is-ending' : ''}`} role='status'>
      <View className='zx-demo-text'>
        <Text className='zx-demo-title'>{soon ? '体验快结束了' : '你正在用体验账号'}</Text>
        <Text className='zx-demo-sub'>
          {soon
            ? `还剩不到 ${DEMO_ENDING_SOON_HOURS} 小时。用邮箱注册，学过的东西都能留下`
            : `约 ${hours} 小时后自动清除，用邮箱注册就能一直保存`}
        </Text>
      </View>
      <Text className='zx-demo-btn zx-press' onClick={goUpgrade}>
        用邮箱注册
      </Text>
    </View>
  )
}
