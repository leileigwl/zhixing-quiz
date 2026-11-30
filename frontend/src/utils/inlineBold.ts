/**
 * 行内加粗解析（V4.1 polish）：原文锚点 / 标准答案 / 采分点里的 `**加粗**` 拆成片段，
 * 由组件渲染成 <Text className='wb-strong'>，全程不拼 HTML，用户资料里的 `<script>` 只会原样显示成文字。
 *
 * - 成对的 `**x**` → 加粗片段；
 * - 落单的 `**`（句子切分切开了加粗、模型输出不完整）直接去掉，不把星号显示给用户；
 * - 单个 `*` 不处理（可能是乘号、脚注）。
 */
export interface InlineSegment {
  text: string
  bold: boolean
}

const PAIR = /\*\*([^*\n]+?)\*\*/g

export function parseInlineBold(source: string | null | undefined): InlineSegment[] {
  const text = source || ''
  const segments: InlineSegment[] = []
  const push = (chunk: string, bold: boolean) => {
    const clean = chunk.replace(/\*\*/g, '')
    if (!clean) return
    const last = segments[segments.length - 1]
    if (last && last.bold === bold) last.text += clean
    else segments.push({ text: clean, bold })
  }
  let cursor = 0
  for (const m of text.matchAll(PAIR)) {
    const at = m.index ?? 0
    push(text.slice(cursor, at), false)
    push(m[1], true)
    cursor = at + m[0].length
  }
  push(text.slice(cursor), false)
  return segments
}

/** 去掉加粗标记后的纯文本（aria-label、比较、复制用） */
export function stripInlineBold(source: string | null | undefined): string {
  return parseInlineBold(source)
    .map((s) => s.text)
    .join('')
}
