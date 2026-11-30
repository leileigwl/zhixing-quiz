import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Taro from '@tarojs/taro'
import LoginPage, { EXISTING_ACCOUNT_MODAL, isUpgradeMode } from './index'
import { __setCurrentPages, __setRouterParams } from '../../../test/mocks/taro'

const requestMock = () => vi.mocked(Taro.request)
const ok = <T,>(data: T) => ({ statusCode: 200, data: { code: 0, message: 'ok', data } })
const fail = (statusCode: number, code: number, message: string) => ({
  statusCode,
  data: { code, message, data: null },
})

const flush = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setup() {
  const utils = render(<LoginPage />)
  const [emailInput, codeInput] = utils.container.querySelectorAll('input')
  const typeEmail = (v: string) => fireEvent.change(emailInput, { target: { value: v } })
  const typeCode = (v: string) => fireEvent.change(codeInput, { target: { value: v } })
  const codeBtn = () => utils.container.querySelector('.btn-code') as HTMLElement
  const loginBtn = () => utils.container.querySelector('.btn-login') as HTMLElement
  const agree = () => utils.container.querySelector('.agree-hit') as HTMLElement
  return { ...utils, emailInput, codeInput, typeEmail, typeCode, codeBtn, loginBtn, agree }
}

describe('LoginPage（H5 邮箱验证码登录）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('邮箱非法时就地提示，不发请求', async () => {
    const ui = setup()
    ui.typeEmail('not-email')
    fireEvent.click(ui.codeBtn())
    await flush()
    expect(screen.getByText('请输入正确的邮箱地址')).toBeTruthy()
    expect(requestMock()).not.toHaveBeenCalled()
  })

  it('未勾选协议点「获取验证码」：先弹同意确认；选「暂不」不发送并提示', async () => {
    const ui = setup()
    vi.mocked(Taro.showModal).mockResolvedValueOnce({ confirm: false, cancel: true } as any)
    ui.typeEmail('julia@gmail.com')
    fireEvent.click(ui.codeBtn())
    await flush()
    expect(Taro.showModal).toHaveBeenCalledWith(
      expect.objectContaining({ title: '请先同意协议', confirmText: '同意' }),
    )
    // Taro / 微信 showModal 的按钮文字最多 4 个汉字，超长会直接失败（2026-11-25 线上截图验证时踩到）
    const opts = vi.mocked(Taro.showModal).mock.calls[0][0] as any
    for (const t of [opts.confirmText, opts.cancelText]) expect(t.replace(/[\u0391-\uFFE5]/g, 'aa').length).toBeLessThanOrEqual(8)
    expect(requestMock()).not.toHaveBeenCalled()
    expect(ui.container.querySelector('.agree-check')?.className).not.toContain('is-on')
    expect(screen.getByText('请先阅读并同意用户协议与隐私政策')).toBeTruthy()
  })

  it('已勾选协议时直接发送，不再弹确认', async () => {
    const ui = setup()
    requestMock().mockResolvedValueOnce(ok({ message: '已发送', cooldown_seconds: 60, expires_in_seconds: 600 }) as any)
    fireEvent.click(ui.agree())
    ui.typeEmail('me@outlook.com')
    fireEvent.click(ui.codeBtn())
    await flush()
    expect(Taro.showModal).not.toHaveBeenCalled()
    expect((requestMock().mock.calls[0][0] as any).data).toEqual({ email: 'me@outlook.com' })
  })

  it('发码前同意 → 自动勾选并发送 → 60s 倒计时 → 输入验证码 → 登录成功保存 token 并回到首页', async () => {
    const ui = setup()
    vi.mocked(Taro.showModal).mockResolvedValueOnce({ confirm: true, cancel: false } as any)
    requestMock()
      .mockResolvedValueOnce(ok({ message: '已发送', cooldown_seconds: 60, expires_in_seconds: 600 }) as any)
      .mockResolvedValueOnce(
        ok({ token: 'jwt-ok', user: { id: 1, nickname: '学习者', avatar_url: '', total_xp: 0, streak_days: 0 } }) as any,
      )

    ui.typeEmail('Julia@163.com')
    fireEvent.click(ui.codeBtn())
    await flush()
    await flush()
    expect(ui.container.querySelector('.agree-check')?.className).toContain('is-on')
    expect(ui.codeBtn().textContent).toBe('重新获取 (60s)')
    expect(ui.codeBtn().className).toContain('is-disabled')
    expect(screen.getByText('ju***@163.com')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(ui.codeBtn().textContent).toBe('重新获取 (59s)')

    // 倒计时中再次点击不会重复发送
    fireEvent.click(ui.codeBtn())
    await flush()
    expect(requestMock()).toHaveBeenCalledTimes(1)

    ui.typeCode('12a3456')
    expect((ui.codeInput as HTMLInputElement).value).toBe('123456')

    fireEvent.click(ui.loginBtn())
    await flush()

    expect(requestMock()).toHaveBeenCalledTimes(2)
    expect((requestMock().mock.calls[1][0] as any).data).toEqual({ email: 'julia@163.com', code: '123456' })
    expect(Taro.getStorageSync('zx_token')).toBe('jwt-ok')
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
  })

  it('验证码错误显示剩余次数；次数超限清空验证码并允许立即重新获取', async () => {
    const ui = setup()
    requestMock()
      .mockResolvedValueOnce(ok({ message: '已发送', cooldown_seconds: 60, expires_in_seconds: 600 }) as any)
      .mockResolvedValueOnce(fail(400, 4012, '验证码错误，还可尝试 4 次') as any)
      .mockResolvedValueOnce(fail(400, 4013, '验证码错误次数过多，请重新获取') as any)

    fireEvent.click(ui.agree())
    ui.typeEmail('a@qq.com')
    fireEvent.click(ui.codeBtn())
    await flush()
    ui.typeCode('000000')
    fireEvent.click(ui.loginBtn())
    await flush()
    expect(screen.getByText('验证码错误，还可尝试 4 次')).toBeTruthy()
    expect(Taro.reLaunch).not.toHaveBeenCalled()

    fireEvent.click(ui.loginBtn())
    await flush()
    expect(screen.getByText('验证码错误次数过多，请重新获取')).toBeTruthy()
    expect((ui.codeInput as HTMLInputElement).value).toBe('')
    expect(ui.codeBtn().textContent).toBe('重新获取')
    expect(ui.codeBtn().className).not.toContain('is-disabled')
  })

  it('发送过于频繁（429）显示顶部提示条，2.4s 后收起', async () => {
    const ui = setup()
    requestMock().mockResolvedValueOnce(fail(429, 4290, '验证码发送过于频繁，请 60 秒后再试') as any)
    fireEvent.click(ui.agree())
    ui.typeEmail('a@qq.com')
    fireEvent.click(ui.codeBtn())
    await flush()
    const banner = ui.container.querySelector('.login-banner') as HTMLElement
    expect(banner.className).toContain('is-show')
    expect(banner.textContent).toBe('验证码发送过于频繁，请 60 秒后再试')
    expect(ui.codeBtn().textContent).toBe('获取验证码')

    act(() => {
      vi.advanceTimersByTime(2400)
    })
    expect(banner.className).not.toContain('is-show')
  })

  it('协议链接打开占位说明', () => {
    const ui = setup()
    fireEvent.click(screen.getByText('《隐私政策》'))
    expect(Taro.showModal).toHaveBeenCalledWith(expect.objectContaining({ title: '隐私政策' }))
    expect(ui.container.querySelector('.agree-check')?.className).not.toContain('is-on')
  })
})


