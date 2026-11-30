import { View } from '@tarojs/components'
import { ProgressFill } from '../motion'

/** 细进度条（V4.2：自绘轨道 + scaleX 填充，数值变化时平滑推进；原 NutUI Progress 动的是 width） */
export default function ProgressLine({ percent }: { percent: number }) {
  const value = Math.max(0, Math.min(100, Math.round(percent)))
  return (
    <View className='wb-progress is-thin' role='progressbar' aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
      <ProgressFill className='wb-progress-bar' percent={value} />
    </View>
  )
}
