import Taro from '@tarojs/taro'
import { resolveApiBase } from '../utils/apiBase'

// 由 config/dev.ts、config/prod.ts 中的 defineConstants 注入
declare const API_BASE_URL: string

const BASE_URL = resolveApiBase(API_BASE_URL)
const TOKEN_KEY = 'zx_token'
const USER_KEY = 'zx_user_info'
const LOGIN_EMAIL_KEY = 'zx_login_email'
/** V4.1 一键体验：本机记录的体验账号信息（到期时间），用于提示「体验账号 · 到期自动清除」 */
const DEMO_KEY = 'zx_demo_session'

let _loginResolve: (() => void) | null = null
const _loginReady = new Promise<void>((resolve) => {
  _loginResolve = resolve
})
let _inflightLogin: Promise<boolean> | null = null
let _lastLoginFailAt = 0
const LOGIN_FAIL_COOLDOWN_MS = 3000

export function waitForLogin(): Promise<void> {
  return _loginReady
}

export function resolveLogin() {
  if (_loginResolve) {
    _loginResolve()
    _loginResolve = null
  }
}

interface ApiResponse<T = any> {
  code: number
  message: string
  data: T
}

export function getToken(): string {
  return Taro.getStorageSync(TOKEN_KEY) || ''
}

export function setToken(token: string) {
  Taro.setStorageSync(TOKEN_KEY, token)
}

export function clearToken() {
  Taro.removeStorageSync(TOKEN_KEY)
  Taro.removeStorageSync(USER_KEY)
}

export function getCachedUser(): UserBrief | null {
  const raw = Taro.getStorageSync(USER_KEY)
  return raw || null
}

export function setCachedUser(user: UserBrief) {
  Taro.setStorageSync(USER_KEY, user)
}

/** H5 邮箱登录时记录的登录邮箱（只存本机，用于侧栏 / 「我的」账号区展示） */
export function getLoginEmail(): string {
  const raw = Taro.getStorageSync(LOGIN_EMAIL_KEY)
  return typeof raw === 'string' ? raw : ''
}

/** 通用底层请求（不自动处理 4010 重试，供登录接口本身调用） */
async function rawRequest<T = any>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
    data?: any
    timeout?: number
    withAuth?: boolean
  } = {},
): Promise<{ statusCode: number; body: ApiResponse<T> }> {
  const { method = 'GET', data, timeout = 120000, withAuth = true } = options
  const header: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (withAuth) {
    const token = getToken()
    if (token) {
      header['Authorization'] = `Bearer ${token}`
    }
  }

  const res = await Taro.request({
    url: `${BASE_URL}${url}`,
    method,
    data,
    header,
    timeout,
  })

  return {
    statusCode: res.statusCode,
    body: res.data as ApiResponse<T>,
  }
}

/**
 * 单飞静默登录（支持微信小程序 wx.login 与非生产 H5 dev-login 自动衔接）。
 * forceRefresh=true 时忽略已有本地 token 重新换取新 JWT。
 */
export async function ensureLogin(forceRefresh = false): Promise<boolean> {
  if (!forceRefresh && getToken()) {
    resolveLogin()
    return true
  }

  if (!forceRefresh && _lastLoginFailAt > 0 && Date.now() - _lastLoginFailAt < LOGIN_FAIL_COOLDOWN_MS) {
    resolveLogin()
    return false
  }

  if (_inflightLogin) {
    return _inflightLogin
  }

  _inflightLogin = (async () => {
    try {
      if (forceRefresh) {
        clearToken()
      }

      if (process.env.TARO_ENV === 'weapp') {
        const loginRes = await new Promise<Taro.login.SuccessCallbackResult>((resolve, reject) => {
          Taro.login({ success: resolve, fail: reject })
        })
        if (!loginRes.code) {
          _lastLoginFailAt = Date.now()
          return false
        }
        const { body } = await rawRequest<LoginResponse>('/user/login', {
          method: 'POST',
          data: { code: loginRes.code },
          withAuth: false,
        })
        if (body?.code === 0 && body.data?.token) {
          _lastLoginFailAt = 0
          setToken(body.data.token)
          setCachedUser(body.data.user)
          return true
        }
        _lastLoginFailAt = Date.now()
        return false
      }

      if (process.env.NODE_ENV === 'development') {
        const { body } = await rawRequest<LoginResponse>('/user/dev-login', {
          method: 'POST',
          data: { dev_id: 'h5_preview', nickname: '高同学' },
          withAuth: false,
        })
        if (body?.code === 0 && body.data?.token) {
          _lastLoginFailAt = 0
          setToken(body.data.token)
          setCachedUser(body.data.user)
          return true
        }
      }

      _lastLoginFailAt = Date.now()
      return false
    } catch {
      _lastLoginFailAt = Date.now()
      return false
    } finally {
      _inflightLogin = null
      resolveLogin()
    }
  })()

  return _inflightLogin
}

