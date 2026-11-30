"""V4.0 锚点对齐 / 启发式批改 / Prompt / LLM 解析 TDD。"""

from __future__ import annotations

import pytest

from app.llm import study_llm
from app.models.study import RubricItem
from app.prompts import study_prompts
from app.services import anchor_service

HANDOUT = "进程是资源分配的基本单位。线程是 CPU 调度的基本单位。\n\n协程由用户态调度，切换开销极小。"


class TestAnchor:
    def test_best_anchor_picks_most_similar_sentence(self):
        assert anchor_service.best_anchor(HANDOUT, "线程是调度的基本单位") == "线程是 CPU 调度的基本单位。"

    def test_best_anchor_empty_when_unrelated(self):
        assert anchor_service.best_anchor(HANDOUT, "量子力学测不准原理") == ""

    def test_assign_chapter(self):
        texts = ["第一章讲进程与线程，进程是资源分配单位", "第二章讲内存分页与虚拟内存"]
        assert anchor_service.best_chapter_index(texts, "什么是虚拟内存分页") == 1
        assert anchor_service.best_chapter_index(texts, "进程是什么") == 0

    def test_heuristic_checks(self):
        rubrics = [
            RubricItem(id="r1", text="资源分配的基本单位"),
            RubricItem(id="r2", text="拥有独立地址空间"),
            RubricItem(id="r3", text="线程切换开销小"),
        ]
        checks = anchor_service.heuristic_checks(rubrics, "进程是资源分配的基本单位，有自己的地址空间")
        status = {c.rubric_id: c.status for c in checks}
        assert status["r1"] == "full"
        assert status["r2"] in {"partial", "full"}
        assert status["r3"] == "missed"


class TestPrompts:
    def test_extract_prompt_forbids_invention_in_extract_mode(self):
        system, user = study_prompts.build_extract_prompt(
            mode="extract", handout="讲义", answer_text="问：x 答：y", granularity="medium", requirements=""
        )
        assert "严禁" in system and "问：x" in user

    def test_generate_prompt_mentions_granularity_and_requirements(self):
        system, user = study_prompts.build_extract_prompt(
            mode="generate", handout="原文内容", answer_text=None, granularity="fine",
            requirements="侧重因果",
        )
        assert "细" in user and "侧重因果" in user and "原文内容" in user
        assert "generated_from_text" in system

    def test_grade_prompt_only_minimal_context(self):
        rubrics = [RubricItem(id="r1", text="要点A", score=2)]
        system, user = study_prompts.build_grade_prompt("题干", "标答", rubrics, "我的回答")
        assert "r1" in user and "我的回答" in user and "要点A" in user
        assert "不评文采" in system or "不评价文采" in system


class FakeLLM:
    def __init__(self, reply: str):
        self.reply = reply
        self.calls: list[tuple[str, str]] = []

    async def complete(self, system: str, user: str) -> str:
        self.calls.append((system, user))
        return self.reply


@pytest.mark.asyncio
class TestStudyLLM:
    async def test_extraction_parses_and_normalizes(self):
        fake = FakeLLM(
            '```json\n{"questions": [{"stem": "Q1", "standard_answer": "A1", '
            '"rubrics": [{"text": "点1", "score": "2"}, {"text": ""}]}, {"stem": "", "standard_answer": "x"}]}\n```'
        )
        result = await study_llm.run_extraction(fake, "extract", "讲义", "答案", "medium", "")
        assert result.source_origin == "extracted"
        assert len(result.questions) == 1
        q = result.questions[0]
        assert [(r.id, r.text, r.score) for r in q.rubrics] == [("r1", "点1", 1.0)]  # 模型给的分值被忽略

    async def test_extraction_invalid_json_raises(self):
        with pytest.raises(ValueError):
            await study_llm.run_extraction(FakeLLM("抱歉"), "generate", "t", None, "medium", "")

    async def test_grade(self):
        fake = FakeLLM('{"checks": [{"rubric_id": "r1", "status": "partial", "missing_hint": "少了X"}]}')
        rubrics = [RubricItem(id="r1", text="X", score=2)]
        result = await study_llm.run_grading(fake, "s", "a", rubrics, "答")
        assert result.score == 0.5 and result.max_score == 1.0 and result.checks[0].missing_hint == "少了X"

    async def test_override_and_default_none(self, monkeypatch):
        study_llm.set_study_llm_override(None)
        monkeypatch.setattr(study_llm, "resolve_llm_config", lambda s: ("", "u", "m"))
        assert study_llm.get_study_llm() is None
        fake = FakeLLM("{}")
        study_llm.set_study_llm_override(fake)
        try:
            assert study_llm.get_study_llm() is fake
        finally:
            study_llm.set_study_llm_override(None)


class TestOpenAICompat:
    def test_message_text_falls_back_to_reasoning(self):
        assert study_llm.message_text({"choices": [{"message": {"content": "", "reasoning_content": "{}"}}]}) == "{}"
        assert study_llm.message_text({"choices": [{"message": {"content": "x"}}]}) == "x"
        assert study_llm.message_text({}) == ""

    def test_parse_extra_body(self):
        assert study_llm.parse_extra_body('{"thinking": {"type": "disabled"}}') == {"thinking": {"type": "disabled"}}
        assert study_llm.parse_extra_body("not json") == {}
        assert study_llm.parse_extra_body("[1]") == {}
        assert study_llm.parse_extra_body("") == {}

    async def test_complete_sends_extra_body(self, monkeypatch):
        captured = {}

        class FakeResp:
            def raise_for_status(self):
                return None

            def json(self):
                return {"choices": [{"message": {"content": "{\"ok\": 1}"}}]}

        class FakeClient:
            def __init__(self, *a, **k):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, headers, json):
                captured.update(url=url, json=json, headers=headers)
                return FakeResp()

        monkeypatch.setattr(study_llm.httpx, "AsyncClient", FakeClient)
        llm = study_llm.OpenAICompatLLM("k", "https://x/v1/", "m", extra_body={"thinking": {"type": "disabled"}})
        assert await llm.complete("s", "u") == '{"ok": 1}'
        assert captured["url"] == "https://x/v1/chat/completions"
        assert captured["json"]["thinking"] == {"type": "disabled"}
        assert captured["json"]["response_format"] == {"type": "json_object"}
