import { Text, View } from '@tarojs/components'
import { getDemoSession, logout } from '../../services/api'
import './index.scss'

/** 体验账号剩余小时（向上取整，至少 1） */
export function demoHoursLeft(expiresAt: string, now: number = Date.now(), ttlHours?: number): number {
  const ms = Date.parse(expiresAt) - now
  const hours = Math.max(1, Math.ceil(ms / 3600000))
  // 本机时钟不准时也不显示超过账号寿命的数字
  return ttlHours && ttlHours > 0 ? Math.min(hours, ttlHours) : hours
}

/** V4.1：用一键体验账号时，在「今日」「我的」顶部提示到期会清除，并提供去邮箱登录的入口 */
export default function DemoBanner() {
  const session = getDemoSession()
  if (!session) return null
  return (
    <View className='zx-demo-banner' role='status'>
      <View className='zx-demo-text'>
        <Text className='zx-demo-title'>你正在用体验账号</Text>
        <Text className='zx-demo-sub'>{`约 ${demoHoursLeft(session.expires_at, Date.now(), session.ttl_hours)} 小时后自动清除，想长期保存请用邮箱登录`}</Text>
      </View>
      <Text className='zx-demo-btn zx-press' onClick={() => logout()}>
        用邮箱登录
      </Text>
    </View>
  )
}
