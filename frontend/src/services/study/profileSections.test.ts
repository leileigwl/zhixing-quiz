import { describe, expect, it } from 'vitest'
import { profileSections } from './profileSections'

describe('「我的」按账号类型显示设置（V4.2）', () => {
  it('体验账号：只有「注册后可设置」卡片，没有偏好、没有任何提醒', () => {
    expect(profileSections({ isDemo: true, reminderAvailable: true })).toEqual({ registerCard: true, preferences: false, emailReminder: false })
  })
  it('邮箱账号：偏好 + 邮件提醒', () => {
    expect(profileSections({ isDemo: false, reminderAvailable: true })).toEqual({ registerCard: false, preferences: true, emailReminder: true })
  })
  it('没有邮箱的账号（如小程序微信登录）：有偏好、不显示提醒（微信提醒已下线）', () => {
    expect(profileSections({ isDemo: false, reminderAvailable: false })).toEqual({ registerCard: false, preferences: true, emailReminder: false })
  })
})
