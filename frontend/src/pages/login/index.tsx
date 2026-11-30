import { useEffect, useRef, useState } from 'react'
import Taro, { useRouter } from '@tarojs/taro'
import { View, Text, Input } from '@tarojs/components'
import { HOME_PAGE_URL, adoptLogin, getDemoSession, sendEmailCode, upgradeDemoAccount, verifyEmailCode } from '../../services/api'
import {
  DEFAULT_COOLDOWN_SECONDS,
  MSG,
  canRequestCode,
  canSubmit,
  getCodeButtonLabel,
  isValidCode,
  isValidEmail,
  mapAuthError,
  maskEmail,
  sanitizeCode,
  type AuthErrorLike,
} from '../../services/emailLogin'
import { useCountdown } from '../../services/useCountdown'
import IcpFooter from '../../components/IcpFooter'
import './index.scss'

const BANNER_MS = 2400
const AGREE_PROMPT = '获取验证码前，请阅读并同意《用户协议》和《隐私政策》。'
/** 按下态至少保持 90ms（V2.7 点按手感规范），快速轻点也能看见反馈 */
const PRESS_STAY_MS = 90

/**
 * H5 邮箱验证码登录页（对照 docs/02-design/prototypes/v28-email-login.html）。
 * 小程序端不会进入本页（weapp 走 wx.login 静默登录）。
 */
const HERO_VALUES = [
  { title: '自由主题出题', sub: '联网补充最新知识，3–10 题即时判分' },
  { title: '知识口袋', sub: 'PDF / Word / MD 笔记定向出题' },
  { title: '记忆曲线', sub: '跌破 50% 前提醒巩固' },
]

/** V4.2：体验账号点「用邮箱注册」进来（?mode=upgrade）→ 原地升级，保留体验时的学习集 */
export function isUpgradeMode(mode: string | undefined, hasDemoSession: boolean): boolean {
  return mode === 'upgrade' && hasDemoSession
}

export const EXISTING_ACCOUNT_MODAL = {
  title: '这个邮箱已经有账号了',
  content: '体验账号里的学习集不会合并过去。要换到这个已有账号吗？（选「留在体验」就还用现在的体验账号）',
  // Taro / 微信 showModal 按钮文字最多 4 个汉字，超长会直接失败
  confirmText: '切换账号',
  cancelText: '留在体验',
}

/** 「← 返回首页」：从门头页点进来的就 navigateBack（不在浏览器历史里叠一层门头页），否则 reLaunch */
function backToLanding() {
  try {
    const pages = Taro.getCurrentPages() as Array<{ route?: string }>
    const prev = pages.length >= 2 ? pages[pages.length - 2] : null
    if (prev && (prev.route || '').replace(/^\/+/, '').startsWith('pages/landing/index')) {
      void Taro.navigateBack()
      return
    }
  } catch {
    // 拿不到页面栈时走 reLaunch
  }
  void Taro.reLaunch({ url: '/pages/landing/index' })
}

function leaveUpgrade() {
  // 栈里只有本页（直接打开）时 navigateBack 在 H5 会变成 history.go(0) 刷新本页，所以改 reLaunch 回首页
  let depth = 0
  try {
    depth = Taro.getCurrentPages().length
  } catch {
    depth = 0
  }
  if (depth > 1) void Promise.resolve(Taro.navigateBack()).catch(() => Taro.reLaunch({ url: HOME_PAGE_URL }))
  else void Taro.reLaunch({ url: HOME_PAGE_URL })
}

