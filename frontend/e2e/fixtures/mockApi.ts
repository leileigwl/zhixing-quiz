/**
 * E2E 假后端（V4.0 学习工作台）：用 Playwright route 拦截 H5 构建里写死的占位接口地址（CI 构建用 https://api.example.com）。
 * 两套数据：newUser（只有预置《学习方法指南》、无重错）/ withData（有到期重错题、续练草稿）。
 * 数据只用于测试，不代表真实用户。
 */
import type { BrowserContext, Route } from '@playwright/test'
import { SAMPLE_MATERIAL, SAMPLE_TITLE } from '../../src/services/onboarding/sampleMaterial'

export type MockProfile = 'newUser' | 'withData'

export const API_ORIGIN = process.env.E2E_API_ORIGIN || 'https://api.example.com'

/** Taro H5 的 setStorageSync 把值包一层 {data: ...} 再 JSON 序列化 */
export const LOGIN_INIT_SCRIPT = `
  localStorage.setItem('zx_token', JSON.stringify({ data: 'jwt-e2e-mock' }));
  localStorage.setItem('zx_login_email', JSON.stringify({ data: 'e2e@example.com' }));
`

export const HANDOUT =
  '# 第 1 章 为什么不只是看懂\n\n很多人反复看笔记。**这种熟悉感是一种错觉**：看得懂，不等于讲得出。\n\n<script>window.__xss = 1</script>'

const RUBRICS = [
  { id: 'r1', text: '熟悉感是错觉', score: 1 },
  { id: 'r2', text: '看得懂不等于讲得出', score: 1 },
]

const SET = {
  set_id: 'set_guide',
  title: '学习方法指南：为什么用输出式背题法？',
  source_mode: 'starter_guide',
  is_starter: true,
  chapter_count: 2,
  ready_chapters: 1,
  practiced_chapters: 1,
  error_count: 0,
  last_studied_at: null,
  created_at: '2026-11-30T10:00:00',
}

const CHAPTERS = [
  { chapter_id: 'ch1', order_index: 1, title: '第 1 章 为什么不只是看懂', extract_status: 'ready', char_count: 120, question_count: 1, rounds_completed: 0 },
  { chapter_id: 'ch2', order_index: 2, title: '第 2 章 怎么准备资料', extract_status: 'preview', char_count: 90, question_count: 0, rounds_completed: 0 },
]

const QUESTION = { question_uid: 'q1', order_index: 1, stem: '为什么反复看笔记会让人误以为掌握了？' }

function ok(data: unknown) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, message: 'ok', data }) }
}

export interface MockState {
  calls: string[]
  submitted: boolean
  settled: boolean
  /** V4.1：/auth/demo-login 的回应方式（ok / disabled 403 / limited 429） */
  demo?: 'ok' | 'disabled' | 'limited'
  /** V4.1：最近一次 /study/sets/import 上传的文件名 */
  imported?: string[]
  /** V4.1：导入时假装「之前传过」，返回 reused=true 的整本书学习集 */
  reuse?: boolean
  /** V4.1：整本书学习集各章 extract_status（progress 每被轮询一次，extracting 的章节往前走一步） */
  book?: Record<string, string>
  bookTicks?: Record<string, number>
  extractBodies?: unknown[]
  /** V4.1 polish：示例学习集已经在（体验账号预置），导入示例 → reused */
  sampleSeeded?: boolean
  /** V4.2：当前是体验账号（/user/profile、/study/preferences 带 is_demo；PUT 偏好 403/4031） */
  demoUser?: boolean
  /** V4.2：体验账号已结束 → 除登录类接口外一律 401/4015 */
  demoExpired?: boolean
  /** V4.4：体验账号被 403 拦下的导入 / 删除次数 */
  demoForbidden?: number
  /** V4.3 异步批改：交卷后多久（ms）批完；gradeFail=true 时批改失败，直到 /retry */
  gradeMs?: number
  gradeFail?: boolean
  submittedAt?: number
  retried?: number
  /** V4.2：/auth/demo/upgrade 的结果 */
  upgrade?: 'upgraded' | 'existing_account'
  /** V4.2：正式账号有没有邮箱（决定能否开邮件提醒） */
  hasEmail?: boolean
}

