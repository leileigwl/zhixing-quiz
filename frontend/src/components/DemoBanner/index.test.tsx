import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import Taro from '@tarojs/taro'
import { afterEach, describe, expect, it } from 'vitest'
import DemoBanner, { demoHoursLeft } from './index'

describe('DemoBanner', () => {
  afterEach(cleanup)

  it('不是体验账号时不显示', () => {
    const { container } = render(<DemoBanner />)
    expect(container.innerHTML).toBe('')
  })

  it('体验账号：显示剩余小时，点「用邮箱登录」退出并去登录页', () => {
    const exp = new Date(Date.now() + 5.5 * 3600000).toISOString()
    Taro.setStorageSync('zx_demo_session', { expires_at: exp, ttl_hours: 24, llm_daily_limit: 20 })
    Taro.setStorageSync('zx_token', 'jwt-demo')
    render(<DemoBanner />)
    expect(screen.getByText('你正在用体验账号')).toBeTruthy()
    expect(screen.getByText(/约 6 小时后自动清除/)).toBeTruthy()
    fireEvent.click(screen.getByText('用邮箱登录'))
    expect(Taro.getStorageSync('zx_token')).toBe('')
    expect(Taro.getStorageSync('zx_demo_session')).toBe('')
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('demoHoursLeft 至少 1 小时', () => {
    expect(demoHoursLeft('2026-01-01T00:30:00Z', Date.parse('2026-01-01T00:00:00Z'))).toBe(1)
    expect(demoHoursLeft('2026-01-02T00:00:00Z', Date.parse('2026-01-01T00:00:00Z'))).toBe(24)
    expect(demoHoursLeft('2027-01-01T00:00:00Z', Date.parse('2026-01-01T00:00:00Z'), 24)).toBe(24)
  })
})
