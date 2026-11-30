"""V4.0 学习工作台数据契约（Provider 无关 AI Schema + API 请求/响应）。"""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator

Granularity = Literal["coarse", "medium", "fine"]
ExtractMode = Literal["auto", "extract", "generate"]
CheckStatus = Literal["full", "partial", "missed"]
ReviewRating = Literal["again", "hard", "good"]
RoundMode = Literal["full", "errors_only"]
SourceMode = Literal["single_article", "book_mixed", "paired", "starter_guide"]


# ------------------------------------------------------------------ AI 契约


RUBRIC_POINT = 1.0  # 产品规则（2026-11-30）：每个采分点固定 1 分，总分 = 采分点个数


def strip_bold_markers(value):
    """题干 / 标准答案 / 采分点是纯文本字段：去掉 Markdown 加粗星号 ``**``（模型和 docx 转出的答案常带）。

    原文锚点 source_anchor 不经过这里——它必须与讲义原句逐字一致，前端按加粗渲染。
    """
    return value.replace("**", "") if isinstance(value, str) else value


class RubricItem(BaseModel):
    id: str = ""
    text: str
    score: float = RUBRIC_POINT
    source_quote: str = ""

    @field_validator("text", mode="before")
    @classmethod
    def _plain_text(cls, value):
        return strip_bold_markers(value)

    @field_validator("score", mode="before")
    @classmethod
    def _fixed_point(cls, _value):
        return RUBRIC_POINT


class ExtractedQuestion(BaseModel):
    stem: str
    standard_answer: str
    source_anchor: str = ""
    rubrics: list[RubricItem] = Field(default_factory=list)

    @field_validator("stem", "standard_answer", mode="before")
    @classmethod
    def _plain_text(cls, value):
        return strip_bold_markers(value)


class ExtractionResult(BaseModel):
    """抽取/拆解输出契约：extracted=忠实抽取，generated_from_text=原文锚定拆解。"""

    source_origin: Literal["extracted", "generated_from_text"]
    questions: list[ExtractedQuestion] = Field(default_factory=list)


class RubricCheck(BaseModel):
    rubric_id: str
    status: CheckStatus = "missed"
    missing_hint: str = ""
    # 审计标记（服务端写入，模型输出里的同名字段不采信）：injection / evidence_downgrade / verifier_downgrade
    guard_flag: str = ""


class RubricGradeResult(BaseModel):
    """纯采分点打勾批改结果；总分由服务端确定性计算。"""

    checks: list[RubricCheck]
    score: float
    max_score: float
    ratio: float
    auto_wrong: bool
    # 批改护栏审计：命中的规则、剥掉的字数、是否做了证据核对 / 复核、被降级的采分点
    guard: Optional[dict] = None


# ------------------------------------------------------------------ 切分


class OutlineChapter(BaseModel):
    order_index: int
    title: str
    text: str


class StarterChapter(BaseModel):
    title: str
    handout_markdown: str
    questions: list[ExtractedQuestion]


class StarterGuide(BaseModel):
    title: str
    chapters: list[StarterChapter]


# ------------------------------------------------------------------ SM-2


class ReviewCardState(BaseModel):
    repetition: int = 0
    interval_days: int = 1
    ease_factor: float = 2.5
    good_streak: int = 0
    status: Literal["active", "mastered", "suspended"] = "active"
    next_review_at: datetime
    last_reviewed_at: Optional[datetime] = None


# ------------------------------------------------------------------ API 请求


class ExtractRequest(BaseModel):
    mode: ExtractMode = "auto"
    granularity: Optional[Granularity] = None
    requirements: str = Field(default="", max_length=500)


class BulkExtractRequest(BaseModel):
    """V4.1 整书按需拆题：chapter_ids 与 first_n 二选一，都不传默认前 2 章。"""

    chapter_ids: Optional[list[str]] = Field(default=None, max_length=300)
    first_n: Optional[int] = Field(default=None, ge=1, le=300)
    mode: ExtractMode = "auto"
    granularity: Optional[Granularity] = None
    requirements: str = Field(default="", max_length=500)


class PreviewQuestionEdit(BaseModel):
    question_uid: Optional[str] = None
    stem: str = Field(min_length=1, max_length=2000)
    standard_answer: str = Field(min_length=1, max_length=20000)
    source_anchor: str = Field(default="", max_length=5000)
    rubrics: list[RubricItem] = Field(min_length=1, max_length=30)


class PreviewConfirmRequest(BaseModel):
    questions: list[PreviewQuestionEdit] = Field(min_length=1, max_length=100)


class StartRoundRequest(BaseModel):
    mode: RoundMode = "errors_only"


class DraftRequest(BaseModel):
    answers: dict[str, str] = Field(default_factory=dict)


class FlagRequest(BaseModel):
    flagged: bool


class ReviewSettleRequest(BaseModel):
    user_answer: str = Field(default="", max_length=20000)
    rating: Optional[ReviewRating] = None


class PreferencesUpdateRequest(BaseModel):
    default_granularity: Optional[Granularity] = None
    review_reminder_enabled: Optional[bool] = None
