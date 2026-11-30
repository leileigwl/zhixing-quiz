"""V4.0 Provider 无关 AI 调用层：任何 OpenAI 兼容接口，或测试注入的 Fake。"""

from __future__ import annotations

import json
from typing import Optional, Protocol

import httpx
import structlog

from app.core.config import get_settings, resolve_llm_config
from app.models.study import (
    ExtractedQuestion,
    ExtractionResult,
    RubricGradeResult,
    RubricItem,
)
from app.prompts.study_prompts import build_extract_prompt, build_grade_prompt
from app.services.grading_service import extract_json, parse_rubric_checks, score_checks

logger = structlog.get_logger()


class StudyLLM(Protocol):
    async def complete(self, system: str, user: str) -> str: ...


class OpenAICompatLLM:
    def __init__(self, api_key: str, base_url: str, model: str, *, json_mode: bool = True,
                 max_tokens: int = 4096, timeout: float = 120.0, extra_body: Optional[dict] = None):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.json_mode = json_mode
        self.max_tokens = max_tokens
        self.timeout = timeout
        self.extra_body = extra_body or {}

    async def complete(self, system: str, user: str) -> str:
        payload: dict = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "temperature": 0.1,
            "max_tokens": self.max_tokens,
        }
        if self.json_mode:
            payload["response_format"] = {"type": "json_object"}
        payload.update(self.extra_body)
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.post(
                f"{self.base_url}/chat/completions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json=payload,
            )
            resp.raise_for_status()
            return message_text(resp.json())


def message_text(data: dict) -> str:
    """取模型回答；推理模型 content 为空时退回 reasoning_content（其中常含最终 JSON）。"""
    message = (data.get("choices") or [{}])[0].get("message") or {}
    return message.get("content") or message.get("reasoning_content") or ""


def parse_extra_body(raw: str) -> dict:
    if not raw or not raw.strip():
        return {}
    try:
        value = json.loads(raw)
    except ValueError:
        logger.warning("llm_extra_body_invalid_json")
        return {}
    return value if isinstance(value, dict) else {}


_override: Optional[StudyLLM] = None


def set_study_llm_override(llm: Optional[StudyLLM]) -> None:
    """测试 / 未来用户自配模型时注入。"""
    global _override
    _override = llm


def get_study_llm() -> Optional[StudyLLM]:
    if _override is not None:
        return _override
    settings = get_settings()
    api_key, base_url, model = resolve_llm_config(settings)
    if not api_key:
        return None
    return OpenAICompatLLM(
        api_key, base_url, model,
        json_mode=getattr(settings, "llm_json_mode", True),
        max_tokens=getattr(settings, "llm_max_tokens", 4096),
        extra_body=parse_extra_body(getattr(settings, "llm_extra_body", "")),
    )


def _to_float(value, default: float = 1.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if number > 0 else default


def normalize_questions(data) -> list[ExtractedQuestion]:
    items = data.get("questions", []) if isinstance(data, dict) else data
    questions: list[ExtractedQuestion] = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        stem = str(item.get("stem") or "").strip()
        answer = str(item.get("standard_answer") or "").strip()
        if not stem or not answer:
            continue
        rubrics: list[RubricItem] = []
        for raw in item.get("rubrics") or []:
            if isinstance(raw, str):
                raw = {"text": raw}
            text = str((raw or {}).get("text") or "").strip()
            if not text:
                continue
            rubrics.append(
                RubricItem(
                    id=f"r{len(rubrics) + 1}",
                    text=text[:300],
                    score=_to_float(raw.get("score")),
                    source_quote=str(raw.get("source_quote") or "")[:500],
                )
            )
        if not rubrics:
            rubrics = [RubricItem(id="r1", text=answer[:300], score=1.0)]
        questions.append(
            ExtractedQuestion(
                stem=stem[:2000],
                standard_answer=answer[:20000],
                source_anchor=str(item.get("source_anchor") or "")[:2000],
                rubrics=rubrics,
            )
        )
    return questions


async def run_extraction(
    llm: StudyLLM, mode: str, handout: str, answer_text: Optional[str], granularity: str,
    requirements: str,
) -> ExtractionResult:
    system, user = build_extract_prompt(
        mode=mode, handout=handout, answer_text=answer_text, granularity=granularity,
        requirements=requirements,
    )
    raw = await llm.complete(system, user)
    questions = normalize_questions(extract_json(raw))
    if not questions:
        raise ValueError("AI 未能从该章节解析出题目")
    origin = "extracted" if mode == "extract" else "generated_from_text"
    return ExtractionResult(source_origin=origin, questions=questions)


async def run_grading(
    llm: StudyLLM, stem: str, standard_answer: str, rubrics: list[RubricItem], user_answer: str
) -> RubricGradeResult:
    system, user = build_grade_prompt(stem, standard_answer, rubrics, user_answer)
    raw = await llm.complete(system, user)
    checks = parse_rubric_checks(extract_json(raw))
    return score_checks(rubrics, checks)
