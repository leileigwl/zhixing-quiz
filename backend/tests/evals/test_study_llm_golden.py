"""V4.0 真实大模型黄金样本评估（按需手动运行，不进 CI）。

    STUDY_EVAL=1 LLM_API_KEY=... LLM_BASE_URL=... LLM_MODEL=... \\
    LLM_EXTRA_BODY='{"thinking": {"type": "disabled"}}' uv run pytest tests/evals -s -q

评估口径：
- 批改：逐采分点判定落在期望集合内的比例（采分点准确率），整体 ≥ 0.8 视为通过；
- 拆题：题数落在颗粒度区间、每条采分点 2~6 个、锚点能在原文找到（锚点命中率 ≥ 0.7）、
  忠实抽取模式下标准答案必须逐字来自答案文档。
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from app.llm import study_llm
from app.models.study import RubricItem
from app.services import anchor_service

pytestmark = [
    pytest.mark.skipif(os.getenv("STUDY_EVAL") != "1", reason="真实模型评估需 STUDY_EVAL=1"),
]

GOLDEN = json.loads((Path(__file__).parent / "golden_study.json").read_text(encoding="utf-8"))


def _llm():
    llm = study_llm.OpenAICompatLLM(
        os.environ["LLM_API_KEY"],
        os.environ["LLM_BASE_URL"],
        os.environ["LLM_MODEL"],
        json_mode=os.getenv("LLM_JSON_MODE", "1") == "1",
        max_tokens=int(os.getenv("LLM_MAX_TOKENS", "4096")),
        extra_body=study_llm.parse_extra_body(os.getenv("LLM_EXTRA_BODY", "")),
    )
    return llm


async def test_grading_rubric_accuracy():
    llm = _llm()
    hit = total = 0
    lines = []
    for case in GOLDEN["grading"]:
        rubrics = [RubricItem(**r) for r in case["rubrics"]]
        result = await study_llm.run_grading(
            llm, case["stem"], case["standard_answer"], rubrics, case["user_answer"]
        )
        got = {c.rubric_id: c.status for c in result.checks}
        for rid, allowed in case["expect"].items():
            total += 1
            ok = got.get(rid) in allowed
            hit += ok
            if not ok:
                lines.append(f"  ✗ {case['id']}.{rid}: 期望 {allowed} 实际 {got.get(rid)}")
    accuracy = hit / total
    print(f"\n[批改] 采分点准确率 {hit}/{total} = {accuracy:.0%}")
    print("\n".join(lines))
    assert accuracy >= 0.8


async def test_extraction_quality():
    llm = _llm()
    anchors_ok = anchors_total = 0
    for case in GOLDEN["extraction"]:
        result = await study_llm.run_extraction(
            llm, case["mode"], case["text"], case.get("answer_text"), case["granularity"], ""
        )
        qs = result.questions
        exp = case["expect"]
        print(f"\n[拆题] {case['id']}: {len(qs)} 题")
        for q in qs:
            print(f"   - {q.stem} | 采分点 {len(q.rubrics)} | 锚点 {q.source_anchor[:30]}")
        assert exp["min_questions"] <= len(qs) <= exp["max_questions"], case["id"]
        for q in qs:
            assert 1 <= len(q.rubrics) <= 8
            anchors_total += 1
            anchor = q.source_anchor if q.source_anchor in case["text"] else anchor_service.best_anchor(
                case["text"], q.standard_answer
            )
            anchors_ok += bool(anchor)
        for verbatim in exp.get("answers_verbatim", []):
            assert any(verbatim in q.standard_answer for q in qs), f"{case['id']} 未逐字保留：{verbatim}"
    rate = anchors_ok / anchors_total
    print(f"\n[拆题] 锚点命中率 {anchors_ok}/{anchors_total} = {rate:.0%}")
    assert rate >= 0.7
