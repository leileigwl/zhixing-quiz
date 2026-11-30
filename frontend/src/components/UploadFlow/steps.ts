import type { IconName } from '../LineIcon/icons'

/** V4.1 导入页流程图：5 步，大图标 + 短词（小学生能看懂） */
export interface FlowStep {
  key: string
  icon: IconName
  title: string
  desc: string
}

export const UPLOAD_FLOW_STEPS: FlowStep[] = [
  { key: 'pick', icon: 'file', title: '选文件', desc: '把要背的资料放进来' },
  { key: 'split', icon: 'layers', title: '机器拆成题', desc: '自动变成一道道问题' },
  { key: 'answer', icon: 'pen', title: '你闭卷回答', desc: '不看书，用自己的话说' },
  { key: 'grade', icon: 'award', title: 'AI 打分', desc: '对照要点一条条打勾' },
  { key: 'review', icon: 'bell', title: '到点复习', desc: '快忘的时候提醒你再练' },
]
