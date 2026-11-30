import { RichText, View } from '@tarojs/components'
import { useMemo } from 'react'
import { renderMarkdown } from '../../utils/safeMarkdown'

interface MarkdownViewProps {
  source: string
  highlight?: string
  className?: string
}

/** 讲义 / 标准答案安全渲染：safeMarkdown 先全文转义再生成白名单标签，无属性、无链接、无脚本。 */
export default function MarkdownView({ source, highlight, className = '' }: MarkdownViewProps) {
  const html = useMemo(() => renderMarkdown(source, { highlight }), [source, highlight])
  if (process.env.TARO_ENV === 'h5') {
    return <div className={`wb-md ${className}`} dangerouslySetInnerHTML={{ __html: html }} />
  }
  return (
    <View className={`wb-md ${className}`}>
      <RichText nodes={html} />
    </View>
  )
}
