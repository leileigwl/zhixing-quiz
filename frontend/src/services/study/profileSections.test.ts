import { describe, expect, it } from 'vitest'
import { profileSections } from './profileSections'

describe('「我的」按账号类型显示设置（V4.4）', () => {
  it('体验账号：只有中性说明卡；没有偏好、提醒、注册引导，也没有退出', () => {
    expect(profileSections({ isDemo: true, reminderAvailable: true })).toEqual({
      demoCard: true,
      preferences: false,
      emailReminder: false,
      logout: false,
    })
  })
  it('邮箱账号：偏好 + 邮件提醒 + 退出登录', () => {
    expect(profileSections({ isDemo: false, reminderAvailable: true })).toEqual({
      demoCard: false,
      preferences: true,
      emailReminder: true,
      logout: true,
    })
  })
  it('没有邮箱的账号（如小程序微信登录）：有偏好、不显示提醒（微信提醒已下线）', () => {
    expect(profileSections({ isDemo: false, reminderAvailable: false })).toEqual({
      demoCard: false,
      preferences: true,
      emailReminder: false,
      logout: true,
    })
  })
})
