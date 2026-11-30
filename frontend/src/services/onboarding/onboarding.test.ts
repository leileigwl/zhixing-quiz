import Taro from '@tarojs/taro'
import { describe, expect, it, vi } from 'vitest'
import { KB_MAX_FILE_SIZE } from '../knowledgeUpload'
import { checkFileFriendly, formatSize, friendlyHttpError } from './fileHints'
import {
  IMPORT_GUIDE_KEY,
  IMPORT_GUIDE_STEPS,
  guideReducer,
  hasSeenGuide,
  markGuideSeen,
  padRect,
  placeTip,
} from './importGuide'
import { SAMPLE_ANSWER, SAMPLE_MATERIAL, SAMPLE_TITLE, buildSampleFiles, sampleCharCount } from './sampleMaterial'

describe('checkFileFriendly：小学生能看懂的报错', () => {
  it.each(['课文.pdf', '笔记.DOCX', 'a.md', 'b.txt'])('接受 %s', (name) => {
    expect(checkFileFriendly(name, 10)).toMatchObject({ ok: true })
  })

  it('类型不对：说清楚是什么、怎么办', () => {
    const r = checkFileFriendly('作业.ppt', 10)
    expect(r).toMatchObject({ ok: false, kind: 'badType', title: '这个文件打不开（.ppt）' })
    expect(r.ok === false && r.tip).toContain('另存为 PDF')
    expect(checkFileFriendly('老文件.doc', 10)).toMatchObject({ kind: 'badType' })
    expect((checkFileFriendly('老文件.doc', 10) as { tip: string }).tip).toContain('.docx')
    expect((checkFileFriendly('照片.JPG', 10) as { tip: string }).tip).toContain('照片里的字')
    expect(checkFileFriendly('没有扩展名', 10)).toMatchObject({ kind: 'badType', title: '这个文件打不开' })
  })

  it('空文件与太大的文件', () => {
    expect(checkFileFriendly('a.txt', 0)).toMatchObject({ ok: false, kind: 'empty', title: '这个文件是空的' })
    const big = checkFileFriendly('a.pdf', KB_MAX_FILE_SIZE + 1024 * 1024)
    expect(big).toMatchObject({ ok: false, kind: 'tooLarge', title: '文件太大了（21.0MB）' })
    expect(checkFileFriendly('a.pdf', KB_MAX_FILE_SIZE)).toMatchObject({ ok: true })
    // V4.1 上限从 10MB 提到 20MB：15MB 的书可以放进来
    expect(checkFileFriendly('书.pdf', 15 * 1024 * 1024)).toMatchObject({ ok: true })
    expect(KB_MAX_FILE_SIZE).toBe(20 * 1024 * 1024)
  })

  it('formatSize / friendlyHttpError', () => {
    expect(formatSize(100)).toBe('1KB')
    expect(formatSize(2048)).toBe('2KB')
    expect(formatSize(3 * 1024 * 1024)).toBe('3.0MB')
    expect(friendlyHttpError(413)).toContain('20MB')
    expect(friendlyHttpError(429)).toContain('等一分钟')
    expect(friendlyHttpError(502)).toContain('服务器')
    expect(friendlyHttpError(400)).toContain('没有成功')
  })
})

