import { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from '@tarojs/components'
import { padRect, placeTip, type GuideStep, type Rect, type TipPlacement } from '../../services/onboarding/importGuide'
import './index.scss'

interface CoachMarksProps {
  steps: GuideStep[]
  index: number
  onNext: () => void
  onPrev: () => void
  onSkip: () => void
}

const TIP_ESTIMATE = 190

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight }
}

function measure(id: string): Rect | null {
  const el = document.getElementById(id)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { top: r.top, left: r.left, width: r.width, height: r.height }
}

/**
 * V4.1 新手引导遮罩（仅 H5）：把目标控件「挖空」高亮，旁边放一个说明气泡（上一步 / 下一步 / 跳过）。
 * 目标用 id 定位；切步时先把目标滚到屏幕中间再量尺寸，窗口缩放 / 滚动时跟着重新量。
 */
export default function CoachMarks({ steps, index, onNext, onPrev, onSkip }: CoachMarksProps) {
  const step = steps[index]
  const [hole, setHole] = useState<Rect | null>(null)
  const [tip, setTip] = useState<TipPlacement | null>(null)
  const tipRef = useRef<HTMLElement | null>(null)
  const isLast = index === steps.length - 1

  const relayout = useCallback(() => {
    if (!step) return
    const rect = measure(step.target)
    const vp = viewport()
    if (!rect) {
      setHole(null)
      setTip(placeTip({ top: vp.height / 2, left: vp.width / 2, width: 0, height: 0 }, vp, TIP_ESTIMATE))
      return
    }
    const padded = padRect(rect, vp)
    setHole(padded)
    const h = tipRef.current?.offsetHeight || TIP_ESTIMATE
    setTip(placeTip(padded, vp, h))
  }, [step])

  useEffect(() => {
    if (!step) return undefined
    const el = document.getElementById(step.target)
    el?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    let frame = requestAnimationFrame(() => {
      relayout()
      // 气泡渲染后用真实高度再摆一次
      frame = requestAnimationFrame(relayout)
    })
    const onChange = () => relayout()
    window.addEventListener('resize', onChange)
    window.addEventListener('scroll', onChange, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', onChange)
      window.removeEventListener('scroll', onChange, true)
    }
  }, [step, relayout])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSkip()
      else if (e.key === 'ArrowRight' || e.key === 'Enter') onNext()
      else if (e.key === 'ArrowLeft') onPrev()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onNext, onPrev, onSkip])

  if (!step) return null

  return (
    <View className='cm-root' role='dialog' aria-modal='true' aria-label={`新手引导 第 ${index + 1} 步，共 ${steps.length} 步`}>
      {hole ? (
        <View
          className='cm-hole'
          style={{ top: `${hole.top}px`, left: `${hole.left}px`, width: `${hole.width}px`, height: `${hole.height}px` }}
        />
      ) : (
        <View className='cm-dim' />
      )}
      <View
        className={`cm-tip is-${tip?.side || 'below'}`}
        ref={(node: unknown) => {
          tipRef.current = (node as HTMLElement | null) ?? null
        }}
        style={tip ? { top: `${tip.top}px`, left: `${tip.left}px`, width: `${tip.width}px` } : { visibility: 'hidden' }}
      >
        <View className='cm-tip-head'>
          <Text className='cm-count'>
            {index + 1} / {steps.length}
          </Text>
          <Text className='cm-skip' onClick={onSkip}>
            跳过
          </Text>
        </View>
        <Text className='cm-tip-title'>{step.title}</Text>
        <Text className='cm-tip-body'>{step.body}</Text>
        <View className='cm-actions'>
          {index > 0 ? (
            <Text className='cm-btn is-ghost' onClick={onPrev}>
              上一步
            </Text>
          ) : null}
          <Text className='cm-btn' onClick={onNext}>
            {isLast ? '知道了' : '下一步'}
          </Text>
        </View>
      </View>
    </View>
  )
}
