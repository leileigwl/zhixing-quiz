import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import Taro from '@tarojs/taro'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DemoEndedPage from './index'
import { DEMO_ENDED_KEEPS } from './content'

const flush = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('「体验结束了」页（V4.2）', () => {
  afterEach(cleanup)

  it('说清楚注册后能留下什么，两个出口', () => {
    render(<DemoEndedPage />)
    expect(screen.getByText('体验时间到了')).toBeTruthy()
    for (const k of DEMO_ENDED_KEEPS) expect(screen.getByText(k.text)).toBeTruthy()
    fireEvent.click(screen.getByText('用邮箱注册'))
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('再体验一次：新建体验账号后回首页', async () => {
    vi.mocked(Taro.request).mockResolvedValueOnce({
      statusCode: 200,
      data: { code: 0, message: 'ok', data: { token: 'jwt-demo-2', user: { id: 9, nickname: '体验访客', avatar_url: '', total_xp: 0 }, demo: { expires_at: '2099-01-01T00:00:00Z', ttl_hours: 24, llm_daily_limit: 20 } } },
    } as never)
    render(<DemoEndedPage />)
    fireEvent.click(screen.getByText('再体验一次'))
    await flush()
    expect(Taro.getStorageSync('zx_token')).toBe('jwt-demo-2')
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
  })

  it('再体验一次失败：就地提示，可再点', async () => {
    vi.mocked(Taro.request).mockResolvedValueOnce({ statusCode: 429, data: { code: 4290, message: '体验的人有点多，请 1 小时后再试', data: null } } as never)
    render(<DemoEndedPage />)
    fireEvent.click(screen.getByText('再体验一次'))
    await flush()
    expect(screen.getByText('体验的人有点多，请 1 小时后再试')).toBeTruthy()
    expect(screen.getByText('再体验一次')).toBeTruthy()
  })
})
