import { useState } from 'react'
import Taro from '@tarojs/taro'
import { demoLogin, demoLoginErrorMessage, getToken } from '../../services/api'
import { ICP_NUMBER, ICP_URL } from '../../components/IcpFooter'
import { DEMO_NOTE, LANDING_LEAD, LANDING_STEPS, LANDING_TAGLINE } from './content'
import './index.scss'

/**
 * 公开门头页（仅 H5，见 app.config.ts）。V4.1 改为 MOVEPOP 一屏简介：是什么 + 三步怎么用 +「一键体验」「登录」。
 * 未登录访问根路径先到这里（services/authGuard.ts）；已登录用户也能打开，按钮变成「继续学习」。
 */

const HOME_URL = '/pages/index/index'

function goLogin() {
  if (getToken()) {
    void Taro.reLaunch({ url: HOME_URL })
    return
  }
  void Taro.navigateTo({ url: '/pages/login/index' })
}

function BrandMark() {
  return (
    <span className='ld-mark' aria-hidden='true'>
      <span className='ld-mark-a' />
      <span className='ld-mark-b' />
    </span>
  )
}

export default function LandingPage() {
  const loggedIn = Boolean(getToken())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const year = new Date().getFullYear()

  const tryDemo = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await demoLogin()
      void Taro.reLaunch({ url: HOME_URL })
    } catch (err) {
      setError(demoLoginErrorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className='ld-page'>
      <header className='ld-nav'>
        <div className='ld-wrap ld-nav-inner'>
          <a className='ld-brand' href='#/pages/landing/index' aria-label='知行快刷 门头页'>
            <BrandMark />
            <span>知行快刷</span>
          </a>
          <button type='button' className='ld-btn ld-btn-ghost ld-nav-login' onClick={goLogin}>
            {loggedIn ? '进入应用' : '登录'}
          </button>
        </div>
      </header>

      <main className='ld-main'>
        <section className='ld-hero'>
          <div className='ld-wrap ld-hero-inner'>
            <div className='ld-copy'>
              <span className='ld-eyebrow'>{LANDING_TAGLINE}</span>
              <h1 className='ld-h1'>
                把要背的内容，
                <br />
                练成<em>讲得出</em>的答案
              </h1>
              <p className='ld-lead'>{LANDING_LEAD}</p>

              <div className='ld-cta-row'>
                {loggedIn ? (
                  <button type='button' className='ld-btn ld-btn-primary ld-btn-lg ld-btn-continue' onClick={goLogin}>
                    继续学习 <span aria-hidden='true'>→</span>
                  </button>
                ) : (
                  <>
                    <button
                      type='button'
                      className='ld-btn ld-btn-primary ld-btn-lg ld-btn-demo'
                      onClick={() => void tryDemo()}
                      disabled={busy}
                      aria-busy={busy}
                    >
                      {busy ? '正在准备…' : '一键体验'} <span aria-hidden='true'>→</span>
                    </button>
                    <button type='button' className='ld-btn ld-btn-light ld-btn-lg ld-btn-login' onClick={goLogin}>
                      登录
                    </button>
                  </>
                )}
              </div>
              {error ? (
                <p className='ld-error' role='alert'>
                  {error}
                </p>
              ) : (
                <p className='ld-note'>{loggedIn ? '已登录，学习记录跨设备同步' : DEMO_NOTE}</p>
              )}
            </div>

            <ol className='ld-steps' aria-label='三步怎么用'>
              {LANDING_STEPS.map((s) => (
                <li key={s.no} className={`ld-step is-${s.tone}`}>
                  <span className='ld-step-no'>{s.no}</span>
                  <div className='ld-step-text'>
                    <h3>{s.title}</h3>
                    <p>{s.desc}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </main>

      <footer className='ld-footer'>
        <div className='ld-wrap ld-footer-inner'>
          <span>© {year} 知行快刷</span>
          <a className='ld-icp' href={ICP_URL} target='_blank' rel='noopener noreferrer'>
            {ICP_NUMBER}
          </a>
        </div>
      </footer>
    </div>
  )
}
