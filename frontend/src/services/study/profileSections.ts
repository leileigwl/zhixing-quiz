/**
 * 「我的」页按账号类型显示哪些设置：
 * - 体验账号（V4.4 公开演示）：不显示偏好 / 提醒，也不显示任何注册引导或「退出体验」；只留一张中性的「能做什么」说明卡；
 * - 正式账号：显示拆题颗粒度与退出登录；邮件复习提醒只在绑了邮箱时显示（微信提醒已下线）。
 */
export function profileSections(opts: { isDemo: boolean; reminderAvailable: boolean }) {
  return {
    demoCard: opts.isDemo,
    preferences: !opts.isDemo,
    emailReminder: !opts.isDemo && opts.reminderAvailable,
    logout: !opts.isDemo,
  }
}
