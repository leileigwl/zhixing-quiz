import { Progress } from '@nutui/nutui-react-taro'

/** 细进度条（NutUI Progress，颜色由 app.scss 的 --nutui-progress-* 对齐黑曜石） */
export default function ProgressLine({ percent }: { percent: number }) {
  const value = Math.max(0, Math.min(100, Math.round(percent)))
  return <Progress percent={value} showText={false} strokeWidth='6' color='#18191e' background='#efeff3' />
}
