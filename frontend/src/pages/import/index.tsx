import { useEffect, useReducer, useRef, useState } from 'react'
import { Text, Textarea, View, Input } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { isDemoAccount } from '../../services/api'
import { importSet, pollStudyTask } from '../../services/study/studyApi'
import { replaceTo, studyUrl } from '../../services/study/routes'
import { GRANULARITY_LABEL } from '../../services/study/reviewModel'
import { REUSED_NOTICE, SAMPLE_REUSED_NOTICE } from '../../services/study/bookProgress'
import { KB_ACCEPT } from '../../services/knowledgeUpload'
import { FILE_HINT_LINES, FILE_KINDS, checkFileFriendly, formatSize } from '../../services/onboarding/fileHints'
import { IMPORT_GUIDE_STEPS, guideReducer, hasSeenGuide, markGuideSeen } from '../../services/onboarding/importGuide'
import { SAMPLE_TITLE, buildSampleFiles, sampleCharCount } from '../../services/onboarding/sampleMaterial'
import type { ExtractMode, Granularity } from '../../services/study/types'
import IcpFooter from '../../components/IcpFooter'
import { usePageEnter } from '../../components/motion'
import LineIcon from '../../components/LineIcon'
import UploadFlow from '../../components/UploadFlow'
import CoachMarks from '../../components/CoachMarks'
import Crumbs, { tabParentCrumb } from '../../components/workbench/Crumbs'
import './index.scss'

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

interface FileError {
  title: string
  tip: string
}

/**
 * 导入：1 份资料（文章 / 书）或 资料 + 配套答案 2 份 → 颗粒度与要求 → 后台切目录并拆题。
 * V4.1：顶部流程图、首次进入的分步引导（可跳过 / 重看）、文件类型与大小提示、一键示例资料、友好报错。
 */
/**
 * V4.4：体验账号不提供导入（侧栏 / 今日 / 学习集的入口都已隐藏，后端也 403）。
 * 直接打开导入页链接时，不渲染上传表单，直接回到学习集。
 */
export function DemoImportBlocked() {
  useEffect(() => {
    void Promise.resolve(Taro.switchTab({ url: studyUrl.sets() })).catch(() => undefined)
  }, [])
  return (
    <View className='zx-rpage wb-page im-demo-blocked'>
      <View className='wb-card'>
        <Text className='wb-item-title'>示例学习集已经准备好了</Text>
        <Text className='wb-item-meta'>体验账号直接用示例资料做题、交卷批改和复习。</Text>
        <View className='wb-btn is-small' style={{ marginTop: '16px' }} onClick={() => void Taro.switchTab({ url: studyUrl.sets() })}>
          <Text>去学习集</Text>
        </View>
      </View>
    </View>
  )
}

export default function ImportPage() {
  if (isDemoAccount()) return <DemoImportBlocked />
  return <ImportForm />
}

