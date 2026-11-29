"""单题 SM-2 调度（V4.0 Anki 全局混刷）。

评价映射：again→q=1，hard→q=3，good→q=5。连续 3 次 good 毕业（mastered）。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from app.models.study import ReviewCardState

RATING_QUALITY = {"again": 1, "hard": 3, "good": 5}
MIN_EF = 1.3
MASTERY_STREAK = 3


def new_card_state(now: datetime) -> ReviewCardState:
    return ReviewCardState(next_review_at=now + timedelta(days=1))


def reactivate(card: ReviewCardState, now: datetime) -> ReviewCardState:
    """重新答错/手动标重错：回到活跃队列，明天复习，保留 EF。"""
    return card.model_copy(
        update={
            "status": "active",
            "repetition": 0,
            "interval_days": 1,
            "good_streak": 0,
            "next_review_at": now + timedelta(days=1),
        }
    )


def review(card: ReviewCardState, rating: str, now: datetime) -> ReviewCardState:
    if rating not in RATING_QUALITY:
        raise ValueError(f"未知的复习评价: {rating}")
    q = RATING_QUALITY[rating]
    ef = card.ease_factor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))
    ef = max(MIN_EF, round(ef, 4))

    if q < 3:
        repetition, interval, streak = 0, 1, 0
    else:
        repetition = card.repetition + 1
        if repetition == 1:
            interval = 1
        elif repetition == 2:
            interval = 3
        else:
            interval = max(1, round(card.interval_days * ef))
        if rating == "hard":
            interval = max(1, int(interval * 0.8)) if repetition > 1 else 1
            streak = 0
        else:
            streak = card.good_streak + 1

    status = "mastered" if streak >= MASTERY_STREAK else "active"
    return ReviewCardState(
        repetition=repetition,
        interval_days=interval,
        ease_factor=ef,
        good_streak=streak,
        status=status,
        next_review_at=now + timedelta(days=interval),
        last_reviewed_at=now,
    )
