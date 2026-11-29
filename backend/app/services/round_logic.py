"""分轮选题、双触发重错判定与草稿清洗（纯函数）。"""

from __future__ import annotations

from typing import Any, Optional

MAX_ANSWER_CHARS = 20000


def pick_round_questions(
    active_uids: list[str], last_error_uids: Optional[set[str]], requested_mode: str
) -> tuple[str, list[str]]:
    """返回 (实际模式, 本轮题目 uid 列表)。无上一轮或无错题时回退全章。"""
    if requested_mode == "errors_only" and last_error_uids:
        picked = [uid for uid in active_uids if uid in last_error_uids]
        if picked:
            return "errors_only", picked
    return "full", list(active_uids)


def is_error(auto_wrong: bool, manual_flag: bool) -> bool:
    return bool(auto_wrong or manual_flag)


def sanitize_draft(answers: dict[str, Any], allowed: set[str]) -> dict[str, str]:
    return {
        str(k): str(v if v is not None else "")[:MAX_ANSWER_CHARS]
        for k, v in answers.items()
        if str(k) in allowed
    }
