import { describe, expect, it } from 'vitest'
import {
  addRubric,
  cleanEdits,
  parseScore,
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
    const patched = patchRubric(withRubric, 0, 1, { text: ' 独立地址空间 ', score: 1.5 })
    expect(totalScore(patched[0])).toBe(3.5)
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
  })

  it('parses scores', () => {
    expect(parseScore('2')).toBe(2)
    expect(parseScore('1.3')).toBe(1.5)
    expect(parseScore('abc')).toBe(1)
    expect(parseScore('-1')).toBe(1)
    expect(parseScore('99')).toBe(10)
  })
})
