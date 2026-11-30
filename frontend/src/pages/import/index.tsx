import { useRef, useState } from 'react'
import { Text, Textarea, View, Input } from '@tarojs/components'
import { importSet, pollStudyTask } from '../../services/study/studyApi'
import { replaceTo, studyUrl } from '../../services/study/routes'
import { GRANULARITY_LABEL } from '../../services/study/reviewModel'
import { KB_ACCEPT, checkKnowledgeFile } from '../../services/knowledgeUpload'
import type { ExtractMode, Granularity } from '../../services/study/types'
import IcpFooter from '../../components/IcpFooter'
import LineIcon from '../../components/LineIcon'

const MODES: Array<{ key: ExtractMode; label: string }> = [
  { key: 'auto', label: '自动识别' },
  { key: 'extract', label: '忠实抽取' },
  { key: 'generate', label: '原文拆题' },
]
const SCOPES = [
  { key: 'first', label: '先拆前 2 章' },
  { key: 'all', label: '全部章节' },
  { key: 'none', label: '只切目录' },
] as const

const SAMPLE = `问：什么是提取练习？
答：主动把知识从记忆中取出来的练习方式，每次成功提取都会加固记忆。
采分点：
- 主动从记忆中取出（2分）
- 每次提取都会加固记忆（1分）`

