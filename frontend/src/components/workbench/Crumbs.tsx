import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { crumbNav, parentCrumb, type Crumb, type StackPage } from '../../services/study/crumbs'

function currentStack(): StackPage[] {
  try {
    return Taro.getCurrentPages().map((p) => {
      const page = p as unknown as { route?: string; options?: Record<string, string>; $taroParams?: Record<string, string> }
      return { route: page.route || '', params: page.options || page.$taroParams || {} }
    })
  } catch {
    return []
  }
}

export function navigateCrumb(target: Crumb) {
  const nav = crumbNav(target, currentStack())
  if (!nav) return
  if (nav.kind === 'tab') void Taro.switchTab({ url: nav.url })
  else if (nav.kind === 'back') void Taro.navigateBack({ delta: nav.delta }).catch(() => Taro.navigateTo({ url: target.url! }))
  else void Taro.navigateTo({ url: nav.url })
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
