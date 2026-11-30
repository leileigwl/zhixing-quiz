import { View } from '@tarojs/components'
import './index.scss'

/**
 * V4.2 骨架屏：替代「加载中…」。尺寸按真实内容的行高 / 卡片内边距搭，数据回来时版面不跳。
 * 只做透明度呼吸（opacity），系统减少动态 / E2E 下静止。读屏读到「正在加载」。
 */
export function SkelLine({ width = '100%', size = 'md' }: { width?: string; size?: 'sm' | 'md' | 'lg' | 'title' | 'big' }) {
  return <View className={`zx-skel zx-skel-${size}`} style={{ width }} />
}

/** 列表卡片骨架（学习集卡片 / 今日列表行） */
export function SkelCard({ lines = 2, tag = false }: { lines?: number; tag?: boolean }) {
  return (
    <View className='wb-card zx-skel-card' aria-hidden>
      {tag ? <SkelLine width='96px' size='sm' /> : null}
      <SkelLine width='72%' size='lg' />
      {Array.from({ length: Math.max(0, lines - 1) }).map((_, i) => (
        <SkelLine key={i} width={i % 2 ? '40%' : '58%'} size='sm' />
      ))}
    </View>
  )
}

/** 卡片里的列表行骨架（章节目录 / 最近学习集） */
export function SkelRows({ rows = 3 }: { rows?: number }) {
  return (
    <View className='wb-card' aria-hidden>
      {Array.from({ length: rows }).map((_, i) => (
        <View key={i} className='wb-list-item zx-skel-row'>
          <View className='zx-skel zx-skel-dot' />
          <View className='wb-col'>
            <SkelLine width={i % 2 ? '52%' : '64%'} size='md' />
            <SkelLine width='34%' size='sm' />
          </View>
        </View>
      ))}
    </View>
  )
}

/** 子页面整页骨架：面包屑 + 标题 + 焦点卡 + 若干内容卡。variant 控制形状 */
export function PageSkeleton({ variant }: { variant: 'report' | 'chapter' | 'review' | 'detail' }) {
  return (
    <View className='zx-skel-page' role='status' aria-label='正在加载'>
      <View className='zx-skel-crumbs'>
        <View className='zx-skel zx-skel-back' />
        <SkelLine width='38%' size='sm' />
      </View>
      <View className='wb-head'>
        <View className='wb-col'>
          <SkelLine width={variant === 'review' ? '30%' : '62%'} size='title' />
          {variant === 'chapter' || variant === 'detail' ? <SkelLine width='44%' size='sm' /> : null}
        </View>
      </View>
      {variant === 'report' || variant === 'review' ? (
        <View className='wb-card wb-card-hero zx-skel-hero' aria-hidden>
          <SkelLine width='120px' size='big' />
          <SkelLine width='56%' size='sm' />
        </View>
      ) : null}
      {variant === 'detail' ? <View className='zx-skel zx-skel-btn' /> : null}
      {variant === 'detail' ? <SkelRows rows={3} /> : null}
      {variant === 'chapter' ? <SkelCard lines={6} /> : null}
      {variant === 'report' ? <SkelCard lines={5} tag /> : null}
      {variant === 'review' ? <SkelCard lines={4} /> : null}
    </View>
  )
}
