import { describe, expect, it } from 'vitest'
import { parseInlineBold, stripInlineBold } from './inlineBold'

describe('parseInlineBold', () => {
  it('把成对的 ** 拆成加粗片段（线上「原文依据」的真实样例）', () => {
    expect(parseInlineBold('**固态的水**就是冰。')).toEqual([
      { text: '固态的水', bold: true },
      { text: '就是冰。', bold: false },
    ])
    expect(parseInlineBold('叫作**汽化**。一种是**蒸发**')).toEqual([
      { text: '叫作', bold: false },
      { text: '汽化', bold: true },
      { text: '。一种是', bold: false },
      { text: '蒸发', bold: true },
    ])
  })

  it('落单的 ** 去掉，不把星号显示给用户', () => {
    expect(stripInlineBold('**被切开的加粗。')).toBe('被切开的加粗。')
    expect(stripInlineBold('结尾落单**')).toBe('结尾落单')
    expect(parseInlineBold('a **b** c **d')).toEqual([
      { text: 'a ', bold: false },
      { text: 'b', bold: true },
      { text: ' c d', bold: false },
    ])
  })

  it('单个 * 与空输入原样处理', () => {
    expect(stripInlineBold('3 * 4 = 12')).toBe('3 * 4 = 12')
    expect(parseInlineBold('')).toEqual([])
    expect(parseInlineBold(null)).toEqual([])
    expect(parseInlineBold('****')).toEqual([])
  })

  it('HTML 只作为文字片段返回，不会被解释', () => {
    expect(parseInlineBold('**<script>x</script>**')).toEqual([{ text: '<script>x</script>', bold: true }])
  })

  it('跨行不配对（每行各自配对）', () => {
    expect(parseInlineBold('**第一行\n第二行**')).toEqual([{ text: '第一行\n第二行', bold: false }])
  })
})
