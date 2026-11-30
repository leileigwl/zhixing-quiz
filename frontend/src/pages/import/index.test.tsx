import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Taro from '@tarojs/taro'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IMPORT_GUIDE_KEY, IMPORT_GUIDE_STEPS } from '../../services/onboarding/importGuide'
import { SAMPLE_TITLE } from '../../services/onboarding/sampleMaterial'

const importSet = vi.fn()
const pollStudyTask = vi.fn()
vi.mock('../../services/study/studyApi', () => ({
  importSet: (...a: unknown[]) => importSet(...a),
  pollStudyTask: (...a: unknown[]) => pollStudyTask(...a),
}))

// 动态导入：确保拿到的是 mock 过的 studyApi
async function renderPage() {
  const { default: ImportPage } = await import('./index')
  return render(<ImportPage />)
}

function pickFile(container: HTMLElement, which: 0 | 1, file: File) {
  const input = container.querySelectorAll('input[type="file"]')[which] as HTMLInputElement
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  fireEvent.change(input)
}

describe('导入页（V4.1 上传引导）', () => {
  beforeEach(() => {
    importSet.mockReset()
    pollStudyTask.mockReset()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('显示 5 步流程图、文件类型与大小提示、示例资料入口', async () => {
    Taro.setStorageSync(IMPORT_GUIDE_KEY, 1)
    const { container } = await renderPage()
    const steps = container.querySelectorAll('.uf-step')
    expect(Array.from(steps).map((s) => s.querySelector('.uf-step-title')?.textContent)).toEqual([
      '选文件',
      '机器拆成题',
      '你闭卷回答',
      'AI 打分',
      '到点复习',
    ])
    expect(container.querySelectorAll('.uf-arrow')).toHaveLength(4)
    expect(container.querySelector('#guide-hints')?.textContent).toContain('20MB')
    expect(Array.from(container.querySelectorAll('.im-kind')).map((k) => k.firstChild?.textContent)).toEqual([
      'PDF',
      'Word',
      'Markdown',
      '文本',
    ])
    expect(screen.getByText('用示例资料试一试')).toBeTruthy()
    // 已看过引导：不自动弹出
    expect(container.querySelector('.cm-root')).toBeNull()
  })

  it('第一次进入自动打开引导：下一步 / 上一步 / 走完记住；「怎么用？」可以重看', async () => {
    vi.useFakeTimers()
    const { container } = await renderPage()
    expect(container.querySelector('.cm-root')).toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    const tipTitle = () => container.querySelector('.cm-tip-title')?.textContent
    const count = () => container.querySelector('.cm-count')?.textContent
    expect(tipTitle()).toBe(IMPORT_GUIDE_STEPS[0].title)
    expect(count()).toBe(`1 / ${IMPORT_GUIDE_STEPS.length}`)
    expect(screen.queryByText('上一步')).toBeNull()
    fireEvent.click(screen.getByText('下一步'))
    expect(tipTitle()).toBe(IMPORT_GUIDE_STEPS[1].title)
    fireEvent.click(screen.getByText('上一步'))
    expect(tipTitle()).toBe(IMPORT_GUIDE_STEPS[0].title)
    for (let i = 1; i < IMPORT_GUIDE_STEPS.length; i += 1) fireEvent.click(screen.getByText('下一步'))
    expect(tipTitle()).toBe(IMPORT_GUIDE_STEPS[IMPORT_GUIDE_STEPS.length - 1].title)
    fireEvent.click(screen.getByText('知道了'))
    expect(container.querySelector('.cm-root')).toBeNull()
    expect(Taro.getStorageSync(IMPORT_GUIDE_KEY)).toBe(1)

    fireEvent.click(screen.getByText('怎么用？'))
    expect(tipTitle()).toBe(IMPORT_GUIDE_STEPS[0].title)
    // 键盘：→ 下一步，← 上一步，Esc 跳过
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(count()).toBe(`2 / ${IMPORT_GUIDE_STEPS.length}`)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(count()).toBe(`1 / ${IMPORT_GUIDE_STEPS.length}`)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.cm-root')).toBeNull()
  })

  it('跳过引导后不再自动弹出', async () => {
    vi.useFakeTimers()
    const first = await renderPage()
    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    fireEvent.click(screen.getByText('跳过'))
    expect(first.container.querySelector('.cm-root')).toBeNull()
    cleanup()
    const second = await renderPage()
    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    expect(second.container.querySelector('.cm-root')).toBeNull()
  })

  it('选错文件给友好提示：类型不对 / 太大 / 空文件；能关掉', async () => {
    Taro.setStorageSync(IMPORT_GUIDE_KEY, 1)
    const { container } = await renderPage()
    pickFile(container, 0, new File(['x'], '作业.pptx'))
    expect(screen.getByRole('alert').textContent).toContain('这个文件打不开（.pptx）')
    expect(screen.getByRole('alert').textContent).toContain('另存为 PDF')

    const big = new File(['x'], '大书.pdf')
    Object.defineProperty(big, 'size', { value: 22 * 1024 * 1024 })
    pickFile(container, 0, big)
    expect(screen.getByRole('alert').textContent).toContain('文件太大了（22.0MB）')

    pickFile(container, 1, new File([], '空.txt'))
    expect(screen.getByRole('alert').textContent).toContain('这个文件是空的')

    fireEvent.click(screen.getByText('知道了'))
    expect(screen.queryByRole('alert')).toBeNull()

    // 没选文件就点开始解析：提示先选文件，不发请求
    fireEvent.click(screen.getByText('开始解析'))
    expect(screen.getByRole('alert').textContent).toContain('还没有选文件')
    expect(importSet).not.toHaveBeenCalled()

    // 选对文件后报错消失
    pickFile(container, 0, new File(['正文'], '课文.md'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('课文.md')).toBeTruthy()
  })

  it('「用示例资料试一试」上传讲义 + 配套答案并跳到解析预览', async () => {
    Taro.setStorageSync(IMPORT_GUIDE_KEY, 1)
    importSet.mockResolvedValue({
      set_id: 'set_w',
      title: SAMPLE_TITLE,
      source_mode: 'paired',
      chapters: [{ chapter_id: 'ch_w', order_index: 1, title: SAMPLE_TITLE, char_count: 900, extract_status: 'extracting' }],
      task_ids: ['task_w'],
    })
    pollStudyTask.mockResolvedValue({ status: 'completed' })
    await renderPage()
    fireEvent.click(screen.getByText('用示例资料试一试'))
    await waitFor(() => expect(Taro.redirectTo).toHaveBeenCalledWith({ url: '/pages/preview/index?chapterId=ch_w&setId=set_w' }))
    const params = importSet.mock.calls[0][0]
    expect(params.title).toBe(SAMPLE_TITLE)
    expect(params.material.name).toBe('水的三态变化.md')
    expect(params.answer.name).toBe('水的三态变化-配套答案.md')
    expect(pollStudyTask).toHaveBeenCalledWith('task_w', expect.any(Object))
  })

  it('同一份资料之前传过（reused）：提示「已直接打开」并去学习集详情', async () => {
    Taro.setStorageSync(IMPORT_GUIDE_KEY, 1)
    importSet.mockResolvedValue({
      set_id: 'set_old', title: '课文', source_mode: 'book_mixed', reused: true,
      chapters: [{ chapter_id: 'c1', order_index: 1, title: '第一章', char_count: 10, extract_status: 'ready' }],
      task_ids: [],
    })
    const { container } = await renderPage()
    pickFile(container, 0, new File(['正文'], '课文.md'))
    fireEvent.click(screen.getByText('开始解析'))
    await waitFor(() => expect(Taro.redirectTo).toHaveBeenCalledWith({ url: '/pages/set-detail/index?setId=set_old&reused=1' }))
    expect(Taro.showToast).toHaveBeenCalledWith({ title: '这份资料之前传过，已直接打开', icon: 'none', duration: 2500 })
    expect(pollStudyTask).not.toHaveBeenCalled()
  })

  it('示例已经在学习集里（reused）：提示「示例已经在你的学习集里，直接打开」，连点也只导入一次', async () => {
    Taro.setStorageSync(IMPORT_GUIDE_KEY, 1)
    let resolve: (v: unknown) => void = () => undefined
    importSet.mockImplementation(() => new Promise((r) => (resolve = r)))
    await renderPage()
    const btn = screen.getByText('用示例资料试一试')
    fireEvent.click(btn)
    fireEvent.click(btn)
    await act(async () => {
      resolve({
        set_id: 'set_seeded', title: SAMPLE_TITLE, source_mode: 'paired', reused: true,
        chapters: [{ chapter_id: 'ch_s', order_index: 1, title: '水的三态变化', char_count: 900, extract_status: 'ready' }],
        task_ids: [],
      })
    })
    await waitFor(() => expect(Taro.redirectTo).toHaveBeenCalledWith({ url: '/pages/set-detail/index?setId=set_seeded&reused=sample' }))
    expect(Taro.showToast).toHaveBeenCalledWith({ title: '示例已经在你的学习集里，直接打开', icon: 'none', duration: 2500 })
    expect(importSet).toHaveBeenCalledTimes(1)
    expect(pollStudyTask).not.toHaveBeenCalled()
  })

  it('导入失败时显示后端给的原因', async () => {
    Taro.setStorageSync(IMPORT_GUIDE_KEY, 1)
    importSet.mockRejectedValue(new Error('文件太大了：一个文件最多 20MB，可以分成几份再放进来。'))
    const { container } = await renderPage()
    pickFile(container, 0, new File(['正文'], '课文.md'))
    fireEvent.click(screen.getByText('开始解析'))
    expect((await screen.findByRole('alert')).textContent).toContain('没有导入成功')
    expect(screen.getByRole('alert').textContent).toContain('最多 20MB')
    expect(screen.getByText('开始解析')).toBeTruthy()
  })
})
