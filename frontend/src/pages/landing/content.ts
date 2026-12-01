/**
 * V4.4 门头页文案（仿旧版 study.leileigwl.cn 的多段门头页，内容换成 V4 的真实功能）。
 * 只写现在真的有的能力：导入资料 → 按章拆题 → 闭卷作答 → AI 批改 → 重错题间隔复习。
 * 不写已经删掉的 Chroma / 联网出题 / 知识口袋，不写任何虚构的用户量 / 评分 / 统计数字。
 */
export const LANDING_TAGLINE = '闭卷输出 × 采分点批改 × 间隔复习'

export const LANDING_LEAD =
  '把讲义、背诵稿或整本书导入进来，按章拆成简答题；合上书用自己的话作答，AI 按采分点逐条批改，答错的题按间隔回来让你再讲一遍。'

export const DEMO_NOTE = '不用注册，点一下就用示例资料完整走一遍：作答、批改、复盘、复习'

export interface FlowStep {
  no: string
  key: 'import' | 'split' | 'answer' | 'grade' | 'review'
  title: string
  desc: string
  points: string[]
}

/** 五步主流程：门头页「怎么用」与登录页左侧共用 */
export const FLOW_STEPS: FlowStep[] = [
  {
    no: '01',
    key: 'import',
    title: '导入资料',
    desc: '一篇背诵稿、一本书，或讲义加配套答案。',
    points: ['PDF / Word / Markdown / TXT', '单个文件最大 20MB'],
  },
  {
    no: '02',
    key: 'split',
    title: '按章拆题',
    desc: '整本书先切出章节目录，再挑几章拆成简答题，每题带采分点和原文依据。',
    points: ['自带答案时忠实抽取，不自己编题', '解析预览里不对就直接改'],
  },
  {
    no: '03',
    key: 'answer',
    title: '闭卷作答',
    desc: '先读讲义，再收起原文整章作答，用自己的话把答案讲出来。',
    points: ['作答时看不到答案', '草稿自动保存，刷新不丢字'],
  },
  {
    no: '04',
    key: 'grade',
    title: 'AI 批改',
    desc: 'AI 只对照采分点逐条判断命中、部分命中还是遗漏，分数按公式计算。',
    points: ['每题展开标准答案与原文出处', '蒙对的题可以手动标重错'],
  },
  {
    no: '05',
    key: 'review',
    title: '重错题间隔复习',
    desc: '答错或标为重错的题按单题进入间隔复习，每天打开「今日」就知道该讲哪几道。',
    points: ['答得越顺，间隔越长', '连续三次清晰讲出就毕业'],
  },
]

/** 事实条：只写产品能力，不写任何统计数字 */
export const LANDING_FACTS = [
  { big: '简答题', small: '闭卷输出，不做选择题' },
  { big: '采分点', small: '逐条批改，公式计分' },
  { big: '整本书', small: '按章切分，挑章拆题' },
  { big: '间隔复习', small: '只追重错题' },
]

export const LANDING_FAQ = [
  { q: '需要安装吗？', a: '不用。浏览器直接打开，手机、平板、电脑都能用。' },
  { q: '一键体验能做什么？', a: '体验账号里已经放好了示例学习集，可以完整走一遍读讲义、闭卷作答、交卷看 AI 批改、复盘和重错题复习。导入自己的资料需要用邮箱登录。' },
  { q: '我的资料会给别人看吗？', a: '不会。上传的文档和答题记录只属于你的账号。' },
  { q: '怎么登录？', a: '邮箱验证码登录，任意邮箱都可以，首次登录自动创建账号，学习记录跨设备同步。' },
]