const BOOK_TITLES = ['第 1 章 水的三态', '第 2 章 空气', '第 3 章 声音', '第 4 章 光', '第 5 章 电', '第 6 章 磁铁']
const BOOK_IDS = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6']

function initBook(): Record<string, string> {
  return { b1: 'ready', b2: 'preview', b3: 'outlined', b4: 'outlined', b5: 'outlined', b6: 'failed' }
}

function bookDetail(state: MockState) {
  const book = state.book!
  return {
    set_id: 'set_book', title: '整本书：小学科学', source_mode: 'book_mixed', is_starter: false,
    chapter_count: 6, ready_chapters: Object.values(book).filter((v) => v === 'ready').length, error_count: 0,
    last_studied_at: null, created_at: '2026-12-01T00:00:00',
    chapters: BOOK_IDS.map((id, i) => ({
      chapter_id: id, order_index: i + 1, title: BOOK_TITLES[i], extract_status: book[id], char_count: 1200 + i * 10,
      question_count: book[id] === 'ready' || book[id] === 'preview' ? 3 : 0, rounds_completed: 0,
    })),
  }
}

function bookProgress(state: MockState) {
  const book = state.book!
  const ticks = state.bookTicks!
  const counts: Record<string, number> = { done: 0, failed: 0, running: 0, queued: 0, not_started: 0 }
  const chapters = BOOK_IDS.map((id, i) => {
    let st = 'not_started'
    if (book[id] === 'extracting') {
      ticks[id] = (ticks[id] || 0) + 1
      // 第 1 次轮询排队、第 2 次在拆、第 3 次拆好
      if (ticks[id] >= 3) book[id] = 'preview'
      st = book[id] === 'preview' ? 'done' : ticks[id] >= 2 ? 'running' : 'queued'
    } else if (book[id] === 'ready' || book[id] === 'preview') st = 'done'
    else if (book[id] === 'failed') st = 'failed'
    counts[st] += 1
    return { chapter_id: id, order_index: i + 1, title: BOOK_TITLES[i], extract_status: book[id], state: st, error: st === 'failed' ? '解析失败' : null, job_id: null, job_status: null, attempts: 0, max_attempts: 3 }
  })
  return { set_id: 'set_book', total: 6, ...counts, chapters }
}


/**
 * V4.1 示例资料导入后的解析预览：讲义就是内置《水的三态变化》全文，锚点是后端 anchor_service.best_anchor
 * 对这份讲义的真实输出（讲义原句，带 **加粗**）——线上「原文依据」显示星号的问题就是它们。
 */
const WATER_QUESTIONS = [
  { question_uid: 'qw1', order_index: 1, stem: '水有哪三种状态？各举一个例子。', standard_answer: '固态、液态和气态。**固态**的水是冰，液态的水是我们喝的水，气态的水是水蒸气。', source_anchor: '**固态的水**就是冰。', rubrics: [{ id: 'r1', text: '固态，比如冰', score: 1 }, { id: 'r2', text: '液态，比如喝的水', score: 1 }, { id: 'r3', text: '气态，比如水蒸气', score: 1 }] },
  { question_uid: 'qw2', order_index: 2, stem: '蒸发和沸腾有什么不同？', standard_answer: '**蒸发**在任何温度下都会发生，只在水的表面进行；**沸腾**要把水加热到 100℃（通常的大气压下），水的内部和表面同时剧烈地变成水蒸气。', source_anchor: '另一种是**沸腾**，在通常的大气压下，水加热到 100℃ 时，水的内部和表面同时剧烈地变成水蒸气。', rubrics: [{ id: 'r1', text: '**蒸发**在任何温度下都会发生', score: 1 }, { id: 'r2', text: '蒸发只在水的表面进行', score: 1 }, { id: 'r3', text: '沸腾在 100℃ 时发生，内部和表面同时变成水蒸气', score: 1 }] },
  { question_uid: 'qw3', order_index: 3, stem: '烧开水时壶嘴冒出的“白气”是水蒸气吗？为什么？', standard_answer: '不是。水蒸气看不见，“白气”是水蒸气遇冷液化成的小水滴。', source_anchor: '烧开水时壶嘴冒出的“白气”也不是水蒸气，而是水蒸气遇冷液化成的小水滴。', rubrics: [{ id: 'r1', text: '不是水蒸气', score: 1 }, { id: 'r2', text: '水蒸气看不见', score: 1 }, { id: 'r3', text: '是水蒸气遇冷液化成的小水滴', score: 1 }] },
  { question_uid: 'qw4', order_index: 4, stem: '哪些状态变化要吸热？哪些要放热？', standard_answer: '熔化、汽化、升华要吸热；凝固、液化、凝华要放热。', source_anchor: '凝固、液化、凝华要放热。', rubrics: [{ id: 'r1', text: '熔化、汽化、升华要吸热', score: 1 }, { id: 'r2', text: '凝固、液化、凝华要放热', score: 1 }] },
]

