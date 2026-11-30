import { describe, expect, it, vi } from 'vitest'
import Taro from '@tarojs/taro'
import { __setCurrentPages } from '../../test/mocks/taro'

async function loadApi() {
  vi.resetModules()
  return import('./api')
}

const DEMO = { expires_at: new Date(Date.now() + 3 * 3600000).toISOString(), ttl_hours: 24, llm_daily_limit: 20 }
const ok = (data: unknown) => ({ statusCode: 200, data: { code: 0, message: 'ok', data } })
const fail = (statusCode: number, code: number, message: string) => ({ statusCode, data: { code, message, data: null } })
const USER = { id: 77, nickname: '学习者', avatar_url: '', total_xp: 0 }

describe('V4.2 体验结束（401 + 4015）', () => {
  it('任何接口返回 4015：清掉登录态与体验记录，去「体验结束了」页（不去登录页、不静默重登）', async () => {
    Taro.setStorageSync('zx_token', 'jwt-demo')
    Taro.setStorageSync('zx_demo_session', DEMO)
    __setCurrentPages([{ route: 'pages/index/index' }])
    const api = await loadApi()
    vi.mocked(Taro.request).mockResolvedValueOnce(fail(401, 4015, '体验时间到了，体验账号已经清除') as never)
    await expect(api.request('/study/sets')).rejects.toMatchObject({ code: 4015 })
    expect(api.getToken()).toBe('')
    expect(Taro.getStorageSync('zx_demo_session')).toBe('')
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/demo-ended/index' })
    expect(Taro.reLaunch).not.toHaveBeenCalledWith({ url: '/pages/login/index' })
    expect(Taro.request).toHaveBeenCalledTimes(1)
  })

  it('并发多个 4015 只跳一次；已在「体验结束了」页时不再跳', async () => {
    const api = await loadApi()
    expect(api.handleDemoEnded()).toBe(true)
    expect(api.handleDemoEnded()).toBe(false)
    __setCurrentPages([{ route: '/pages/demo-ended/index' }])
    const again = await loadApi()
    expect(again.handleDemoEnded()).toBe(false)
    expect(Taro.reLaunch).toHaveBeenCalledTimes(1)
  })

  it('「体验结束了」是公开页：在它上面无 token 也不跳登录页', async () => {
    __setCurrentPages([{ route: 'pages/demo-ended/index' }])
    const api = await loadApi()
    expect(api.redirectToLogin()).toBe(false)
  })

  it('其他业务错误带上 code（ApiError），页面可按 code 区分（如 4031 体验账号不能改偏好）', async () => {
    Taro.setStorageSync('zx_token', 'jwt')
    const api = await loadApi()
    vi.mocked(Taro.request).mockResolvedValueOnce(fail(403, 4031, '体验账号不能设置偏好和提醒') as never)
    const err = await api.request('/study/preferences', { method: 'PUT', data: {} }).catch((e) => e)
    expect(err).toBeInstanceOf(api.ApiError)
    expect(err.code).toBe(api.DEMO_LOCKED_CODE)
    expect(err.message).toBe('体验账号不能设置偏好和提醒')
  })
})

describe('V4.2 体验账号用邮箱注册（原地升级）', () => {
  it('upgraded：带着体验 token 调 /auth/demo/upgrade，换上正式 token、记下邮箱、清掉体验标记', async () => {
    Taro.setStorageSync('zx_token', 'jwt-demo')
    Taro.setStorageSync('zx_demo_session', DEMO)
    const api = await loadApi()
    vi.mocked(Taro.request).mockResolvedValueOnce(
      ok({ result: 'upgraded', message: '注册好了', token: 'jwt-real', user: USER }) as never,
    )
    const res = await api.upgradeDemoAccount(' Kid@QQ.com ', '123456')
    expect(res.result).toBe('upgraded')
    const call = vi.mocked(Taro.request).mock.calls[0][0] as { url: string; data: unknown; header: Record<string, string> }
    expect(call.url).toBe('https://api.test/api/v1/auth/demo/upgrade')
    expect(call.header.Authorization).toBe('Bearer jwt-demo')
    expect(call.data).toEqual({ email: 'kid@qq.com', code: '123456' })
    expect(api.getToken()).toBe('jwt-real')
    expect(api.getLoginEmail()).toBe('kid@qq.com')
    expect(api.getDemoSession()).toBeNull()
  })

  it('existing_account：不自动换账号（等用户选），adoptLogin 后才切过去', async () => {
    Taro.setStorageSync('zx_token', 'jwt-demo')
    Taro.setStorageSync('zx_demo_session', DEMO)
    const api = await loadApi()
    vi.mocked(Taro.request).mockResolvedValueOnce(
      ok({ result: 'existing_account', message: '不会合并', token: 'jwt-owner', user: { ...USER, id: 1 } }) as never,
    )
    const res = await api.upgradeDemoAccount('a@x.com', '123456')
    expect(res.result).toBe('existing_account')
    expect(api.getToken()).toBe('jwt-demo')
    expect(api.getDemoSession()).not.toBeNull()
    api.adoptLogin(res, 'a@x.com')
    expect(api.getToken()).toBe('jwt-owner')
    expect(api.getDemoSession()).toBeNull()
  })

  it('验证码错 / 体验已结束 / 非 JSON / 断网', async () => {
    Taro.setStorageSync('zx_token', 'jwt-demo')
    const api = await loadApi()
    vi.mocked(Taro.request).mockResolvedValueOnce(fail(400, 4012, '验证码错误或已过期') as never)
    await expect(api.upgradeDemoAccount('a@x.com', '000000')).rejects.toMatchObject({ code: 4012, message: '验证码错误或已过期' })
    vi.mocked(Taro.request).mockResolvedValueOnce({ statusCode: 502, data: '<html>' } as never)
    await expect(api.upgradeDemoAccount('a@x.com', '000000')).rejects.toMatchObject({ code: 5000 })
    vi.mocked(Taro.request).mockRejectedValueOnce(new Error('offline'))
    await expect(api.upgradeDemoAccount('a@x.com', '000000')).rejects.toThrow('网络连接失败')
    vi.mocked(Taro.request).mockResolvedValueOnce(fail(401, 4015, '体验结束') as never)
    await expect(api.upgradeDemoAccount('a@x.com', '000000')).rejects.toMatchObject({ code: 4015 })
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/demo-ended/index' })
  })
})
