/**
 * 极简安全 Markdown → HTML（讲义 / 标准答案渲染）。
 *
 * 安全模型：先对全文做 HTML 转义，再只生成白名单标签（h1-h4/p/ul/ol/li/pre/code/blockquote/strong/em/mark/hr/br），
 * 不输出任何属性（除 class）、链接和图片，因此用户上传的内容无法注入脚本或 javascript: 协议。
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ESCAPES[ch])
}

function inlineFormat(text: string): string {
  let html = escapeHtml(text)
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>')
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  html = html.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
  return html
}

function inline(text: string, highlight?: string): string {
  const html = inlineFormat(text)
  if (!highlight) return html
  // 锚点是讲义原句（可能带 **加粗**）：先按同样规则格式化再匹配，否则带星号的锚点永远高亮不上；
  // 再退回按原文转义匹配（锚点只截了加粗的一部分时）
  for (const h of [inlineFormat(highlight.trim()), escapeHtml(highlight)]) {
    if (h && html.includes(h)) return html.split(h).join(`<mark>${h}</mark>`)
  }
  return html
}

export function renderMarkdown(source: string, opts: { highlight?: string } = {}): string {
  const lines = (source || '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let para: string[] = []
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null
  let quote: string[] = []
  let code: string[] | null = null

  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map((l) => inline(l, opts.highlight)).join('<br/>')}</p>`)
    para = []
  }
  const flushList = () => {
    if (list) out.push(`<${list.type}>${list.items.map((i) => `<li>${i}</li>`).join('')}</${list.type}>`)
    list = null
  }
  const flushQuote = () => {
    if (quote.length) out.push(`<blockquote>${quote.map((l) => inline(l, opts.highlight)).join('<br/>')}</blockquote>`)
    quote = []
  }
  const flushAll = () => {
    flushPara()
    flushList()
    flushQuote()
  }

  for (const line of lines) {
    if (code !== null) {
      if (/^\s*```/.test(line)) {
        out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`)
        code = null
      } else {
        code.push(line)
      }
      continue
    }
    if (/^\s*```/.test(line)) {
      flushAll()
      code = []
      continue
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line)
    if (heading) {
      flushAll()
      const level = heading[1].length
      out.push(`<h${level}>${inline(heading[2], opts.highlight)}</h${level}>`)
      continue
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushAll()
      out.push('<hr/>')
      continue
    }
    const bullet = /^\s*[-*+•]\s+(.+)$/.exec(line)
    const ordered = /^\s*\d{1,3}[.)、]\s+(.+)$/.exec(line)
    if (bullet || ordered) {
      flushPara()
      flushQuote()
      const type = bullet ? 'ul' : 'ol'
      if (!list || list.type !== type) {
        flushList()
        list = { type, items: [] }
      }
      list.items.push(inline((bullet || ordered)![1], opts.highlight))
      continue
    }
    const q = /^\s*>\s?(.*)$/.exec(line)
    if (q) {
      flushPara()
      flushList()
      quote.push(q[1])
      continue
    }
    if (!line.trim()) {
      flushAll()
      continue
    }
    flushList()
    flushQuote()
    para.push(line.trim())
  }
  if (code !== null) out.push(`<pre><code>${escapeHtml((code as string[]).join('\n'))}</code></pre>`)
  flushAll()
  return out.join('')
}
