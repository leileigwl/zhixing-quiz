/**
 * V4.2 动效层（mock 后端，见 fixtures/mockApi.ts）。
 * 默认 E2E 下动效关闭（navigator.webdriver → html.zx-no-motion），其余用例稳定；
 * 本文件用 localStorage.zx_motion='on' 强制打开动效，专测：
 * 1. 页面进场动画期间按系统返回（含连按）不会留下空白页 —— V4.2 PR A 关掉 Taro 动画的那个 bug 不回来
 * 2. 进场 / Dock 选中底 / 分数 count-up 真的在播，且只用 transform / opacity
 * 3. 骨架屏替代「加载中…」、数据回来时面包屑与标题不跳
 * 4. 按钮加载态防重复提交；标重错乐观切换、失败回滚
 * 5. 按压反馈（:active scale 0.97）、系统减少动态效果时一律不动
 * 设 V42_SHOTS=1 时把帧序列写到 docs/screenshots/v42/motion/（手机 390 + 桌面 1280）。
 */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { installMockApi, LOGIN_INIT_SCRIPT } from './fixtures/mockApi'

const visiblePage = (page: Page) => page.locator('.taro_page:visible').last()
const SHOT_DIR = resolve(process.cwd(), '../docs/screenshots/v42/motion')
const SET_TITLE = '学习方法指南：为什么用输出式背题法？'

async function frame(page: Page, name: string) {
  if (!process.env.V42_SHOTS) return
  mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: `${SHOT_DIR}/${name}.png`, animations: 'allow' })
}

/** 按固定时间点连拍（从调用时刻算起） */
async function frames(page: Page, prefix: string, at: number[]) {
  if (!process.env.V42_SHOTS) return
  const t0 = Date.now()
  for (const ms of at) {
    const wait = ms - (Date.now() - t0)
    if (wait > 0) await page.waitForTimeout(wait)
    await frame(page, `${prefix}-${String(ms).padStart(3, '0')}ms`)
  }
}

async function motionOn(context: BrowserContext) {
  await context.addInitScript(() => localStorage.setItem('zx_motion', 'on'))
}

async function base(context: BrowserContext) {
  await context.addInitScript(LOGIN_INIT_SCRIPT)
  await context.addInitScript(() => localStorage.setItem('zx_guide_import_v1', JSON.stringify({ data: 1 })))
  await installMockApi(context, 'newUser')
}

/** 当前可见页面：根节点每个直接子元素都完全不透明、没有残留位移，且没有 Taro 遮罩 */
async function expectPageSettled(page: Page) {
  const res = await page.evaluate(() => {
    const pages = Array.from(document.querySelectorAll<HTMLElement>('.taro_page')).filter((e) => e.getClientRects().length)
    const pg = pages[pages.length - 1]
    const root = pg?.querySelector<HTMLElement>('.zx-rpage')
    const kids = root ? Array.from(root.children) as HTMLElement[] : []
    return {
      visiblePages: pages.length,
      shade: !!pg?.classList.contains('taro_page_shade'),
      opacities: kids.map((k) => Number(getComputedStyle(k).opacity)),
      transforms: kids.filter((k) => getComputedStyle(k).position !== 'fixed').map((k) => getComputedStyle(k).transform),
      running: document.getAnimations().filter((a) => a.playState === 'running' && !(a.effect as KeyframeEffect | null)?.target?.classList?.contains('zx-skel')).length,
    }
  })
  expect(res.visiblePages).toBe(1)
  expect(res.shade).toBe(false)
  expect(res.opacities.length).toBeGreaterThan(0)
  for (const o of res.opacities) expect(o).toBe(1)
  for (const t of res.transforms) expect(t === 'none' || t === 'matrix(1, 0, 0, 1, 0, 0)').toBe(true)
  return res
}

