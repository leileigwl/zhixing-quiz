/**
 * V4.2（iPhone 内置浏览器实测反馈，mock 后端，见 fixtures/mockApi.ts）：
 * 1. 体验账号「我的」不显示工作台偏好 / 复习提醒，换成「注册后可设置提醒和偏好」+ 注册；正式账号只有邮件提醒，没有任何微信入口
 * 2. 导航：学习集 → 章节 → 交卷 → 复盘 → 再练一轮 → 复盘，系统返回 ≤2 次回到列表；面包屑回上级不叠历史、返回键不原地打转
 * 3. Tab 页最后一行内容在 Dock 上方（滚到底不被挡）
 * 4. 体验快结束横幅、体验结束页、体验账号原地升级（邮箱已有账号时先问、不合并）
 * 设 V42_SHOTS=1 时把手机 390 / 桌面 1280 截图写到 docs/screenshots/v42/（PR 附图用）。
 */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { installMockApi, LOGIN_INIT_SCRIPT, type MockState } from './fixtures/mockApi'

const visiblePage = (page: Page) => page.locator('.taro_page:visible').last()
const SHOT_DIR = resolve(process.cwd(), '../docs/screenshots/v42')

async function shot(page: Page, name: string, fullPage = false) {
  if (!process.env.V42_SHOTS) return
  mkdirSync(SHOT_DIR, { recursive: true })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOT_DIR}/${name}.png`, fullPage })
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

/** Taro 渲染出来的体验账号登录态（Taro setStorageSync 包一层 {data}） */
function demoInitScript(hoursLeft: number) {
  return `
    localStorage.setItem('zx_token', JSON.stringify({ data: 'jwt-e2e-demo' }));
    localStorage.setItem('zx_demo_session', JSON.stringify({ data: { expires_at: new Date(Date.now() + ${hoursLeft} * 3600000).toISOString(), ttl_hours: 24, llm_daily_limit: 20 } }));
    localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 }));
  `
}

/** 当前可见页面的滚动容器滚到底 */
async function scrollToBottom(page: Page) {
  await page.evaluate(() => {
    const pages = Array.from(document.querySelectorAll<HTMLElement>('.taro_page')).filter((e) => e.getClientRects().length)
    const el = pages[pages.length - 1]
    el.scrollTop = el.scrollHeight
    window.scrollTo(0, document.documentElement.scrollHeight)
  })
  await page.waitForTimeout(250)
}

/** 滚到底后：页面最后一个有内容的块（备案页脚）在 Dock 上方，不被盖住 */
async function expectLastContentAboveDock(page: Page) {
  await scrollToBottom(page)
  const res = await page.evaluate(() => {
    const pages = Array.from(document.querySelectorAll<HTMLElement>('.taro_page')).filter((e) => e.getClientRects().length)
    const pg = pages[pages.length - 1]
    const dock = pg.querySelector('.zx-dock-pill') as HTMLElement | null
    const blocks = Array.from(pg.querySelectorAll<HTMLElement>('.wb-card, .wb-btn, .zx-icp, .wb-list-item, .wb-section-title')).filter((e) => e.getClientRects().length && !e.closest('.zx-dock-wrap'))
    const lastBottom = Math.max(...blocks.map((b) => b.getBoundingClientRect().bottom))
    return { dockTop: dock ? dock.getBoundingClientRect().top : null, lastBottom, vh: window.innerHeight }
  })
  expect(res.dockTop).not.toBeNull()
  expect(res.lastBottom).toBeLessThanOrEqual(res.dockTop! - 4)
  expect(res.lastBottom).toBeLessThanOrEqual(res.vh)
}

async function historyBack(page: Page) {
  // setTimeout：离开应用（回到 about:blank）时 evaluate 不因页面卸载报错
  await page.evaluate(() => setTimeout(() => history.back(), 0))
  await page.waitForTimeout(700)
}

async function submitRound(page: Page) {
  const study = visiblePage(page)
  await study.getByText('我已读完，开始闭卷盲答').click()
  await study.locator('textarea').first().fill('熟悉不代表会')
  await study.getByText('整章交卷批改').click()
  await expect(page).toHaveURL(/pages\/round-report\/index\?roundId=rd1/)
  await expect(visiblePage(page).getByText('第 1 轮复盘')).toBeVisible()
}

const SIZES = [
  { tag: 'mobile', width: 390, height: 844 },
  { tag: 'desktop', width: 1280, height: 800 },
]

for (const size of SIZES) {
  test.describe(`V4.2 体验账号 · ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })

    test('体验账号「我的」：没有工作台偏好 / 复习提醒，换成「注册后可设置提醒和偏好」；点注册进升级模式', async ({ page, context }) => {
      await context.addInitScript(demoInitScript(20))
      const calls = await installMockApi(context, 'newUser', { demoUser: true })
      await page.goto('/#/pages/profile/index')
      const me = visiblePage(page)
      await expect(me.getByText('注册后可设置提醒和偏好')).toBeVisible()
      await expect(me.getByText('工作台偏好')).toHaveCount(0)
      await expect(me.getByText('纯文章默认拆题颗粒度')).toHaveCount(0)
      await expect(me.getByText('每日复习邮件提醒')).toHaveCount(0)
      await expect(me.getByText(/微信/)).toHaveCount(0)
      await expect(me.locator('.nut-switch')).toHaveCount(0)
      await expect(me.locator('.wb-btn', { hasText: '退出体验' })).toBeVisible()
      expect(calls.filter((c) => c.startsWith('PUT') && c.includes('/preferences'))).toHaveLength(0)
      await noHorizontalOverflow(page)
      await shot(page, `demo-profile-${size.tag}`)
      if (size.tag === 'mobile') {
        await expectLastContentAboveDock(page)
        await shot(page, `demo-profile-bottom-${size.tag}`)
      }

      await me.locator('.pf-register-btn').click()
      await expect(page).toHaveURL(/pages\/login\/index\?mode=upgrade/)
      const login = visiblePage(page)
      await expect(login.locator('.login-title')).toHaveText('用邮箱注册')
      await expect(login.locator('.btn-login')).toContainText('注册并保留学习集')
      await shot(page, `upgrade-login-${size.tag}`)
    })

    test('升级：验证码通过 → 原地变成正式账号，回首页，体验横幅消失、「我的」出现偏好与邮件提醒', async ({ page, context }) => {
      await context.addInitScript(demoInitScript(20))
      const calls = await installMockApi(context, 'newUser', { demoUser: true })
      await page.goto('/#/pages/profile/index')
      await visiblePage(page).locator('.zx-demo-btn').click()
      await expect(page).toHaveURL(/pages\/login\/index\?mode=upgrade/)
      await expect(visiblePage(page).locator('.login-title')).toHaveText('用邮箱注册')
      const login = visiblePage(page)
      await login.locator('.login-col input').first().fill('kid@qq.com')
      await login.locator('.agree-hit').click()
      await login.locator('.btn-code').click()
      await login.locator('.login-col input').nth(1).fill('123456')
      await login.locator('.btn-login').click()
      await expect(page).toHaveURL(/#\/pages\/index\/index/)
      expect(calls.filter((c) => c.startsWith('POST') && c.includes('/auth/demo/upgrade'))).toHaveLength(1)
      expect(calls.filter((c) => c.includes('/auth/email/verify'))).toHaveLength(0)
      expect(await page.evaluate(() => localStorage.getItem('zx_token'))).toContain('jwt-e2e-upgraded')
      expect(await page.evaluate(() => localStorage.getItem('zx_demo_session'))).toBeNull()
      await expect(visiblePage(page).locator('.zx-demo-banner')).toHaveCount(0)
      await expect(visiblePage(page).getByText('学习方法指南：为什么用输出式背题法？')).toBeVisible()
      await shot(page, `upgrade-done-home-${size.tag}`)

      await page.goto('/#/pages/profile/index')
      const me = visiblePage(page)
      await expect(me.getByText('工作台偏好')).toBeVisible()
      await expect(me.getByText('每日复习邮件提醒')).toBeVisible()
      await expect(me.getByText('注册后可设置提醒和偏好')).toHaveCount(0)
    })

    test('升级时邮箱已有账号：先问，不合并；选「留在体验账号」保持体验、回到原页', async ({ page, context }) => {
      await context.addInitScript(demoInitScript(20))
      await installMockApi(context, 'newUser', { demoUser: true, upgrade: 'existing_account' })
      await page.goto('/#/pages/profile/index')
      await visiblePage(page).locator('.pf-register-btn').click()
      await expect(page).toHaveURL(/pages\/login\/index\?mode=upgrade/)
      await expect(visiblePage(page).locator('.login-title')).toHaveText('用邮箱注册')
      const login = visiblePage(page)
      await login.locator('.login-col input').first().fill('a@x.com')
      await login.locator('.agree-hit').click()
      await login.locator('.btn-code').click()
      await login.locator('.login-col input').nth(1).fill('123456')
      await login.locator('.btn-login').click()
      await expect(page.getByText('这个邮箱已经有账号了')).toBeVisible()
      await expect(page.getByText(/不会合并过去/)).toBeVisible()
      await shot(page, `upgrade-existing-ask-${size.tag}`)
      await page.locator('.taro-model__cancel').click()
      await expect(page).toHaveURL(/pages\/profile\/index/)
      expect(await page.evaluate(() => localStorage.getItem('zx_token'))).toContain('jwt-e2e-demo')
      await expect(visiblePage(page).getByText('注册后可设置提醒和偏好')).toBeVisible()
    })

    test('升级时邮箱已有账号：选「去已有账号」→ 换成已有账号登录', async ({ page, context }) => {
      await context.addInitScript(demoInitScript(20))
      await installMockApi(context, 'newUser', { demoUser: true, upgrade: 'existing_account' })
      await page.goto('/#/pages/login/index?mode=upgrade')
      await expect(visiblePage(page).locator('.login-title')).toHaveText('用邮箱注册')
      const login = visiblePage(page)
      await login.locator('.login-col input').first().fill('a@x.com')
      await login.locator('.agree-hit').click()
      await login.locator('.btn-code').click()
      await login.locator('.login-col input').nth(1).fill('123456')
      await login.locator('.btn-login').click()
      await page.locator('.taro-model__confirm').click()
      await expect(page).toHaveURL(/#\/pages\/index\/index/)
      expect(await page.evaluate(() => localStorage.getItem('zx_token'))).toContain('jwt-e2e-owner')
      expect(await page.evaluate(() => localStorage.getItem('zx_demo_session'))).toBeNull()
    })

    test('体验剩余不到 2 小时：横幅温和提醒「体验快结束了」', async ({ page, context }) => {
      await context.addInitScript(demoInitScript(1.5))
      await installMockApi(context, 'newUser', { demoUser: true })
      await page.goto('/#/pages/index/index')
      const banner = visiblePage(page).locator('.zx-demo-banner')
      await expect(banner).toHaveClass(/is-ending/)
      await expect(banner.locator('.zx-demo-title')).toHaveText('体验快结束了')
      await expect(banner).toContainText('还剩不到 2 小时')
      await shot(page, `demo-ending-soon-${size.tag}`)
    })

    test('体验账号已结束（401/4015）→「体验结束了」页；再体验一次 / 用邮箱注册', async ({ page, context }) => {
      await context.addInitScript(demoInitScript(20))
      let state: MockState | undefined
      await installMockApi(context, 'newUser', { demoUser: true, demoExpired: true, onState: (s) => (state = s) })
      await page.goto('/#/pages/index/index')
      await expect(page).toHaveURL(/pages\/demo-ended\/index/)
      const ended = visiblePage(page)
      await expect(ended.getByText('体验时间到了')).toBeVisible()
      await expect(ended.getByText('学习集一直留着，不会被清空')).toBeVisible()
      expect(await page.evaluate(() => localStorage.getItem('zx_token'))).toBeNull()
      await noHorizontalOverflow(page)
      await shot(page, `demo-ended-${size.tag}`)

      await ended.locator('.de-primary').click()
      await expect(page).toHaveURL(/pages\/login\/index/)
      await expect(visiblePage(page).locator('.login-title')).toHaveText('邮箱登录')

      await page.goto('/#/pages/demo-ended/index')
      expect(state!.demoExpired).toBe(true)
      await visiblePage(page).getByText('再体验一次').click()
      await expect(page).toHaveURL(/#\/pages\/index\/index/)
      await expect(visiblePage(page).locator('.zx-demo-banner')).toBeVisible()
    })
  })

  test.describe(`V4.2 正式账号 · ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })
    test.beforeEach(async ({ context }) => {
      await context.addInitScript(LOGIN_INIT_SCRIPT)
      await context.addInitScript(() => localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 })))
    })

    test('邮箱账号「我的」：偏好 + 邮件提醒，没有任何微信提醒入口；三个 Tab 滚到底都不被 Dock 挡住', async ({ page, context }) => {
      await installMockApi(context, 'withData')
      await page.goto('/#/pages/profile/index')
      const me = visiblePage(page)
      await expect(me.getByText('纯文章默认拆题颗粒度')).toBeVisible()
      await expect(me.getByText('每日复习邮件提醒')).toBeVisible()
      await expect(me.getByText(/微信/)).toHaveCount(0)
      await expect(me.getByText('注册后可设置提醒和偏好')).toHaveCount(0)
      await shot(page, `email-profile-${size.tag}`)
      if (size.tag !== 'mobile') return
      for (const [label, name] of [['我的', 'profile'], ['今日', 'index'], ['学习集', 'sets']] as const) {
        await visiblePage(page).locator(`.zx-dock-tab[aria-label="${label}"]`).click()
        await page.waitForTimeout(400)
        await expectLastContentAboveDock(page)
        await shot(page, `dock-bottom-${name}-${size.tag}`)
      }
    })

    test('没有邮箱的账号：不显示复习提醒', async ({ page, context }) => {
      await installMockApi(context, 'newUser', { hasEmail: false })
      await page.goto('/#/pages/profile/index')
      const me = visiblePage(page)
      await expect(me.getByText('纯文章默认拆题颗粒度')).toBeVisible()
      await expect(me.getByText('每日复习邮件提醒')).toHaveCount(0)
      await expect(me.getByText(/微信/)).toHaveCount(0)
    })
  })
}

test.describe('V4.2 导航（手机 390）', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(LOGIN_INIT_SCRIPT)
    await context.addInitScript(() => localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 })))
    await installMockApi(context, 'newUser')
  })

  async function openSet(page: Page) {
    await page.goto('/#/pages/index/index')
    await visiblePage(page).locator('.zx-dock-tab[aria-label="学习集"]').click()
    await expect(page).toHaveURL(/pages\/sets\/index/)
    await visiblePage(page).getByText('学习方法指南：为什么用输出式背题法？').click()
    await expect(page).toHaveURL(/pages\/set-detail\/index\?setId=set_guide/)
    await expect(visiblePage(page).locator('.wb-title')).toHaveText('学习方法指南：为什么用输出式背题法？')
  }

  test('深入：列表 → 学习集 → 章节 → 交卷 → 复盘 → 再练一轮 → 复盘；系统返回 ≤2 次回到列表，再返回不打转', async ({ page }) => {
    test.setTimeout(60_000)
    await openSet(page)
    const startLen = await page.evaluate(() => history.length)
    await visiblePage(page).getByText('第 1 章 为什么不只是看懂', { exact: true }).click()
    await expect(page).toHaveURL(/pages\/chapter-study\/index\?chapterId=ch1/)
    await submitRound(page)
    await shot(page, 'nav-report-mobile')
    await visiblePage(page).getByText('再练一轮').click()
    await expect(page).toHaveURL(/pages\/chapter-study\/index\?chapterId=ch1/)
    await submitRound(page)
    // 章节 → 复盘 → 章节 → 复盘 全是替换：浏览器历史只比学习集详情多一层
    expect(await page.evaluate(() => history.length)).toBe(startLen + 1)

    const seen: string[] = []
    for (let i = 0; i < 2; i += 1) {
      await historyBack(page)
      seen.push(new URL(page.url()).hash)
      if (/pages\/sets\/index/.test(page.url())) break
    }
    expect(seen.length).toBeLessThanOrEqual(2)
    await expect(page).toHaveURL(/pages\/sets\/index/)
    await expect(visiblePage(page).getByText('学习方法指南：为什么用输出式背题法？')).toBeVisible()
    // 每次返回都换了页面（不会原地打转）
    expect(new Set(seen).size).toBe(seen.length)
  })

  test('学习集详情：‹ 一下回到列表；之后系统返回不会又回到列表本身（不打转）', async ({ page }) => {
    await openSet(page)
    await visiblePage(page).locator('.wb-crumb-back').click()
    await expect(page).toHaveURL(/pages\/sets\/index/)
    const before = page.url()
    await historyBack(page)
    expect(page.url()).not.toBe(before)
  })

  test('学习集详情：系统返回一次回到列表', async ({ page }) => {
    await openSet(page)
    await historyBack(page)
    await expect(page).toHaveURL(/pages\/sets\/index/)
    await expect(visiblePage(page).getByText('学习方法指南：为什么用输出式背题法？')).toBeVisible()
  })

  test('复盘页：「回到目录」与面包屑都是一次回到上级，不往历史里叠页面', async ({ page }) => {
    test.setTimeout(60_000)
    await openSet(page)
    const lenAtSet = await page.evaluate(() => history.length)
    await visiblePage(page).getByText('第 1 章 为什么不只是看懂', { exact: true }).click()
    await submitRound(page)
    // 面包屑「第 1 章」→ 章节（替换复盘页）→ 再交卷 → 复盘
    await visiblePage(page).locator('.wb-crumb.is-link', { hasText: '第 1 章' }).click()
    await expect(page).toHaveURL(/pages\/chapter-study\/index\?chapterId=ch1/)
    await submitRound(page)
    await visiblePage(page).getByText('回到目录').click()
    await expect(page).toHaveURL(/pages\/set-detail\/index\?setId=set_guide/)
    await expect(visiblePage(page).locator('.wb-title')).toHaveText('学习方法指南：为什么用输出式背题法？')
    // 回到目录是 navigateBack：再按一次系统返回就是列表
    await historyBack(page)
    await expect(page).toHaveURL(/pages\/sets\/index/)
    expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(lenAtSet + 1)
  })

  test('Tab 之间切换不积累历史：今日 ↔ 学习集 ↔ 我的 来回点，history.length 不变', async ({ page }) => {
    await page.goto('/#/pages/index/index')
    await expect(visiblePage(page).locator('.zx-dock-tab').first()).toBeVisible()
    const len = await page.evaluate(() => history.length)
    for (const label of ['学习集', '我的', '今日', '学习集', '我的']) {
      await visiblePage(page).locator(`.zx-dock-tab[aria-label="${label}"]`).click()
      await page.waitForTimeout(250)
    }
    expect(await page.evaluate(() => history.length)).toBe(len)
  })

  test('子页面都有可见的返回：解析预览 / 导入 / 重错复习', async ({ page }) => {
    await openSet(page)
    await visiblePage(page).getByText('第 2 章 怎么准备资料', { exact: true }).click()
    await expect(page).toHaveURL(/pages\/preview\/index/)
    await expect(visiblePage(page).locator('.wb-crumb-back')).toBeVisible()
    await visiblePage(page).locator('.wb-crumb-back').click()
    await expect(page).toHaveURL(/pages\/set-detail\/index\?setId=set_guide/)
    await shot(page, 'nav-set-detail-mobile')

    await page.goto('/#/pages/index/index')
    await visiblePage(page).locator('.zx-dock-tab[aria-label="学习集"]').click()
    await visiblePage(page).locator('.wb-btn', { hasText: '+ 导入' }).click()
    await expect(page).toHaveURL(/pages\/import\/index/)
    await expect(visiblePage(page).locator('.wb-crumb', { hasText: '学习集' })).toBeVisible()
    await visiblePage(page).locator('.wb-crumb-back').click()
    await expect(page).toHaveURL(/pages\/sets\/index/)
  })
})
