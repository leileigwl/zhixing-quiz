import { Text } from '@tarojs/components'
import { useMemo } from 'react'
import { parseInlineBold } from '../../utils/inlineBold'

interface InlineTextProps {
  text: string | null | undefined
  className?: string
}

/**
 * 锚点 / 标准答案 / 采分点这类「一段话」的安全渲染：只认 `**加粗**`，渲染成嵌套 Text，
 * 不走 HTML（无注入面）；落单的 ** 不显示。整段讲义仍用 MarkdownView。
 */
export default function InlineText({ text, className = '' }: InlineTextProps) {
  const segments = useMemo(() => parseInlineBold(text), [text])
  return (
    <Text className={className}>
      {segments.map((s, i) =>
        s.bold ? (
          <Text key={i} className='wb-strong'>
            {s.text}
          </Text>
        ) : (
          s.text
        ),
      )}
    </Text>
  )
}
