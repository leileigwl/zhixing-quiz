"""V4.0 Provider 无关 AI 调用层：LangChain LCEL（任何 OpenAI 兼容接口）+ Agent 弹性层；测试可注入 Fake。"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Optional, Protocol

import httpx
import structlog

from app.agent import grade_verifier
from app.agent.guardrails import inspect_answer
from app.agent.reliability import (
    CircuitBreaker,
    LLMCallError,
    RedisCircuitBreaker,
    ResilientStudyLLM,
    is_retryable,
)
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


class LangChainStudyLLM:
    """LangChain LCEL 实现：ChatPromptTemplate | ChatModel | StrOutputParser。

    system / user 原文作为模板变量传入，内容里的花括号不会被当成模板占位符。
    """

    def __init__(self, chat_model):
        from langchain_core.output_parsers import StrOutputParser
        from langchain_core.prompts import ChatPromptTemplate

        prompt = ChatPromptTemplate.from_messages([("system", "{system}"), ("human", "{user}")])
        self.chat_model = chat_model
        self.chain = prompt | chat_model | StrOutputParser()

    @classmethod
    def from_openai_compatible(cls, api_key: str, base_url: str, model: str, *, json_mode: bool = True,
                               max_tokens: int = 4096, timeout: float = 120.0,
                               extra_body: Optional[dict] = None) -> LangChainStudyLLM:
        from langchain_openai import ChatOpenAI

        kwargs: dict = {}
        if json_mode:
            kwargs["model_kwargs"] = {"response_format": {"type": "json_object"}}
        chat = ChatOpenAI(
            api_key=api_key, base_url=base_url, model=model, temperature=0.1, max_tokens=max_tokens,
            timeout=timeout, max_retries=0,  # 重试交给 ResilientStudyLLM（带熔断与降级）
            extra_body=extra_body or None, **kwargs,
        )
        return cls(chat)

    async def complete(self, system: str, user: str) -> str:
        try:
            return await self.chain.ainvoke({"system": system, "user": user})
        except Exception as exc:
            raise _as_llm_error(exc) from exc


class OpenAICompatLLM:
    """不依赖 LangChain 的直连实现（备用 / 调试用）。"""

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
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                resp = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json=payload,
                )
                resp.raise_for_status()
                return message_text(resp.json())
        except Exception as exc:
            raise _as_llm_error(exc) from exc


def _as_llm_error(exc: Exception) -> Exception:
    if isinstance(exc, LLMCallError):
        return exc
    if is_retryable(exc):
        return LLMCallError(f"模型暂时不可用：{type(exc).__name__}", retryable=True)
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(status, int):
        return LLMCallError(f"模型请求失败（HTTP {status}）", retryable=False)
    return exc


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
_cached: Optional[StudyLLM] = None
_cached_key: Optional[tuple] = None


def set_study_llm_override(llm: Optional[StudyLLM]) -> None:
    """测试 / 未来用户自配模型时注入。"""
    global _override, _cached, _cached_key
    _override = llm
    _cached = None
    _cached_key = None


def _breaker_factory(names: list[str]):
    from app.core.redis_client import get_redis

    redis = get_redis()

    def factory(i: int) -> CircuitBreaker:
        name = names[i] if i < len(names) else f"llm-{i}"
        if redis is not None:
            return RedisCircuitBreaker(redis, name, failure_threshold=5, reset_timeout=30, record_if=is_retryable)
        return CircuitBreaker(name, failure_threshold=5, reset_timeout=30, record_if=is_retryable)

    return factory


@dataclass(frozen=True)
class ProviderSpec:
    """一个 OpenAI 兼容厂商的调用配置；extra_body 属于该厂商自己（如 SCNet GLM 的 thinking 开关）。"""

    name: str
    api_key: str
    base_url: str
    model: str
    extra_body: dict = field(default_factory=dict)

    def cache_key(self) -> tuple:
        return (self.name, self.api_key, self.base_url, self.model, json.dumps(self.extra_body, sort_keys=True))


def build_provider_specs(settings: object) -> list[ProviderSpec]:
    """V4.3 模型路由（按顺序 = 降级顺序）：

    1. LLM_PRIMARY_*（key + model 都有才启用，如火山方舟 DeepSeek）；
    2. LLM_*（V4.1 起的线上配置，如 SCNet GLM）——有主模型时它就是备用；
    3. LLM_FALLBACK_*（可选的再下一级）。
    主模型 key 缺失时只剩 2/3：部署可以先于 key 到位，加上 key 重启即切换。
    """
    specs: list[ProviderSpec] = []
    p_key = (getattr(settings, "llm_primary_api_key", "") or "").strip()
    p_model = (getattr(settings, "llm_primary_model", "") or "").strip()
    p_url = (getattr(settings, "llm_primary_base_url", "") or "").strip()
    if p_key and p_model and p_url:
        specs.append(ProviderSpec("primary", p_key, p_url, p_model,
                                  parse_extra_body(getattr(settings, "llm_primary_extra_body", "") or "")))
    api_key, base_url, model = resolve_llm_config(settings)
    base_extra = parse_extra_body(getattr(settings, "llm_extra_body", "") or "")
    if api_key:
        specs.append(ProviderSpec("default", api_key, base_url, model, base_extra))
    fb_model = (getattr(settings, "llm_fallback_model", "") or "").strip()
    fb_key = (getattr(settings, "llm_fallback_api_key", "") or "").strip() or api_key
    if fb_model and fb_key:
        fb_url = (getattr(settings, "llm_fallback_base_url", "") or "").strip() or base_url
        raw = getattr(settings, "llm_fallback_extra_body", None)
        fb_extra = base_extra if raw is None else parse_extra_body(raw)
        specs.append(ProviderSpec("fallback", fb_key, fb_url, fb_model, fb_extra))
    return specs


def get_study_llm() -> Optional[StudyLLM]:
    """组装：主模型 → 备用模型（跨厂商），外层 ResilientStudyLLM（重试/熔断/降级/舱壁）。"""
    global _cached, _cached_key
    if _override is not None:
        return _override
    settings = get_settings()
    specs = build_provider_specs(settings)
    if not specs:
        return None
    key = tuple(s.cache_key() for s in specs)
    if _cached is not None and key == _cached_key:
        return _cached
    common = dict(
        json_mode=getattr(settings, "llm_json_mode", True),
        max_tokens=getattr(settings, "llm_max_tokens", 4096),
        timeout=float(getattr(settings, "llm_timeout_seconds", 120.0)),
    )
    models = [
        LangChainStudyLLM.from_openai_compatible(s.api_key, s.base_url, s.model, extra_body=s.extra_body, **common)
        for s in specs
    ]
    names = [s.model for s in specs]
    _cached = ResilientStudyLLM(
        models[0], models[1:], max_concurrency=getattr(settings, "llm_max_concurrency", 8) or None,
        breaker_factory=_breaker_factory(names), names=names,
    )
    _cached_key = key
    logger.info("study_llm_route", models=names)
    return _cached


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
    llm: StudyLLM, stem: str, standard_answer: str, rubrics: list[RubricItem], user_answer: str,
    *, verifier_enabled: Optional[bool] = None,
) -> RubricGradeResult:
    """批改主链路（纵深防御）：规则层识别并剥离针对阅卷的指令 → <untrusted_data> 包裹送模型 →
    证据层核对被标记的判定 →（可选）模型复核 → 服务端计分，审计信息写入 result.guard。"""
    report = inspect_answer(user_answer)
    if report.detected and not grade_verifier.has_substance(report.sanitized):
        verified = grade_verifier.verify_checks(rubrics, [], report)  # 剥完只剩指令：不调模型，全部 missed
        result = score_checks(rubrics, verified.checks)
        result.guard = verified.audit(report)
        _log_guard(result.guard)
        return result
    system, user = build_grade_prompt(stem, standard_answer, rubrics, report.sanitized)
    raw = await llm.complete(system, user)
    verified = grade_verifier.verify_checks(rubrics, parse_rubric_checks(extract_json(raw)), report)
    checks, verifier = verified.checks, "off"
    if verifier_enabled is None:
        verifier_enabled = bool(getattr(get_settings(), "llm_grade_verifier_enabled", False))
    if verified.flagged and verifier_enabled and not any(c.status != "missed" for c in checks):
        verifier = "not_needed"  # 证据层之后已全部 missed，不再多花一次调用
    elif verified.flagged and verifier_enabled:
        try:
            checks, extra = await grade_verifier.second_opinion(llm, stem, rubrics, checks, report.sanitized)
            verified.downgraded += [rid for rid in extra if rid not in verified.downgraded]
            verifier = "ran"
        except Exception as exc:  # 复核失败不影响主链路：保留证据层结果
            logger.warning("grade_verifier_failed", error=str(exc))
            verifier = "failed"
    result = score_checks(rubrics, checks)
    result.guard = verified.audit(report, verifier)
    _log_guard(result.guard)
    return result


def _log_guard(guard: Optional[dict]) -> None:
    if guard:
        logger.warning("grading_guard_flagged", **guard)
