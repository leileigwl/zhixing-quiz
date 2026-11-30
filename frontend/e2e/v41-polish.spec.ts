/**
 * V4.1 polish（线上 zhixing.leileigwl.cn 点测发现的 5 个问题，mock 后端，见 fixtures/mockApi.ts）：
 * 1. 「原文依据」/ 标准答案 / 采分点里的 **加粗** 渲染成粗体，不显示星号；带星号的锚点也能在讲义里高亮
 * 2. 学习集详情有返回 / 面包屑（与章节工作台、复盘页同一套）
 * 3. 示例学习集已在时「用示例资料试一试」直接打开，不再建第二份
 * 4. 复盘页底部按钮条不盖住正文
 * 5. 学习集卡片进度条：浅色、带「已练 N/M 章」标签
 * 设 V41_SHOTS=1 时把手机 390 / 桌面 1280 截图写到 docs/screenshots/v41/polish/（PR 附图用）。
 */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { installMockApi, LOGIN_INIT_SCRIPT, type MockState } from './fixtures/mockApi'

const visiblePage = (page: Page) => page.locator('.taro_page:visible').last()
const SHOT_DIR = resolve(process.cwd(), '../docs/screenshots/v41/polish')

async function shot(page: Page, name: string, fullPage = false) {
  if (!process.env.V41_SHOTS) return
  mkdirSync(SHOT_DIR, { recursive: true })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOT_DIR}/${name}.png`, fullPage })
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

/** 页面上用户能读到的文字（不含输入框里的值）里没有 Markdown 星号 */
async function expectNoAsterisks(page: Page) {
  const text = await visiblePage(page).evaluate((el) => (el as HTMLElement).innerText)
  expect(text).not.toContain('**')
}

/** Taro H5 的页面可能在 .taro_page 自己的容器里滚动，也可能是整个文档；找真正能滚的那个滚到 fraction 处 */
async function scrollPageTo(page: Page, fraction: number) {
  await page.evaluate((f) => {
    const pages = Array.from(document.querySelectorAll<HTMLElement>('.taro_page')).filter((e) => e.offsetParent !== null || e.getClientRects().length)
    const start = pages[pages.length - 1]
    const chain: HTMLElement[] = []
    for (let el: HTMLElement | null = start; el; el = el.parentElement) chain.push(el)
    chain.push(document.scrollingElement as HTMLElement)
    const scroller = chain.find((el) => el && el.scrollHeight - el.clientHeight > 4 && getComputedStyle(el).overflowY !== 'hidden') || (document.scrollingElement as HTMLElement)
    scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * f
    window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * f)
  }, fraction)
  await page.waitForTimeout(300)
}

const SIZES = [
  { tag: 'mobile', width: 390, height: 844 },
  { tag: 'desktop', width: 1280, height: 800 },
]

test.beforeEach(async ({ context }) => {
  await context.addInitScript(LOGIN_INIT_SCRIPT)
  await context.addInitScript(() => localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 })))
})

for (const size of SIZES) {
  test.describe(`V4.1 polish · ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })

    test('① 解析预览：原文依据渲染加粗、不显示星号，「定位」能高亮带加粗的锚点', async ({ page, context }) => {
      await installMockApi(context, 'newUser')
      await page.goto('/#/pages/preview/index?chapterId=ch_water&setId=set_water')
      const pv = visiblePage(page)
      const anchors = pv.locator('.pv-anchor')
      await expect(anchors).toHaveCount(2)
      await expect(anchors.first()).toHaveText('原文依据：固态的水就是冰。')
      await expect(anchors.first().locator('.wb-strong')).toHaveText('固态的水')
      await expect(anchors.nth(1).locator('.wb-strong')).toHaveText('沸腾')
      await expectNoAsterisks(page)
      // 讲义里还没有高亮；点「定位」后高亮整句，句中的加粗保留
      await expect(pv.locator('.wb-md mark')).toHaveCount(0)
      await pv.locator('.wb-chip', { hasText: '定位' }).first().click()
      const mark = pv.locator('.wb-md mark')
      await expect(mark).toHaveCount(1)
      await expect(mark).toHaveText('固态的水就是冰。')
      await expect(mark.locator('strong')).toHaveText('固态的水')
      await noHorizontalOverflow(page)
      await anchors.first().scrollIntoViewIfNeeded()
      await shot(page, `preview-anchor-bold-${size.tag}`)
      await pv.locator('.wb-chip', { hasText: '定位' }).nth(1).click()
      await expect(mark).toHaveText('另一种是沸腾，在通常的大气压下，水加热到 100℃ 时，水的内部和表面同时剧烈地变成水蒸气。')
    })

    test('② 学习集详情有返回 + 面包屑；章节页、复盘页同一套，点了回到对应页面', async ({ page, context }) => {
      await installMockApi(context, 'newUser', { sampleSeeded: true })
      // 从学习集列表进详情，再用「‹」回到列表（Tab 页）
      await page.goto('/#/pages/sets/index')
      await visiblePage(page).getByText('示例：水的三态变化').click()
      await expect(page).toHaveURL(/pages\/set-detail\/index\?setId=set_water/)
      const sd = visiblePage(page)
      await expect(sd.locator('.wb-crumbs')).toBeVisible()
      await expect(sd.locator('.wb-crumb-trail')).toHaveText('学习集')
      await expect(sd.locator('.wb-crumb-back')).toHaveAttribute('aria-label', '返回学习集')
      await noHorizontalOverflow(page)
      await shot(page, `set-detail-crumbs-${size.tag}`)
      await sd.locator('.wb-crumb-back').click()
      await expect(page).toHaveURL(/pages\/sets\/index/)

      // 直接打开详情（分享链接 / 刷新）：面包屑「学习集」同样能回列表
      await page.goto('/#/pages/set-detail/index?setId=set_water')
      await visiblePage(page).locator('.wb-crumb.is-link', { hasText: '学习集' }).click()
      await expect(page).toHaveURL(/pages\/sets\/index/)

      // 章节工作台：学习集 › 学习集名，点学习集名进详情
      await page.goto('/#/pages/chapter-study/index?chapterId=ch1')
      const cs = visiblePage(page)
      await expect(cs.locator('.wb-crumb-trail')).toHaveText('学习集›学习方法指南：为什么用输出式背题法？')
      await shot(page, `chapter-crumbs-${size.tag}`)
      await cs.locator('.wb-crumb.is-link', { hasText: '学习方法指南' }).click()
      await expect(page).toHaveURL(/pages\/set-detail\/index\?setId=set_guide/)

      // 复盘页：学习集 › 学习集名 › 章节名；「‹」回章节
      await page.goto('/#/pages/round-report/index?roundId=rd_water')
      const rp = visiblePage(page)
      await expect(rp.locator('.wb-crumb-trail')).toHaveText('学习集›示例：水的三态变化›水的三态变化')
      await expect(rp.locator('.wb-crumb-back')).toHaveAttribute('aria-label', '返回水的三态变化')
    })

    test('③ 示例学习集已在：「用示例资料试一试」直接打开它（连点也只导入一次），列表里只有一份', async ({ page, context }) => {
      let state: MockState | undefined
      const calls = await installMockApi(context, 'newUser', { sampleSeeded: true, onState: (s) => (state = s) })
      await page.goto('/#/pages/import/index')
      const imp = visiblePage(page)
      const btn = imp.getByText('用示例资料试一试')
      await btn.scrollIntoViewIfNeeded()
      await btn.dblclick()
      await expect(page).toHaveURL(/pages\/set-detail\/index\?setId=set_water&reused=sample/)
      expect(calls.filter((c) => c.startsWith('POST') && c.includes('/study/sets/import'))).toHaveLength(1)
      expect(state!.imported).toEqual(['水的三态变化.md', '水的三态变化-配套答案.md'])
      const sd = visiblePage(page)
      await expect(sd.locator('.sd-notice-text')).toHaveText('示例已经在你的学习集里，直接打开')
      await expect(sd.locator('.wb-title')).toHaveText('示例：水的三态变化')
      await shot(page, `sample-reused-${size.tag}`)
      await sd.locator('.sd-notice-close').click()
      await expect(sd.locator('.sd-notice')).toHaveCount(0)
      await sd.locator('.wb-crumb-back').click()
      await expect(page).toHaveURL(/pages\/sets\/index/)
      await expect(visiblePage(page).locator('.wb-item-title', { hasText: '示例：水的三态变化' })).toHaveCount(1)
    })

    test('④ 复盘页：底部按钮条不透明、带渐隐底托，滚到底最后一张卡片完整露出；标准答案 / 采分点不显示星号', async ({ page, context }) => {
      await installMockApi(context, 'newUser')
      await page.goto('/#/pages/round-report/index?roundId=rd_water')
      const rp = visiblePage(page)
      await expect(rp.locator('.wb-card').filter({ hasText: '第 4 题' })).toBeVisible()
      // 两道错题默认展开标准答案：** 渲染成粗体
      await expect(rp.locator('.wb-answer-box.is-standard .wb-strong').first()).toHaveText('蒸发')
      await expect(rp.locator('.wb-rubric .wb-strong').first()).toHaveText('蒸发')
      await expectNoAsterisks(page)

      const bar = rp.locator('.wb-sticky-bar')
      // 按钮条本身不透明（原来 92% 白 + 模糊，滚动时正文透出来和按钮字叠在一起）
      const bg = await bar.evaluate((el) => getComputedStyle(el).backgroundColor)
      expect(bg).toBe('rgb(255, 255, 255)')
      const tray = rp.locator('.wb-sticky-tray')
      expect(await tray.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('linear-gradient')

      // 滚到中间：按钮条贴底、在视口内
      await scrollPageTo(page, 0.4)
      const vp = page.viewportSize()!
      const midBar = (await bar.boundingBox())!
      expect(midBar.y + midBar.height).toBeLessThanOrEqual(vp.height)
      expect(midBar.y + midBar.height).toBeGreaterThan(vp.height - 80)
      await shot(page, `report-midscroll-${size.tag}`)

      // 滚到底：最后一张卡片的底边在按钮条上沿之上（什么都没被盖住）
      await scrollPageTo(page, 1)
      const lastCard = (await rp.locator('.wb-card').last().boundingBox())!
      const endBar = (await bar.boundingBox())!
      expect(lastCard.y + lastCard.height).toBeLessThanOrEqual(endBar.y - 8)
      await noHorizontalOverflow(page)
      await shot(page, `report-bottom-${size.tag}`)
    })

    test('⑤ 学习集卡片：浅色雾天蓝进度条 + 「已练 N/M 章」标签', async ({ page, context }) => {
      await installMockApi(context, 'newUser', { sampleSeeded: true })
      await page.goto('/#/pages/sets/index')
      const sets = visiblePage(page)
      const labels = sets.locator('.wb-set-progress-label')
      await expect(labels).toHaveText(['已练 1/2 章', '已练 0/1 章'])
      const bars = sets.locator('.wb-set-progress-track')
      await expect(bars.first()).toHaveAttribute('aria-label', '已练 1/2 章')
      await expect(bars.first()).toHaveAttribute('role', 'progressbar')
      await expect(sets.locator('.wb-set-progress-fill').first()).toHaveAttribute('style', /scaleX\(0\.5\)/)
      const colors = await sets.locator('.wb-set-progress-fill').first().evaluate((el) => ({
        fill: getComputedStyle(el).backgroundColor,
        track: getComputedStyle(el.parentElement!).backgroundColor,
        height: el.parentElement!.getBoundingClientRect().height,
      }))
      // V4.2：填充宽度恒 100%、以 scaleX 表示进度（只动 transform）
      // 雾天蓝 sky-500 填充 + sky-50 轨道（不再是黑曜石 #18191e 的粗黑条）
      expect(colors.fill).toBe('rgb(79, 148, 196)')
      expect(colors.track).toBe('rgb(203, 229, 245)')
      expect(colors.height).toBeLessThanOrEqual(8)
      // 旧的 NutUI 黑色进度条不再出现在学习集卡片上
      await expect(sets.locator('.nut-progress')).toHaveCount(0)
      await noHorizontalOverflow(page)
      await shot(page, `sets-progress-${size.tag}`)
    })
  })
}
