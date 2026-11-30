import { expect, test, type Page } from '@playwright/test'
import { installMockApi, LOGIN_INIT_SCRIPT } from './fixtures/mockApi'

/** Taro H5 每个页面一个 .taro_page，切 tab 时旧页面隐藏；取当前可见的那个 */
const visiblePage = (page: Page) => page.locator('.taro_page:visible').last()

test.describe('未登录：门头页 → 登录页', () => {
  test.beforeEach(async ({ context }) => {
    await installMockApi(context, 'newUser')
  })

  test('打开根路径先看到门头页', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveURL(/#\/pages\/landing\/index/)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('练成')
    await expect(page.locator('.ld-icp')).toHaveAttribute('href', 'https://beian.miit.gov.cn/')
  })

  test('直接打开应用内页面仍先去登录页（authGuard）', async ({ page }) => {
    await page.goto('/#/pages/sets/index')
    await expect(page).toHaveURL(/#\/pages\/login\/index/)
    await expect(visiblePage(page).locator('.login-title')).toHaveText('邮箱登录')
  })

  test('门头页点「登录」进入登录页', async ({ page }) => {
    await page.goto('/')
    await page.locator('.ld-hero .ld-btn-login').click()
    await expect(page).toHaveURL(/#\/pages\/login\/index/)
    await expect(visiblePage(page).locator('.login-title')).toHaveText('邮箱登录')
  })

  test('未勾协议点获取验证码 → 先弹同意确认，「暂不」不发送', async ({ page, context }) => {
    const calls = await installMockApi(context, 'newUser')
    await page.goto('/#/pages/login/index')
    const login = visiblePage(page)
    await login.locator('.login-col input').first().fill('someone@example.com')
    await login.locator('.btn-code').click()
    await expect(page.getByText('请先同意协议')).toBeVisible()
    await page.locator('.taro-model__cancel').click()
    await page.waitForTimeout(300)
    expect(calls.filter((c) => c.includes('/auth/email/send-code'))).toHaveLength(0)

    await login.locator('.btn-code').click()
    await page.locator('.taro-model__confirm').click()
    await expect.poll(() => calls.filter((c) => c.includes('/auth/email/send-code')).length).toBe(1)
  })

  test('邮箱验证码登录成功后进入「今日」', async ({ page }) => {
    await page.goto('/#/pages/login/index')
    const login = visiblePage(page)
    await login.locator('.agree-hit').click()
    await login.locator('.login-col input').first().fill('someone@example.com')
    await login.locator('.btn-code').click()
    await login.locator('.login-col input').nth(1).fill('123456')
    await login.locator('.btn-login').click()
    await expect(page).toHaveURL(/#\/pages\/index\/index/)
    await expect(visiblePage(page).locator('.wb-eyebrow').first()).toHaveText('今日')
  })
})

test.describe('已登录（mock token）', () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(LOGIN_INIT_SCRIPT)
  })

  test('根路径直接进「今日」；新用户只有预置指南、没有假数据', async ({ page, context }) => {
    await installMockApi(context, 'newUser')
    await page.goto('/')
    await expect(page).not.toHaveURL(/pages\/(landing|login)\/index/)
    const home = visiblePage(page)
    await expect(home.locator('.wb-card-hero .wb-big')).toHaveText('0')
    await expect(home.getByText('学习方法指南：为什么用输出式背题法？')).toBeVisible()
    await expect(home.getByText('官方指南')).toBeVisible()
  })

  test('门头页对已登录用户仍可访问，点「继续学习」回到应用首页', async ({ page, context }) => {
    await installMockApi(context, 'withData')
    await page.goto('/#/pages/landing/index')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('.ld-btn-demo')).toHaveCount(0)
    await page.locator('.ld-hero .ld-btn-continue').click()
    await expect(page).toHaveURL(/#\/pages\/index\/index/)
  })

  test('手机：底部 Dock 三个 tab 依次切换', async ({ page, context }) => {
    await installMockApi(context, 'withData')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/#/pages/index/index')
    for (const [label, url] of [
      ['学习集', /pages\/sets\/index/],
      ['我的', /pages\/profile\/index/],
      ['今日', /pages\/index\/index/],
    ] as Array<[string, RegExp]>) {
      await visiblePage(page).locator(`.zx-dock-tab[aria-label="${label}"]`).click()
      await expect(page).toHaveURL(url)
    }
    await expect(visiblePage(page).locator('.zx-dock-tab')).toHaveCount(3)
  })

  test('宽屏：侧栏三个入口 +「导入资料」', async ({ page, context }) => {
    await installMockApi(context, 'withData')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/#/pages/index/index')
    for (const [label, url] of [
      ['学习集', /pages\/sets\/index/],
      ['我的', /pages\/profile\/index/],
      ['今日', /pages\/index\/index/],
    ] as Array<[string, RegExp]>) {
      await visiblePage(page).locator(`.zx-sn-item[aria-label="${label}"]`).click()
      await expect(page).toHaveURL(url)
    }
    await visiblePage(page).getByText('+ 导入资料').click()
    await expect(page).toHaveURL(/pages\/import\/index/)
  })
})

