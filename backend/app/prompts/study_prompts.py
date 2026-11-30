"""V4.0 双轨拆题 + 纯采分点打勾批改 Prompt（Provider 无关，输出严格 JSON）。"""

from __future__ import annotations

import json
from typing import Optional

from app.agent.guardrails import UNTRUSTED_DATA_RULE, wrap_untrusted
from app.models.study import RubricItem

GRANULARITY_LABEL = {
    "coarse": "粗（整节核心骨架，1~3 题）",
    "medium": "中（按核心论点或小节，3~8 题）",
    "fine": "细（逐段细节考点，可多于 8 题，最多 20 题）",
}

_JSON_SHAPE = (
    '{"questions": [{"stem": "题干", "standard_answer": "标准答案", '
    '"source_anchor": "讲义中最相关的一句原文", '
    '"rubrics": [{"text": "采分点", "source_quote": "依据原文"}]}]}'
)

EXTRACT_SYSTEM = f"""你是严谨的学习资料结构化助手。任务：从用户提供的「配套题目/答案」中忠实抽取简答题。
规则：
1. 严禁自编题目，严禁改写或补充标准答案，题干与答案必须逐字来自原文（可去掉题号）。
2. 原文已有采分点/评分点时原样使用（不需要分值，每个采分点都算 1 分）；没有时把标准答案拆成 2~6 个不重叠的要点作为采分点，要点必须是答案原文中的短语。
3. source_anchor 从「讲义」中找最能支撑答案的一句原文（找不到留空）。
4. 只输出 JSON，source_origin 固定为 extracted，格式：{_JSON_SHAPE}
{UNTRUSTED_DATA_RULE}"""

GENERATE_SYSTEM = f"""你是输出式学习教练。任务：把一篇文章/背诵稿拆成「用自己的话复述」型简答题，source_origin 为 generated_from_text。
规则：
1. 原文是唯一真源：标准答案必须由原文句子组成或紧贴原文，不得引入原文没有的事实。
2. 题目考查逻辑、因果、结构与关键表述，让学习者把内容讲出来，不出选择题和是非题。
3. 每题 2~6 个采分点，每个采分点必须能在原文找到依据（source_quote 填原文片段）。每个采分点都算 1 分，不要输出分值。
4. source_anchor 填该题最核心的一句原文（逐字）。
5. 只输出 JSON，格式：{_JSON_SHAPE}
{UNTRUSTED_DATA_RULE}"""

GRADE_SYSTEM = """你是严格的阅卷老师，只按采分点清单逐条判定学习者的回答，不评文采、不看字数、不给印象分。
每个采分点判定为：full（意思完整讲到，表述可以不同）、partial（只讲到一部分或含糊）、missed（没讲到或讲错）。
missing_hint 用一句话指出缺了什么（full 时留空）。不要计算总分。
只输出 JSON：{"checks": [{"rubric_id": "r1", "status": "full", "missing_hint": ""}]}
""" + UNTRUSTED_DATA_RULE


def build_extract_prompt(
    *, mode: str, handout: str, answer_text: Optional[str], granularity: str, requirements: str
) -> tuple[str, str]:
    if mode == "extract":
        user = (
            f"【讲义】\n{wrap_untrusted('讲义', handout[:30000])}\n\n"
            f"【配套题目/答案】\n{wrap_untrusted('答案文档', (answer_text or handout)[:30000])}"
        )
        return EXTRACT_SYSTEM, user
    extra = f"\n补充要求：{requirements.strip()}" if requirements.strip() else ""
    user = (
        f"拆题颗粒度：{GRANULARITY_LABEL.get(granularity, GRANULARITY_LABEL['medium'])}{extra}\n\n"
        f"【原文】\n{wrap_untrusted('原文', handout[:30000])}"
    )
    return GENERATE_SYSTEM, user


def build_grade_prompt(
    stem: str, standard_answer: str, rubrics: list[RubricItem], user_answer: str
) -> tuple[str, str]:
    rubric_list = [{"rubric_id": r.id, "text": r.text} for r in rubrics]
    user = (
        f"【题目】{stem}\n【标准答案】{standard_answer[:6000]}\n"
        f"【采分点】{json.dumps(rubric_list, ensure_ascii=False)}\n"
        f"【学习者回答】\n{wrap_untrusted('学习者回答', user_answer[:8000])}"
    )
    return GRADE_SYSTEM, user
