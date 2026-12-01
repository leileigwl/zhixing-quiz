import { useState } from 'react'
import Taro from '@tarojs/taro'
import { demoLogin, demoLoginErrorMessage, getToken } from '../../services/api'
import { ICP_NUMBER, ICP_URL } from '../../components/IcpFooter'
import { DEMO_NOTE, FLOW_STEPS, LANDING_FACTS, LANDING_FAQ, LANDING_LEAD, LANDING_TAGLINE } from './content'
import './index.scss'

/**
 * 公开门头页（仅 H5，见 app.config.ts）。
 * V4.4：仿旧版 study.leileigwl.cn 的多段门头页（hero + 事实条 + 五步流程 + 间隔复习 + 常见问题 + 收尾），
 * 主按钮「一键体验」，次按钮「登录 / 注册」；内容全部换成 V4 的真实功能。
 * 未登录访问根路径先到这里（services/authGuard.ts）；已登录访问根路径直接进「今日」，
 * 直接打开本页时按钮变成「继续学习」。
 */

const HOME_URL = '/pages/index/index'
const LOGIN_URL = '/pages/login/index'

function goLogin() {
  if (getToken()) {
    void Taro.reLaunch({ url: HOME_URL })
    return
  }
  void Taro.navigateTo({ url: LOGIN_URL })
}