/* ---- H5 邮箱验证码登录（生产 H5 唯一登录通道；weapp 仍走 wx.login） ---- */

export const LOGIN_PAGE_URL = '/pages/login/index'
export const HOME_PAGE_URL = '/pages/index/index'
const LOGIN_PAGE_ROUTE = 'pages/login/index'
const REDIRECT_DEDUPE_MS = 1500
let _lastRedirectAt = 0

/** 当前端是否使用邮箱登录页（仅 H5；小程序保持 wx.login 静默登录） */
export function usesEmailLoginPage(): boolean {
  return process.env.TARO_ENV === 'h5'
}

const LANDING_PAGE_ROUTE = 'pages/landing/index'

function currentRoute(): string {
  try {
    const pages = Taro.getCurrentPages()
    const current = pages[pages.length - 1] as { route?: string } | undefined
    return (current?.route || '').replace(/^\//, '')
  } catch {
    return ''
  }
}

/** 当前是否在公开页（登录页 / V3.0 门头页），公开页上不因「未登录」跳走 */
function isOnPublicPage(): boolean {
  const route = currentRoute()
  if (route.startsWith(LOGIN_PAGE_ROUTE) || route.startsWith(LANDING_PAGE_ROUTE) || route.startsWith(DEMO_ENDED_ROUTE)) return true
  // 启动瞬间 getCurrentPages 可能还为空：H5 退回读 hash
  if (!route && process.env.TARO_ENV === 'h5' && typeof window !== 'undefined') {
    return /pages\/(login|landing|demo-ended)\/index/.test(window.location.hash || '')
  }
  return false
}

/** H5 无有效登录态时跳转登录页（去重：并发请求同时 401 只跳一次；已在登录页 / 门头页时不跳） */
export function redirectToLogin(): boolean {
  if (!usesEmailLoginPage() || isOnPublicPage()) return false
  const now = Date.now()
  if (now - _lastRedirectAt < REDIRECT_DEDUPE_MS) return false
  _lastRedirectAt = now
  void Promise.resolve(Taro.reLaunch({ url: LOGIN_PAGE_URL })).catch(() => undefined)
  return true
}

/** 携带后端业务码的认证错误，供登录页 mapAuthError 映射界面状态 */
export class AuthApiError extends Error {
  code?: number
  statusCode?: number

  constructor(message: string, code?: number, statusCode?: number) {
    super(message)
    this.name = 'AuthApiError'
    this.code = code
    this.statusCode = statusCode
  }
}

export interface SendEmailCodeResult {
  message: string
  cooldown_seconds: number
  expires_in_seconds: number
}

async function authRequest<T>(url: string, data: Record<string, unknown>): Promise<T> {
  let res: { statusCode: number; body: ApiResponse<T> }
  try {
    res = await rawRequest<T>(url, { method: 'POST', data, withAuth: false, timeout: 20000 })
  } catch {
    throw new AuthApiError('网络连接失败，请检查网络后重试')
  }
  const { statusCode, body } = res
  if (body && typeof body.code === 'number') {
    if (body.code === 0) return body.data
    throw new AuthApiError(body.message || '请求失败，请稍后重试', body.code, statusCode)
  }
  // 非 ApiResponse 结构（如 422 参数校验、网关 502）
  throw new AuthApiError('请求失败，请稍后重试', statusCode >= 500 ? 5000 : 4000, statusCode)
}

export function sendEmailCode(email: string) {
  return authRequest<SendEmailCodeResult>('/auth/email/send-code', { email: email.trim().toLowerCase() })
}

/** 校验验证码；成功后与 wx.login 一致地保存 token 与用户信息并解除登录等待 */
export async function verifyEmailCode(email: string, code: string): Promise<LoginResponse> {
  const data = await authRequest<LoginResponse>('/auth/email/verify', {
    email: email.trim().toLowerCase(),
    code,
  })
  if (!data?.token) {
    throw new AuthApiError('登录失败，请稍后重试')
  }
  adoptLogin(data, email)
  return data
}

/* ---- V4.1 一键体验（每次点击后端新建一个隔离的临时账号，到期自动清除） ---- */

export interface DemoSession {
  expires_at: string
  ttl_hours: number
  llm_daily_limit: number
}

export interface DemoLoginResponse extends LoginResponse {
  demo: DemoSession
}

/** 一键体验：拿到体验账号的 token 后与邮箱登录一样保存并解除登录等待 */
export async function demoLogin(): Promise<DemoLoginResponse> {
  const data = await authRequest<DemoLoginResponse>('/auth/demo-login', {})
  if (!data?.token) {
    throw new AuthApiError('体验账号创建失败，请稍后重试')
  }
  setToken(data.token)
  setCachedUser(data.user)
  Taro.removeStorageSync(LOGIN_EMAIL_KEY)
  Taro.setStorageSync(DEMO_KEY, data.demo)
  _lastLoginFailAt = 0
  resolveLogin()
  return data
}

/* ---- V4.2 体验结束 / 体验账号升级 ---- */

/** 后端：体验账号到期或已被清理（401） */
export const DEMO_EXPIRED_CODE = 4015
/** 后端：体验账号不能改偏好 / 提醒（403） */
export const DEMO_LOCKED_CODE = 4031
export const DEMO_ENDED_PAGE_URL = '/pages/demo-ended/index'
const DEMO_ENDED_ROUTE = 'pages/demo-ended/index'

let _lastDemoEndedAt = 0

/**
 * 体验账号结束（401 + 4015）：清掉本机登录态，去「体验结束了」页（不是普通登录页）。
 * 并发请求同时 4015 只跳一次；已经在该页时不跳。
 */
export function handleDemoEnded(): boolean {
  clearToken()
  Taro.removeStorageSync(DEMO_KEY)
  Taro.removeStorageSync(LOGIN_EMAIL_KEY)
  if (currentRoute().startsWith(DEMO_ENDED_ROUTE)) return false
  const now = Date.now()
  if (now - _lastDemoEndedAt < REDIRECT_DEDUPE_MS) return false
  _lastDemoEndedAt = now
  void Promise.resolve(Taro.reLaunch({ url: DEMO_ENDED_PAGE_URL })).catch(() => undefined)
  return true
}

/** 带业务码的普通请求错误（如 4031 体验账号不能改偏好），页面可按 code 区分 */
export class ApiError extends Error {
  code?: number
  constructor(message: string, code?: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
  }
}

export interface DemoUpgradeResponse extends LoginResponse {
  result: 'upgraded' | 'existing_account'
  message: string
}

/**
 * 体验账号「用邮箱注册」：验证码通过后后端把当前体验账号原地升级（学习集与进度都保留）。
 * - result=upgraded：已经是正式账号，直接换上新 token；
 * - result=existing_account：这个邮箱已有账号，**不合并**；返回的 token 只在用户选择「去已有账号」时再 adoptLogin。
 */
export async function upgradeDemoAccount(email: string, code: string): Promise<DemoUpgradeResponse> {
  let res: { statusCode: number; body: ApiResponse<DemoUpgradeResponse> }
  try {
    res = await rawRequest<DemoUpgradeResponse>('/auth/demo/upgrade', {
      method: 'POST',
      data: { email: email.trim().toLowerCase(), code },
      timeout: 20000,
    })
  } catch {
    throw new AuthApiError('网络连接失败，请检查网络后重试')
  }
  const { statusCode, body } = res
  if (body?.code === DEMO_EXPIRED_CODE) {
    handleDemoEnded()
    throw new AuthApiError(body.message || '体验已经结束了', body.code, statusCode)
  }
  if (body && typeof body.code === 'number') {
    if (body.code === 0 && body.data?.token) {
      if (body.data.result === 'upgraded') adoptLogin(body.data, email)
      return body.data
    }
    throw new AuthApiError(body.message || '注册失败，请稍后重试', body.code, statusCode)
  }
  throw new AuthApiError('请求失败，请稍后重试', statusCode >= 500 ? 5000 : 4000, statusCode)
}

/** 换成一个正式（邮箱）账号的登录态：清掉体验记录 */
export function adoptLogin(data: LoginResponse, email: string) {
  setToken(data.token)
  setCachedUser(data.user)
  Taro.setStorageSync(LOGIN_EMAIL_KEY, email.trim().toLowerCase())
  Taro.removeStorageSync(DEMO_KEY)
  _lastLoginFailAt = 0
  resolveLogin()
}

/** 当前是否在用体验账号（已到期的记录顺手清掉） */
export function getDemoSession(now: number = Date.now()): DemoSession | null {
  const raw = Taro.getStorageSync(DEMO_KEY) as DemoSession | ''
  if (!raw || !raw.expires_at) return null
  const exp = Date.parse(raw.expires_at)
  if (!Number.isFinite(exp) || exp <= now) {
    Taro.removeStorageSync(DEMO_KEY)
    return null
  }
  return raw
}

/**
 * V4.4：当前是否为体验账号。体验账号是公开演示用的——不提供导入 / 删除，
 * 界面上也不出现任何注册 / 退出 / 倒计时提示（后端对导入 / 删除同样返回 403 + 4031）。
 */
export function isDemoAccount(): boolean {
  return Boolean(getDemoSession())
}

/** 一键体验失败时给门头页显示的话（体验未开放 / 太频繁 / 网络） */
export function demoLoginErrorMessage(err: unknown): string {
  const e = err as AuthApiError
  if (e?.code === 4003) return '体验通道暂时没有开放，请先用邮箱登录。'
  if (e?.code === 4290 || e?.statusCode === 429) return e.message || '体验的人有点多，请稍后再试，或用邮箱登录。'
  return e?.message || '体验账号创建失败，请稍后重试'
}

/**
 * 退出登录（H5「我的」页）：清掉本机 token / 用户缓存 / 登录邮箱，回到登录页。
 * JWT 无服务端会话，清本地即失效于本机；weapp 无退出入口。
 */
export function logout() {
  clearToken()
  Taro.removeStorageSync(LOGIN_EMAIL_KEY)
  Taro.removeStorageSync(DEMO_KEY)
  _lastRedirectAt = 0
  void Promise.resolve(Taro.reLaunch({ url: LOGIN_PAGE_URL })).catch(() => undefined)
}

export async function ensureAuthToken(): Promise<string> {
  if (!getToken()) {
    const loggedIn = await ensureLogin()
    if (!loggedIn || !getToken()) {
      if (redirectToLogin()) {
        throw new Error('请先登录')
      }
      throw new Error('登录未完成，请确认后端服务与接口地址配置正确')
    }
  }
  return getToken()
}

/** 带 4010 自动静默重登重试一次的核心请求封装 */
export async function request<T = any>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
    data?: any
    timeout?: number
  } = {},
  _retried = false,
): Promise<T> {
  await ensureAuthToken()
  const { statusCode, body } = await rawRequest<T>(url, options)

  if (body?.code === DEMO_EXPIRED_CODE) {
    handleDemoEnded()
    throw new ApiError(body.message || '体验已经结束了', DEMO_EXPIRED_CODE)
  }

  if (body?.code === 4010) {
    if (!_retried) {
      const ok = await ensureLogin(true)
      if (ok) {
        return request<T>(url, options, true)
      }
    }
    clearToken()
    if (redirectToLogin()) {
      throw new Error('登录已过期，请重新登录')
    }
    throw new Error('登录状态已过期，请刷新或重新进入')
  }

  if (statusCode === 404) {
    throw new Error('ENDPOINT_NOT_FOUND')
  }

  if (!body || body.code !== 0) {
    throw new ApiError(body?.message || '请求失败，请稍后重试', body?.code)
  }

  return body.data
}