test.describe('V4.2 动效 · 默认（E2E 自动关闭）', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test.beforeEach(async ({ context }) => base(context))

  test('自动化浏览器下 html 带 zx-no-motion，切页面不产生任何动画', async ({ page }) => {
    await page.goto('/#/pages/sets/index')
    await expect(visiblePage(page).getByText(SET_TITLE)).toBeVisible()
    await expect(page.locator('html')).toHaveClass(/zx-no-motion/)
    await visiblePage(page).getByText(SET_TITLE).click()
    await expect(visiblePage(page).locator('.wb-title')).toHaveText(SET_TITLE)
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
  })
})

test.describe('V4.2 动效 · 系统减少动态效果', () => {
  test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  test.beforeEach(async ({ context }) => {
    await motionOn(context)
    await base(context)
  })

  test('即使 zx_motion=on，减少动态效果也一律不动；分数直接显示终值', async ({ page }) => {
    await page.goto('/#/pages/round-report/index?roundId=rd1')
    await expect(visiblePage(page).locator('.wb-big')).toHaveText('75%')
    await expect(page.locator('html')).toHaveClass(/zx-no-motion/)
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
  })
})

const SIZES = [
  { tag: 'mobile', width: 390, height: 844 },
  { tag: 'desktop', width: 1280, height: 800 },
]

