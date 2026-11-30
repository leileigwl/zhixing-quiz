/** V4.0 学习工作台前后端契约（对应 backend/app/models/study.py 与 /api/v1/study/*）。 */

export type Granularity = 'coarse' | 'medium' | 'fine'
export type ExtractMode = 'auto' | 'extract' | 'generate'
export type ExtractStatus = 'outlined' | 'extracting' | 'preview' | 'ready' | 'failed'
export type CheckStatus = 'full' | 'partial' | 'missed'
export type ReviewRating = 'again' | 'hard' | 'good'
export type RoundMode = 'full' | 'errors_only'
export type SourceMode = 'single_article' | 'book_mixed' | 'paired' | 'starter_guide'

export interface Rubric {
  id: string
  text: string
  score: number
  source_quote?: string
}

export interface LearningSetItem {
  set_id: string
  title: string
  source_mode: SourceMode
  is_starter: boolean
  chapter_count: number
  ready_chapters: number
  /** V4.1 polish：至少完整练过一轮的章节数（旧后端没有） */
  practiced_chapters?: number
  error_count: number
  last_studied_at: string | null
  created_at: string
}

export interface ChapterBrief {
  chapter_id: string
  order_index: number
  title: string
  extract_status: ExtractStatus
  char_count: number
  question_count?: number
  rounds_completed?: number
}

export interface ImportResult {
  set_id: string
  title: string
  source_mode: SourceMode
  chapters: ChapterBrief[]
  task_ids: string[]
  /** V4.1：同一份资料之前传过，直接复用了已有学习集（旧后端不返回 → 视为 false） */
  reused?: boolean
}

/** V4.1 整书拆题进度（GET /study/sets/{id}/progress） */
export type ChapterProgressState = 'done' | 'failed' | 'running' | 'queued' | 'not_started'

export interface ChapterProgress {
  chapter_id: string
  order_index: number
  title: string
  extract_status: ExtractStatus
  state: ChapterProgressState
  error?: string | null
  job_id?: string | null
  job_status?: string | null
  attempts?: number
  max_attempts?: number
}

export interface SetProgress {
  set_id: string
  total: number
  done: number
  failed: number
  running: number
  queued: number
  not_started: number
  chapters: ChapterProgress[]
}

/** V4.1 POST /study/sets/{id}/extract 的结果 */
export interface BulkExtractResult {
  queued: Array<{ chapter_id: string; job_id: string; task_id: string }>
  skipped: Array<{ chapter_id: string; reason: string }>
}

export interface PreviewQuestion {
  question_uid: string
  order_index: number
  stem: string
  standard_answer: string
  source_anchor: string
  source_origin?: string
  rubrics: Rubric[]
}

export interface ChapterPreview {
  chapter_id: string
  title: string
  extract_status: ExtractStatus
  extract_error: string | null
  handout_markdown: string
  questions: PreviewQuestion[]
  rubric_total: number
}

export interface StudyChapter {
  chapter_id: string
  set_id: string
  set_title: string
  title: string
  order_index: number
  extract_status: ExtractStatus
  handout_markdown: string
  questions: { question_uid: string; order_index: number; stem: string; rubric_count: number }[]
}

export interface RoundView {
  round_id: string
  chapter_id: string
  round_number: number
  mode: RoundMode
  status: 'draft' | 'grading' | 'completed' | 'failed'
  draft: Record<string, string>
  questions: { question_uid: string; order_index: number; stem: string }[]
}

export interface RubricCheckView extends Rubric {
  status: CheckStatus
  missing_hint: string
}

export interface RoundReportItem extends PreviewQuestion {
  user_answer: string
  score: number
  max_score: number
  grader: 'llm' | 'heuristic' | 'empty' | null
  auto_wrong: boolean
  manual_error_flag: boolean
  is_error: boolean
  rubric_checks: RubricCheckView[]
}

export interface RoundReport {
  round_id: string
  chapter_id: string
  chapter_title: string
  set_id: string
  set_title: string
  round_number: number
  mode: RoundMode
  total_score: number
  max_score: number
  wrong_count: number
  items: RoundReportItem[]
}

export interface StudyTask {
  task_id: string
  task_type: 'extract_chapter' | 'grade_round'
  target_id: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  progress_done: number
  progress_total: number
  stage_message: string
  error_message: string | null
}

export interface DueReviewItem {
  question_uid: string
  stem: string
  chapter_id: string
  chapter_title: string
  set_id: string
  set_title: string
  next_review_at: string
  repetition: number
}

export interface ReviewGradeResult {
  question_uid: string
  graded: true
  grader: string
  score: number
  max_score: number
  ratio: number
  suggested_rating: ReviewRating
  rubric_checks: RubricCheckView[]
  standard_answer: string
  source_anchor: string
}

export interface ReviewSummary {
  due: number
  active: number
  mastered: number
  recent_drafts: {
    round_id: string
    round_number: number
    status: string
    chapter_id: string
    chapter_title: string
    set_id: string
    set_title: string
  }[]
}
