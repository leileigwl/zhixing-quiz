import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { DockIndicator, noteDockSwitch } from '../motion'
import './index.scss'

/** V4.0 收敛为 3 Tab：今日 / 学习集 / 我的 */
export type DockTabKey = 'index' | 'sets' | 'profile'

interface FloatingDockProps {
  activeKey: DockTabKey
  onSwitch?: (key: DockTabKey, path: string) => void
}

export const DOCK_TABS: Array<{ key: DockTabKey; label: string; url: string }> = [
  { key: 'index', label: '今日', url: '/pages/index/index' },
  { key: 'sets', label: '学习集', url: '/pages/sets/index' },
  { key: 'profile', label: '我的', url: '/pages/profile/index' },
]

export function DockGlyph({ kind, active }: { kind: DockTabKey; active: boolean }) {
  const toneClass = active ? 'is-dark' : 'is-light'

  if (kind === 'index') {
    return (
      <View className={`dock-glyph glyph-home ${toneClass}`}>
        <View className='gh-roof' />
        <View className='gh-body'>
          <View className='gh-door' />
        </View>
      </View>
    )
  }
  if (kind === 'sets') {
    return (
      <View className={`dock-glyph glyph-pocket ${toneClass}`}>
        <View className='gp-flap' />
        <View className='gp-box' />
      </View>
    )
  }
  return (
    <View className={`dock-glyph glyph-user ${toneClass}`}>
      <View className='gu-head' />
      <View className='gu-shoulder' />
    </View>
  )
}

export default function FloatingDock({ activeKey, onSwitch }: FloatingDockProps) {
  const handleTap = (item: (typeof DOCK_TABS)[number]) => {
    if (onSwitch) {
      onSwitch(item.key, item.url)
      return
    }
    if (item.key === activeKey) return
    noteDockSwitch(
      DOCK_TABS.findIndex((t) => t.key === activeKey),
      DOCK_TABS.findIndex((t) => t.key === item.key),
    )
    Taro.switchTab({ url: item.url })
  }

  return (
    <View className='zx-dock-wrap'>
      <View className='zx-dock-pill'>
        {DOCK_TABS.map((item, index) => {
          const isActive = item.key === activeKey
          return (
            <View
              key={item.key}
              className={`zx-dock-tab zx-press ${isActive ? 'is-active' : ''}`}
              onClick={() => handleTap(item)}
              aria-label={item.label}
            >
              {isActive ? <DockIndicator activeIndex={index} /> : null}
              <DockGlyph kind={item.key} active={isActive} />
              <Text className='zx-dock-sr'>{item.label}</Text>
            </View>
          )
        })}
      </View>
    </View>
  )
}