const WATER_PREVIEW = {
  chapter_id: 'ch_water', title: SAMPLE_TITLE, extract_status: 'preview', extract_error: null,
  handout_markdown: SAMPLE_MATERIAL,
  questions: WATER_QUESTIONS.slice(0, 2),
  rubric_total: 6,
}

const WATER_SET = {
  set_id: 'set_water', title: SAMPLE_TITLE, source_mode: 'paired', is_starter: false, chapter_count: 1,
  ready_chapters: 1, practiced_chapters: 0, error_count: 0, last_studied_at: null, created_at: '2026-12-01T01:00:00',
}

/** 示例章节一轮复盘：4 道题、2 道进重错（默认展开标准答案 + 原文），页面够长，用来检查底部按钮条不盖字 */
const WATER_REPORT = {
  round_id: 'rd_water', chapter_id: 'ch_water', chapter_title: '水的三态变化', set_id: 'set_water', set_title: SAMPLE_TITLE,
  round_number: 1, mode: 'full', total_score: 6, max_score: 11, wrong_count: 2,
  items: WATER_QUESTIONS.map((q, i) => {
    const wrong = i === 1 || i === 3
    return {
      ...q, user_answer: wrong ? '不太记得了，好像跟温度有关。' : q.standard_answer.replace(/\*\*/g, ''),
      score: wrong ? 1 : q.rubrics.length, max_score: q.rubrics.length, grader: 'llm', auto_wrong: wrong,
      manual_error_flag: false, is_error: wrong,
      rubric_checks: q.rubrics.map((r, j) => ({ ...r, status: wrong && j > 0 ? 'missed' : 'full', missing_hint: wrong && j > 0 ? `要讲到：**${r.text.replace(/\*\*/g, '')}**` : '' })),
    }
  }),
}