/* ---- 用户档案 API ---- */

export function getUserProfile() {
  return request<UserProfile>('/user/profile')
}

export function updateUserProfile(data: { nickname?: string; avatar_url?: string }) {
  return request<null>('/user/profile', {
    method: 'PUT',
    data,
  })
}

/** 头像上传（H5）：浏览器里已压缩好的图片 Blob，multipart 字段名 file；返回新的 avatar_url（后端已写回档案） */
export async function uploadAvatarWebFile(
  blob: Blob,
  fileName = 'avatar.jpg',
  _retried = false,
): Promise<{ avatar_url: string }> {
  const token = await ensureAuthToken()
  const formData = new FormData()
  formData.append('file', blob, fileName)
  let resp: Response
  try {
    resp = await fetch(`${BASE_URL}/user/avatar`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })
  } catch {
    throw new Error('网络连接失败，请稍后重试')
  }
  let body: ApiResponse<{ avatar_url: string }>
  try {
    body = (await resp.json()) as ApiResponse<{ avatar_url: string }>
  } catch {
    throw new Error(resp.status === 413 ? '图片太大，请换一张' : '头像上传失败，请稍后重试')
  }
  if (body.code === DEMO_EXPIRED_CODE) {
    handleDemoEnded()
    throw new Error(body.message || '体验已经结束了')
  }
  if (body.code === 4010) {
    if (!_retried && (await ensureLogin(true))) {
      return uploadAvatarWebFile(blob, fileName, true)
    }
    clearToken()
    throw new Error('登录状态已过期，请重新登录')
  }
  if (body.code !== 0 || !body.data?.avatar_url) {
    throw new Error(body.message || '头像上传失败')
  }
  return body.data
}

