import { Tag } from '@nutui/nutui-react-taro'

export type TagTone = 'default' | 'ok' | 'warn' | 'butter' | 'sky' | 'ink'

const TONE: Record<TagTone, { background: string; color: string }> = {
  default: { background: '#efeff3', color: '#4f525e' },
  ok: { background: '#f0f9f3', color: '#165e35' },
  warn: { background: '#fdf0ee', color: '#b2493c' },
  butter: { background: '#f4d06f', color: '#18191e' },
  sky: { background: '#cbe5f5', color: '#18191e' },
  ink: { background: '#18191e', color: '#ffffff' },
}

/** 状态胶囊（NutUI Tag + MOVEPOP 低饱和配色） */
export default function StatusTag({ tone = 'default', children }: { tone?: TagTone; children: string }) {
  const t = TONE[tone]
  return (
    <Tag round background={t.background} color={t.color}>
      {children}
    </Tag>
  )
}
