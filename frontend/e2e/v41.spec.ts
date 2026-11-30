/**
 * V4.1 上传引导 + 一键体验 + 门头页一屏简介（mock 后端，见 fixtures/mockApi.ts）。
 * 设 V41_SHOTS=1 时把每个新界面的手机 390 / 桌面 1280 截图写到 docs/screenshots/v41/（PR 附图用）。
 */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { installMockApi, LOGIN_INIT_SCRIPT, type MockState } from './fixtures/mockApi'

const visiblePage = (page: Page) => page.locator('.taro_page:visible').last()
// playwright 从 frontend/ 目录运行
const SHOT_DIR = resolve(process.cwd(), '../docs/screenshots/v41')
const GUIDE_TOTAL = 5

async function shot(page: Page, name: string) {
  if (!process.env.V41_SHOTS) return
  mkdirSync(SHOT_DIR, { recursive: true })
  await page.waitForTimeout(250)
  await page.screenshot({ path: `${SHOT_DIR}/${name}.png` })
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

/** 元素完整地落在视口内（不用滚动就能看见）；平滑滚动需要一点时间，所以轮询 */
async function expectInViewport(page: Page, selector: string) {
  const vp = page.viewportSize()!
  await expect
    .poll(
      async () => {
        const boxes = await page.locator(selector).evaluateAll((els) =>
          els
            .filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden')
            .map((e) => e.getBoundingClientRect().toJSON() as { top: number; bottom: number; left: number; right: number }),
        )
        if (!boxes.length) return 'not rendered'
        const bad = boxes.find((b) => b.top < 0 || b.bottom > vp.height + 1 || b.left < 0 || b.right > vp.width + 1)
        return bad ? `out of viewport: ${JSON.stringify(bad)}` : 'ok'
      },
      { timeout: 5000 },
    )
    .toBe('ok')
}

const SIZES = [
  { tag: 'mobile', width: 390, height: 844 },
  { tag: 'desktop', width: 1280, height: 800 },
]

for (const size of SIZES) {
  test.describe(`V4.1 门头页 · ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })

    test('一屏：是什么 + 三步 +「一键体验」「登录」+ 备案号，都不用滚动', async ({ page, context }) => {
      await installMockApi(context, 'newUser')
      await page.goto('/')
      await expect(page).toHaveURL(/#\/pages\/landing\/index/)
      await expect(page.getByRole('heading', { level: 1 })).toContainText('讲得出')
      await expect(page.locator('.ld-step')).toHaveCount(3)
      await expect(page.locator('.ld-step h3')).toHaveText(['放进资料', '闭卷讲出来', 'AI 打分，按时复习'])
      await expect(page.locator('.ld-btn-demo')).toHaveText(/一键体验/)
      await expect(page.locator('.ld-hero .ld-btn-login')).toHaveText('登录')
      for (const sel of ['.ld-h1', '.ld-lead', '.ld-step', '.ld-btn-demo', '.ld-hero .ld-btn-login', '.ld-note', '.ld-icp']) {
        await expectInViewport(page, sel)
      }
      const scrollable = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)
      expect(scrollable).toBeLessThanOrEqual(1)
      await noHorizontalOverflow(page)
      await shot(page, `landing-${size.tag}`)
    })

    test('点「一键体验」→ 进入「今日」，看到体验提示、预置指南；点「用邮箱注册」去登录页（升级模式）', async ({ page, context }) => {
      const calls = await installMockApi(context, 'newUser')
      await page.goto('/#/pages/landing/index')
      await page.locator('.ld-btn-demo').click()
      await expect(page).toHaveURL(/#\/pages\/index\/index/)
      expect(calls.filter((c) => c.startsWith('POST') && c.includes('/auth/demo-login'))).toHaveLength(1)
      const home = visiblePage(page)
      await expect(home.locator('.zx-demo-banner')).toBeVisible()
      await expect(home.locator('.zx-demo-title')).toHaveText('你正在用体验账号')
      await expect(home.getByText('学习方法指南：为什么用输出式背题法？')).toBeVisible()
      const token = await page.evaluate(() => localStorage.getItem('zx_token'))
      expect(token).toContain('jwt-e2e-demo')
      await noHorizontalOverflow(page)
      await shot(page, `demo-home-${size.tag}`)

      // V4.2：按钮改为「用邮箱注册」——去登录页的升级模式，体验登录态保留（升级后学习集不丢）
      await expect(home.locator('.zx-demo-btn')).toHaveText('用邮箱注册')
      await home.locator('.zx-demo-btn').click()
      await expect(page).toHaveURL(/#\/pages\/login\/index\?mode=upgrade/)
      await expect(visiblePage(page).locator('.login-title')).toHaveText('用邮箱注册')
      expect(await page.evaluate(() => localStorage.getItem('zx_token'))).toContain('jwt-e2e-demo')
      expect(await page.evaluate(() => localStorage.getItem('zx_demo_session'))).not.toBeNull()
    })

    test('体验通道未开放 / 太频繁：门头页给出可读提示，不跳走', async ({ page, context }) => {
      let state: MockState | undefined
      await installMockApi(context, 'newUser', { demo: 'disabled', onState: (s) => (state = s) })
      await page.goto('/#/pages/landing/index')
      await page.locator('.ld-btn-demo').click()
      await expect(page.locator('.ld-error')).toHaveText('体验通道暂时没有开放，请先用邮箱登录。')
      await expect(page).toHaveURL(/#\/pages\/landing\/index/)
      await expectInViewport(page, '.ld-error')
      await shot(page, `landing-demo-disabled-${size.tag}`)
      state!.demo = 'limited'
      await page.locator('.ld-btn-demo').click()
      await expect(page.locator('.ld-error')).toContainText('1 小时后再试')
      await expect(page.locator('.ld-btn-demo')).toBeEnabled()
    })
  })
}

test.describe('V4.1 导入页上传引导', () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(LOGIN_INIT_SCRIPT)
  })

  for (const size of SIZES) {
    test(`流程图 5 步可见 · ${size.tag}`, async ({ page, context }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      await installMockApi(context, 'newUser')
      await page.addInitScript(() => localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 })))
      await page.goto('/#/pages/import/index')
      const imp = visiblePage(page)
      const steps = imp.locator('.uf-step')
      await expect(steps).toHaveCount(5)
      await expect(imp.locator('.uf-step-title')).toHaveText(['选文件', '机器拆成题', '你闭卷回答', 'AI 打分', '到点复习'])
      for (let i = 0; i < 5; i += 1) await expect(steps.nth(i)).toBeVisible()
      const tops = await imp.locator('.uf-step').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
      if (size.width >= 768) expect(new Set(tops).size).toBe(1) // 宽屏横排
      else expect(tops).toEqual([...tops].sort((a, b) => a - b)) // 手机竖排，从上到下
      // 文字不被截断：每个标题都在一行内完整显示
      const clipped = await imp.locator('.uf-step-title, .uf-step-desc').evaluateAll((els) =>
        els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
      )
      expect(clipped).toEqual([])
      await expect(imp.locator('#guide-hints')).toContainText('一个文件最多 20MB')
      await expect(imp.locator('.im-kind')).toHaveCount(4)
      await expect(page.locator('.cm-root')).toHaveCount(0)
      await noHorizontalOverflow(page)
      await shot(page, `import-flow-${size.tag}`)
      await imp.locator('#guide-hints').scrollIntoViewIfNeeded()
      await shot(page, `import-hints-${size.tag}`)
    })
  }

  test('第一次进入自动引导：逐步高亮 → 上一步 → 跳过 → 刷新不再弹 →「怎么用？」重看并走完', async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await installMockApi(context, 'newUser')
    await page.goto('/#/pages/import/index')
    const tip = page.locator('.cm-tip')
    await expect(tip).toBeVisible()
    await expect(page.locator('.cm-count')).toHaveText(`1 / ${GUIDE_TOTAL}`)
    await expect(page.locator('.cm-tip-title')).toHaveText('先看这张图')

    const targets = ['guide-flow', 'guide-material', 'guide-hints', 'guide-sample', 'guide-start']
    const titles = ['先看这张图', '第一步：选文件', '能放什么文件？', '手边没有资料？', '最后：开始解析']
    for (let i = 0; i < targets.length; i += 1) {
      await expect(page.locator('.cm-count')).toHaveText(`${i + 1} / ${GUIDE_TOTAL}`)
      await expect(page.locator('.cm-tip-title')).toHaveText(titles[i])
      // 高亮框套住目标，气泡完整地在屏幕内
      await expect
        .poll(async () => {
          const hole = await page.locator('.cm-hole').boundingBox()
          const target = await visiblePage(page).locator(`#${targets[i]}`).boundingBox()
          if (!hole || !target) return false
          const vp = page.viewportSize()!
          const visibleTop = Math.max(target.y, 0)
          const visibleBottom = Math.min(target.y + target.height, vp.height)
          return hole.x <= target.x + 1 && hole.y <= visibleTop + 1 && hole.x + hole.width >= target.x + target.width - 1 && hole.y + hole.height >= visibleBottom - 1
        })
        .toBe(true)
      await expectInViewport(page, '.cm-tip')
      await shot(page, `guide-step${i + 1}-mobile`)
      if (i === 1) {
        await page.locator('.cm-btn.is-ghost').click() // 上一步
        await expect(page.locator('.cm-count')).toHaveText(`1 / ${GUIDE_TOTAL}`)
        await page.locator('.cm-btn').last().click()
        await expect(page.locator('.cm-count')).toHaveText(`2 / ${GUIDE_TOTAL}`)
      }
      if (i < targets.length - 1) await page.locator('.cm-btn').last().click()
    }
    await expect(page.locator('.cm-btn').last()).toHaveText('知道了')
    await page.locator('.cm-skip').click()
    await expect(page.locator('.cm-root')).toHaveCount(0)

    await page.reload()
    await expect(visiblePage(page).locator('.uf-card')).toBeVisible()
    await page.waitForTimeout(800)
    await expect(page.locator('.cm-root')).toHaveCount(0)

    await visiblePage(page).locator('.im-guide-btn').click()
    await expect(page.locator('.cm-count')).toHaveText(`1 / ${GUIDE_TOTAL}`)
    for (let i = 1; i < GUIDE_TOTAL; i += 1) await page.locator('.cm-btn').last().click()
    await page.locator('.cm-btn').last().click() // 知道了
    await expect(page.locator('.cm-root')).toHaveCount(0)
  })

  test('桌面：引导高亮流程图与开始按钮，Esc 跳过', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApi(context, 'newUser')
    await page.goto('/#/pages/import/index')
    await expect(page.locator('.cm-tip')).toBeVisible()
    await expectInViewport(page, '.cm-tip')
    await shot(page, 'guide-step1-desktop')
    for (let i = 1; i < GUIDE_TOTAL; i += 1) await page.locator('.cm-btn').last().click()
    await expect(page.locator('.cm-tip-title')).toHaveText('最后：开始解析')
    await expectInViewport(page, '.cm-tip')
    await shot(page, 'guide-step5-desktop')
    await page.keyboard.press('Escape')
    await expect(page.locator('.cm-root')).toHaveCount(0)
  })

  for (const size of SIZES) {
    test(`「用示例资料试一试」→ 上传讲义 + 配套答案 → 解析预览 · ${size.tag}`, async ({ page, context }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      let state: MockState | undefined
      const calls = await installMockApi(context, 'newUser', { onState: (s) => (state = s) })
      await page.addInitScript(() => localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 })))
      await page.goto('/#/pages/import/index')
      const imp = visiblePage(page)
      await imp.locator('#guide-sample').scrollIntoViewIfNeeded()
      await shot(page, `import-sample-${size.tag}`)
      await imp.getByText('用示例资料试一试').click()
      await expect(page).toHaveURL(/pages\/preview\/index\?chapterId=ch_water&setId=set_water/)
      expect(calls.some((c) => c.startsWith('POST') && c.includes('/study/sets/import'))).toBe(true)
      expect(state!.imported).toEqual(['水的三态变化.md', '水的三态变化-配套答案.md'])
      const preview = visiblePage(page)
      await expect(preview.getByText('示例：水的三态变化').first()).toBeVisible()
      await expect(preview.locator('textarea').first()).toHaveValue('水有哪三种状态？各举一个例子。')
      await noHorizontalOverflow(page)
      await shot(page, `sample-preview-${size.tag}`)
    })
  }

  for (const size of SIZES) {
    test(`友好报错：类型不对 / 太大 / 空文件 / 没选文件 · ${size.tag}`, async ({ page, context }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      const calls = await installMockApi(context, 'newUser')
      await page.addInitScript(() => localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 })))
      await page.goto('/#/pages/import/index')
      const imp = visiblePage(page)
      const material = imp.locator('input[type="file"]').first()
      const alert = imp.locator('.im-error')

      await material.setInputFiles({ name: '作业.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from('x') })
      await expect(alert).toContainText('这个文件打不开（.pptx）')
      await expect(alert).toContainText('另存为 PDF')
      await expectInViewport(page, '.im-error')
      await shot(page, `error-badtype-${size.tag}`)

      await material.setInputFiles({ name: '大书.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(21 * 1024 * 1024, 1) })
      await expect(alert).toContainText('文件太大了（21.0MB）')
      await expectInViewport(page, '.im-error')
      await shot(page, `error-toolarge-${size.tag}`)

      await material.setInputFiles({ name: '空.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) })
      await expect(alert).toContainText('这个文件是空的')
      await shot(page, `error-empty-${size.tag}`)

      await alert.getByText('知道了').click()
      await expect(alert).toHaveCount(0)

      await imp.locator('#guide-start').click()
      await expect(alert).toContainText('还没有选文件')
      await expectInViewport(page, '.im-error')
      await shot(page, `error-nofile-${size.tag}`)
      expect(calls.some((c) => c.includes('/study/sets/import'))).toBe(false)

      await material.setInputFiles({ name: '课文.md', mimeType: 'text/markdown', buffer: Buffer.from('# 课文\n\n正文') })
      await expect(alert).toHaveCount(0)
      await expect(imp.getByText('课文.md')).toBeVisible()
      await noHorizontalOverflow(page)
    })
  }
})

test.describe('V4.1 整本书：进度 + 挑章节拆题 + 重复上传', () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(LOGIN_INIT_SCRIPT)
  })

  for (const size of SIZES) {
    test(`进度卡 → 挑几章（默认前 2 个没拆的）→ 改选 → 拆 → 轮询到拆好 · ${size.tag}`, async ({ page, context }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      let state: MockState | undefined
      const calls = await installMockApi(context, 'newUser', { onState: (s) => (state = s) })
      await page.goto('/#/pages/set-detail/index?setId=set_book')
      const sd = visiblePage(page)
      const card = sd.locator('.sd-progress')
      await expect(card.locator('.sd-progress-big')).toHaveText('2 / 6')
      await expect(card.locator('.sd-progress-detail')).toHaveText('没拆成 1 章 · 还有 3 章没开始')
      await expect(card.locator('.wb-progress-bar')).toHaveAttribute('style', /scaleX\(0\.33\)/)
      await noHorizontalOverflow(page)
      await shot(page, `book-progress-${size.tag}`)

      await card.getByText('挑几章来拆题').click()
      // 可选的 4 章（3 个没拆 + 1 个没拆成）出现勾选框，默认勾前 2 个
      const checks = sd.locator('.sd-check')
      await expect(checks).toHaveCount(4)
      await expect(sd.locator('.sd-check.is-on')).toHaveCount(2)
      await expect(sd.locator('.sd-check[aria-label="选择 第 3 章 声音"]')).toHaveClass(/is-on/)
      await expect(sd.locator('.sd-check[aria-label="选择 第 4 章 光"]')).toHaveClass(/is-on/)
      await expect(sd.locator('.sd-pick-go')).toHaveText('拆选中的 2 章')
      // 已拆好的章节点了不会被选中、也不会跳走
      await sd.getByText('第 1 章 水的三态').click()
      await expect(page).toHaveURL(/set-detail/)
      // 改选：去掉第 4 章，加上第 6 章（上次没拆成）
      await sd.getByText('第 4 章 光').click()
      await sd.getByText('第 6 章 磁铁').click()
      await expect(sd.locator('.sd-pick-go')).toHaveText('拆选中的 2 章')
      await expectInViewport(page, '.sd-pick-bar')
      await shot(page, `book-pick-${size.tag}`)
      // 取消再进来，恢复默认勾选
      await sd.locator('.sd-pick-cancel').click()
      await expect(sd.locator('.sd-check')).toHaveCount(0)
      await card.getByText('挑几章来拆题').click()
      await sd.getByText('第 4 章 光').click()
      await sd.getByText('第 6 章 磁铁').click()
      await sd.locator('.sd-pick-go').click()

      await expect(card.locator('.sd-progress-notice')).toHaveText('开始拆 2 章啦，拆好一章就能先练一章')
      expect(state!.extractBodies).toEqual([{ chapter_ids: ['b3', 'b6'] }])
      await expect(card.locator('.sd-progress-detail')).toContainText(/排队 2 章|正在拆 2 章/)
      await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await shot(page, `book-extracting-${size.tag}`)
      // 每 3 秒轮询一次，直到两章都拆好
      await expect(card.locator('.sd-progress-big')).toHaveText('4 / 6', { timeout: 15_000 })
      await expect(card.locator('.sd-progress-detail')).toHaveText('还有 2 章没开始')
      // 目录里刚拆好的两章变成「待确认」，没有停在「解析中」
      await expect(sd.locator('.wb-chip', { hasText: '解析中' })).toHaveCount(0)
      await expect(sd.locator('.wb-chip', { hasText: '待确认' })).toHaveCount(3)
      const polls = calls.filter((c) => c.includes('/sets/set_book/progress')).length
      expect(polls).toBeGreaterThanOrEqual(3)
      // 拆好后不再轮询
      await page.waitForTimeout(3500)
      expect(calls.filter((c) => c.includes('/sets/set_book/progress')).length).toBe(polls)
      await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await shot(page, `book-done-${size.tag}`)
    })
  }

  test('不勾任何章节时按钮不可用；没有进度接口的学习集安静降级', async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const calls = await installMockApi(context, 'newUser')
    await page.goto('/#/pages/set-detail/index?setId=set_book')
    const sd = visiblePage(page)
    await sd.getByText('挑几章来拆题').click()
    await sd.getByText('第 3 章 声音').click()
    await sd.getByText('第 4 章 光').click()
    await expect(sd.locator('.sd-pick-go')).toHaveText('先勾选章节')
    await expect(sd.locator('.sd-pick-go')).toHaveClass(/is-disabled/)
    expect(calls.some((c) => c.includes('/set_book/extract'))).toBe(false)

    await page.goto('/#/pages/set-detail/index?setId=set_guide')
    await expect(visiblePage(page).getByText('第 1 章 为什么不只是看懂', { exact: true })).toBeVisible()
    // 指南有 2 章但 mock 不提供 /progress：安静降级，不出错不显示进度卡
    await expect(visiblePage(page).locator('.sd-progress')).toHaveCount(0)
  })

  for (const size of SIZES) {
    test(`重复上传同一份资料：提示「已直接打开」并进入学习集详情 · ${size.tag}`, async ({ page, context }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      await installMockApi(context, 'newUser', { reuse: true })
      await page.addInitScript(() => localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 })))
      await page.goto('/#/pages/import/index')
      const imp = visiblePage(page)
      await imp.locator('input[type="file"]').first().setInputFiles({ name: '科学书.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 x') })
      await imp.locator('#guide-start').click()
      await expect(page).toHaveURL(/pages\/set-detail\/index\?setId=set_book&reused=1/)
      const sd = visiblePage(page)
      await expect(sd.locator('.sd-notice-text')).toHaveText('这份资料之前传过，已直接打开')
      await expect(sd.locator('.sd-progress-big')).toHaveText('2 / 6')
      await shot(page, `reused-${size.tag}`)
      await sd.locator('.sd-notice-close').click()
      await expect(sd.locator('.sd-notice')).toHaveCount(0)
    })
  }
})
