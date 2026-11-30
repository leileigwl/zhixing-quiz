import { describe, expect, it } from 'vitest'
import {
  addRubric,
  chapterTotals,
  cleanEdits,
  patchQuestion,
  patchRubric,
  removeQuestion,
  removeRubric,
  toEditable,
  totalScore,
  validateEdits,
} from './previewEdit'

const base = toEditable([
  {
    question_uid: 'q1', order_index: 1, stem: '什么是进程？', standard_answer: '资源分配单位',
    source_anchor: '', rubrics: [{ id: 'r1', text: '资源分配', score: 2 }],
  },
  {
    question_uid: 'q2', order_index: 2, stem: '线程？', standard_answer: '调度单位',
    source_anchor: '', rubrics: [{ id: 'r1', text: '调度', score: 1 }],
  },
])

describe('previewEdit', () => {
  it('edits immutably', () => {
    const edited = patchQuestion(base, 0, { stem: '新题干' })
    expect(edited[0].stem).toBe('新题干')
    expect(base[0].stem).toBe('什么是进程？')
    expect('order_index' in edited[0]).toBe(false)
    const withRubric = addRubric(edited, 0)
    expect(withRubric[0].rubrics).toHaveLength(2)
    expect(totalScore(withRubric[0])).toBe(1) // 空采分点不计分
    const patched = patchRubric(withRubric, 0, 1, { text: ' 独立地址空间 ' })
    expect(totalScore(patched[0])).toBe(2)
    expect(chapterTotals(patched)).toEqual({ questions: 2, points: 3 })
    expect(removeRubric(patched, 0, 0)[0].rubrics.map((r) => r.text)).toEqual([' 独立地址空间 '])
    expect(removeQuestion(patched, 1)).toHaveLength(1)
  })

  it('validates and cleans', () => {
    expect(validateEdits([])).toBe('至少保留一道题')
    expect(validateEdits(patchQuestion(base, 1, { stem: ' ' }))).toBe('第 2 题题干为空')
    expect(validateEdits(patchQuestion(base, 0, { standard_answer: '' }))).toBe('第 1 题标准答案为空')
    expect(validateEdits(patchRubric(base, 0, 0, { text: '' }))).toBe('第 1 题至少需要一个采分点')
    expect(validateEdits(base)).toBe('')
    const cleaned = cleanEdits(addRubric(patchQuestion(base, 0, { stem: ' a ' }), 0))
    expect(cleaned[0].stem).toBe('a')
    expect(cleaned[0].rubrics).toHaveLength(1)
    expect(cleaned[0].rubrics[0].score).toBe(1)
  })

})

describe('toEditable 去掉加粗星号（V4.1 polish）', () => {
  it('题干 / 标准答案 / 采分点去星号，原文锚点保留（要和讲义逐字对上才能高亮）', () => {
    const [q] = toEditable([
      {
        question_uid: 'q1', order_index: 1, stem: '**水**有哪三种状态？', standard_answer: '固态、液态和气态。**固态**的水是冰',
        source_anchor: '**固态的水**就是冰。', rubrics: [{ id: 'r1', text: '**固态**，比如冰', score: 1 }],
      },
    ])
    expect(q.stem).toBe('水有哪三种状态？')
    expect(q.standard_answer).toBe('固态、液态和气态。固态的水是冰')
    expect(q.rubrics[0].text).toBe('固态，比如冰')
    expect(q.source_anchor).toBe('**固态的水**就是冰。')
  })
})
