"""纯采分点打勾批改：JSON 容错提取 + 服务端确定性计分。"""

from __future__ import annotations

import json
import re
from typing import Any

from app.models.study import RubricCheck, RubricGradeResult, RubricItem

STATUS_WEIGHT = {"full": 1.0, "partial": 0.5, "missed": 0.0}
WRONG_THRESHOLD = 0.6

_STATUS_ALIASES = {
    "full": "full", "hit": "full", "命中": "full", "完全命中": "full", "yes": "full",
    "partial": "partial", "部分命中": "partial", "部分": "partial", "half": "partial",
    "missed": "missed", "miss": "missed", "遗漏": "missed", "未命中": "missed", "no": "missed",
}


def extract_json(raw: str) -> Any:
    """从模型输出中提取第一个完整 JSON 对象/数组（容忍 ```json 围栏与前后废话）。"""
    if not raw:
        raise ValueError("模型输出为空")
    # 推理模型可能把思考过程包在 <think>…</think> 里，其中的花括号会干扰提取
    raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.S)
    fenced = re.search(r"```(?:json)?\s*(.+?)```", raw, re.S)
    candidates = [fenced.group(1)] if fenced else []
    candidates.append(raw)
    decoder = json.JSONDecoder()
    for text in candidates:
        for idx, ch in enumerate(text):
            if ch in "{[":
                try:
                    obj, _ = decoder.raw_decode(text[idx:])
                    return obj
                except json.JSONDecodeError:
                    continue
    raise ValueError("模型输出中未找到合法 JSON")


def normalize_status(value: Any) -> str:
    key = str(value or "").strip().lower()
    return _STATUS_ALIASES.get(key, "missed")


def parse_rubric_checks(data: Any) -> list[RubricCheck]:
    items = data.get("checks", []) if isinstance(data, dict) else data
    checks: list[RubricCheck] = []
    for item in items or []:
        if not isinstance(item, dict) or not item.get("rubric_id"):
            continue
        checks.append(
            RubricCheck(
                rubric_id=str(item["rubric_id"]),
                status=normalize_status(item.get("status")),
                missing_hint=str(item.get("missing_hint") or "")[:300],
            )
        )
    return checks


def score_checks(rubrics: list[RubricItem], checks: list[RubricCheck]) -> RubricGradeResult:
    """按采分点顺序对齐打勾结果：缺失视为 missed，多余忽略，总分服务端计算。"""
    by_id = {c.rubric_id: c for c in checks}
    aligned: list[RubricCheck] = []
    score = 0.0
    max_score = 0.0
    for rubric in rubrics:
        check = by_id.get(rubric.id) or RubricCheck(rubric_id=rubric.id, status="missed")
        aligned.append(check)
        max_score += rubric.score
        score += rubric.score * STATUS_WEIGHT[check.status]
    ratio = round(score / max_score, 4) if max_score else 0.0
    return RubricGradeResult(
        checks=aligned,
        score=round(score, 2),
        max_score=round(max_score, 2),
        ratio=ratio,
        auto_wrong=ratio < WRONG_THRESHOLD,
    )


def grade_empty_answer(rubrics: list[RubricItem]) -> RubricGradeResult:
    return score_checks(
        rubrics,
        [RubricCheck(rubric_id=r.id, status="missed", missing_hint="未作答") for r in rubrics],
    )
