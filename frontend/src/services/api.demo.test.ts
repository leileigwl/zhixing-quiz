import { describe, expect, it, vi } from 'vitest'
import Taro from '@tarojs/taro'

async function loadApi() {
  vi.resetModules()
  return import('./api')
}

const DEMO = { expires_at: '2099-01-01T00:00:00+00:00', ttl_hours: 24, llm_daily_limit: 20 }
const ok = (data: unknown) => ({ statusCode: 200, data: { code: 0, message: 'ok', data } })

describe('一键体验（V4.1）', () => {
  it('demoLogin：POST /auth/demo-login 不带旧 token，保存体验 token、清掉登录邮箱', async () => {
    Taro.setStorageSync('zx_token', 'old-token')
    Taro.setStorageSync('zx_login_email', 'a@b.com')
    const api = await loadApi()
    vi.mocked(Taro.request).mockResolvedValueOnce(
      ok({ token: 'jwt-demo', user: { id: 3, nickname: '体验访客', avatar_url: '', total_xp: 0 }, demo: DEMO }) as never,
    )
    const res = await api.demoLogin()
    expect(res.demo.ttl_hours).toBe(24)
    const call = vi.mocked(Taro.request).mock.calls[0][0] as { url: string; method: string; header: Record<string, string> }
    expect(call.url).toBe('https://api.test/api/v1/auth/demo-login')
    expect(call.method).toBe('POST')
    expect(call.header.Authorization).toBeUndefined()
    expect(api.getToken()).toBe('jwt-demo')
    expect(api.getLoginEmail()).toBe('')
    expect(api.getDemoSession()).toEqual(DEMO)
  })

  it('demoLogin：响应缺 token 报错；网络失败报网络错误', async () => {
    const api = await loadApi()
    vi.mocked(Taro.request).mockResolvedValueOnce(ok({ demo: DEMO }) as never)
    await expect(api.demoLogin()).rejects.toThrow('体验账号创建失败')
    vi.mocked(Taro.request).mockRejectedValueOnce(new Error('offline'))
    await expect(api.demoLogin()).rejects.toThrow('网络连接失败')
  })

  it('getDemoSession：到期 / 坏数据自动清除', async () => {
    const api = await loadApi()
    expect(api.getDemoSession()).toBeNull()
    Taro.setStorageSync('zx_demo_session', { ...DEMO, expires_at: '2020-01-01T00:00:00Z' })
    expect(api.getDemoSession()).toBeNull()
    expect(Taro.getStorageSync('zx_demo_session')).toBe('')
    Taro.setStorageSync('zx_demo_session', { ...DEMO, expires_at: 'not-a-date' })
    expect(api.getDemoSession()).toBeNull()
    Taro.setStorageSync('zx_demo_session', DEMO)
    expect(api.getDemoSession(Date.parse('2098-12-31T00:00:00Z'))).toEqual(DEMO)
  })

  it('邮箱登录成功或退出登录都会清掉体验标记', async () => {
    const api = await loadApi()
    Taro.setStorageSync('zx_demo_session', DEMO)
    vi.mocked(Taro.request).mockResolvedValueOnce(
      ok({ token: 't', user: { id: 1, nickname: 'x', avatar_url: '', total_xp: 0 } }) as never,
    )
    await api.verifyEmailCode('a@b.com', '123456')
    expect(api.getDemoSession()).toBeNull()
    Taro.setStorageSync('zx_demo_session', DEMO)
    api.logout()
    expect(api.getDemoSession()).toBeNull()
  })

  it('demoLoginErrorMessage：未开放 / 限流 / 其他', async () => {
    const api = await loadApi()
    expect(api.demoLoginErrorMessage(new api.AuthApiError('x', 4003, 403))).toBe('体验通道暂时没有开放，请先用邮箱登录。')
    expect(api.demoLoginErrorMessage(new api.AuthApiError('请 1 小时后再试', 4290, 429))).toBe('请 1 小时后再试')
    expect(api.demoLoginErrorMessage(new api.AuthApiError('', undefined, 429))).toContain('稍后再试')
    expect(api.demoLoginErrorMessage(new Error('boom'))).toBe('boom')
    expect(api.demoLoginErrorMessage(null)).toBe('体验账号创建失败，请稍后重试')
  })
})