export function respond(profile: MockProfile, method: string, url: string, body: string, state: MockState) {
  const withData = profile === 'withData'
  const path = url.includes('/api/v1') ? url.split('/api/v1')[1] : new URL(url).pathname
  const route = path.split('?')[0]
  const json = (status: number, code: number, message: string) => ({ status, contentType: 'application/json', body: JSON.stringify({ code, message, data: null }) })
  if (state.demoExpired && !route.startsWith('/auth/')) return json(401, 4015, '体验时间到了，体验账号已经清除')
  if (route === '/auth/demo/upgrade') {
    if (state.demoExpired) return json(401, 4015, '体验时间到了，体验账号已经清除')
    if (state.upgrade === 'existing_account') {
      return ok({ result: 'existing_account', message: '这个邮箱已经有账号了。体验账号里的学习集不会合并过去。', token: 'jwt-e2e-owner', user: { id: 1, nickname: '老用户', avatar_url: '', total_xp: 0 } })
    }
    state.demoUser = false
    return ok({ result: 'upgraded', message: '注册好了，体验时的学习集和进度都留下了', token: 'jwt-e2e-upgraded', user: { id: 77, nickname: '学习者', avatar_url: '', total_xp: 0 } })
  }
  if (route === '/auth/email/send-code') return ok({ expires_in: 600, resend_after: 60 })
  if (route === '/auth/demo-login') {
    if (state.demo === 'disabled') {
      return { status: 403, contentType: 'application/json', body: JSON.stringify({ code: 4003, message: '体验通道暂未开放，请用邮箱登录', data: null }) }
    }
    if (state.demo === 'limited') {
      return { status: 429, contentType: 'application/json', body: JSON.stringify({ code: 4290, message: '体验账号创建得太频繁了，请 1 小时后再试，或直接用邮箱登录', data: null }) }
    }
    state.demoUser = true
    state.demoExpired = false
    return ok({
      token: 'jwt-e2e-demo',
      user: { id: 77, nickname: '体验访客', avatar_url: '', total_xp: 0, streak_days: 0 },
      demo: { expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(), ttl_hours: 24, llm_daily_limit: 20 },
    })
  }
  // V4.4：体验账号不能导入 / 删除（与后端一致：403 + 4031）
  if (state.demoUser && (route === '/study/sets/import' || (method === 'DELETE' && route.startsWith('/study/sets/')))) {
    state.demoForbidden = (state.demoForbidden || 0) + 1
    return json(403, 4031, '体验账号不能导入资料')
  }
  if (route === '/study/sets/set_book') return ok(bookDetail(state))
  if (route === '/study/sets/set_book/progress') return ok(bookProgress(state))
  if (route === '/study/sets/set_book/extract' && method === 'POST') {
    const parsed = JSON.parse(body || '{}') as { chapter_ids?: string[] }
    state.extractBodies!.push(parsed)
    const ids = parsed.chapter_ids || ['b3', 'b4']
    const queued: Array<{ chapter_id: string; job_id: string; task_id: string }> = []
    const skipped: Array<{ chapter_id: string; reason: string }> = []
    for (const id of ids) {
      if (state.book![id] === 'outlined' || state.book![id] === 'failed') {
        state.book![id] = 'extracting'
        state.bookTicks![id] = 0
        queued.push({ chapter_id: id, job_id: `job_${id}`, task_id: `task_${id}` })
      } else skipped.push({ chapter_id: id, reason: state.book![id] || 'not_found' })
    }
    return ok({ queued, skipped })
  }
  if (route === '/study/sets/import' && state.sampleSeeded) {
    return ok({
      set_id: 'set_water', title: SAMPLE_TITLE, source_mode: 'paired', reused: true,
      chapters: [{ chapter_id: 'ch_water', order_index: 1, title: '水的三态变化', char_count: 600, extract_status: 'ready' }],
      task_ids: [],
    })
  }
  if (route === '/study/sets/set_water') {
    return ok({ ...WATER_SET, chapters: [{ chapter_id: 'ch_water', order_index: 1, title: '水的三态变化', extract_status: 'ready', char_count: 600, question_count: 4, rounds_completed: 1 }] })
  }
  if (route === '/study/rounds/rd_water/report') return ok(WATER_REPORT)
  if (route === '/study/sets/import' && state.reuse) {
    return ok({
      set_id: 'set_book', title: '整本书：小学科学', source_mode: 'book_mixed', reused: true,
      chapters: bookDetail(state).chapters, task_ids: [],
    })
  }
  if (route === '/study/sets/import') {
    return ok({
      set_id: 'set_water', title: '示例：水的三态变化', source_mode: 'paired',
      chapters: [{ chapter_id: 'ch_water', order_index: 1, title: '示例：水的三态变化', char_count: 900, extract_status: 'extracting' }],
      task_ids: ['task_water'],
    })
  }
  if (route === '/study/tasks/task_water') {
    return ok({ task_id: 'task_water', task_type: 'extract_chapter', target_id: 'ch_water', status: 'completed', progress_done: 1, progress_total: 1, stage_message: '已解析出 4 道题，等待确认', error_message: null })
  }
  if (route === '/study/chapters/ch_water/preview') return ok(WATER_PREVIEW)
  if (route === '/auth/email/verify') {
    return ok({ token: 'jwt-e2e-mock', user: { id: 1, nickname: '学习者', avatar_url: '', total_xp: 0 } })
  }
  if (route === '/user/profile') {
    if (method === 'PUT') return ok(null)
    return ok(state.demoUser
      ? { id: 77, nickname: '体验访客', avatar_url: '', total_xp: 0, quiz_count: 0, correct_count: 0, average_accuracy: 0, email: '', is_demo: true, demo_expires_at: '2099-01-01T00:00:00' }
      : { id: 1, nickname: '学习者', avatar_url: '', total_xp: 0, quiz_count: 0, correct_count: 0, average_accuracy: 0, email: state.hasEmail === false ? '' : 'e2e@example.com', is_demo: false, demo_expires_at: null })
  }
  if (route === '/study/sets') {
    return ok({ items: [{ ...SET, error_count: withData ? 1 : 0 }, ...(state.sampleSeeded ? [WATER_SET] : [])] })
  }
  if (route === '/study/sets/set_guide') return ok({ ...SET, chapters: CHAPTERS })
  if (route === '/study/reviews/summary') {
    return ok({
      due: withData && !state.settled ? 1 : 0,
      active: withData ? 1 : 0,
      mastered: 0,
      recent_drafts: withData
        ? [{ round_id: 'rd1', round_number: 1, status: 'draft', chapter_id: 'ch1', chapter_title: CHAPTERS[0].title, set_id: 'set_guide', set_title: SET.title }]
        : [],
    })
  }
  if (route === '/study/preferences') {
    if (method === 'PUT' && state.demoUser) return json(403, 4031, '体验账号不能设置偏好和提醒，用邮箱注册后就可以了')
    return ok({ default_granularity: 'medium', review_reminder_enabled: false, is_demo: !!state.demoUser, reminder_available: !state.demoUser && state.hasEmail !== false })
  }
  if (route === '/study/chapters/ch1') {
    return ok({ chapter_id: 'ch1', set_id: 'set_guide', set_title: SET.title, title: CHAPTERS[0].title, order_index: 1, extract_status: 'ready', handout_markdown: HANDOUT, questions: [{ ...QUESTION, rubric_count: 2 }] })
  }
  if (route === '/study/chapters/ch1/rounds' && method === 'GET') {
    return ok({ items: state.submitted ? [{ round_id: 'rd1', round_number: 1, mode: 'full', status: 'completed', total_score: 1.5, max_score: 2, wrong_count: 0, question_count: 1, completed_at: '2026-11-30T10:05:00' }] : [] })
  }
  if (route === '/study/chapters/ch1/rounds' && method === 'POST') {
    return ok({ round_id: 'rd1', chapter_id: 'ch1', round_number: 1, mode: 'full', status: 'draft', draft: {}, questions: [QUESTION] })
  }
  if (route === '/study/chapters/ch2/preview') {
    return ok({
      chapter_id: 'ch2', title: CHAPTERS[1].title, extract_status: 'preview', extract_error: null,
      handout_markdown: '准备资料时，**讲义加配套答案**效果最稳定。',
      questions: [{ question_uid: 'q9', order_index: 1, stem: '哪种资料组合效果最稳定？', standard_answer: '讲义加配套答案。', source_anchor: '讲义加配套答案', rubrics: [{ id: 'r1', text: '讲义加配套答案', score: 1 }] }],
      rubric_total: 1,
    })
  }
  if (route === '/study/chapters/ch2/preview/confirm') return ok({ chapter_id: 'ch2', extract_status: 'ready', question_count: 1 })
  if (route === '/study/rounds/rd1/draft') return ok({ round_id: 'rd1', saved: 1 })
  if (route === '/study/rounds/rd1/submit') {
    state.submitted = true
    state.submittedAt = Date.now()
    return { ...ok({ round_id: 'rd1', task_id: 'task1', job_id: 'job_rd1', status: 'queued' }), status: 202 }
  }
  if (route === '/study/rounds/rd1/retry') {
    state.gradeFail = false
    state.retried = (state.retried ?? 0) + 1
    state.submittedAt = Date.now()
    return { ...ok({ round_id: 'rd1', task_id: 'task1b', job_id: 'job_rd1', status: 'queued' }), status: 202 }
  }
  const statusMatch = route.match(/^\/study\/rounds\/([^/]+)\/status$/)
  if (statusMatch) {
    const rid = statusMatch[1]
    const base = { round_id: rid, chapter_id: rid === 'rd_water' ? 'ch_water' : 'ch1', chapter_title: rid === 'rd_water' ? '水的三态变化' : CHAPTERS[0].title, set_id: rid === 'rd_water' ? 'set_water' : 'set_guide', set_title: rid === 'rd_water' ? SAMPLE_TITLE : SET.title, round_number: 1, progress_total: 1, stage_message: '', error_message: '' }
    if (rid === 'rd1' && state.submittedAt) {
      if (state.gradeFail) return ok({ ...base, status: 'failed', phase: 'failed', progress_done: 0, error_message: '模型暂时不可用' })
      const elapsed = Date.now() - state.submittedAt
      if (elapsed < (state.gradeMs ?? 0)) {
        const phase = elapsed < 400 ? 'queued' : 'grading'
        return ok({ ...base, status: 'grading', phase, progress_done: 0 })
      }
    }
    return ok({ ...base, status: 'completed', phase: 'done', progress_done: 1 })
  }
  if (route === '/study/tasks/task1') {
    return ok({ task_id: 'task1', task_type: 'grade_round', target_id: 'rd1', status: 'completed', progress_done: 1, progress_total: 1, stage_message: '批改完成', error_message: null })
  }
  if (route === '/study/rounds/rd1/report') {
    return ok({
      round_id: 'rd1', chapter_id: 'ch1', chapter_title: CHAPTERS[0].title, set_id: 'set_guide', set_title: SET.title,
      round_number: 1, mode: 'full', total_score: 1.5, max_score: 2, wrong_count: 0,
      items: [{
        ...QUESTION, standard_answer: '熟悉感是错觉；看得懂不等于讲得出。', source_anchor: '这种熟悉感是一种错觉', rubrics: RUBRICS,
        user_answer: '熟悉不代表会', score: 1.5, max_score: 2, grader: 'llm', auto_wrong: false, manual_error_flag: false, is_error: false,
        rubric_checks: [{ ...RUBRICS[0], status: 'full', missing_hint: '' }, { ...RUBRICS[1], status: 'partial', missing_hint: '没讲清“讲得出”' }],
      }],
    })
  }
  if (route === '/study/rounds/rd1/answers/q1/flag') return ok({ question_uid: 'q1', manual_error_flag: true, is_error: true })
  if (route === '/study/reviews/due') {
    return ok(withData && !state.settled
      ? { count: 1, items: [{ ...QUESTION, chapter_id: 'ch1', chapter_title: CHAPTERS[0].title, set_id: 'set_guide', set_title: SET.title, next_review_at: '2026-11-30T08:00:00', repetition: 0 }] }
      : { count: 0, items: [] })
  }
  if (route === '/study/reviews/q1/grade-and-settle') {
    if (body.includes('"rating"')) {
      state.settled = true
      return ok({ question_uid: 'q1', settled: true, rating: 'good', status: 'active', interval_days: 1 })
    }
    return ok({
      question_uid: 'q1', graded: true, grader: 'llm', score: 2, max_score: 2, ratio: 1, suggested_rating: 'good',
      rubric_checks: RUBRICS.map((r) => ({ ...r, status: 'full', missing_hint: '' })),
      standard_answer: '熟悉感是错觉；看得懂不等于讲得出。', source_anchor: '这种熟悉感是一种错觉',
    })
  }
  return ok({})
}

