import { describe, expect, it } from 'vitest'
import { runtimeApiBase } from './apiBase'

const BASE = 'https://zhixing.leileigwl.cn/api/v1'
const loc = (url: string) => {
  const u = new URL(url)
  return { protocol: u.protocol, hostname: u.hostname, origin: u.origin }
}

describe('runtimeApiBase（V4.4 双域名同一份 H5）', () => {
  it('在 zhixing 上打开：用构建时的基址', () => {
    expect(runtimeApiBase(BASE, loc('https://zhixing.leileigwl.cn/#/pages/index/index'))).toBe(BASE)
  })
  it('在 study 上打开：走同源 /api/v1', () => {
    expect(runtimeApiBase(BASE, loc('https://study.leileigwl.cn/'))).toBe('https://study.leileigwl.cn/api/v1')
  })
  it('其他域名 / http / 本地调试：不改', () => {
    expect(runtimeApiBase(BASE, loc('https://evil.example.com/'))).toBe(BASE)
    expect(runtimeApiBase(BASE, loc('http://study.leileigwl.cn/'))).toBe(BASE)
    expect(runtimeApiBase(BASE, loc('http://127.0.0.1:4173/'))).toBe(BASE)
    expect(runtimeApiBase(BASE, null)).toBe(BASE)
  })
  it('构建基址不是白名单域名（如 CI 占位）：不改', () => {
    expect(runtimeApiBase('https://api.example.com/api/v1', loc('https://study.leileigwl.cn/'))).toBe('https://api.example.com/api/v1')
  })
})
