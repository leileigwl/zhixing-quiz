import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import Taro from '@tarojs/taro'
import { afterEach, describe, expect, it } from 'vitest'
import DemoBanner, { DEMO_UPGRADE_URL, demoEndingSoon, demoHoursLeft } from './index'

function setDemo(hoursLeft: number) {
  const exp = new Date(Date.now() + hoursLeft * 3600000).toISOString()
  Taro.setStorageSync('zx_demo_session', { expires_at: exp, ttl_hours: 24, llm_daily_limit: 20 })
  Taro.setStorageSync('zx_token', 'jwt-demo')
}

describe('DemoBanner', () => {
  afterEach(cleanup)

  it('不是体验账号时不显示', () => {
    const { container } = render(<DemoBanner />)
    expect(container.innerHTML).toBe('')
  })

  it('体验账号：显示剩余小时；「用邮箱注册」去登录页的升级模式，不清掉体验登录态', () => {
    setDemo(5.5)
    render(<DemoBanner />)
    expect(screen.getByText('你正在用体验账号')).toBeTruthy()
    expect(screen.getByText(/约 6 小时后自动清除/)).toBeTruthy()
    fireEvent.click(screen.getByText('用邮箱注册'))
    expect(Taro.getStorageSync('zx_token')).toBe('jwt-demo')
    expect(Taro.navigateTo).toHaveBeenCalledWith({ url: DEMO_UPGRADE_URL })
  })

  it('剩余不到 2 小时：换成温和的「体验快结束了」', () => {
    setDemo(1.5)
    const { container } = render(<DemoBanner />)
    expect(screen.getByText('体验快结束了')).toBeTruthy()
    expect(screen.getByText(/还剩不到 2 小时/)).toBeTruthy()
    expect(container.querySelector('.zx-demo-banner.is-ending')).toBeTruthy()
  })

  it('demoEndingSoon 边界', () => {
    const now = Date.parse('2026-01-01T00:00:00Z')
    expect(demoEndingSoon('2026-01-01T01:59:00Z', now)).toBe(true)
    expect(demoEndingSoon('2026-01-01T02:00:00Z', now)).toBe(false)
    expect(demoEndingSoon('2025-12-31T23:00:00Z', now)).toBe(false)
    expect(demoEndingSoon('not a date', now)).toBe(false)
  })

  it('demoHoursLeft 至少 1 小时，不超过账号寿命', () => {
    const now = Date.parse('2026-01-01T00:00:00Z')
    expect(demoHoursLeft('2026-01-01T00:30:00Z', now)).toBe(1)
    expect(demoHoursLeft('2026-01-02T00:00:00Z', now)).toBe(24)
    expect(demoHoursLeft('2027-01-01T00:00:00Z', now, 24)).toBe(24)
  })
})
