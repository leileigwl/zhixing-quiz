/**
 * V4.4（mock 后端，见 fixtures/mockApi.ts）：
 * 1. 门头页：未登录访问根路径先看到产品介绍 +「一键体验」主按钮 +「登录 / 注册」，内容是 V4 真实五步流程；已登录访问根路径直接进「今日」
 * 2. 体验账号是公开演示：没有导入入口（今日卡 / 侧栏 / 学习集 / 导入页）、没有删除、没有退出体验 / 注册 / 倒计时提示；仍能做题交卷看复盘
 * 3. 视觉收敛：卡片 ≤12px、按钮 ≤8px 圆角；输入框单层细线框，聚焦只改边框色；登录页左侧深底白字
 */
import { expect, test, type Page } from '@playwright/test'
import { installMockApi, LOGIN_INIT_SCRIPT, type MockState } from './fixtures/mockApi'

const visiblePage = (page: Page) => page.locator('.taro_page:visible').last()

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

const SIZES = [
  { tag: 'mobile', width: 390, height: 844 },
  { tag: 'desktop', width: 1440, height: 900 },
]

const NO_DEMO_PROMPTS = /注册|退出体验|小时后|自动清除|快结束|用邮箱/

for (const size of SIZES) {
  test.describe(`V4.4 门头页 · ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })

    test('未登录访问根路径 → 门头页：hero +「一键体验」主按钮 +「登录 / 注册」+ 五步真实流程 + 备案号', async ({ page, context }) => {
      await installMockApi(context, 'newUser')
      await page.goto('/')
      await expect(page).toHaveURL(/#\/pages\/landing\/index/)
      await expect(page.getByRole('heading', { level: 1 })).toContainText('讲得出')
      const heroBtns = page.locator('.ld-hero .ld-cta-row .ld-btn')
      await expect(heroBtns.first()).toHaveText(/一键体验/)
      await expect(heroBtns.nth(1)).toHaveText('登录 / 注册')
      await expect(page.locator('.ld-flow > .ld-step h3')).toHaveText(['导入资料', '按章拆题', '闭卷作答', 'AI 批改', '重错题间隔复习'])
      await expect(page.locator('.ld-faq-item')).toHaveCount(4)
      await expect(page.locator('.ld-icp')).toHaveText('浙ICP备2026102405号-1')
      const text = (await page.locator('.ld-page').textContent()) || ''
      expect(text).not.toMatch(/Chroma|联网|知识口袋|自由主题/)
      // 主按钮、登录在首屏
      for (const sel of ['.ld-h1', '.ld-hero .ld-btn-demo', '.ld-hero .ld-btn-login']) {
        const box = await page.locator(sel).boundingBox()
        expect(box!.y + box!.height).toBeLessThanOrEqual(size.height)
      }
      // 按钮不是胶囊
      const radius = await page.locator('.ld-hero .ld-btn-demo').evaluate((e) => parseFloat(getComputedStyle(e).borderTopLeftRadius))
      expect(radius).toBeLessThanOrEqual(8)
      await noHorizontalOverflow(page)
    })

    test('「登录 / 注册」→ 登录页', async ({ page, context }) => {
      await installMockApi(context, 'newUser')
      await page.goto('/')
      await page.locator('.ld-hero .ld-btn-login').click()
      await expect(page).toHaveURL(/#\/pages\/login\/index/)
      await expect(visiblePage(page).locator('.login-title')).toHaveText('邮箱登录')
    })

    test('已登录访问根路径：直接进「今日」，不经过门头页', async ({ page, context }) => {
      await context.addInitScript(LOGIN_INIT_SCRIPT)
      await installMockApi(context, 'newUser')
      await page.goto('/')
      await expect(page.locator('.ld-page')).toHaveCount(0)
      await expect(visiblePage(page).locator('.wb-eyebrow').first()).toHaveText('今日')
      expect(page.url()).not.toContain('landing')
    })

    test('一键体验 → 今日：没有横幅 / 导入卡；学习集没有「+ 导入」；详情没有删除；导入页直达被拦回；「我的」没有退出', async ({ page, context }) => {
      test.setTimeout(60_000)
      let state: MockState | undefined
      const calls = await installMockApi(context, 'newUser', { onState: (s) => (state = s) })
      await page.goto('/')
      await page.locator('.ld-hero .ld-btn-demo').click()
      await expect(page).toHaveURL(/#\/pages\/index\/index/)
      expect(calls.filter((c) => c.startsWith('POST') && c.includes('/auth/demo-login'))).toHaveLength(1)
      const home = visiblePage(page)
      await expect(home.getByText('学习方法指南：为什么用输出式背题法？').first()).toBeVisible()
      await expect(home.getByText('导入新资料')).toHaveCount(0)
      await expect(page.locator('.zx-demo-banner')).toHaveCount(0)
      expect((await home.textContent()) || '').not.toMatch(NO_DEMO_PROMPTS)
      if (size.tag === 'desktop') await expect(page.locator('.zx-sn-cta')).toHaveCount(0)
      await noHorizontalOverflow(page)

      await page.goto('/#/pages/sets/index')
      const sets = visiblePage(page)
      await expect(sets.getByText('学习方法指南：为什么用输出式背题法？').first()).toBeVisible()
      await expect(sets.locator('.sets-import')).toHaveCount(0)
      await sets.getByText('学习方法指南：为什么用输出式背题法？').first().click()
      await expect(page).toHaveURL(/pages\/set-detail\/index\?setId=set_guide/)
      const detail = visiblePage(page)
      await expect(detail.getByText('第 1 章 为什么不只是看懂', { exact: true })).toBeVisible()
      await expect(detail.getByText('删除学习集')).toHaveCount(0)

      await page.goto('/#/pages/import/index')
      await expect(page).toHaveURL(/pages\/sets\/index/)
      await expect(page.locator('input[type="file"]')).toHaveCount(0)

      await page.goto('/#/pages/profile/index')
      const me = visiblePage(page)
      await expect(me.locator('.pf-demo')).toBeVisible()
      await expect(me.getByText(/退出/)).toHaveCount(0)
      expect((await me.textContent()) || '').not.toMatch(NO_DEMO_PROMPTS)
      expect(state!.demoForbidden || 0).toBe(0)
    })

    test('体验账号仍能做题：章节 → 闭卷作答 → 交卷 → 复盘', async ({ page, context }) => {
      await installMockApi(context, 'newUser')
      await page.goto('/')
      await page.locator('.ld-hero .ld-btn-demo').click()
      await expect(page).toHaveURL(/#\/pages\/index\/index/)
      await page.goto('/#/pages/set-detail/index?setId=set_guide')
      await visiblePage(page).getByText('第 1 章 为什么不只是看懂', { exact: true }).click()
      await expect(page).toHaveURL(/pages\/chapter-study\/index\?chapterId=ch1/)
      const study = visiblePage(page)
      await study.getByText('我已读完，开始闭卷盲答').click()
      await study.locator('textarea').first().fill('熟悉不代表会')
      await study.getByText('整章交卷批改').click()
      await expect(page).toHaveURL(/pages\/round-report\/index\?roundId=rd1/)
      await expect(visiblePage(page).getByText('第 1 轮复盘')).toBeVisible()
    })
  })
}

test.describe('V4.4 视觉收敛', () => {
  test('卡片 ≤12px、按钮 ≤8px 圆角；昵称输入框单层细线框，聚焦只改边框色、没有第二层描边', async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await context.addInitScript(LOGIN_INIT_SCRIPT)
    await installMockApi(context, 'newUser')
    await page.goto('/#/pages/profile/index')
    const me = visiblePage(page)
    await expect(me.getByText('工作台偏好')).toBeVisible()
    const cardRadius = await me.locator('.wb-card').first().evaluate((e) => parseFloat(getComputedStyle(e).borderTopLeftRadius))
    expect(cardRadius).toBeGreaterThanOrEqual(8)
    expect(cardRadius).toBeLessThanOrEqual(12)
    const btnRadius = await me.locator('.wb-btn').first().evaluate((e) => parseFloat(getComputedStyle(e).borderTopLeftRadius))
    expect(btnRadius).toBeLessThanOrEqual(8)
    const avatarRadius = await me.locator('.pf-avatar').evaluate((e) => parseFloat(getComputedStyle(e).borderTopLeftRadius))
    expect(avatarRadius).toBeLessThanOrEqual(10)

    const box = me.locator('.pf-name-input')
    const before = await box.evaluate((e) => getComputedStyle(e).borderTopColor)
    await box.locator('input').focus()
    const after = await box.evaluate((e) => {
      const outer = getComputedStyle(e)
      const inner = getComputedStyle(e.querySelector('input')!)
      return { border: outer.borderTopColor, bg: outer.backgroundColor, innerOutline: inner.outlineStyle, innerShadow: inner.boxShadow, outerOutline: outer.outlineStyle }
    })
    expect(after.border).not.toBe(before)
    expect(after.bg).toBe('rgb(255, 255, 255)')
    expect(after.innerOutline).toBe('none')
    expect(after.innerShadow).toBe('none')
    expect(after.outerOutline).toBe('none')
  })

  test('登录页左侧（桌面）：深底白字，标题对比度足够，文案是 V4 真实功能', async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await installMockApi(context, 'newUser')
    await page.goto('/#/pages/login/index')
    const hero = page.locator('.login-hero')
    await expect(hero).toBeVisible()
    await expect(hero.locator('.hero-value-title')).toHaveText(['导入资料', '按章拆题', '闭卷作答', 'AI 批改', '重错题间隔复习'])
    const colors = await hero.evaluate((e) => ({
      bg: getComputedStyle(e).backgroundColor,
      title: getComputedStyle(e.querySelector('.hero-title')!).color,
    }))
    const lum = (rgb: string) => {
      const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number).map((v) => {
        const c = v / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [hi, lo] = [lum(colors.title), lum(colors.bg)].sort((a, b) => b - a)
    expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(7)
    expect((await hero.textContent()) || '').not.toMatch(/联网|知识口袋|自由主题/)
  })
})
