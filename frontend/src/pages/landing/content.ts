/** V4.1 门头页文案（一屏讲清：是什么 + 三步怎么用 + 一键体验 / 登录；不含任何虚构的用户量 / 评分） */
export const LANDING_TAGLINE = '闭卷输出 × 采分点批改 × 间隔复习'

export const LANDING_LEAD =
  '知行快刷是一个帮你背书的工具：把资料变成一道道问题，你合上书用自己的话回答，AI 按要点打分，快忘的时候再提醒你复习。'

export interface LandingStep {
  no: string
  title: string
  desc: string
  tone: 'butter' | 'sky' | 'white'
}

export const LANDING_STEPS: LandingStep[] = [
  { no: '1', title: '放进资料', desc: '课文、笔记、讲义或整本书，PDF / Word / TXT 都行', tone: 'butter' },
  { no: '2', title: '闭卷讲出来', desc: '不看书，用自己的话回答每一道题', tone: 'sky' },
  { no: '3', title: 'AI 打分，按时复习', desc: '漏了哪一点一眼看清，快忘时提醒你再练', tone: 'white' },
]

export const DEMO_NOTE = '不用注册：体验账号只给你一个人用，24 小时后自动清除'