function ImportForm() {
  const rootRef = usePageEnter<HTMLDivElement>()
  const [material, setMaterial] = useState<File | null>(null)
  const [answer, setAnswer] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<ExtractMode>('auto')
  const [granularity, setGranularity] = useState<Granularity>('medium')
  const [requirements, setRequirements] = useState('')
  const [scope, setScope] = useState<(typeof SCOPES)[number]['key']>('first')
  const [progress, setProgress] = useState('')
  const [error, setError] = useState<FileError | null>(null)
  const [showSample, setShowSample] = useState(false)
  const isH5 = process.env.TARO_ENV === 'h5'
  const [guide, dispatchGuide] = useReducer(
    (state: { open: boolean; index: number }, action: Parameters<typeof guideReducer>[1]) => guideReducer(state, action),
    { open: false, index: 0 },
  )

  // 第一次进导入页自动打开引导；看完 / 跳过后记住，右上角「怎么用？」可以再看
  useEffect(() => {
    if (!isH5 || hasSeenGuide()) return undefined
    const t = setTimeout(() => dispatchGuide({ type: 'start' }), 350)
    return () => clearTimeout(t)
  }, [isH5])

  // 报错出现时滚到报错框，手机上点底部「开始解析」也能看到提示
  useEffect(() => {
    if (!error || !isH5 || typeof document === 'undefined') return
    document.querySelector('.im-error')?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }, [error, isH5])

  const closeGuide = (type: 'skip' | 'finish') => {
    markGuideSeen()
    dispatchGuide({ type })
  }
  const nextGuide = () => {
    if (guide.index + 1 >= IMPORT_GUIDE_STEPS.length) closeGuide('finish')
    else dispatchGuide({ type: 'next' })
  }
  const materialRef = useRef<HTMLInputElement | null>(null)
  const importing = useRef(false)
  const answerRef = useRef<HTMLInputElement | null>(null)

  const pick = (which: 'material' | 'answer') => (e: { target: HTMLInputElement }) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const check = checkFileFriendly(file.name, file.size)
    if (!check.ok) {
      setError({ title: check.title, tip: check.tip })
      return
    }
    setError(null)
    if (which === 'material') setMaterial(file)
    else setAnswer(file)
  }

  const runImport = async (params: Parameters<typeof importSet>[0], firstMessage: string, isSample = false) => {
    // 连点保护：state 还没刷新时第二次点击也不会再发一次导入
    if (importing.current) return
    importing.current = true
    setError(null)
    setProgress(firstMessage)
    try {
      const result = await importSet(params)
      if (result.reused) {
        // V4.1：同一份资料之前传过 → 后端直接复用已有学习集（不重复拆题、不耗 AI），去详情页看整本书进度
        // 示例资料（体验账号预置过 / 之前试过）同样直接打开，不再建一份一模一样的
        setProgress('')
        Taro.showToast({ title: isSample ? SAMPLE_REUSED_NOTICE : REUSED_NOTICE, icon: 'none', duration: 2500 })
        replaceTo(studyUrl.setDetail(result.set_id, isSample ? 'sample' : true))
        return
      }
      const firstTask = result.task_ids[0]
      if (firstTask) {
        setProgress('AI 正在解析第一章…')
        await pollStudyTask(firstTask, { onProgress: (t) => setProgress(t.stage_message || '解析中…') }).catch(() => undefined)
        replaceTo(studyUrl.preview(result.chapters[0].chapter_id, result.set_id))
      } else {
        replaceTo(studyUrl.setDetail(result.set_id))
      }
    } catch (err) {
      setError({ title: '没有导入成功', tip: (err as Error).message || '请稍后再试。' })
      setProgress('')
    } finally {
      importing.current = false
    }
  }

  const submit = async () => {
    if (progress) return
    if (!material) {
      setError({ title: '还没有选文件', tip: '先点上面的「选择讲义」选一份资料，或者用示例资料试一试。' })
      return
    }
    await runImport({ material, answer, title, mode, granularity, requirements, extract: scope }, '正在上传并切分目录…')
  }

  /** 一键示例：把内置《水的三态变化》讲义 + 配套答案当成两份文件，走与真实上传完全相同的流程 */
  const trySample = async () => {
    if (progress) return
    const files = buildSampleFiles()
    setMaterial(files.material)
    setAnswer(files.answer)
    setTitle(SAMPLE_TITLE)
    setMode('auto')
    await runImport(
      { material: files.material, answer: files.answer, title: SAMPLE_TITLE, mode: 'auto', extract: 'first' },
      '正在放入示例资料…',
      true,
    )
  }

  const fileSlot = (which: 'material' | 'answer', file: File | null, label: string, hint: string) => (
    <View
      id={which === 'material' ? 'guide-material' : undefined}
      className={`wb-drop zx-press ${file ? 'is-filled' : ''}`}
      onClick={() => (which === 'material' ? materialRef : answerRef).current?.click()}
    >
      <LineIcon name={file ? 'file' : 'upload'} size={22} color='#18191e' />
      <View className='wb-col'>
        <Text className='wb-item-title'>{file ? file.name : label}</Text>
        <Text className='wb-item-meta'>{file ? `${formatSize(file.size)} · 点击更换` : hint}</Text>
      </View>
      {file && which === 'answer' ? (
        <Text className='wb-chip' onClick={(e) => { e.stopPropagation(); setAnswer(null) }}>移除</Text>
      ) : null}
    </View>
  )

  return (
    <View ref={rootRef} className='zx-rpage wb-page'>
      <Crumbs items={[tabParentCrumb()]} />
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-eyebrow'>导入资料</Text>
          <Text className='wb-title'>把要讲出来的东西交给我</Text>
          <Text className='wb-sub'>支持 PDF / Word / Markdown / TXT，单个文件 20MB 以内。</Text>
        </View>
        {isH5 ? (
          <Text className='wb-chip im-guide-btn zx-press' onClick={() => dispatchGuide({ type: 'start' })}>
            怎么用？
          </Text>
        ) : null}
      </View>

      {isH5 ? <UploadFlow id='guide-flow' /> : null}

      {error ? (
        <View className='im-error' role='alert'>
          <LineIcon name='alert' size={22} color='#b2493c' />
          <View className='wb-col'>
            <Text className='im-error-title'>{error.title}</Text>
            <Text className='im-error-tip'>{error.tip}</Text>
          </View>
          <Text className='im-error-close zx-press' onClick={() => setError(null)}>
            知道了
          </Text>
        </View>
      ) : null}

      {!isH5 ? (
        <View className='wb-card'>
          <Text className='wb-sub'>导入资料请在浏览器打开知行快刷（H5）操作。</Text>
        </View>
      ) : (
        <View className='wb-grid is-split'>
          <View className='wb-col'>
            <View id='guide-sample' className='wb-card im-sample'>
              <View className='im-sample-text'>
                <Text className='wb-item-title'>手边没有资料？</Text>
                <Text className='wb-item-meta'>
                  {`用《水的三态变化》试一试：约 ${Math.round(sampleCharCount() / 10) * 10} 字，附配套答案，不耗 AI 次数。`}
                </Text>
              </View>
              <View className={`wb-btn im-sample-btn ${progress ? 'is-disabled is-loading' : ''}`} onClick={() => void trySample()}>
                <Text>用示例资料试一试</Text>
              </View>
            </View>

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
              <View id='guide-hints' className='im-hints'>
                <Text className='im-hints-title'>能放什么文件？</Text>
                <View className='im-kinds'>
                  {FILE_KINDS.map((k) => (
                    <Text key={k.ext} className='im-kind'>
                      {k.ext}
                      <Text className='im-kind-ext'>{k.note}</Text>
                    </Text>
                  ))}
                </View>
                {FILE_HINT_LINES.map((line) => (
                  <Text key={line} className='im-hint-line'>
                    · {line}
                  </Text>
                ))}
              </View>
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

              {progress ? <Text className='wb-sub im-progress'>{progress}</Text> : null}
              <View
                id='guide-start'
                className={`wb-btn is-block ${!material || progress ? 'is-dim' : ''} ${progress ? 'is-disabled is-loading' : ''}`}
                aria-busy={!!progress}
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
      {isH5 && guide.open ? (
        <CoachMarks
          steps={IMPORT_GUIDE_STEPS}
          index={guide.index}
          onNext={nextGuide}
          onPrev={() => dispatchGuide({ type: 'prev' })}
          onSkip={() => closeGuide('skip')}
        />
      ) : null}
    </View>
  )
}