describe('LoginPage 升级模式（V4.2 体验账号用邮箱注册）', () => {
  const DEMO = { expires_at: new Date(Date.now() + 5 * 3600000).toISOString(), ttl_hours: 24, llm_daily_limit: 20 }
  afterEach(cleanup)

  async function fillAndSubmit(ui: ReturnType<typeof setup>, email: string) {
    fireEvent.click(ui.agree())
    ui.typeEmail(email)
    ui.typeCode('123456')
    fireEvent.click(ui.loginBtn())
    await flush()
    await flush()
  }

  function demo() {
    Taro.setStorageSync('zx_token', 'jwt-demo')
    Taro.setStorageSync('zx_demo_session', DEMO)
    __setRouterParams({ mode: 'upgrade' })
  }

  it('isUpgradeMode：要有体验记录且 mode=upgrade', () => {
    expect(isUpgradeMode('upgrade', true)).toBe(true)
    expect(isUpgradeMode('upgrade', false)).toBe(false)
    expect(isUpgradeMode(undefined, true)).toBe(false)
  })

  it('标题换成「用邮箱注册」；升级成功 → 正式 token，回首页', async () => {
    demo()
    const ui = setup()
    expect(screen.getByText('用邮箱注册')).toBeTruthy()
    expect(screen.getByText('注册并保留学习集')).toBeTruthy()
    requestMock().mockResolvedValueOnce(ok({ result: 'upgraded', message: '注册好了', token: 'jwt-real', user: { id: 7, nickname: '学习者', avatar_url: '', total_xp: 0 } }) as any)
    await fillAndSubmit(ui, 'kid@qq.com')
    const call = requestMock().mock.calls[0][0] as any
    expect(call.url).toContain('/auth/demo/upgrade')
    expect(call.header.Authorization).toBe('Bearer jwt-demo')
    expect(Taro.getStorageSync('zx_token')).toBe('jwt-real')
    expect(Taro.getStorageSync('zx_demo_session')).toBe('')
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
  })

  it('邮箱已有账号 → 先问；选「去已有账号」才切换（体验数据不合并）', async () => {
    demo()
    const ui = setup()
    requestMock().mockResolvedValueOnce(ok({ result: 'existing_account', message: '不会合并', token: 'jwt-owner', user: { id: 1, nickname: '老用户', avatar_url: '', total_xp: 0 } }) as any)
    vi.mocked(Taro.showModal).mockResolvedValueOnce({ confirm: true, cancel: false } as any)
    await fillAndSubmit(ui, 'a@x.com')
    expect(Taro.showModal).toHaveBeenCalledWith(expect.objectContaining({ title: EXISTING_ACCOUNT_MODAL.title }))
    expect(EXISTING_ACCOUNT_MODAL.content).toContain('不会合并')
    for (const t of [EXISTING_ACCOUNT_MODAL.confirmText, EXISTING_ACCOUNT_MODAL.cancelText]) expect(t.length).toBeLessThanOrEqual(4)
    expect(Taro.getStorageSync('zx_token')).toBe('jwt-owner')
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
  })

  it('邮箱已有账号 → 选「留在体验账号」：保持体验登录态并返回', async () => {
    demo()
    __setCurrentPages([{ route: 'pages/profile/index' }, { route: 'pages/login/index' }])
    vi.mocked(Taro.navigateBack).mockResolvedValue({} as never)
    const ui = setup()
    requestMock().mockResolvedValueOnce(ok({ result: 'existing_account', message: '不会合并', token: 'jwt-owner', user: { id: 1, nickname: '老用户', avatar_url: '', total_xp: 0 } }) as any)
    vi.mocked(Taro.showModal).mockResolvedValueOnce({ confirm: false, cancel: true } as any)
    await fillAndSubmit(ui, 'a@x.com')
    expect(Taro.getStorageSync('zx_token')).toBe('jwt-demo')
    expect(Taro.navigateBack).toHaveBeenCalled()
    expect(Taro.reLaunch).not.toHaveBeenCalled()
  })

  it('「← 返回」回到上一页；普通模式「返回首页」从门头页进来时 navigateBack', async () => {
    demo()
    vi.mocked(Taro.navigateBack).mockResolvedValue({} as never)
    __setCurrentPages([{ route: 'pages/login/index' }])
    let ui = setup()
    // 直接打开（栈里只有本页）：回首页，不 navigateBack（H5 会变成刷新本页）
    fireEvent.click(screen.getByText('← 返回'))
    expect(Taro.navigateBack).not.toHaveBeenCalled()
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
    ui.unmount()
    __setCurrentPages([{ route: 'pages/profile/index' }, { route: 'pages/login/index' }])
    ui = setup()
    fireEvent.click(screen.getByText('← 返回'))
    expect(Taro.navigateBack).toHaveBeenCalledTimes(1)
    ui.unmount()
    __setRouterParams({})
    __setCurrentPages([{ route: '/pages/landing/index' }, { route: '/pages/login/index' }])
    setup()
    fireEvent.click(screen.getByText('← 返回首页'))
    expect(Taro.navigateBack).toHaveBeenCalledTimes(2)
    cleanup()
    __setCurrentPages([{ route: '/pages/login/index' }])
    setup()
    fireEvent.click(screen.getByText('← 返回首页'))
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/landing/index' })
  })
})