/** 给 context 装上假后端；返回请求记录（"METHOD /path"） */
export async function installMockApi(
  ctx: BrowserContext,
  profile: MockProfile,
  opts: {
    demo?: MockState['demo']; reuse?: boolean; sampleSeeded?: boolean; onState?: (s: MockState) => void
    demoUser?: boolean; demoExpired?: boolean; upgrade?: MockState['upgrade']; hasEmail?: boolean
    gradeMs?: number; gradeFail?: boolean
  } = {},
): Promise<string[]> {
  const state: MockState = {
    calls: [], submitted: false, settled: false, demo: opts.demo ?? 'ok', imported: [], reuse: opts.reuse ?? false,
    sampleSeeded: opts.sampleSeeded ?? false, book: initBook(), bookTicks: {}, extractBodies: [],
    demoUser: opts.demoUser ?? false, demoExpired: opts.demoExpired ?? false, upgrade: opts.upgrade ?? 'upgraded', hasEmail: opts.hasEmail,
    gradeMs: opts.gradeMs ?? 0, gradeFail: opts.gradeFail ?? false,
  }
  opts.onState?.(state)
  await ctx.route(`${API_ORIGIN}/**`, async (route: Route) => {
    const req = route.request()
    if (req.url().includes('/static/')) {
      await route.fulfill({ status: 404, body: '' })
      return
    }
    state.calls.push(`${req.method()} ${req.url().split('/api/v1')[1] ?? req.url()}`)
    if (req.url().includes('/study/sets/import')) {
      const raw = req.postDataBuffer()?.toString('utf8') || ''
      state.imported = Array.from(raw.matchAll(/filename="([^"]+)"/g)).map((m) => m[1])
    }
    await route.fulfill(respond(profile, req.method(), req.url(), req.postData() || '', state))
  })
  return state.calls
}