/** 导入：1 份资料（文章 / 书）或 资料 + 配套答案 2 份 → 颗粒度与要求 → 后台切目录并拆题 */
export default function ImportPage() {
  const [material, setMaterial] = useState<File | null>(null)
  const [answer, setAnswer] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<ExtractMode>('auto')
  const [granularity, setGranularity] = useState<Granularity>('medium')
  const [requirements, setRequirements] = useState('')
  const [scope, setScope] = useState<(typeof SCOPES)[number]['key']>('first')
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [showSample, setShowSample] = useState(false)
  const materialRef = useRef<HTMLInputElement | null>(null)
  const answerRef = useRef<HTMLInputElement | null>(null)

  const pick = (which: 'material' | 'answer') => (e: { target: HTMLInputElement }) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const check = checkKnowledgeFile(file.name, file.size)
    if (!check.ok) {
      setError(check.message)
      return
    }
    setError('')
    if (which === 'material') setMaterial(file)
    else setAnswer(file)
  }

  const submit = async () => {
    if (!material || progress) return
    setError('')
    setProgress('正在上传并切分目录…')
    try {
      const result = await importSet({ material, answer, title, mode, granularity, requirements, extract: scope })
      const firstTask = result.task_ids[0]
      if (firstTask) {
        setProgress('AI 正在解析第一章…')
        await pollStudyTask(firstTask, { onProgress: (t) => setProgress(t.stage_message || '解析中…') }).catch(() => undefined)
        replaceTo(studyUrl.preview(result.chapters[0].chapter_id, result.set_id))
      } else {
        replaceTo(studyUrl.setDetail(result.set_id))
      }
    } catch (err) {
      setError((err as Error).message || '导入失败')
      setProgress('')
    }
  }

  const isH5 = process.env.TARO_ENV === 'h5'

  const fileSlot = (which: 'material' | 'answer', file: File | null, label: string, hint: string) => (
    <View className={`wb-drop zx-press ${file ? 'is-filled' : ''}`} onClick={() => (which === 'material' ? materialRef : answerRef).current?.click()}>
      <LineIcon name={file ? 'file' : 'upload'} size={22} color='#18191e' />
      <View className='wb-col'>
        <Text className='wb-item-title'>{file ? file.name : label}</Text>
        <Text className='wb-item-meta'>{file ? `${Math.max(1, Math.round(file.size / 1024))} KB · 点击更换` : hint}</Text>
      </View>
      {file && which === 'answer' ? (
        <Text className='wb-chip' onClick={(e) => { e.stopPropagation(); setAnswer(null) }}>移除</Text>
      ) : null}
    </View>
  )

  return (
    <View className='zx-rpage wb-page'>
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-eyebrow'>导入资料</Text>
          <Text className='wb-title'>把要讲出来的东西交给我</Text>
          <Text className='wb-sub'>支持 PDF / Word / Markdown / TXT，单个文件 10MB 以内。</Text>
        </View>
      </View>

      {!isH5 ? (
        <View className='wb-card'>
          <Text className='wb-sub'>导入资料请在浏览器打开知行快刷（H5）操作。</Text>
        </View>
      ) : (
        <View className='wb-grid is-split'>
          <View className='wb-col'>
            <View className='wb-card'>
              <Text className='wb-field-label'>资料（必填）</Text>
              {fileSlot('material', material, '选择讲义 / 文章 / 整本书', '一篇背诵稿、一套课件或一本书都可以')}
              <Text className='wb-field-label'>配套题目和答案（可选，推荐）</Text>
              {fileSlot('answer', answer, '选择答案文档', '有它时只做忠实抽取，不会自己编题')}
              <View className='wb-row' style={{ marginTop: '12px' }}>
                <Text className='wb-item-meta'>答案文档怎么写效果最好？</Text>
                <Text className='wb-chip is-brand zx-press' onClick={() => setShowSample(!showSample)}>
                  {showSample ? '收起样例' : '看样例'}
                </Text>
              </View>
              {showSample ? <View className='wb-answer-box' style={{ marginTop: '12px' }}>{SAMPLE}</View> : null}
              <input ref={materialRef} type='file' accept={KB_ACCEPT} style={{ display: 'none' }} onChange={pick('material')} />
              <input ref={answerRef} type='file' accept={KB_ACCEPT} style={{ display: 'none' }} onChange={pick('answer')} />
            </View>
          </View>

          <View className='wb-col'>
            <View className='wb-card'>
              <Text className='wb-field-label'>学习集名称（默认取文件名）</Text>
              <Input className='wb-input' value={title} maxlength={100} placeholder='例如：操作系统面试八股' onInput={(e) => setTitle(e.detail.value)} />

              <Text className='wb-field-label'>解析方式</Text>
              <View className='wb-segment'>
                {MODES.map((m) => (
                  <View key={m.key} className={`wb-seg-item ${mode === m.key ? 'is-active' : ''}`} onClick={() => setMode(m.key)}>
                    <Text>{m.label}</Text>
                  </View>
                ))}
              </View>

              {!answer && mode !== 'extract' ? (
                <>
                  <Text className='wb-field-label'>拆题颗粒度（没有现成题目时）</Text>
                  <View className='wb-segment'>
                    {(Object.keys(GRANULARITY_LABEL) as Granularity[]).map((g) => (
                      <View key={g} className={`wb-seg-item ${granularity === g ? 'is-active' : ''}`} onClick={() => setGranularity(g)}>
                        <Text>{GRANULARITY_LABEL[g].split(' · ')[0]}</Text>
                      </View>
                    ))}
                  </View>
                  <Text className='wb-item-meta'>{GRANULARITY_LABEL[granularity]}</Text>
                  <Text className='wb-field-label'>补充要求（可选）</Text>
                  <Textarea
                    className='wb-textarea'
                    value={requirements}
                    maxlength={300}
                    placeholder='例如：侧重因果逻辑；按技术面试口述的深度拆'
                    onInput={(e) => setRequirements(e.detail.value)}
                  />
                </>
              ) : null}

              <Text className='wb-field-label'>多章节资料先拆哪些</Text>
              <View className='wb-segment'>
                {SCOPES.map((s) => (
                  <View key={s.key} className={`wb-seg-item ${scope === s.key ? 'is-active' : ''}`} onClick={() => setScope(s.key)}>
                    <Text>{s.label}</Text>
                  </View>
                ))}
              </View>

              {error ? <Text className='wb-toast-line'>{error}</Text> : null}
              {progress ? <Text className='wb-sub'>{progress}</Text> : null}
              <View
                className={`wb-btn is-block ${!material || progress ? 'is-disabled' : ''}`}
                style={{ marginTop: '20px' }}
                onClick={() => void submit()}
              >
                <Text>{progress ? '处理中…' : '开始解析'}</Text>
              </View>
            </View>
          </View>
        </View>
      )}
      <IcpFooter />
    </View>
  )
}
