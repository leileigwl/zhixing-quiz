import { useCallback, useState } from 'react'
import { Input, Text, Textarea, View } from '@tarojs/components'
import { useDidShow } from '@tarojs/taro'
import { waitForLogin } from '../../services/api'
import { confirmPreview, extractChapter, getPreview, pollStudyTask, savePreview } from '../../services/study/studyApi'
import { usePageParam, replaceTo, studyUrl } from '../../services/study/routes'
import { GRANULARITY_LABEL } from '../../services/study/reviewModel'
import {
  addRubric,
  chapterTotals,
  cleanEdits,
  patchQuestion,
  patchRubric,
  removeQuestion,
  removeRubric,
  toEditable,
  totalScore,
  validateEdits,
  type EditableQuestion,
} from '../../services/study/previewEdit'
import type { ChapterPreview, Granularity } from '../../services/study/types'
import MarkdownView from '../../components/workbench/MarkdownView'
import IcpFooter from '../../components/IcpFooter'
import InlineText from '../../components/workbench/InlineText'
import { usePageEnter } from '../../components/motion'
import { SkelCard, SkelLine } from '../../components/Skeleton'
import { useSubmitLock } from '../../hooks/useSubmitLock'
import Crumbs from '../../components/workbench/Crumbs'

/** 解析预览确认（Aha moment）：看清系统从资料里抽出了哪些题、采分点与原文锚点，可直接改，确认后入库开练 */
export default function PreviewPage() {
  const chapterId = usePageParam('chapterId')
  const setId = usePageParam('setId')
  const [preview, setPreview] = useState<ChapterPreview | null>(null)
  const [edits, setEdits] = useState<EditableQuestion[]>([])
  const [dirty, setDirty] = useState(false)
  const [focusAnchor, setFocusAnchor] = useState('')
  const [granularity, setGranularity] = useState<Granularity>('medium')
  const [requirements, setRequirements] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const rootRef = usePageEnter<HTMLDivElement>(preview !== null || !!error)
  const lock = useSubmitLock()

  const load = useCallback(async () => {
    await waitForLogin()
    try {
      const data = await getPreview(chapterId)
      setPreview(data)
      setEdits(toEditable(data.questions))
      setDirty(false)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [chapterId])

  useDidShow(() => void load())

  const update = (next: EditableQuestion[]) => {
    setEdits(next)
    setDirty(true)
  }

  const reExtract = async () => {
    setBusy('重新解析中…')
    setError('')
    try {
      const { task_id } = await extractChapter(chapterId, { granularity, requirements })
      await pollStudyTask(task_id, { onProgress: (t) => setBusy(t.stage_message || '解析中…') })
      await load()
    } catch (err) {
      setError((err as Error).message)
      await load()
    } finally {
      setBusy('')
    }
  }

  const confirm = async () => {
    const problem = validateEdits(edits)
    if (problem) {
      setError(problem)
      return
    }
    setBusy('保存中…')
    try {
      if (dirty) await savePreview(chapterId, cleanEdits(edits))
      else await confirmPreview(chapterId)
      replaceTo(studyUrl.chapter(chapterId))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy('')
    }
  }

  const status = preview?.extract_status
  const totals = chapterTotals(edits)

  return (
    <View ref={rootRef} className='zx-rpage wb-page'>
      <Crumbs
        items={[
          { label: '学习集', url: studyUrl.sets(), tab: true },
          ...(setId ? [{ label: '学习集目录', url: studyUrl.setDetail(setId) }] : []),
        ]}
      />
      <View className='wb-head'>
        <View className='wb-col'>
          <Text className='wb-eyebrow'>解析预览</Text>
          {preview ? (
            <Text className='wb-title'>{preview.title}</Text>
          ) : error ? (
            <Text className='wb-title'>解析预览</Text>
          ) : (
            <View role='status' aria-label='正在加载'>
              <SkelLine width='58%' size='title' />
              <SkelLine width='86%' size='sm' />
            </View>
          )}
          {status === 'preview' || status === 'ready' ? (
            <Text className='wb-sub'>{`从你的资料里抽出 ${totals.questions} 道题、${totals.points} 个采分点，满分 ${totals.points} 分（每个采分点 1 分）。不对就直接改。`}</Text>
          ) : null}
        </View>
      </View>

      {!preview && !error ? (
        <>
          <SkelCard lines={4} tag />
          <SkelCard lines={4} tag />
        </>
      ) : null}

      {status === 'failed' || status === 'outlined' ? (
        <View className='wb-card'>
          <Text className='wb-item-title'>{status === 'failed' ? '这一章没解析成功' : '这一章还没拆题'}</Text>
          {preview?.extract_error ? <Text className='wb-toast-line'>{preview.extract_error}</Text> : null}
          <Text className='wb-field-label'>拆题颗粒度</Text>
          <View className='wb-segment'>
            {(Object.keys(GRANULARITY_LABEL) as Granularity[]).map((g) => (
              <View key={g} className={`wb-seg-item ${granularity === g ? 'is-active' : ''}`} onClick={() => setGranularity(g)}>
                <Text>{GRANULARITY_LABEL[g].split(' · ')[0]}</Text>
              </View>
            ))}
          </View>
          <Text className='wb-field-label'>补充要求（可选）</Text>
          <Textarea className='wb-textarea' value={requirements} maxlength={300} onInput={(e) => setRequirements(e.detail.value)} />
          <View
            className={`wb-btn is-block ${busy ? 'is-disabled is-loading' : ''}`}
            style={{ marginTop: '16px' }}
            aria-busy={!!busy}
            onClick={() => {
              if (!busy) void lock(reExtract)
            }}
          >
            <Text>{busy || '重新解析'}</Text>
          </View>
        </View>
      ) : null}

      {status === 'extracting' ? (
        <View className='wb-card'>
          <Text className='wb-sub'>AI 正在解析这一章，通常十几秒。</Text>
          <View className='wb-btn is-ghost is-small' style={{ marginTop: '12px' }} onClick={() => void load()}>
            <Text>刷新</Text>
          </View>
        </View>
      ) : null}

      {status === 'preview' || status === 'ready' ? (
        <View className='wb-grid is-split'>
          <View className='wb-col'>
            {edits.map((q, qi) => (
              <View key={q.question_uid || qi} className='wb-card'>
                <View className='wb-row'>
                  <Text className='wb-chip is-brand'>{`第 ${qi + 1} 题 · ${totalScore(q)} 分`}</Text>
                  <Text className='wb-chip is-warn zx-press' onClick={() => update(removeQuestion(edits, qi))}>删除</Text>
                </View>
                <Text className='wb-field-label'>题干</Text>
                <Textarea className='wb-textarea' autoHeight value={q.stem} maxlength={2000} onInput={(e) => update(patchQuestion(edits, qi, { stem: e.detail.value }))} />
                <Text className='wb-field-label'>采分点（每个 1 分）</Text>
                {q.rubrics.map((r, ri) => (
                  <View key={ri} className='wb-row' style={{ marginBottom: '10px' }}>
                    <Input className='wb-input' value={r.text} onInput={(e) => update(patchRubric(edits, qi, ri, { text: e.detail.value }))} />
                    <Text className='wb-chip zx-press' onClick={() => update(removeRubric(edits, qi, ri))}>✕</Text>
                  </View>
                ))}
                <Text className='wb-chip is-brand zx-press' onClick={() => update(addRubric(edits, qi))}>+ 采分点</Text>
                <Text className='wb-field-label'>标准答案</Text>
                <Textarea className='wb-textarea' autoHeight value={q.standard_answer} maxlength={20000} onInput={(e) => update(patchQuestion(edits, qi, { standard_answer: e.detail.value }))} />
                {q.source_anchor ? (
                  <View className='wb-row zx-press' style={{ marginTop: '12px' }} onClick={() => setFocusAnchor(q.source_anchor)}>
                    <Text className='wb-item-meta pv-anchor'>
                      {'原文依据：'}
                      <InlineText text={q.source_anchor} />
                    </Text>
                    <Text className='wb-chip is-butter'>定位</Text>
                  </View>
                ) : null}
              </View>
            ))}
          </View>
          <View className='wb-col wb-sticky-col'>
            <View className='wb-card'>
              <Text className='wb-eyebrow'>讲义原文（黄色为当前题的锚点）</Text>
              <MarkdownView source={preview?.handout_markdown || ''} highlight={focusAnchor || undefined} />
            </View>
          </View>
        </View>
      ) : null}

      {error ? <Text className='wb-toast-line'>{error}</Text> : null}
      {status === 'preview' || status === 'ready' ? (
        <View className='wb-sticky-bar'>
          <View
            className={`wb-btn is-block ${busy ? 'is-disabled is-loading' : ''}`}
            aria-busy={!!busy}
            onClick={() => {
              if (!busy) void lock(confirm)
            }}
          >
            <Text>{busy || (status === 'ready' ? '保存修改' : '确认入库，开始学习')}</Text>
          </View>
        </View>
      ) : null}
      <IcpFooter />
    </View>
  )
}
