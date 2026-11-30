/**
 * V4.2 动效层：小程序 / 测试用的静态替身（H5 构建会改用同目录 index.h5.tsx）。
 * 接口与 H5 版一致：不播任何动画，直接渲染最终状态。
 */
import { useRef, type PropsWithChildren, type RefObject } from 'react'
import { Text, View } from '@tarojs/components'
import { progressScale } from './env'

export function MotionRoot({ children }: PropsWithChildren) {
  return <>{children}</>
}

export function usePageEnter<T extends HTMLElement = HTMLElement>(_ready = true): RefObject<T> {
  return useRef<T>(null)
}

export function useStaggerIn<T extends HTMLElement = HTMLElement>(_ready: boolean): RefObject<T> {
  return useRef<T>(null)
}

export function CountUp({ value, suffix = '', className }: { value: number; suffix?: string; className?: string }) {
  return <Text className={className}>{`${value}${suffix}`}</Text>
}

export function ProgressFill({ percent, className }: { percent: number; className?: string }) {
  return <View className={className} style={{ width: `${progressScale(percent) * 100}%` }} />
}

export function DockIndicator(_props: { activeIndex: number }) {
  return <View className='zx-dock-indicator' />
}

export function noteDockSwitch(_fromIndex: number, _toIndex: number) {}

export function __resetDockMemory() {}

export function installOverlaySpring(): () => void {
  return () => undefined
}
