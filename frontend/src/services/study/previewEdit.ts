/** 解析预览页的本地编辑模型（纯函数）：增删改题目与采分点、提交前校验。 */
import { stripInlineBold } from '../../utils/inlineBold'
import type { PreviewQuestion, Rubric } from './types'

export type EditableQuestion = Omit<PreviewQuestion, 'order_index'>

/**
 * 预览编辑框里放纯文本：题干 / 标准答案 / 采分点去掉 Markdown 加粗星号（编辑框不能显示粗体，留着星号像乱码）。
 * 原文锚点保持原样——它要和讲义原句逐字对上才能高亮。
 */
export function toEditable(questions: PreviewQuestion[]): EditableQuestion[] {
  return questions.map(({ order_index: _o, ...rest }) => ({
    ...rest,
    stem: stripInlineBold(rest.stem),
    standard_answer: stripInlineBold(rest.standard_answer),
    rubrics: rest.rubrics.map((r) => ({ ...r, text: stripInlineBold(r.text) })),
  }))
}

export function patchQuestion(list: EditableQuestion[], index: number, patch: Partial<EditableQuestion>) {
  return list.map((q, i) => (i === index ? { ...q, ...patch } : q))
}

export function removeQuestion(list: EditableQuestion[], index: number) {
  return list.filter((_, i) => i !== index)
}

export function patchRubric(list: EditableQuestion[], qi: number, ri: number, patch: Partial<Rubric>) {
  return list.map((q, i) =>
    i === qi ? { ...q, rubrics: q.rubrics.map((r, j) => (j === ri ? { ...r, ...patch } : r)) } : q,
  )
}

export function addRubric(list: EditableQuestion[], qi: number) {
  return list.map((q, i) =>
    i === qi ? { ...q, rubrics: [...q.rubrics, { id: `r${q.rubrics.length + 1}`, text: '', score: 1 }] } : q,
  )
}

export function removeRubric(list: EditableQuestion[], qi: number, ri: number) {
  return list.map((q, i) => (i === qi ? { ...q, rubrics: q.rubrics.filter((_, j) => j !== ri) } : q))
}

/** 返回第一条错误；全部合法返回空字符串。会丢弃空文本的采分点。 */
export function validateEdits(list: EditableQuestion[]): string {
  if (list.length === 0) return '至少保留一道题'
  for (let i = 0; i < list.length; i += 1) {
    const q = list[i]
    if (!q.stem.trim()) return `第 ${i + 1} 题题干为空`
    if (!q.standard_answer.trim()) return `第 ${i + 1} 题标准答案为空`
    if (!q.rubrics.some((r) => r.text.trim())) return `第 ${i + 1} 题至少需要一个采分点`
  }
  return ''
}

export function cleanEdits(list: EditableQuestion[]): EditableQuestion[] {
  return list.map((q) => ({
    ...q,
    stem: q.stem.trim(),
    standard_answer: q.standard_answer.trim(),
    rubrics: q.rubrics.filter((r) => r.text.trim()).map((r) => ({ ...r, text: r.text.trim(), score: 1 })),
  }))
}

/** 每个采分点固定 1 分：题目总分 = 非空采分点个数 */
export function totalScore(q: { rubrics: Rubric[] }): number {
  return q.rubrics.filter((r) => r.text.trim()).length
}

/** 章节合计：题目数与采分点数（即总分） */
export function chapterTotals(list: { rubrics: Rubric[] }[]): { questions: number; points: number } {
  return { questions: list.length, points: list.reduce((n, q) => n + totalScore(q), 0) }
}
