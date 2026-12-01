/**
 * V4.3 异步批改（mock 后端，见 fixtures/mockApi.ts 的 gradeMs / gradeFail）：
 * 1. 交卷立即返回（202 queued），马上进复盘页的「批改中」状态（骨架 + 进度文案），批好自动出结果；
 * 2. 批改中离开去看学习集 / 今日 / 别的章节，页面照常秒开；批好后「今日」「学习集」出现「批改完成」，点开看结果；
 * 3. 批改失败 → 「重试」→ 出结果。
 * 设 V43_SHOTS=1 时把 390×844 截图写到 docs/screenshots/v43/。
 */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { installMockApi, LOGIN_INIT_SCRIPT } from './fixtures/mockApi'

const visiblePage = (page: Page) => page.locator('.taro_page:visible').last()
const SHOT_DIR = resolve(process.cwd(), '../docs/screenshots/v43')

async function shot(page: Page, name: string) {
  if (!process.env.V43_SHOTS) return
  mkdirSync(SHOT_DIR, { recursive: true })
  await page.waitForTimeout(250)
  await page.screenshot({ path: `${SHOT_DIR}/${name}.png` })
}

async function answerAndSubmit(page: Page) {
  await page.goto('/#/pages/chapter-study/index?chapterId=ch1')
  const study = visiblePage(page)
  await study.getByText('我已读完，开始闭卷盲答').click()
  await study.locator('textarea').first().fill('熟悉不代表会')
  const t0 = Date.now()
  await study.getByText('整章交卷批改').click()
  await expect(page).toHaveURL(/pages\/round-report\/index\?roundId=rd1/)
  return Date.now() - t0
}

test.describe('V4.3 异步批改', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(LOGIN_INIT_SCRIPT)
  })

  test('交卷立即进复盘页「批改中」，轮询到完成后自动出结果', async ({ page, context }) => {
    const calls = await installMockApi(context, 'newUser', { gradeMs: 3500 })
    const ms = await answerAndSubmit(page)
    expect(ms).toBeLessThan(2500) // 不等批改：模型要 3.5s，跳转远早于它
    const report = visiblePage(page)
    await expect(report.getByText('批改中', { exact: true })).toBeVisible()
    await expect(report.locator('.wb-grading-text')).toContainText(/排队|批改/)
    await expect(report.locator('.zx-skel').first()).toBeVisible()
    await shot(page, 'grading-mobile')
    await expect(report.locator('.wb-big')).toHaveText('75%', { timeout: 12_000 })
    await expect(report.getByText('没讲清“讲得出”')).toBeVisible()
    await shot(page, 'graded-mobile')
    expect(calls.filter((c) => c.includes('/study/rounds/rd1/submit'))).toHaveLength(1)
    const polls = calls.filter((c) => c.includes('/study/rounds/rd1/status')).length
    expect(polls).toBeGreaterThanOrEqual(2)
    expect(polls).toBeLessThan(10) // 1s→3s 退避，不会狂刷
    expect(calls.some((c) => c.includes('/study/tasks/task1'))).toBe(false) // 不再在答题页阻塞轮询任务
  })

  test('批改中离开去看学习集 / 今日 / 别的章节都不被阻塞；批完出现「批改完成」，点开看结果', async ({ page, context }) => {
    await installMockApi(context, 'newUser', { gradeMs: 6000 })
    await answerAndSubmit(page)
    await expect(visiblePage(page).getByText('批改中', { exact: true })).toBeVisible()

    let t = Date.now()
    await visiblePage(page).getByText('先去学习集').click()
    await expect(page).toHaveURL(/pages\/sets\/index/)
    await expect(visiblePage(page).getByText('学习方法指南：为什么用输出式背题法？')).toBeVisible()
    expect(Date.now() - t).toBeLessThan(2000)
    await expect(visiblePage(page).getByTestId('grade-notice')).toContainText('正在批改')
    await shot(page, 'sets-while-grading-mobile')

    t = Date.now()
    await visiblePage(page).getByText('学习方法指南：为什么用输出式背题法？').click()
    await expect(page).toHaveURL(/pages\/set-detail\/index/)
    await visiblePage(page).getByText('第 1 章 为什么不只是看懂', { exact: true }).click()
    await expect(page).toHaveURL(/pages\/chapter-study\/index\?chapterId=ch1/)
    await expect(visiblePage(page).locator('.wb-md strong')).toHaveText('这种熟悉感是一种错觉')
    expect(Date.now() - t).toBeLessThan(4000)

    t = Date.now()
    await page.goto('/#/pages/index/index')
    await expect(visiblePage(page).getByText('今天讲出来几道？', { exact: false })).toBeVisible()
    expect(Date.now() - t).toBeLessThan(3000)

    const notice = visiblePage(page).getByTestId('grade-notice')
    await expect(notice).toContainText('批改完成', { timeout: 15_000 })
    await shot(page, 'today-grade-done-mobile')
    await notice.click()
    await expect(page).toHaveURL(/pages\/round-report\/index\?roundId=rd1/)
    await expect(visiblePage(page).locator('.wb-big')).toHaveText('75%')
    // 看过结果：回到今日不再提示
    await page.goto('/#/pages/index/index')
    await expect(visiblePage(page).getByText('今天讲出来几道？', { exact: false })).toBeVisible()
    await expect(visiblePage(page).getByTestId('grade-notice')).toHaveCount(0)
  })

  test('批改失败显示「重试」，重试后出结果；作答不用重写', async ({ page, context }) => {
    const calls = await installMockApi(context, 'newUser', { gradeFail: true })
    await answerAndSubmit(page)
    const report = visiblePage(page)
    await expect(report.getByText('批改未完成')).toBeVisible()
    await expect(report.getByText('作答已经保存好了，重试不用重新写。')).toBeVisible()
    await shot(page, 'grade-failed-mobile')
    await report.getByText('重试', { exact: true }).click()
    await expect(visiblePage(page).locator('.wb-big')).toHaveText('75%', { timeout: 10_000 })
    expect(calls.filter((c) => c.includes('/study/rounds/rd1/retry'))).toHaveLength(1)
    expect(calls.filter((c) => c.includes('/study/rounds/rd1/submit'))).toHaveLength(1)
  })

  test('批改中刷新 / 直接打开复盘页链接：接着显示进度，完成后出结果', async ({ page, context }) => {
    await installMockApi(context, 'newUser', { gradeMs: 2500 })
    await answerAndSubmit(page)
    await page.reload()
    await expect(visiblePage(page).locator('.wb-big')).toHaveText('75%', { timeout: 12_000 })
  })
})
