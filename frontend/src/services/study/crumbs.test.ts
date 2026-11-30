import { describe, expect, it } from 'vitest'
import { crumbNav, parentCrumb, samePage, toStackPage } from './crumbs'

const SETS = { label: '学习集', url: '/pages/sets/index', tab: true }
const SET = { label: '示例：水的三态变化', url: '/pages/set-detail/index?setId=set_water' }

describe('crumbs', () => {
  it('学习集 Tab 不在栈里（直接打开）→ switchTab', () => {
    expect(crumbNav(SETS, [{ route: 'pages/set-detail/index' }])).toEqual({ kind: 'tab', url: '/pages/sets/index' })
  })

  it('学习集 Tab 在栈底 → navigateBack 回去（不再 switchTab 造成「返回键原地打转」）', () => {
    const stack = [
      { route: '/pages/sets/index', params: { stamp: '1' } },
      { route: 'pages/set-detail/index', params: { setId: 'set_water' } },
    ]
    expect(crumbNav(SETS, stack)).toEqual({ kind: 'back', delta: 1 })
  })

  it('栈里有同一个学习集详情 → navigateBack 对应层数', () => {
    const stack = [
      { route: 'pages/sets/index' },
      { route: 'pages/set-detail/index', params: { setId: 'set_water' } },
      { route: 'pages/chapter-study/index', params: { chapterId: 'ch1' } },
      { route: 'pages/round-report/index', params: { roundId: 'rd1' } },
    ]
    expect(crumbNav(SET, stack)).toEqual({ kind: 'back', delta: 2 })
  })

  it('栈里是别的学习集 / 直接打开 → redirectTo 替换当前页（不往上摞）', () => {
    expect(crumbNav(SET, [{ route: 'pages/set-detail/index', params: { setId: 'other' } }, { route: 'pages/chapter-study/index' }])).toEqual({
      kind: 'replace',
      url: SET.url,
    })
    expect(crumbNav(SET, [{ route: '/pages/round-report/index' }])).toEqual({ kind: 'replace', url: SET.url })
  })

  it('当前页（没有 url）不可点；parentCrumb 取最后一个可点项', () => {
    expect(crumbNav({ label: '本页' }, [])).toBeNull()
    expect(parentCrumb([SETS, SET, { label: '第 1 章' }])).toBe(SET)
    expect(parentCrumb([{ label: '本页' }])).toBeNull()
  })

  it('samePage 解码参数、忽略前导斜杠', () => {
    expect(samePage('/pages/set-detail/index?setId=a%20b', { route: '/pages/set-detail/index', params: { setId: 'a b' } })).toBe(true)
    expect(samePage('/pages/set-detail/index?setId=%E0%A4%A', { route: 'pages/set-detail/index', params: { setId: '%E0%A4%A' } })).toBe(true)
    expect(samePage('/pages/sets/index', { route: 'pages/set-detail/index' })).toBe(false)
  })

  it('toStackPage：H5 参数在 path 的 query 里（options 为空）也能认出同一页', () => {
    const h5 = toStackPage({ route: '/pages/set-detail/index', path: '/pages/set-detail/index?setId=set_water&stamp=3', options: {} })
    expect(h5).toEqual({ route: 'pages/set-detail/index', params: { setId: 'set_water', stamp: '3' } })
    expect(samePage(SET.url, h5)).toBe(true)
    const weapp = toStackPage({ route: 'pages/set-detail/index', options: { setId: 'set_water' } })
    expect(samePage(SET.url, weapp)).toBe(true)
    expect(toStackPage({}).route).toBe('')
  })
})