/** 头像上传（小程序）：chooseAvatar 返回的临时文件路径 */
export async function uploadAvatarFromPath(filePath: string): Promise<{ avatar_url: string }> {
  const token = await ensureAuthToken()
  return new Promise((resolve, reject) => {
    Taro.uploadFile({
      url: `${BASE_URL}/user/avatar`,
      filePath,
      name: 'file',
      header: { Authorization: `Bearer ${token}` },
      timeout: 60000,
      success: (res) => {
        try {
          const body = JSON.parse(res.data) as ApiResponse<{ avatar_url: string }>
          if (body.code !== 0 || !body.data?.avatar_url) {
            reject(new Error(body.message || '头像上传失败'))
            return
          }
          resolve(body.data)
        } catch {
          reject(new Error('上传响应解析失败'))
        }
      },
      fail: (err) => reject(new Error(err.errMsg || '头像上传失败')),
    })
  })
}

export interface UserBrief {
  id: number
  nickname: string
  avatar_url: string
  total_xp: number
  streak_days?: number
}

export interface LoginResponse {
  token: string
  user: UserBrief
}

export interface UserProfile {
  id: number
  nickname: string
  avatar_url: string
  total_xp: number
  streak_days?: number
  quiz_count: number
  correct_count: number
  average_accuracy: number
  /** V4.2：登录邮箱（体验账号为空） */
  email?: string
  /** V4.2：是否体验账号（旧后端不返回 → 按本机体验记录判断） */
  is_demo?: boolean
  demo_expires_at?: string | null
}
