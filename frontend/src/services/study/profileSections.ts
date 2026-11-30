/**
 * 「我的」页按账号类型显示哪些设置（V4.2）：
 * - 体验账号：没有邮箱 / 微信，提醒发不出去，偏好也随账号 24h 清除 → 不显示偏好与提醒，换成「注册后可设置」卡片；
 * - 正式账号：显示拆题颗粒度；邮件复习提醒只在绑了邮箱时显示（微信提醒已下线，任何账号都不显示微信入口）。
 */
export function profileSections(opts: { isDemo: boolean; reminderAvailable: boolean }) {
  return {
    registerCard: opts.isDemo,
    preferences: !opts.isDemo,
    emailReminder: !opts.isDemo && opts.reminderAvailable,
  }
}
