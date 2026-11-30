import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { crumbNav, parentCrumb, toStackPage, type Crumb, type StackPage } from '../../services/study/crumbs'

export function currentStack(): StackPage[] {
  try {
    return Taro.getCurrentPages().map((p) => toStackPage(p as unknown as Parameters<typeof toStackPage>[0]))
  } catch {
    return []
  }
}

export function navigateCrumb(target: Crumb) {
  const nav = crumbNav(target, currentStack())
  if (!nav) return
  if (nav.kind === 'tab') void Taro.switchTab({ url: nav.url })
  else if (nav.kind === 'back') void Taro.navigateBack({ delta: nav.delta }).catch(() => Taro.redirectTo({ url: target.url! }))
  else void Taro.redirectTo({ url: nav.url })
}

/** 回到某个 Tab（今日 / 学习集 / 我的）：栈里有就 navigateBack（浏览器历史同步弹出），没有才 switchTab */
export function goTab(url: string, label = '') {
  navigateCrumb({ label, url, tab: true })
}

const TAB_CRUMBS = [
  { route: 'pages/index/index', label: '今日', url: '/pages/index/index' },
  { route: 'pages/sets/index', label: '学习集', url: '/pages/sets/index' },
  { route: 'pages/profile/index', label: '我的', url: '/pages/profile/index' },
]

/** 从 Tab 页进来的子页（导入资料）：上一级就是来时那个 Tab；直接打开时默认「学习集」 */
export function tabParentCrumb(stack: StackPage[] = currentStack()): Crumb {
  const prev = stack.length >= 2 ? stack[stack.length - 2] : null
  const hit = prev ? TAB_CRUMBS.find((t) => prev.route.replace(/^\/+/, '') === t.route) : undefined
  const tab = hit || TAB_CRUMBS[1]
  return { label: tab.label, url: tab.url, tab: true }
}

/**
 * 页面顶部的「‹ 学习集 › 某学习集」：‹ 回到上一级，后面是上级路径（当前页标题就是下面的大标题，不重复）。
 * 手机和桌面同一套，长标题省略号截断。
 */
export default function Crumbs({ items }: { items: Crumb[] }) {
  const parent = parentCrumb(items)
  return (
    <View className='wb-crumbs' role='navigation' aria-label='页面位置'>
      {parent ? (
        <View className='wb-crumb-back zx-press' role='link' aria-label={`返回${parent.label}`} onClick={() => navigateCrumb(parent)}>
          <Text className='wb-crumb-arrow'>‹</Text>
        </View>
      ) : null}
      <View className='wb-crumb-trail'>
        {items.map((c, i) => (
          <View key={`${i}-${c.label}`} className='wb-crumb-item'>
            {i > 0 ? <Text className='wb-crumb-sep'>›</Text> : null}
            <Text
              className={`wb-crumb ${c.url ? 'is-link zx-press' : 'is-current'}`}
              onClick={c.url ? () => navigateCrumb(c) : undefined}
            >
              {c.label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  )
}
