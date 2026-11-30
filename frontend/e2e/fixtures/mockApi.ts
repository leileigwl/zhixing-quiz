/**
 * E2E 假后端（V4.0 学习工作台）：用 Playwright route 拦截 H5 构建里写死的占位接口地址（CI 构建用 https://api.example.com）。
 * 两套数据：newUser（只有预置《学习方法指南》、无重错）/ withData（有到期重错题、续练草稿）。
 * 数据只用于测试，不代表真实用户。
 */
import type { BrowserContext, Route } from '@playwright/test'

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
}

export function respond(profile: MockProfile, method: string, url: string, body: string, state: MockState) {
  const withData = profile === 'withData'
  const path = url.includes('/api/v1') ? url.split('/api/v1')[1] : new URL(url).pathname
  const route = path.split('?')[0]
  if (route === '/auth/email/send-code') return ok({ expires_in: 600, resend_after: 60 })
  if (route === '/auth/email/verify') {
    return ok({ token: 'jwt-e2e-mock', user: { id: 1, nickname: '学习者', avatar_url: '', total_xp: 0 } })
  }
  if (route === '/user/profile') {
    return ok(method === 'PUT' ? null : { id: 1, nickname: '学习者', avatar_url: '', total_xp: 0, quiz_count: 0, correct_count: 0, average_accuracy: 0 })
  }
  if (route === '/study/sets') return ok({ items: [{ ...SET, error_count: withData ? 1 : 0 }] })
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
  if (route === '/study/preferences') return ok({ default_granularity: 'medium', review_reminder_enabled: false })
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
      questions: [{ question_uid: 'q9', order_index: 1, stem: '哪种资料组合效果最稳定？', standard_answer: '讲义加配套答案。', source_anchor: '讲义加配套答案', rubrics: [{ id: 'r1', text: '讲义加配套答案', score: 2 }] }],
      rubric_total: 1,
    })
  }
  if (route === '/study/chapters/ch2/preview/confirm') return ok({ chapter_id: 'ch2', extract_status: 'ready', question_count: 1 })
  if (route === '/study/rounds/rd1/draft') return ok({ round_id: 'rd1', saved: 1 })
  if (route === '/study/rounds/rd1/submit') {
    state.submitted = true
    return ok({ round_id: 'rd1', task_id: 'task1', status: 'grading' })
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
export async function installMockApi(ctx: BrowserContext, profile: MockProfile): Promise<string[]> {
  const state: MockState = { calls: [], submitted: false, settled: false }
  await ctx.route(`${API_ORIGIN}/**`, async (route: Route) => {
    const req = route.request()
    if (req.url().includes('/static/')) {
      await route.fulfill({ status: 404, body: '' })
      return
    }
    state.calls.push(`${req.method()} ${req.url().split('/api/v1')[1] ?? req.url()}`)
    await route.fulfill(respond(profile, req.method(), req.url(), req.postData() || '', state))
  })
  return state.calls
}
