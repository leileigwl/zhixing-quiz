"""原文锚点对齐、章节归属与无模型时的启发式采分点判定（字符二元组相似度，纯函数）。"""

from __future__ import annotations

import re

from app.models.study import RubricCheck, RubricItem

_SENT_SPLIT = re.compile(r"(?<=[。！？!?；;])|\n+")
_NOISE = re.compile(r"[\s，,。．.、；;：:！!？?“”\"'（）()《》【】\[\]—\-*#>`]+")
MIN_ANCHOR_SCORE = 0.25
# 行首的 Markdown 块标记（标题 / 引用 / 列表序号）：锚点只要句子本身
_BLOCK_PREFIX = re.compile(r"^(?:#{1,6}\s+|>\s*|[-*+•]\s+|\d{1,3}[.)、]\s+)+")


def _bigrams(text: str) -> set[str]:
    clean = _NOISE.sub("", text.lower())
    if len(clean) < 2:
        return {clean} if clean else set()
    return {clean[i : i + 2] for i in range(len(clean) - 1)}


def coverage(target: str, source: str) -> float:
    """target 的二元组有多大比例出现在 source 中。"""
    t = _bigrams(target)
    if not t:
        return 0.0
    return len(t & _bigrams(source)) / len(t)


def clean_anchor_sentence(sentence: str) -> str:
    """把讲义原句整理成适合展示的锚点，结果仍是原句的子串（前端靠它在讲义里定位高亮）。

    - 去掉行首的标题 / 引用 / 列表标记；
    - 句子切分可能把一对 ``**加粗**`` 切开，只剩半个 ``**`` 挂在句首 / 句尾时去掉它。
    成对的 ``**`` 原样保留，由前端按加粗渲染（不会把星号原样显示给用户）。
    """
    text = _BLOCK_PREFIX.sub("", sentence.strip())
    if text.count("**") % 2 == 1:
        if text.startswith("**"):
            text = text[2:]
        elif text.endswith("**"):
            text = text[:-2]
    return text.strip()


def best_anchor(handout: str, answer: str) -> str:
    sentences = [clean_anchor_sentence(s) for s in _SENT_SPLIT.split(handout) if s and s.strip()]
    sentences = [s for s in sentences if s]
    best, best_score = "", 0.0
    answer_grams = _bigrams(answer)
    for sentence in sentences:
        grams = _bigrams(sentence)
        if not grams or not answer_grams:
            continue
        score = len(grams & answer_grams) / min(len(grams), len(answer_grams))
        if score > best_score:
            best, best_score = sentence, score
    return best if best_score >= MIN_ANCHOR_SCORE else ""


def best_chapter_index(chapter_texts: list[str], question_text: str) -> int:
    scores = [coverage(question_text, text) for text in chapter_texts]
    return max(range(len(scores)), key=lambda i: (scores[i], -i)) if scores else 0


def heuristic_checks(rubrics: list[RubricItem], user_answer: str) -> list[RubricCheck]:
    """未配置大模型时的兜底：按采分点二元组覆盖率判定（≥0.6 命中，≥0.3 部分）。"""
    checks: list[RubricCheck] = []
    for rubric in rubrics:
        cov = coverage(rubric.text, user_answer)
        status = "full" if cov >= 0.6 else "partial" if cov >= 0.3 else "missed"
        hint = "" if status == "full" else f"注意：{rubric.text}"
        checks.append(RubricCheck(rubric_id=rubric.id, status=status, missing_hint=hint))
    return checks