function scrollToId(id: string) {
  if (typeof document === 'undefined') return
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function BrandMark() {
  return (
    <span className='ld-mark' aria-hidden='true'>
      <span className='ld-mark-a' />
      <span className='ld-mark-b' />
    </span>
  )
}

/** hero 右侧的「界面示意」：一道题的采分点批改结果（纯示意，不读任何接口） */
function HeroMock() {
  return (
    <figure className='ld-mock' aria-label='界面示意：一道题的采分点批改'>
      <div className='ld-mock-head'>
        <span className='ld-mock-tag'>界面示意</span>
        <span className='ld-mock-score'>
          <b>2</b> / 3 分
        </span>
      </div>
      <p className='ld-mock-stem'>水从液态变成气态有哪两种方式？它们有什么不同？</p>
      <div className='ld-mock-answer'>
        <span className='ld-mock-label'>你的回答</span>
        <p>蒸发和沸腾。蒸发在任何温度下都会发生，沸腾要达到沸点。</p>
      </div>
      <ul className='ld-mock-checks'>
        <li className='is-ok'>
          <i>✓</i>说出蒸发与沸腾两种方式
        </li>
        <li className='is-ok'>
          <i>✓</i>蒸发在任何温度下都能进行
        </li>
        <li className='is-miss'>
          <i>✗</i>漏了：蒸发只在表面，沸腾在内部和表面同时进行
        </li>
      </ul>
      <div className='ld-mock-foot'>
        <span className='ld-chip is-warn'>进入重错池</span>
        <span className='ld-mock-next'>3 天后再讲一遍</span>
      </div>
    </figure>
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

  const ctas = (where: 'hero' | 'final') =>
    loggedIn ? (
      <button type='button' className={`ld-btn ld-btn-primary ld-btn-lg ld-btn-continue is-${where}`} onClick={goLogin}>
        继续学习 <span aria-hidden='true'>→</span>
      </button>
    ) : (
      <>
        <button
          type='button'
          className={`ld-btn ld-btn-primary ld-btn-lg ld-btn-demo is-${where}`}
          onClick={() => void tryDemo()}
          disabled={busy}
          aria-busy={busy}
        >
          {busy ? '正在准备…' : '一键体验'} <span aria-hidden='true'>→</span>
        </button>
        <button type='button' className={`ld-btn ld-btn-outline ld-btn-lg ld-btn-login is-${where}`} onClick={goLogin}>
          登录 / 注册
        </button>
      </>
    )

  return (
    <div className='ld-page'>
      <header className='ld-nav'>
        <div className='ld-wrap ld-nav-inner'>
          <a className='ld-brand' href='#/pages/landing/index' aria-label='知行快刷 首页'>
            <BrandMark />
            <span>知行快刷</span>
          </a>
          <nav className='ld-nav-links' aria-label='页面导航'>
            <button type='button' className='ld-link' onClick={() => scrollToId('ld-flow')}>
              怎么用
            </button>
            <button type='button' className='ld-link' onClick={() => scrollToId('ld-review')}>
              间隔复习
            </button>
            <button type='button' className='ld-link' onClick={() => scrollToId('ld-faq')}>
              常见问题
            </button>
          </nav>
          <button type='button' className='ld-btn ld-btn-outline ld-nav-login' onClick={goLogin}>
            {loggedIn ? '进入应用' : '登录'}
          </button>
        </div>
      </header>

      <main>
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
              <div className='ld-cta-row'>{ctas('hero')}</div>
              {error ? (
                <p className='ld-error' role='alert'>
                  {error}
                </p>
              ) : (
                <p className='ld-note'>{loggedIn ? '已登录，学习记录跨设备同步' : DEMO_NOTE}</p>
              )}
            </div>
            <HeroMock />
          </div>
        </section>

        <section className='ld-facts' aria-label='产品能力'>
          <div className='ld-wrap ld-facts-inner'>
            {LANDING_FACTS.map((f) => (
              <div key={f.big} className='ld-fact'>
                <strong>{f.big}</strong>
                <span>{f.small}</span>
              </div>
            ))}
          </div>
        </section>

        <section className='ld-section' id='ld-flow'>
          <div className='ld-wrap'>
            <span className='ld-kicker'>怎么用</span>
            <h2 className='ld-h2'>从一份资料到讲得出，五步一条线</h2>
            <p className='ld-section-lead'>不用自己整理错题本，也不用记哪天该复习什么。</p>
            <ol className='ld-flow'>
              {FLOW_STEPS.map((s) => (
                <li key={s.key} className={`ld-step is-${s.key}`}>
                  <span className='ld-step-no'>{s.no}</span>
                  <h3>{s.title}</h3>
                  <p>{s.desc}</p>
                  <ul>
                    {s.points.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className='ld-section is-alt' id='ld-review'>
          <div className='ld-wrap ld-review'>
            <div className='ld-review-copy'>
              <span className='ld-kicker'>重错题间隔复习</span>
              <h2 className='ld-h2'>在快忘的时候，再讲一遍</h2>
              <p className='ld-section-lead'>
                低于 60% 的题和你手动标的题会进入重错池，按单题排好下一次复习的日子，跨学习集混在一起，每天在「今日」等你。
              </p>
              <ul className='ld-checks'>
                <li>讲得顺：下一次间隔拉长</li>
                <li>又卡住：回到短间隔重新来</li>
                <li>连续三次清晰讲出：这道题毕业</li>
              </ul>
            </div>
            <figure className='ld-curve-card'>
              <span className='ld-mock-tag'>示意</span>
              <svg viewBox='0 0 320 180' className='ld-curve-big' role='img' aria-label='按间隔复习与不复习的记忆保持对比示意'>
                <line x1='24' y1='150' x2='312' y2='150' className='ld-axis' />
                <line x1='24' y1='16' x2='24' y2='150' className='ld-axis' />
                <path d='M24 24 C 80 110, 140 136, 312 146' className='ld-curve-base' />
                <path d='M24 24 C 46 60, 60 70, 84 74 L 90 30 C 120 62, 140 70, 168 72 L 174 34 C 214 54, 250 60, 312 62' className='ld-curve-boost' />
                <circle cx='90' cy='30' r='4' className='ld-dot' />
                <circle cx='174' cy='34' r='4' className='ld-dot' />
              </svg>
              <figcaption>
                <span>
                  <i className='is-boost' />
                  按间隔复习
                </span>
                <span>
                  <i className='is-base' />
                  不复习
                </span>
              </figcaption>
            </figure>
          </div>
        </section>

        <section className='ld-section' id='ld-faq'>
          <div className='ld-wrap ld-faq-wrap'>
            <span className='ld-kicker'>常见问题</span>
            <h2 className='ld-h2'>开始之前</h2>
            <div className='ld-faq'>
              {LANDING_FAQ.map((f) => (
                <details key={f.q} className='ld-faq-item'>
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className='ld-final'>
          <div className='ld-wrap ld-final-inner'>
            <div>
              <h2>先用示例资料走一遍</h2>
              <p>不用注册，读讲义、闭卷作答、看 AI 批改，一次看明白。</p>
            </div>
            <div className='ld-cta-row'>{ctas('final')}</div>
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
