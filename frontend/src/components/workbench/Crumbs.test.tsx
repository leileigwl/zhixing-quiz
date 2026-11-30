import { cleanup, fireEvent, render } from '@testing-library/react'
import Taro from '@tarojs/taro'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __setCurrentPages } from '../../../test/mocks/taro'
import Crumbs, { currentStack, goTab, navigateCrumb, tabParentCrumb } from './Crumbs'

const SETS_TAB = { label: '学习集', url: '/pages/sets/index', tab: true }

describe('Crumbs / 导航（V4.2）', () => {
  afterEach(cleanup)

  it('H5 页面栈：参数从 path 里读（options 为空）', () => {
    __setCurrentPages([
      { route: '/pages/sets/index', path: '/pages/sets/index?stamp=1' },
      { route: '/pages/set-detail/index', path: '/pages/set-detail/index?setId=s1&stamp=2' },
    ])
    expect(currentStack()[1]).toEqual({ route: 'pages/set-detail/index', params: { setId: 's1', stamp: '2' } })
  })

  it('回到栈里已有的学习集详情 → navigateBack（不再往上摞一层）', () => {
    vi.mocked(Taro.navigateBack).mockResolvedValue({} as never)
    __setCurrentPages([
      { route: '/pages/sets/index', path: '/pages/sets/index' },
      { route: '/pages/set-detail/index', path: '/pages/set-detail/index?setId=s1' },
      { route: '/pages/round-report/index', path: '/pages/round-report/index?roundId=r1' },
    ])
    navigateCrumb({ label: '集', url: '/pages/set-detail/index?setId=s1' })
    expect(Taro.navigateBack).toHaveBeenCalledWith({ delta: 1 })
    expect(Taro.navigateTo).not.toHaveBeenCalled()
  })

  it('Tab 在栈底 → navigateBack；不在 → switchTab；上级不在栈里 → redirectTo', () => {
    vi.mocked(Taro.navigateBack).mockResolvedValue({} as never)
    __setCurrentPages([{ route: '/pages/sets/index' }, { route: '/pages/set-detail/index', path: '/pages/set-detail/index?setId=s1' }])
    goTab('/pages/sets/index')
    expect(Taro.navigateBack).toHaveBeenCalledWith({ delta: 1 })
    __setCurrentPages([{ route: '/pages/set-detail/index', path: '/pages/set-detail/index?setId=s1' }])
    goTab('/pages/sets/index')
    expect(Taro.switchTab).toHaveBeenCalledWith({ url: '/pages/sets/index' })
    __setCurrentPages([{ route: '/pages/round-report/index', path: '/pages/round-report/index?roundId=r1' }])
    navigateCrumb({ label: '集', url: '/pages/set-detail/index?setId=s1' })
    expect(Taro.redirectTo).toHaveBeenCalledWith({ url: '/pages/set-detail/index?setId=s1' })
    navigateCrumb({ label: '本页' })
    expect(Taro.redirectTo).toHaveBeenCalledTimes(1)
  })

  it('navigateBack 失败时退回 redirectTo', async () => {
    vi.mocked(Taro.navigateBack).mockRejectedValueOnce(new Error('no page'))
    __setCurrentPages([
      { route: '/pages/set-detail/index', path: '/pages/set-detail/index?setId=s1' },
      { route: '/pages/chapter-study/index', path: '/pages/chapter-study/index?chapterId=c1' },
    ])
    navigateCrumb({ label: '集', url: '/pages/set-detail/index?setId=s1' })
    await Promise.resolve()
    await Promise.resolve()
    expect(Taro.redirectTo).toHaveBeenCalledWith({ url: '/pages/set-detail/index?setId=s1' })
  })

  it('tabParentCrumb：来时是「今日」就回今日，否则默认「学习集」', () => {
    expect(tabParentCrumb([{ route: 'pages/index/index' }, { route: 'pages/import/index' }])).toEqual({ label: '今日', url: '/pages/index/index', tab: true })
    expect(tabParentCrumb([{ route: '/pages/profile/index' }, { route: 'pages/import/index' }]).label).toBe('我的')
    expect(tabParentCrumb([{ route: 'pages/import/index' }])).toEqual(SETS_TAB)
  })

  it('渲染：‹ 返回上一级，当前页不可点', () => {
    vi.mocked(Taro.navigateBack).mockResolvedValue({} as never)
    __setCurrentPages([{ route: '/pages/sets/index' }, { route: '/pages/set-detail/index', path: '/pages/set-detail/index?setId=s1' }])
    const { container, getByText } = render(<Crumbs items={[SETS_TAB, { label: '某学习集' }]} />)
    expect(container.querySelector('.wb-crumb-back')?.getAttribute('aria-label')).toBe('返回学习集')
    fireEvent.click(container.querySelector('.wb-crumb-back') as HTMLElement)
    expect(Taro.navigateBack).toHaveBeenCalledWith({ delta: 1 })
    expect(getByText('某学习集').className).toContain('is-current')
  })
})
