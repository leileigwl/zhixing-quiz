import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import Taro from '@tarojs/taro'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DemoEndedPage from './index'

const flush = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('「体验已结束」页（V4.4：无注册引导）', () => {
  afterEach(cleanup)

  it('只有「再体验一次」与「回到首页」，没有注册 / 倒计时文案', () => {
    const { container } = render(<DemoEndedPage />)
    expect(screen.getByText('这次体验已结束')).toBeTruthy()
    const text = container.textContent || ''
    expect(text).not.toMatch(/注册|邮箱|小时|清除|退出/)
    fireEvent.click(screen.getByText('回到首页'))
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/landing/index' })
  })

  it('再体验一次：新建体验账号后回今日', async () => {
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
    vi.mocked(Taro.request).mockResolvedValueOnce({ statusCode: 429, data: { code: 4290, message: '体验的人有点多，请稍后再试', data: null } } as never)
    render(<DemoEndedPage />)
    fireEvent.click(screen.getByText('再体验一次'))
    await flush()
    expect(screen.getByText('体验的人有点多，请稍后再试')).toBeTruthy()
    expect(screen.getByText('再体验一次')).toBeTruthy()
  })
})
