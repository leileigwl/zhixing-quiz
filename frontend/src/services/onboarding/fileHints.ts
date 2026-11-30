/**
 * V4.1 导入页的「支持什么文件 / 多大」提示与友好报错（小学生也能看懂）。
 * 规则与 knowledgeUpload.checkKnowledgeFile、后端 study_service._ingest_file 一致：PDF / DOCX / MD / TXT，单个 ≤10MB，不能为空。
 */
import { KB_MAX_FILE_SIZE, KB_SUPPORTED_EXTENSIONS } from '../knowledgeUpload'

export const FILE_KINDS = [
  { ext: 'PDF', note: '.pdf' },
  { ext: 'Word', note: '.docx' },
  { ext: 'Markdown', note: '.md' },
  { ext: '文本', note: '.txt' },
] as const

export const MAX_SIZE_LABEL = '10MB'

export const FILE_HINT_LINES = [
  `一个文件最多 ${MAX_SIZE_LABEL}`,
  '整本书也可以，会自动分成一章一章',
  '照片、扫描件和老版 .doc 里的字读不出来',
] as const

export type FriendlyFileCheck =
  | { ok: true; ext: string }
  | { ok: false; kind: 'badType' | 'tooLarge' | 'empty'; title: string; tip: string }

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`
  return `${Math.max(1, Math.round(bytes / 1024))}KB`
}

function extOf(fileName: string): string {
  if (!fileName || !fileName.includes('.')) return ''
  return (fileName.split('.').pop() || '').toLowerCase()
}

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'bmp']

/** 选文件后的检查：返回能直接显示给用户的标题 + 怎么办 */
export function checkFileFriendly(fileName: string, size: number): FriendlyFileCheck {
  const ext = extOf(fileName)
  if (!(KB_SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) {
    let tip = '请换成 PDF、Word（.docx）、Markdown（.md）或 TXT 文本文件。'
    if (ext === 'doc') tip = '这是老版 Word 文件。用 Word 打开后「另存为」.docx，再放进来就行。'
    else if (IMAGE_EXT.includes(ext)) tip = '照片里的字机器读不出来。把文字复制到 TXT 或 Word 里再放进来吧。'
    else if (ext === 'ppt' || ext === 'pptx') tip = '幻灯片暂时不支持。可以在 PowerPoint 里「另存为 PDF」再放进来。'
    return { ok: false, kind: 'badType', title: `这个文件打不开${ext ? `（.${ext}）` : ''}`, tip }
  }
  if (!size) {
    return { ok: false, kind: 'empty', title: '这个文件是空的', tip: '里面一个字也没有，换一个有内容的文件试试。' }
  }
  if (size > KB_MAX_FILE_SIZE) {
    return {
      ok: false,
      kind: 'tooLarge',
      title: `文件太大了（${formatSize(size)}）`,
      tip: `一个文件最多 ${MAX_SIZE_LABEL}。可以把它分成几份，一份一份放进来。`,
    }
  }
  return { ok: true, ext }
}

/** 上传接口的 HTTP 状态 → 友好提示（网关直接拦下时没有 JSON 业务码） */
export function friendlyHttpError(status: number): string {
  if (status === 413) return `文件太大了：一个文件最多 ${MAX_SIZE_LABEL}，可以分成几份再放进来。`
  if (status === 429) return '点得太快啦，等一分钟再试。'
  if (status >= 500) return '服务器开小差了，请稍后再试。'
  return '上传没有成功，请稍后再试。'
}
