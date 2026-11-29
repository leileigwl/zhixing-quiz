"""自带题库 / 配套答案文档的确定性解析器（轨道 A，不调用 LLM，严禁自编内容）。

支持的写法（可混用）：
    问：… / Q: … / 题目：… / 1. … / 1、… / ### 1. …
    答：… / A: … / 答案：… / 参考答案：… / 标准答案：…
    采分点：后接 「- xxx（2分）」「1) xxx」「• xxx」列表
无采分点时，按标准答案的句号 / 分号 / 换行拆成要点（每条 1 分，最多 8 条）。
"""

from __future__ import annotations

import re

from app.models.study import ExtractedQuestion, RubricItem

MAX_DERIVED_RUBRICS = 8

_Q_PREFIX = re.compile(
    r"^\s*(?:#{1,4}\s*)?(?:问[:：]|Q\s*[:：.]|题目[:：]|(?:第\s*)?\d{1,3}\s*(?:[.、)）]|题[:：]?)(?!\d))\s*(.*)$",
    re.IGNORECASE,
)
_EXPLICIT_Q = re.compile(r"^\s*(?:#{1,4}\s*)?(?:问[:：]|Q\s*[:：.]|题目[:：])", re.IGNORECASE)
_A_PREFIX = re.compile(r"^\s*(?:答[:：]|A\s*[:：.]|(?:参考|标准)?答案[:：]|解答[:：])\s*(.*)$", re.IGNORECASE)
_R_PREFIX = re.compile(r"^\s*(?:采分点|评分点|得分点|评分标准)[:：]?\s*(.*)$")
_R_ITEM = re.compile(r"^\s*(?:[-*•·]|\d{1,2}[.)）、]|[（(]\d{1,2}[)）])\s*(.+)$")
_SCORE = re.compile(r"[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[)）]\s*$")


def _parse_rubric_line(text: str) -> RubricItem | None:
    text = text.strip()
    if not text:
        return None
    score = 1.0
    m = _SCORE.search(text)
    if m:
        score = float(m.group(1))
        text = text[: m.start()].strip()
    text = text.rstrip("；;。，,")
    return RubricItem(text=text, score=score) if text else None


def derive_rubrics(answer: str) -> list[RubricItem]:
    parts = [p.strip(" \t-•*") for p in re.split(r"[。；;！!？?\n]+", answer)]
    parts = [re.sub(r"^(?:\d{1,2}[.)）、]|[（(]\d{1,2}[)）])\s*", "", p) for p in parts]
    parts = [p.rstrip("，,") for p in parts if len(p.strip()) >= 2 and not p.endswith(("：", ":"))]
    return [RubricItem(text=p, score=1.0) for p in parts[:MAX_DERIVED_RUBRICS]]


def parse_qa_document(text: str) -> list[ExtractedQuestion]:
    blocks: list[dict] = []
    current: dict | None = None
    section = "stem"
    explicit_style: bool | None = None  # 首题用「问：/Q:」时，编号行不再切题（避免答案里的 1. 2. 被误拆）

    for raw in text.replace("\r\n", "\n").split("\n"):
        line = raw.rstrip()
        a_match = _A_PREFIX.match(line)
        r_match = _R_PREFIX.match(line)
        q_match = _Q_PREFIX.match(line) if not (a_match or r_match) else None
        if q_match and explicit_style and not _EXPLICIT_Q.match(line):
            q_match = None

        if q_match and (current is None or section != "stem" or not current["stem"]):
            # 新题开始（上一题已进入答案/采分点区，或尚无题）
            if explicit_style is None:
                explicit_style = bool(_EXPLICIT_Q.match(line))
            current = {"stem": [q_match.group(1).strip()], "answer": [], "rubrics": []}
            blocks.append(current)
            section = "stem"
            continue
        if current is None:
            continue
        if a_match:
            section = "answer"
            if a_match.group(1).strip():
                current["answer"].append(a_match.group(1).strip())
            continue
        if r_match:
            section = "rubrics"
            rest = r_match.group(1).strip()
            if rest:
                for piece in re.split(r"[；;]", rest):
                    item = _parse_rubric_line(piece)
                    if item:
                        current["rubrics"].append(item)
            continue
        if not line.strip():
            continue
        if section == "rubrics":
            m = _R_ITEM.match(line)
            item = _parse_rubric_line(m.group(1) if m else line)
            if item:
                current["rubrics"].append(item)
        else:
            current[section].append(line.strip())

    questions: list[ExtractedQuestion] = []
    for block in blocks:
        stem = "\n".join(s for s in block["stem"] if s).strip()
        answer = "\n".join(block["answer"]).strip()
        if not stem or not answer:
            continue
        rubrics = block["rubrics"] or derive_rubrics(answer)
        if not rubrics:
            rubrics = [RubricItem(text=answer[:200], score=1.0)]
        for idx, rubric in enumerate(rubrics, start=1):
            rubric.id = f"r{idx}"
        questions.append(ExtractedQuestion(stem=stem, standard_answer=answer, rubrics=rubrics))
    return questions
