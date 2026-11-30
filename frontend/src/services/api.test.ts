import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Taro from '@tarojs/taro'
import { __setCurrentPages } from '../../test/mocks/taro'

type ApiModule = typeof import('./api')

const ok = <T>(data: T) => ({ statusCode: 200, data: { code: 0, message: 'ok', data } })

/** api.ts 有模块级登录状态（单飞 Promise / 冷却时间），每个用例重新加载一份干净模块 */
async function loadApi(): Promise<ApiModule> {
  vi.resetModules()
  return import('./api')
}

const requestMock = () => vi.mocked(Taro.request)

describe('api.request', () => {
  const originalNodeEnv = process.env.NODE_ENV

  beforeEach(() => {
    Taro.setStorageSync('zx_token', 'tok-1')
  })

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv
  })

  it('带上 BASE_URL 与 Bearer token，code=0 时返回 data', async () => {
    const api = await loadApi()
    requestMock().mockResolvedValueOnce(ok({ hello: 'world' }) as any)

    await expect(api.request('/ping')).resolves.toEqual({ hello: 'world' })

    const call = requestMock().mock.calls[0][0] as any
    expect(call.url).toBe('https://api.test/api/v1/ping')
    expect(call.method).toBe('GET')
    expect(call.header.Authorization).toBe('Bearer tok-1')
  })

  it('业务 code != 0 时抛出后端 message', async () => {
    const api = await loadApi()
    requestMock().mockResolvedValueOnce({ statusCode: 200, data: { code: 4001, message: '题量超限', data: null } } as any)
    await expect(api.request('/quiz')).rejects.toThrow('题量超限')
  })

  it('空响应体时抛出通用错误', async () => {
    const api = await loadApi()
    requestMock().mockResolvedValueOnce({ statusCode: 500, data: undefined } as any)
    await expect(api.request('/x')).rejects.toThrow('请求失败，请稍后重试')
  })

  it('HTTP 404 抛出 ENDPOINT_NOT_FOUND（供 V1/V2 平滑降级判断）', async () => {
    const api = await loadApi()
    requestMock().mockResolvedValueOnce({ statusCode: 404, data: { code: 0, data: null } } as any)
    await expect(api.request('/v2-only')).rejects.toThrow('ENDPOINT_NOT_FOUND')
  })

  it('4010 时静默重登一次并重放原请求（dev-login 路径）', async () => {
    process.env.NODE_ENV = 'development'
    const api = await loadApi()
    requestMock()
      .mockResolvedValueOnce({ statusCode: 200, data: { code: 4010, message: 'expired', data: null } } as any)
      .mockResolvedValueOnce(ok({ token: 'tok-2', user: { id: 1 } }) as any)
      .mockResolvedValueOnce(ok({ n: 42 }) as any)

    await expect(api.request('/user/profile')).resolves.toEqual({ n: 42 })

    const urls = requestMock().mock.calls.map((c) => (c[0] as any).url)
    expect(urls).toEqual([
      'https://api.test/api/v1/user/profile',
      'https://api.test/api/v1/user/dev-login',
      'https://api.test/api/v1/user/profile',
    ])
    expect((requestMock().mock.calls[2][0] as any).header.Authorization).toBe('Bearer tok-2')
    expect(api.getToken()).toBe('tok-2')
  })

  it('4010 且重登失败时清 token、H5 跳转邮箱登录页并抛出过期错误，不会无限重试', async () => {
    process.env.NODE_ENV = 'production'
    const api = await loadApi()
    requestMock().mockResolvedValue({ statusCode: 200, data: { code: 4010, message: 'expired', data: null } } as any)

    await expect(api.request('/user/profile')).rejects.toThrow('登录已过期，请重新登录')
    expect(requestMock()).toHaveBeenCalledTimes(1)
    expect(api.getToken()).toBe('')
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('无 token 且无法静默登录（生产 H5）时跳转邮箱登录页并抛错，不发业务请求', async () => {
    Taro.removeStorageSync('zx_token')
    process.env.NODE_ENV = 'production'
    const api = await loadApi()

    await expect(api.request('/mastery/overview')).rejects.toThrow('请先登录')
    expect(requestMock()).not.toHaveBeenCalled()
    expect(Taro.reLaunch).toHaveBeenCalledTimes(1)
    expect(Taro.reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('已在登录页时不重复跳转，返回原「登录未完成」错误', async () => {
    Taro.removeStorageSync('zx_token')
    process.env.NODE_ENV = 'production'
    __setCurrentPages([{ route: 'pages/login/index' }])
    const api = await loadApi()

    await expect(api.request('/mastery/overview')).rejects.toThrow('登录未完成')
    expect(Taro.reLaunch).not.toHaveBeenCalled()
  })
})
