import { cleanup, render, screen } from '@testing-library/react'
import Taro from '@tarojs/taro'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * V4.4：体验账号是公开演示用的——
 * 不提供导入入口（今日卡片 / 学习集「+ 导入」/ 侧栏「+ 导入资料」/ 导入页），
 * 不显示删除、退出体验、任何注册 / 倒计时提示；正式账号保持原样。
 */

vi.mock('../services/study/studyApi', () => ({
  getReviewSummary: vi.fn(() => new Promise(() => undefined)),
  listSets: vi.fn(() => new Promise(() => undefined)),
  getPreferences: vi.fn(() => new Promise(() => undefined)),
  setPreferences: vi.fn(),
  importSet: vi.fn(),
  pollStudyTask: vi.fn(),
}))

vi.mock('@nutui/nutui-react-taro', () => ({ Switch: () => null, Progress: () => null, Tag: () => null }))

const DEMO = { expires_at: '2099-01-01T00:00:00Z', ttl_hours: 24, llm_daily_limit: 20 }

function asDemo() {
  Taro.setStorageSync('zx_token', 'jwt-demo')
  Taro.setStorageSync('zx_user_info', { id: 9, nickname: '体验访客', avatar_url: '', total_xp: 0 })
  Taro.setStorageSync('zx_demo_session', DEMO)
}

function asMember() {
  Taro.removeStorageSync('zx_demo_session')
  Taro.setStorageSync('zx_token', 'jwt-member')
  Taro.setStorageSync('zx_user_info', { id: 1, nickname: '小明', avatar_url: '', total_xp: 0 })
  Taro.setStorageSync('zx_login_email', 'a@x.com')
}

const NO_PROMPTS = /注册|退出体验|小时后|自动清除|快结束|用邮箱/

describe('V4.4 体验账号：只读演示', () => {
  beforeEach(() => {
    vi.mocked(Taro.request).mockImplementation(() => new Promise(() => undefined) as never)
  })
  afterEach(cleanup)

  it('isDemoAccount 只认未过期的体验记录', async () => {
    const { isDemoAccount } = await import('../services/api')
    expect(isDemoAccount()).toBe(false)
    asDemo()
    expect(isDemoAccount()).toBe(true)
    Taro.setStorageSync('zx_demo_session', { ...DEMO, expires_at: '2000-01-01T00:00:00Z' })
    expect(isDemoAccount()).toBe(false)
  })

  it('今日：体验账号没有「导入新资料」卡，也没有体验横幅', async () => {
    asDemo()
    const { default: TodayPage } = await import('./index/index')
    const { container } = render(<TodayPage />)
    expect(container.querySelector('.today-import')).toBeNull()
    expect(screen.queryByText('导入新资料')).toBeNull()
    expect(container.textContent || '').not.toMatch(NO_PROMPTS)
  })

  it('今日：正式账号仍有「导入新资料」卡', async () => {
    asMember()
    const { default: TodayPage } = await import('./index/index')
    render(<TodayPage />)
    expect(screen.getByText('导入新资料')).toBeTruthy()
  })

  it('学习集：体验账号没有「+ 导入」', async () => {
    asDemo()
    const { default: SetsPage } = await import('./sets/index')
    const { container } = render(<SetsPage />)
    expect(container.querySelector('.sets-import')).toBeNull()
    asMember()
    cleanup()
    const again = render(<SetsPage />)
    expect(again.container.querySelector('.sets-import')).not.toBeNull()
  })

  it('侧栏：体验账号没有「+ 导入资料」', async () => {
    const { default: SideNav } = await import('../components/SideNav')
    asDemo()
    render(<SideNav activeKey='index' />)
    expect(screen.queryByText('+ 导入资料')).toBeNull()
    cleanup()
    asMember()
    render(<SideNav activeKey='index' />)
    expect(screen.getByText('+ 导入资料')).toBeTruthy()
  })

  it('我的：体验账号没有横幅 / 注册卡 / 退出体验，只有中性说明卡', async () => {
    asDemo()
    const { default: ProfilePage } = await import('./profile/index')
    const { container } = render(<ProfilePage />)
    expect(container.querySelector('.pf-demo')).not.toBeNull()
    expect(container.querySelector('.pf-logout')).toBeNull()
    expect(screen.queryByText('工作台偏好')).toBeNull()
    expect(container.textContent || '').not.toMatch(NO_PROMPTS)
    // 头像不是大黑圆：用小圆角方块
    expect(container.querySelector('.pf-avatar')).not.toBeNull()
  })

  it('我的：正式账号有偏好与「退出登录」', async () => {
    asMember()
    const { default: ProfilePage } = await import('./profile/index')
    const { container } = render(<ProfilePage />)
    expect(container.querySelector('.pf-demo')).toBeNull()
    expect(screen.getByText('退出登录')).toBeTruthy()
    expect(screen.getByText('工作台偏好')).toBeTruthy()
  })

  it('导入页：体验账号直接打开也不渲染上传表单，回到学习集', async () => {
    asDemo()
    const { default: ImportPage } = await import('./import/index')
    const { container } = render(<ImportPage />)
    expect(container.querySelector('input[type="file"]')).toBeNull()
    expect(container.querySelector('.im-demo-blocked')).not.toBeNull()
    expect(Taro.switchTab).toHaveBeenCalledWith({ url: '/pages/sets/index' })
  })
})