export default function LoginPage() {
  const router = useRouter()
  // 用本页自己的 router（getCurrentInstance 在新页首次渲染时可能还指向上一页）
  const [upgrade] = useState(() => isUpgradeMode(router?.params?.mode, Boolean(getDemoSession())))
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [sending, setSending] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sentTo, setSentTo] = useState('')
  const [emailError, setEmailError] = useState('')
  const [codeError, setCodeError] = useState('')
  const [banner, setBanner] = useState('')
  const [nudgeAgree, setNudgeAgree] = useState(false)
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const askingAgree = useRef(false)
  const countdown = useCountdown()

  useEffect(() => {
    return () => {
      if (bannerTimer.current) clearTimeout(bannerTimer.current)
    }
  }, [])

  const showBanner = (message: string) => {
    setBanner(message)
    if (bannerTimer.current) clearTimeout(bannerTimer.current)
    bannerTimer.current = setTimeout(() => setBanner(''), BANNER_MS)
  }

  const applyError = (err: unknown) => {
    const view = mapAuthError(err as AuthErrorLike)
    if (view.clearCode) setCode('')
    if (view.resetCountdown) countdown.reset()
    if (view.target === 'email') setEmailError(view.message)
    else if (view.target === 'code') setCodeError(view.message)
    else showBanner(view.message)
  }

  const handleEmailInput = (value: string) => {
    setEmail(value)
    if (emailError) setEmailError('')
  }

  const handleEmailBlur = () => {
    if (email && !isValidEmail(email)) setEmailError(MSG.invalidEmail)
  }

  const handleCodeInput = (value: string) => {
    const next = sanitizeCode(value)
    setCode(next)
    if (codeError) setCodeError('')
    return next
  }

  /**
   * 未勾选协议时先弹「同意」确认：同意后自动勾选并继续原动作，拒绝则什么都不发。
   * 返回 true 表示可以继续。
   */
  const ensureAgreed = async (): Promise<boolean> => {
    if (agreed) return true
    if (askingAgree.current) return false
    askingAgree.current = true
    const res = await Promise.resolve(
      Taro.showModal({
        title: '请先同意协议',
        content: AGREE_PROMPT,
        confirmText: '同意',
        confirmColor: '#18191e',
        cancelText: '暂不',
      }),
    ).catch(() => null)
    askingAgree.current = false
    if (res?.confirm) {
      setAgreed(true)
      setNudgeAgree(false)
      return true
    }
    setNudgeAgree(false)
    setTimeout(() => setNudgeAgree(true), 0)
    showBanner(MSG.needAgree)
    return false
  }

  const handleSendCode = async () => {
    if (sending || countdown.running) return
    if (!isValidEmail(email)) {
      setEmailError(MSG.invalidEmail)
      return
    }
    if (!canRequestCode({ email, sending, remaining: countdown.remaining })) return
    // 发送验证码前必须先同意《用户协议》《隐私政策》
    if (!(await ensureAgreed())) return
    setSending(true)
    setCodeError('')
    try {
      const res = await sendEmailCode(email)
      setSentTo(maskEmail(email))
      countdown.start(res?.cooldown_seconds || DEFAULT_COOLDOWN_SECONDS)
    } catch (err) {
      applyError(err)
    } finally {
      setSending(false)
    }
  }

  const handleLogin = async () => {
    if (loading) return
    if (!isValidEmail(email)) {
      setEmailError(MSG.invalidEmail)
      return
    }
    if (!isValidCode(code)) {
      setCodeError(MSG.invalidCode)
      return
    }
    if (!(await ensureAgreed())) return
    setLoading(true)
    try {
      if (upgrade) {
        const res = await upgradeDemoAccount(email, code)
        if (res.result === 'upgraded') {
          Taro.showToast({ title: '注册好了，学习集都留下了', icon: 'none' })
          Taro.reLaunch({ url: HOME_PAGE_URL })
          return
        }
        const choice = await Promise.resolve(
          Taro.showModal({ ...EXISTING_ACCOUNT_MODAL, confirmColor: '#18191e' }),
        ).catch(() => null)
        if (choice?.confirm) {
          adoptLogin(res, email)
          Taro.reLaunch({ url: HOME_PAGE_URL })
        } else {
          Taro.showToast({ title: '还在体验账号里', icon: 'none' })
          leaveUpgrade()
        }
        return
      }
      await verifyEmailCode(email, code)
      Taro.reLaunch({ url: HOME_PAGE_URL })
    } catch (err) {
      applyError(err)
    } finally {
      setLoading(false)
    }
  }

  const openAgreement = (title: string) => {
    void Taro.showModal({
      title,
      content: `${title}正文整理中，正式上线前补充。`,
      showCancel: false,
      confirmText: '知道了',
    })
  }

  const codeBtnDisabled = sending || countdown.running
  const submitReady = canSubmit({ email, code, loading })

  return (
    <View className='login-page'>
      <View className={`login-banner ${banner ? 'is-show' : ''}`}>
        <Text>{banner}</Text>
      </View>

      {/* V2.9：宽屏左侧品牌面板（仅 H5 渲染；手机 / 平板用 CSS 隐藏） */}
      {process.env.TARO_ENV === 'h5' && (
      <View className='login-hero' aria-hidden>
        <View className='login-brand'>
          <View className='brand-mark'>
            <View className='brand-mark-sky' />
            <View className='brand-mark-butter' />
            <View className='brand-mark-dot' />
          </View>
          <Text className='brand-name'>知行快刷</Text>
        </View>
        <Text className='hero-title'>把错题{'\n'}练进长期记忆</Text>
        <Text className='hero-sub'>输入主题或上传笔记，AI 立即出题，按记忆曲线提醒你复习。</Text>
        <View className='hero-values'>
          {HERO_VALUES.map((v, i) => (
            <View key={v.title} className='hero-value'>
              <Text className='hero-dot'>{i + 1}</Text>
              <View className='hero-value-texts'>
                <Text className='hero-value-title'>{v.title}</Text>
                <Text className='hero-value-sub'>{v.sub}</Text>
              </View>
            </View>
          ))}
        </View>
        <View className='hero-geo' />
        <View className='hero-geo2' />
      </View>
      )}

      <View className='login-right'>
      {process.env.TARO_ENV === 'h5' && (
        upgrade ? (
          <View className='login-back' role='link' onClick={leaveUpgrade}>
            <Text>← 返回</Text>
          </View>
        ) : (
          <View className='login-back' role='link' onClick={backToLanding}>
            <Text>← 返回首页</Text>
          </View>
        )
      )}
      <View className='login-col'>
      <View className='login-brand'>
        <View className='brand-mark'>
          <View className='brand-mark-sky' />
          <View className='brand-mark-butter' />
          <View className='brand-mark-dot' />
        </View>
        <Text className='brand-name'>知行快刷</Text>
      </View>
      <Text className='login-title'>{upgrade ? '用邮箱注册' : '邮箱登录'}</Text>
      <Text className='login-sub'>
        {upgrade
          ? '体验时建的学习集和练习进度都会留下，换手机也能接着练。支持任意邮箱。'
          : '支持任意邮箱（QQ、163、Gmail、Outlook、企业或学校邮箱）。首次登录自动创建账号，学习记录跨设备同步。'}
      </Text>

      <View className='login-card'>
        <Text className='field-label'>邮箱</Text>
        <View className={`field ${emailError ? 'has-error' : ''}`}>
          <Input
            className='field-input'
            type='text'
            value={email}
            maxlength={254}
            placeholder='你的邮箱，如 name@qq.com'
            placeholderClass='field-placeholder'
            onInput={(e) => handleEmailInput(e.detail.value)}
            onBlur={handleEmailBlur}
            onConfirm={handleSendCode}
          />
          {email ? (
            <View
              className='field-clear'
              hoverClass='is-pressed'
              hoverStayTime={PRESS_STAY_MS}
              onClick={() => handleEmailInput('')}
            >
              <Text>✕</Text>
            </View>
          ) : null}
        </View>
        <Text className='field-error'>{emailError}</Text>

        <Text className='field-label'>验证码</Text>
        <View className='code-row'>
          <View className={`field code-field ${codeError ? 'has-error' : ''}`}>
            <Input
              className='field-input code-input'
              type='number'
              value={code}
              maxlength={6}
              placeholder='6 位数字'
              placeholderClass='field-placeholder'
              onInput={(e) => handleCodeInput(e.detail.value)}
              onConfirm={handleLogin}
            />
          </View>
          <View
            className={`btn-code ${codeBtnDisabled ? 'is-disabled' : ''}`}
            hoverClass={codeBtnDisabled ? 'none' : 'is-pressed'}
            hoverStayTime={PRESS_STAY_MS}
            onClick={handleSendCode}
          >
            <Text>{getCodeButtonLabel({ sending, remaining: countdown.remaining, hasSent: !!sentTo })}</Text>
          </View>
        </View>
        <Text className='field-error'>{codeError}</Text>

        {sentTo ? (
          <View className='sent-tip'>
            <Text>
              验证码已发送至 <Text className='sent-tip-strong'>{sentTo}</Text>，10 分钟内有效
            </Text>
          </View>
        ) : null}

        <View className={`agree-row ${nudgeAgree ? 'is-nudge' : ''}`}>
          <View
            className='agree-hit'
            hoverClass='is-pressed'
            hoverStayTime={PRESS_STAY_MS}
            onClick={() => {
              setAgreed((v) => !v)
              setNudgeAgree(false)
            }}
          >
            <View className={`agree-check ${agreed ? 'is-on' : ''}`} />
          </View>
          <View className='agree-text'>
            <Text>我已阅读并同意 </Text>
            <Text className='agree-link' onClick={() => openAgreement('用户协议')}>
              《用户协议》
            </Text>
            <Text> 和 </Text>
            <Text className='agree-link' onClick={() => openAgreement('隐私政策')}>
              《隐私政策》
            </Text>
          </View>
        </View>

        <View
          className={`btn-login ${submitReady ? '' : 'is-disabled'}`}
          hoverClass={loading ? 'none' : 'is-pressed'}
          hoverStayTime={PRESS_STAY_MS}
          onClick={handleLogin}
        >
          <Text>{upgrade ? (loading ? '注册中…' : '注册并保留学习集') : loading ? '登录中…' : '登录'}</Text>
          {loading ? <View className='btn-spinner' /> : <Text className='btn-arrow'>→</Text>}
        </View>
      </View>

      <Text className='login-foot'>收不到邮件？请检查垃圾邮件箱，或 60 秒后重新获取</Text>
      </View>
      <IcpFooter className='login-icp' />
      </View>
    </View>
  )
}
