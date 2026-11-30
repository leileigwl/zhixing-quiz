/**
 * V4.1 导入页新手引导（coach mark：高亮一个控件 → 下一步）的纯逻辑：步骤、是否看过、气泡摆放位置。
 * 页面组件只负责量尺寸和渲染，这里没有任何 DOM / Taro 依赖，便于单测。
 */
import Taro from '@tarojs/taro'

export const IMPORT_GUIDE_KEY = 'zx_guide_import_v1'

export interface GuideStep {
  /** 被高亮元素的 id */
  target: string
  title: string
  body: string
}

export const IMPORT_GUIDE_STEPS: GuideStep[] = [
  { target: 'guide-flow', title: '先看这张图', body: '资料放进来以后，会走这 5 步：拆成题 → 你回答 → AI 打分 → 到点复习。' },
  { target: 'guide-material', title: '第一步：选文件', body: '点这里，选一份你要背的资料，比如课文、笔记或讲义。' },
  { target: 'guide-hints', title: '能放什么文件？', body: 'PDF、Word、Markdown、TXT 都可以，一个文件最多 20MB。' },
  { target: 'guide-sample', title: '手边没有资料？', body: '点「用示例资料试一试」，用《水的三态变化》把整个流程走一遍。' },
  { target: 'guide-start', title: '最后：开始解析', body: '选好文件后点这里，机器就会把资料拆成一道道题，给你先看一眼。' },
]

export function hasSeenGuide(key: string = IMPORT_GUIDE_KEY): boolean {
  try {
    return Boolean(Taro.getStorageSync(key))
  } catch {
    return false
  }
}

export function markGuideSeen(key: string = IMPORT_GUIDE_KEY): void {
  try {
    Taro.setStorageSync(key, 1)
  } catch {
    /* 存储不可用（隐私模式）时下次再看一遍也无妨 */
  }
}

export interface GuideState {
  open: boolean
  index: number
}

export type GuideAction = { type: 'start' } | { type: 'next' } | { type: 'prev' } | { type: 'skip' } | { type: 'finish' }

export function guideReducer(state: GuideState, action: GuideAction, total: number = IMPORT_GUIDE_STEPS.length): GuideState {
  switch (action.type) {
    case 'start':
      return { open: true, index: 0 }
    case 'next':
      if (state.index + 1 >= total) return { open: false, index: 0 }
      return { open: true, index: state.index + 1 }
    case 'prev':
      return { open: true, index: Math.max(0, state.index - 1) }
    case 'skip':
    case 'finish':
      return { open: false, index: 0 }
    default:
      return state
  }
}

export interface Rect {
  top: number
  left: number
  width: number
  height: number
}

export interface TipPlacement {
  top: number
  left: number
  width: number
  side: 'below' | 'above' | 'inside'
}

const MARGIN = 12
const GAP = 14
const MAX_TIP_WIDTH = 340

/** 气泡放在高亮框下方；放不下放上方；都放不下（目标比屏幕还高）就贴在屏幕底部 */
export function placeTip(target: Rect, viewport: { width: number; height: number }, tipHeight: number): TipPlacement {
  const width = Math.min(MAX_TIP_WIDTH, viewport.width - MARGIN * 2)
  const centerX = target.left + target.width / 2
  const left = Math.round(Math.min(Math.max(centerX - width / 2, MARGIN), viewport.width - width - MARGIN))
  const below = target.top + target.height + GAP
  if (below + tipHeight <= viewport.height - MARGIN) return { top: Math.round(below), left, width, side: 'below' }
  const above = target.top - GAP - tipHeight
  if (above >= MARGIN) return { top: Math.round(above), left, width, side: 'above' }
  return { top: Math.round(Math.max(MARGIN, viewport.height - tipHeight - MARGIN)), left, width, side: 'inside' }
}

/** 高亮框外扩一点留白，并裁到视口内 */
export function padRect(rect: Rect, viewport: { width: number; height: number }, pad = 6): Rect {
  const top = Math.max(4, rect.top - pad)
  const left = Math.max(4, rect.left - pad)
  const right = Math.min(viewport.width - 4, rect.left + rect.width + pad)
  const bottom = Math.min(viewport.height - 4, rect.top + rect.height + pad)
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}
