/** V4.0 工作台页面路由（纯函数，便于单测与统一参数编码）。 */
import { useState } from 'react'
import Taro from '@tarojs/taro'

const q = (params: Record<string, string | number | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&')

export const studyUrl = {
  sets: () => '/pages/sets/index',
  /** reused：V4.1 重复上传同一份资料时直接打开已有学习集，详情页顶部提示一句（'sample'：示例资料已在） */
  setDetail: (setId: string, reused?: boolean | 'sample') =>
    `/pages/set-detail/index?${q({ setId, reused: reused === 'sample' ? 'sample' : reused ? 1 : undefined })}`,
  importPage: () => '/pages/import/index',
  preview: (chapterId: string, setId?: string) => `/pages/preview/index?${q({ chapterId, setId })}`,
  chapter: (chapterId: string) => `/pages/chapter-study/index?${q({ chapterId })}`,
  report: (roundId: string) => `/pages/round-report/index?${q({ roundId })}`,
  anki: () => '/pages/anki-review/index',
}

export function go(url: string) {
  return Taro.navigateTo({ url })
}

export function replaceTo(url: string) {
  return Taro.redirectTo({ url })
}

/** 读当前页 query 参数（H5 与小程序一致） */
export function pageParam(name: string): string {
  const params = Taro.getCurrentInstance()?.router?.params || {}
  const raw = params[name]
  if (!raw) return ''
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * 本页的 query 参数，第一次渲染时读一次就固定下来（V4.2）。
 * 不能每次渲染都读 getCurrentInstance()：navigateBack 回到本页时，React 重新渲染那一刻 Current 可能还指向
 * 正在卸载的上一页，读到的 setId 是空的 → 学习集详情请求 /sets/ 崩溃、整页空白（复盘页「回到目录」复现）。
 */
export function usePageParam(name: string): string {
  const [value] = useState(() => pageParam(name))
  return value
}
