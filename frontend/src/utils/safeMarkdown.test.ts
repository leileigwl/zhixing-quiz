import { describe, expect, it } from 'vitest'
import { escapeHtml, renderMarkdown } from './safeMarkdown'

describe('safeMarkdown', () => {
  it('escapes html and never emits script or attributes', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n[x](javascript:alert(1))')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toMatch(/<[a-z0-9]+\s[^>]*=/i) // 任何标签都不带属性
    expect(html).toContain('&lt;script&gt;')
    expect(escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;')
  })

  it('renders headings, lists, quotes, code and inline marks', () => {
    const html = renderMarkdown(
      '# 第 1 章\n\n**熟悉感**是一种*错觉*，`code`。\n\n- 甲\n- 乙\n\n1. 一\n2. 二\n\n> 引用\n\n```\n<b>raw</b>\n```\n---',
    )
    expect(html).toContain('<h1>第 1 章</h1>')
    expect(html).toContain('<strong>熟悉感</strong>')
    expect(html).toContain('<em>错觉</em>')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('<ul><li>甲</li><li>乙</li></ul>')
    expect(html).toContain('<ol><li>一</li><li>二</li></ol>')
    expect(html).toContain('<blockquote>引用</blockquote>')
    expect(html).toContain('<pre><code>&lt;b&gt;raw&lt;/b&gt;</code></pre>')
    expect(html).toContain('<hr/>')
  })

  it('highlights the anchor sentence safely', () => {
    const html = renderMarkdown('进程是资源分配的基本单位。线程是调度单位。', { highlight: '线程是调度单位。' })
    expect(html).toContain('<mark>线程是调度单位。</mark>')
    expect(renderMarkdown('a<b', { highlight: '<b' })).toContain('<mark>&lt;b</mark>')
  })

  it('handles unterminated code fences and joined paragraph lines', () => {
    expect(renderMarkdown('```\nx')).toBe('<pre><code>x</code></pre>')
    expect(renderMarkdown('第一行\n第二行')).toBe('<p>第一行<br/>第二行</p>')
  })
})
