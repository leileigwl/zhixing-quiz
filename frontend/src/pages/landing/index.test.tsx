import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Taro from '@tarojs/taro'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LandingPage from './index'
import { DEMO_NOTE, FLOW_STEPS, LANDING_FAQ } from './content'

function mockDemoResponse(statusCode: number, body: unknown) {
  vi.mocked(Taro.request).mockResolvedValueOnce({ statusCode, data: body } as never)
}

describe('LandingPage（V4.4 多段门头页）', () => {
  afterEach(cleanup)

  it('hero + 五步真实流程 + 常见问题，主按钮「一键体验」，有「登录 / 注册」与备案号', () => {
    const { container } = render(<LandingPage />)
    expect(container.querySelector('h1')?.textContent).toContain('讲得出')
    expect(FLOW_STEPS.map((s) => s.title)).toEqual(['导入资料', '按章拆题', '闭卷作答', 'AI 批改', '重错题间隔复习'])
    expect(container.querySelectorAll('.ld-flow > .ld-step')).toHaveLength(5)
    expect(container.querySelectorAll('.ld-faq-item')).toHaveLength(LANDING_FAQ.length)
    // 主按钮在 hero 里排第一个
    expect(container.querySelector('.ld-hero .ld-cta-row button')?.textContent).toContain('一键体验')
    expect(container.querySelector('.ld-hero .ld-btn-login')?.textContent).toBe('登录 / 注册')
    expect(screen.getByText(DEMO_NOTE)).toBeTruthy()
    const icp = container.querySelector('.ld-icp') as HTMLAnchorElement
    expect(icp.textContent).toBe('浙ICP备2026102405号-1')
    expect(icp.getAttribute('href')).toBe('https://beian.miit.gov.cn/')
  })

  it('不写已经删掉的功能（Chroma / 联网出题 / 知识口袋）', () => {
    const { container } = render(<LandingPage />)
    const text = container.textContent || ''
    expect(text).not.toMatch(/Chroma|联网|知识口袋|自由主题/)
  })

  it('未登录点「登录」进入登录页（顶栏和主按钮都可以）', () => {
    const { container } = render(<LandingPage />)
    fireEvent.click(container.querySelector('.ld-hero .ld-btn-login')!)
    fireEvent.click(container.querySelector('.ld-nav-login')!)
    expect(Taro.navigateTo).toHaveBeenCalledTimes(2)
    expect(Taro.navigateTo).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('点「一键体验」：请求体验账号 → 保存 token 与体验信息 → 进入应用', async () => {
    mockDemoResponse(200, {
      code: 0,
      message: 'ok',
      data: {
        token: 'jwt-demo',
        user: { id: 9, nickname: '体验访客', avatar_url: '', total_xp: 0 },
        demo: { expires_at: '2099-01-01T00:00:00+00:00', ttl_hours: 24, llm_daily_limit: 20 },
      },
    })
    render(<LandingPage />)
    fireEvent.click(screen.getAllByRole('button', { name: /一键体验/ })[0])
    await waitFor(() => expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' }))
    const req = vi.mocked(Taro.request).mock.calls[0][0] as { url: string; method: string }
    expect(req.url).toContain('/auth/demo-login')
    expect(req.method).toBe('POST')
    expect(Taro.getStorageSync('zx_token')).toBe('jwt-demo')
    expect(Taro.getStorageSync('zx_demo_session')).toMatchObject({ ttl_hours: 24 })
  })

  it('体验通道未开放（403）时给出可读提示，不跳转', async () => {
    mockDemoResponse(403, { code: 4003, message: '体验通道暂未开放，请用邮箱登录', data: null })
    render(<LandingPage />)
    fireEvent.click(screen.getAllByRole('button', { name: /一键体验/ })[0])
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '体验通道暂时没有开放，请先用邮箱登录。')
    expect(Taro.reLaunch).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button', { name: /一键体验/ })[0]).toHaveProperty('disabled', false)
  })

  it('体验太频繁（429）时显示后端原话', async () => {
    mockDemoResponse(429, { code: 4290, message: '体验账号创建得太频繁了，请 1 小时后再试，或直接用邮箱登录', data: null })
    render(<LandingPage />)
    fireEvent.click(screen.getAllByRole('button', { name: /一键体验/ })[0])
    expect((await screen.findByRole('alert')).textContent).toContain('1 小时后再试')
  })

  it('已登录：不显示一键体验，「继续学习」回应用首页', () => {
    Taro.setStorageSync('zx_token', 'jwt-x')
    const { container } = render(<LandingPage />)
    expect(screen.queryAllByRole('button', { name: /一键体验/ })).toHaveLength(0)
    fireEvent.click(container.querySelector('.ld-hero .ld-btn-continue')!)
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
    expect(container.querySelector('.ld-nav-login')?.textContent).toBe('进入应用')
  })
})