describe('导入页新手引导', () => {
  it('5 步，每步都有目标、标题和说明', () => {
    expect(IMPORT_GUIDE_STEPS.map((s) => s.target)).toEqual([
      'guide-flow',
      'guide-material',
      'guide-hints',
      'guide-sample',
      'guide-start',
    ])
    IMPORT_GUIDE_STEPS.forEach((s) => {
      expect(s.title.length).toBeGreaterThan(0)
      expect(s.body.length).toBeLessThan(60)
    })
  })

  it('reducer：开始 / 下一步 / 上一步 / 最后一步结束 / 跳过', () => {
    let s = guideReducer({ open: false, index: 0 }, { type: 'start' })
    expect(s).toEqual({ open: true, index: 0 })
    s = guideReducer(s, { type: 'prev' })
    expect(s.index).toBe(0)
    s = guideReducer(s, { type: 'next' }, 3)
    s = guideReducer(s, { type: 'next' }, 3)
    expect(s).toEqual({ open: true, index: 2 })
    s = guideReducer(s, { type: 'prev' }, 3)
    expect(s.index).toBe(1)
    s = guideReducer({ open: true, index: 2 }, { type: 'next' }, 3)
    expect(s).toEqual({ open: false, index: 0 })
    expect(guideReducer({ open: true, index: 1 }, { type: 'skip' })).toEqual({ open: false, index: 0 })
    expect(guideReducer({ open: true, index: 1 }, { type: 'finish' })).toEqual({ open: false, index: 0 })
    expect(guideReducer({ open: true, index: 1 }, { type: 'noop' } as never)).toEqual({ open: true, index: 1 })
  })

  it('看过就记住', () => {
    expect(hasSeenGuide()).toBe(false)
    markGuideSeen()
    expect(hasSeenGuide()).toBe(true)
    expect(Taro.getStorageSync(IMPORT_GUIDE_KEY)).toBe(1)
  })

  it('存储不可用时不报错', () => {
    vi.mocked(Taro.getStorageSync).mockImplementationOnce(() => {
      throw new Error('denied')
    })
    expect(hasSeenGuide()).toBe(false)
    vi.mocked(Taro.setStorageSync).mockImplementationOnce(() => {
      throw new Error('denied')
    })
    expect(() => markGuideSeen()).not.toThrow()
  })

  it('placeTip：下面放得下放下面，否则上面，都不行贴底；水平方向不出屏', () => {
    const vp = { width: 390, height: 844 }
    const below = placeTip({ top: 100, left: 20, width: 350, height: 80 }, vp, 180)
    expect(below).toMatchObject({ side: 'below', top: 194, width: 340 })
    expect(below.left).toBeGreaterThanOrEqual(12)
    expect(below.left + below.width).toBeLessThanOrEqual(378)
    expect(placeTip({ top: 700, left: 20, width: 100, height: 80 }, vp, 180)).toMatchObject({ side: 'above', top: 506 })
    const inside = placeTip({ top: 10, left: 0, width: 390, height: 820 }, vp, 180)
    expect(inside).toMatchObject({ side: 'inside', top: 652 })
    // 目标贴在右边：气泡左移到屏幕内
    const right = placeTip({ top: 100, left: 360, width: 20, height: 20 }, { width: 1280, height: 800 }, 150)
    expect(right.left + right.width).toBeLessThanOrEqual(1280 - 12)
  })

  it('padRect：外扩并裁到视口内', () => {
    expect(padRect({ top: 100, left: 50, width: 200, height: 40 }, { width: 390, height: 844 })).toEqual({
      top: 94,
      left: 44,
      width: 212,
      height: 52,
    })
    const clipped = padRect({ top: -20, left: -10, width: 500, height: 2000 }, { width: 390, height: 844 })
    expect(clipped).toEqual({ top: 4, left: 4, width: 382, height: 836 })
  })
})

describe('示例资料《水的三态变化》', () => {
  it('约 600 字，覆盖三态与六种物态变化，配套答案有 4 道「问 / 答 / 采分点」', () => {
    const n = sampleCharCount()
    expect(n).toBeGreaterThanOrEqual(500)
    expect(n).toBeLessThanOrEqual(700)
    for (const k of ['固态', '液态', '气态', '熔化', '凝固', '汽化', '液化', '升华', '凝华', '0℃', '100℃']) {
      expect(SAMPLE_MATERIAL).toContain(k)
    }
    expect(SAMPLE_ANSWER.match(/^问：/gm)).toHaveLength(4)
    expect(SAMPLE_ANSWER.match(/^采分点：/gm)).toHaveLength(4)
    expect(SAMPLE_TITLE).toBe('示例：水的三态变化')
  })

  it('buildSampleFiles 生成两份 .md 文件，内容就是示例原文', async () => {
    const { material, answer } = buildSampleFiles()
    expect(material.name).toBe('水的三态变化.md')
    expect(answer.name).toBe('水的三态变化-配套答案.md')
    const read = (f: File) =>
      new Promise<string>((resolve) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result))
        r.readAsText(f)
      })
    expect(await read(material)).toBe(SAMPLE_MATERIAL)
    expect(await read(answer)).toBe(SAMPLE_ANSWER)
    expect(material.type).toBe('text/markdown')
    expect(checkFileFriendly(material.name, material.size)).toMatchObject({ ok: true })
  })
})
