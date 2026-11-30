/** V4.0 门头页文案与结构数据（纯数据，便于单测与改文案；不含任何虚构的用户量 / 评分） */
export interface LandingFeature {
  key: 'ai' | 'curve' | 'pocket' | 'mastery'
  title: string
  desc: string
  points: string[]
}

export const LANDING_FEATURES: LandingFeature[] = [
  {
    key: 'pocket',
    title: '导入你的资料',
    desc: '一篇背诵稿、一本书，或讲义加配套答案，PDF / Word / Markdown / TXT 都行。',
    points: ['整本书秒级切出章节目录', '自带答案只做忠实抽取，不自己编题', '纯文章按粗 / 中 / 细颗粒度拆成复述题'],
  },
  {
    key: 'ai',
    title: '闭卷讲出来',
    desc: '先读讲义，再收起原文整章盲答，用自己的话把答案讲出来，草稿自动保存。',
    points: ['读讲义时看不到答案', '想偷看原文会先提醒你', '刷新、切走都不丢字'],
  },
  {
    key: 'mastery',
    title: '按采分点批改',
    desc: 'AI 只对照采分点逐条判断命中、部分命中还是遗漏，不评文采，分数由系统按公式计算。',
    points: ['每题展开标准答案与原文出处', '低于 60% 自动标为重错', '蒙对的题可以手动标重错'],
  },
  {
    key: 'curve',
    title: '重错题按曲线回来',
    desc: '重错题按单题进入间隔复习，跨学习集混在一起，每天打开「今日」就知道该讲哪几道。',
    points: ['答得越顺，间隔越长', '连续三次清晰讲出就毕业', '可开每日邮件提醒'],
  },
]

export const LANDING_STEPS = [
  { no: '01', title: '放入资料，看一眼解析预览', desc: '系统抽出每道题的采分点和原文依据，不对就直接改。' },
  { no: '02', title: '读讲义，然后闭卷整章作答', desc: '答完统一交卷，AI 按采分点逐条打勾。' },
  { no: '03', title: '对照复盘，错题按曲线回来', desc: '下一轮默认只练错题，重错题每天在「今日」等你。' },
]

/** 事实条：只写产品能力，不写任何统计数字 */
export const LANDING_FACTS = [
  { big: '简答题', small: '闭卷输出，不做选择题' },
  { big: '采分点', small: '逐条打勾，公式计分' },
  { big: '4 种格式', small: 'PDF / Word / MD / TXT' },
  { big: 'SM-2', small: '单题间隔复习' },
]

export const LANDING_FAQ = [
  { q: '需要安装吗？', a: '不用。浏览器直接打开，手机、iPad、电脑都能用，用邮箱验证码登录。' },
  { q: '我的资料会给别人看吗？', a: '不会。上传的文档和答题记录只属于你的账号。' },
  { q: '支持哪些邮箱？', a: '任意邮箱都可以：QQ、163、Gmail、Outlook、学校或企业邮箱。' },
]