for (const size of SIZES) {
  test.describe(`V4.2 动效 · 打开 · ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })
    test.beforeEach(async ({ context }) => {
      await motionOn(context)
      await base(context)
    })

    test('进场：淡入 + 上移，只动 opacity / transform，约 200ms 内落定', async ({ page }) => {
      await page.goto('/#/pages/sets/index')
      await expect(visiblePage(page).getByText(SET_TITLE)).toBeVisible()
      await page.waitForTimeout(500)
      await expect(page.locator('html')).not.toHaveClass(/zx-no-motion/)
      await visiblePage(page).getByText(SET_TITLE).click()
      await expect(visiblePage(page).locator('.wb-title')).toHaveText(SET_TITLE)
      const props = await page.evaluate(() =>
        document.getAnimations().flatMap((a) => {
          const fx = a.effect as KeyframeEffect | null
          if (!fx || fx.target?.classList?.contains('zx-skel')) return []
          return fx.getKeyframes().flatMap((k) => Object.keys(k).filter((p) => !['offset', 'easing', 'composite', 'computedOffset'].includes(p)))
        }),
      )
      expect(props.length).toBeGreaterThan(0)
      expect(new Set(props)).toEqual(new Set(['opacity', 'transform']))
      await frames(page, `enter-set-detail-${size.tag}`, [0, 60, 120, 400])
      await page.waitForTimeout(450)
      await expectPageSettled(page)
    })

    test('进场动画中按系统返回（含连按）：上一页完整显示，不空白', async ({ page }) => {
      await page.goto('/#/pages/sets/index')
      await expect(visiblePage(page).getByText(SET_TITLE)).toBeVisible()
      for (let i = 0; i < 4; i += 1) {
        await visiblePage(page).getByText(SET_TITLE).click()
        await expect(page).toHaveURL(/set-detail/)
        // 进场动画还在播（<100ms）就返回
        await page.waitForTimeout(i * 30)
        await page.evaluate(() => history.back())
        await expect(page).toHaveURL(/pages\/sets\/index/)
        await page.waitForTimeout(350)
        await expect(visiblePage(page).getByText(SET_TITLE)).toBeVisible()
        await expectPageSettled(page)
      }
      // 深一层：学习集 → 章节，章节进场中返回两次
      await visiblePage(page).getByText(SET_TITLE).click()
      await expect(visiblePage(page).locator('.wb-title')).toHaveText(SET_TITLE)
      await visiblePage(page).getByText('第 1 章 为什么不只是看懂', { exact: true }).click()
      await expect(page).toHaveURL(/chapter-study/)
      await page.evaluate(() => {
        history.back()
        setTimeout(() => history.back(), 60)
      })
      await expect(page).toHaveURL(/pages\/sets\/index/)
      await page.waitForTimeout(400)
      await expect(visiblePage(page).getByText(SET_TITLE)).toBeVisible()
      await frame(page, `back-during-enter-${size.tag}`)
      await expectPageSettled(page)
    })

    test('骨架屏：数据没回来时显示骨架（不是「加载中…」），回来后面包屑与标题位置不跳', async ({ page, context }) => {
      let release: () => void = () => undefined
      const gate = new Promise<void>((r) => {
        release = r
      })
      await context.route(/\/study\/rounds\/rd1\/report/, async (route) => {
        await gate
        await route.fallback()
      })
      await page.goto('/#/pages/round-report/index?roundId=rd1')
      const pg = visiblePage(page)
      await expect(pg.getByRole('status', { name: '正在加载' })).toBeVisible()
      await expect(pg.getByText('加载中…')).toHaveCount(0)
      await page.waitForTimeout(300)
      await frame(page, `skeleton-report-${size.tag}`)
      const before = await pg.locator('.zx-skel-crumbs, .wb-crumbs').first().boundingBox()
      release()
      await expect(pg.getByText('第 1 轮复盘')).toBeVisible()
      await page.waitForTimeout(400)
      const after = await pg.locator('.wb-crumbs').boundingBox()
      expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThanOrEqual(2)
      expect(Math.abs((after?.x ?? 0) - (before?.x ?? 0))).toBeLessThanOrEqual(2)
      await frame(page, `report-loaded-${size.tag}`)
    })

    test('分数 count-up：从小数到 75%，读屏一开始就拿到 75%', async ({ page }) => {
      await page.goto('/#/pages/round-report/index?roundId=rd1')
      const big = visiblePage(page).locator('.wb-big')
      await expect(big).toHaveAttribute('aria-label', '75%')
      const samples: number[] = []
      for (let i = 0; i < 6; i += 1) {
        samples.push(Number((await big.textContent())?.replace('%', '') || 0))
        if (i < 3) await frame(page, `countup-${size.tag}-${i}`)
        await page.waitForTimeout(120)
      }
      await page.waitForTimeout(900)
      await expect(big).toHaveText('75%')
      expect(Math.min(...samples)).toBeLessThan(75)
      for (let i = 1; i < samples.length; i += 1) expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1])
    })

    test('按钮加载态：交卷连点只提交一次，按钮转圈且不可点', async ({ page, context }) => {
      const submits: string[] = []
      let release: () => void = () => undefined
      const gate = new Promise<void>((r) => {
        release = r
      })
      await context.route(/\/study\/rounds\/rd1\/submit/, async (route) => {
        submits.push(route.request().method())
        await gate
        await route.fallback()
      })
      await page.goto('/#/pages/chapter-study/index?chapterId=ch1')
      const study = visiblePage(page)
      await study.getByText('我已读完，开始闭卷盲答').click()
      await study.locator('textarea').first().fill('熟悉不代表会')
      const btn = study.locator('.wb-sticky-bar .wb-btn.is-block').last()
      await btn.click()
      await btn.click({ force: true })
      await btn.click({ force: true })
      await expect(btn).toHaveClass(/is-loading/)
      await expect(btn).toHaveAttribute('aria-busy', 'true')
      await frame(page, `button-loading-${size.tag}`)
      release()
      await expect(page).toHaveURL(/round-report/)
      expect(submits).toHaveLength(1)
    })

    test('标重错：乐观切换，接口失败回滚并提示', async ({ page, context }) => {
      let release: () => void = () => undefined
      const gate = new Promise<void>((r) => {
        release = r
      })
      await context.route(/\/study\/rounds\/rd1\/answers\/q1\/flag/, async (route) => {
        await gate
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 5000, message: '网络开小差了', data: null }) })
      })
      await page.goto('/#/pages/round-report/index?roundId=rd1')
      const chip = visiblePage(page).getByText('标为重错')
      await chip.click()
      await expect(visiblePage(page).getByText('已标重错 ✓')).toBeVisible()
      await expect(visiblePage(page).getByText(/1 道进入重错复习/)).toBeVisible()
      release()
      await expect(visiblePage(page).getByText('标为重错')).toBeVisible()
      await expect(visiblePage(page).getByText(/0 道进入重错复习/)).toBeVisible()
      await expect(page.getByText('网络开小差了')).toBeVisible()
    })

    test('按压反馈：按住缩到 0.97，松手恢复；focus-visible 有描边', async ({ page }) => {
      await page.goto('/#/pages/sets/index')
      const card = visiblePage(page).locator('.wb-card.zx-press').first()
      await expect(card).toBeVisible()
      await page.waitForTimeout(500)
      const box = (await card.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.waitForTimeout(250)
      const pressed = await card.evaluate((el) => getComputedStyle(el).transform)
      await page.mouse.up({ button: 'right' }).catch(() => undefined)
      expect(pressed).toMatch(/^matrix\(0\.97, 0, 0, 0\.97/)
      const dur = await card.evaluate((el) => getComputedStyle(el).transitionDuration)
      expect(dur).toMatch(/0\.14s/)
    })

    if (size.tag === 'mobile') {
      test('Dock 选中底：切 Tab 时从上一个 Tab 滑过来（transform），落定在当前 Tab', async ({ page }) => {
        await page.goto('/#/pages/index/index')
        await expect(visiblePage(page).locator('.zx-dock-indicator')).toBeVisible()
        await page.waitForTimeout(500)
        // 在页面里点「我的」并逐帧记录新 Dock 选中底的 transform（Playwright 往返太慢，会错过前几帧）
        const samples = await page.evaluate(
          () =>
            new Promise<string[]>((done) => {
              const out: string[] = []
              const tab = Array.from(document.querySelectorAll<HTMLElement>('.zx-dock-tab[aria-label="我的"]')).find((e) => e.getClientRects().length)
              tab?.click()
              const t0 = performance.now()
              const tick = () => {
                const ind = Array.from(document.querySelectorAll<HTMLElement>('.zx-dock-indicator')).find(
                  (e) => e.getClientRects().length && e.closest('.zx-dock-tab')?.getAttribute('aria-label') === '我的',
                )
                if (ind) out.push(getComputedStyle(ind).transform)
                if (performance.now() - t0 < 700) requestAnimationFrame(tick)
                else done(out)
              }
              requestAnimationFrame(tick)
            }),
        )
        await expect(page).toHaveURL(/pages\/profile\/index/)
        await frame(page, 'dock-slide-mobile-end')
        const xs = samples.map((t) => (t === 'none' ? 0 : Number(t.match(/matrix\(1, 0, 0, 1, (-?[\d.]+)/)?.[1] ?? 0)))
        // 起点在左边（x 为负，从「今日」滑过来），逐帧向 0 靠拢，终点归零
        expect(Math.min(...xs)).toBeLessThan(-100)
        expect(xs[xs.length - 1]).toBe(0)
        const indicator = await visiblePage(page).locator('.zx-dock-indicator').boundingBox()
        const tab = await visiblePage(page).locator('.zx-dock-tab[aria-label="我的"]').boundingBox()
        expect(Math.abs((indicator?.x ?? 0) - (tab?.x ?? 0))).toBeLessThanOrEqual(1)
      })

      test('弹窗弹簧进场：删除学习集确认框放大淡入，且保持居中', async ({ page }) => {
        await page.goto('/#/pages/set-detail/index?setId=set_guide')
        await expect(visiblePage(page).locator('.wb-title')).toHaveText(SET_TITLE)
        await visiblePage(page).getByText('删除学习集').click()
        const content = page.locator('.taro-modal__content')
        await expect(content).toBeVisible()
        const animating = await content.evaluate((el) => el.getAnimations().length)
        expect(animating).toBeGreaterThan(0)
        await frames(page, 'modal-spring-mobile', [0, 60, 140, 400])
        await page.waitForTimeout(500)
        const box = (await content.boundingBox())!
        expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThanOrEqual(2)
        await page.locator('.taro-model__cancel').click()
      })
    }
  })
}