test.describe('学习闭环（mock 后端）', () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(LOGIN_INIT_SCRIPT)
  })

  test('学习集 → 章节读讲义（无答案、讲义不执行脚本）→ 闭卷盲答 → 交卷 → 复盘对照', async ({ page, context }) => {
    const calls = await installMockApi(context, 'newUser')
    await page.goto('/#/pages/sets/index')
    await visiblePage(page).getByText('学习方法指南：为什么用输出式背题法？').click()
    await expect(page).toHaveURL(/pages\/set-detail\/index/)
    await visiblePage(page).getByText('第 1 章 为什么不只是看懂', { exact: true }).click()
    await expect(page).toHaveURL(/pages\/chapter-study\/index\?chapterId=ch1/)

    const study = visiblePage(page)
    await expect(study.locator('.wb-md strong')).toHaveText('这种熟悉感是一种错觉')
    await expect(study.locator('.wb-md')).toContainText('<script>window.__xss = 1</script>')
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined()
    await expect(study.getByText('熟悉感是错觉；看得懂不等于讲得出。')).toHaveCount(0)

    await study.getByText('我已读完，开始闭卷盲答').click()
    await study.locator('textarea').first().fill('熟悉不代表会')
    await study.getByText('整章交卷批改').click()
    await expect(page).toHaveURL(/pages\/round-report\/index\?roundId=rd1/)

    const report = visiblePage(page)
    await expect(report.locator('.wb-big')).toHaveText('75%')
    await expect(report.getByText('没讲清“讲得出”')).toBeVisible()
    await report.getByText('展开标准答案与原文').click()
    await expect(report.getByText('熟悉感是错觉；看得懂不等于讲得出。')).toBeVisible()
    await report.getByText('标为重错').click()
    await expect.poll(() => calls.some((c) => c.includes('/answers/q1/flag'))).toBe(true)
    expect(calls.some((c) => c.includes('/study/rounds/rd1/submit'))).toBe(true)
  })

  test('解析预览：显示采分点与原文锚点，确认后进入章节', async ({ page, context }) => {
    const calls = await installMockApi(context, 'newUser')
    await page.goto('/#/pages/preview/index?chapterId=ch2')
    const preview = visiblePage(page)
    await expect(preview.getByText('从你的资料里抽出 1 道题、1 个采分点，满分 1 分（每个采分点 1 分）。不对就直接改。')).toBeVisible()
    await preview.getByText('定位').click()
    await expect(preview.locator('.wb-md mark')).toHaveText('讲义加配套答案')
    await preview.getByText('确认入库，开始学习').click()
    await expect.poll(() => calls.some((c) => c.includes('/chapters/ch2/preview/confirm'))).toBe(true)
  })

  test('今日 → 重错复习：盲答 → 采分点批改 → 自评结算', async ({ page, context }) => {
    await installMockApi(context, 'withData')
    await page.goto('/#/pages/index/index')
    const home = visiblePage(page)
    await expect(home.locator('.wb-card-hero .wb-big')).toHaveText('1')
    await expect(home.getByText('续练')).toBeVisible()
    await home.getByText('开始复习').click()
    await expect(page).toHaveURL(/pages\/anki-review\/index/)
    const anki = visiblePage(page)
    await expect(anki.getByText('为什么反复看笔记会让人误以为掌握了？')).toBeVisible()
    await anki.locator('textarea').fill('熟悉感是错觉，看得懂不等于讲得出')
    await anki.getByText('提交，看采分点').click()
    await expect(anki.getByText('建议：清晰讲出')).toBeVisible()
    await anki.locator('.wb-sticky-bar').getByText('清晰讲出').click()
    await expect(anki.getByText('今天复习了 1 道')).toBeVisible()
  })
})

/* ---------- 备案页脚与排布：三种尺寸下贴底、可见、不被 Dock 挡、无横向滚动 ---------- */
const VIEWPORTS = [
  { name: '手机 390', width: 390, height: 844 },
  { name: 'iPad 竖屏 1032×1376', width: 1032, height: 1376 },
  { name: '桌面 1440', width: 1440, height: 900 },
]
const APP_PAGES = ['index', 'sets', 'profile']

async function scrollToBottom(page: Page) {
  await page.evaluate(() => {
    const els = [document.scrollingElement, ...document.querySelectorAll('.taro_page, .taro-tabbar__panel')]
    els.forEach((el) => {
      if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight
    })
    window.scrollTo(0, document.body.scrollHeight)
  })
  await page.waitForTimeout(250)
}

async function expectIcpAtBottom(page: Page, selector: string) {
  const icp = visiblePage(page).locator(selector).first()
  await expect(icp).toBeVisible()
  await expect(icp).toHaveText('浙ICP备2026102405号-1')
  await scrollToBottom(page)
  const vp = page.viewportSize()!
  const box = (await icp.boundingBox())!
  // 在视口内
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 1)
  // 贴底：页脚下方剩余空间不超过底部 Dock / 安全区留白
  expect(vp.height - (box.y + box.height)).toBeLessThan(vp.width < 1100 ? 160 : 60)
  // 不被底部 Dock 遮挡
  const dock = visiblePage(page).locator('.zx-dock-pill')
  if (await dock.isVisible().catch(() => false)) {
    const d = (await dock.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(d.y + 1)
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

for (const vp of VIEWPORTS) {
  test.describe(`排布 · ${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } })

    test('门头页：备案号在页脚并链接工信部', async ({ page, context }) => {
      await installMockApi(context, 'newUser')
      await page.goto('/#/pages/landing/index')
      await expectIcpAtBottom(page, '.ld-icp')
    })

    test('登录页：备案号贴底', async ({ page, context }) => {
      await installMockApi(context, 'newUser')
      await page.goto('/#/pages/login/index')
      await expectIcpAtBottom(page, '.zx-icp-link')
    })

    for (const profile of ['newUser', 'withData'] as const) {
      for (const p of APP_PAGES) {
        test(`${profile} · ${p}：备案号贴底且不被 Dock 遮挡`, async ({ page, context }) => {
          await context.addInitScript(LOGIN_INIT_SCRIPT)
          await installMockApi(context, profile)
          await page.goto(`/#/pages/${p}/index`)
          await expect(visiblePage(page).locator('.zx-rpage')).toBeVisible()
          await expectIcpAtBottom(page, '.zx-icp-link')
        })
      }
    }
  })
}
