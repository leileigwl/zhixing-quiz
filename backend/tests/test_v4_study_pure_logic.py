"""V4.0 Slice 1 纯逻辑 TDD：切分 / 自带题库解析 / 计分 / SM-2 / 分轮 / 指南 / 全文加载。"""

from __future__ import annotations

from datetime import datetime, timedelta

import pytest

from app.models.study import ExtractedQuestion, RubricCheck, RubricItem
from app.services import (
    grading_service,
    outline_splitter_service,
    qa_parser_service,
    round_logic,
    starter_guide_service,
    study_sm2,
)
from app.services.document_loader_service import load_full_text, sha256_hex

# ---------------------------------------------------------------- 全文加载


class TestLoadFullText:
    def test_md_keeps_headings_and_hash_is_stable(self, tmp_path):
        p = tmp_path / "a.md"
        p.write_text("# 第一章\n内容A\n\n# 第二章\n内容B\n", encoding="utf-8")
        text = load_full_text(str(p), "md")
        assert "# 第一章" in text and "内容B" in text
        assert sha256_hex(b"abc") == sha256_hex(b"abc")
        assert len(sha256_hex(b"abc")) == 64

    def test_gbk_txt(self, tmp_path):
        p = tmp_path / "a.txt"
        p.write_bytes("中文笔记内容".encode("gb18030"))
        assert load_full_text(str(p), "txt") == "中文笔记内容"

    def test_empty_raises(self, tmp_path):
        p = tmp_path / "a.txt"
        p.write_text("   ", encoding="utf-8")
        with pytest.raises(ValueError):
            load_full_text(str(p), "txt")

    def test_unsupported(self, tmp_path):
        p = tmp_path / "a.xlsx"
        p.write_bytes(b"x")
        with pytest.raises(ValueError):
            load_full_text(str(p), "xlsx")


# ---------------------------------------------------------------- 章节切分

LONG = "这是一段足够长的正文内容，用来模拟真实讲义里的段落，确保每一章都超过最小长度阈值。" * 2


class TestOutlineSplitter:
    def test_markdown_headings(self):
        text = f"# 第一讲 进程\n{LONG}\n\n# 第二讲 线程\n{LONG}\n"
        chapters = outline_splitter_service.split_outline(text, fallback_title="os")
        assert [c.title for c in chapters] == ["第一讲 进程", "第二讲 线程"]
        assert [c.order_index for c in chapters] == [1, 2]
        assert "模拟真实讲义" in chapters[0].text
        assert "# 第二讲" not in chapters[0].text

    def test_markdown_h2_when_single_h1(self):
        text = f"# 书名\n前言\n## 1.1 概念\n{LONG}\n## 1.2 原理\n{LONG}\n"
        chapters = outline_splitter_service.split_outline(text, fallback_title="x")
        assert [c.title for c in chapters] == ["1.1 概念", "1.2 原理"]

    def test_chinese_chapter_regex(self):
        text = f"第一章 总则\n{LONG}\n第二章 分则\n{LONG}\n第三章 附则\n{LONG}"
        chapters = outline_splitter_service.split_outline(text, fallback_title="法")
        assert [c.title for c in chapters] == ["第一章 总则", "第二章 分则", "第三章 附则"]

    def test_numbered_headings(self):
        text = f"一、为什么要背\n{LONG}\n二、怎么背\n{LONG}"
        chapters = outline_splitter_service.split_outline(text, fallback_title="x")
        assert [c.title for c in chapters] == ["一、为什么要背", "二、怎么背"]

    def test_single_article_fallback(self):
        chapters = outline_splitter_service.split_outline(LONG, fallback_title="我的演讲稿")
        assert len(chapters) == 1
        assert chapters[0].title == "我的演讲稿"
        assert chapters[0].text.strip() == LONG

    def test_overlong_chapter_is_split_into_continuations(self):
        para = "段落内容。" * 400  # 2000 字
        text = "\n\n".join([para] * 15)  # 约 30000 字，无标题
        chapters = outline_splitter_service.split_outline(text, fallback_title="长文", max_chars=8000)
        assert len(chapters) >= 4
        assert chapters[0].title == "长文"
        assert chapters[1].title == "长文（续 2）"
        assert all(len(c.text) <= 8000 for c in chapters)

    def test_preamble_before_first_heading_kept_when_long(self):
        text = f"{LONG}\n# 第一节\n{LONG}\n# 第二节\n{LONG}"
        chapters = outline_splitter_service.split_outline(text, fallback_title="书")
        assert chapters[0].title == "前言"
        assert len(chapters) == 3


# ---------------------------------------------------------------- 自带题库解析

QA_DOC = """
问：什么是进程？
答：进程是资源分配的基本单位。它拥有独立的地址空间。
采分点：
- 资源分配的基本单位（2分）
- 独立的地址空间（1分）

问：线程和进程的区别？
答：线程是调度的基本单位；线程共享进程资源；线程切换开销小。
"""

NUMBERED_DOC = """
1. 请说明 TCP 三次握手的目的。
参考答案：确认双方收发能力正常，同步初始序列号。

2、HTTP 是无状态的吗？
答案：是的，HTTP 本身无状态，状态靠 Cookie 或 Token 维持。
"""


class TestQaParser:
    def test_question_answer_with_rubrics(self):
        qs = qa_parser_service.parse_qa_document(QA_DOC)
        assert len(qs) == 2
        q1 = qs[0]
        assert q1.stem == "什么是进程？"
        assert q1.standard_answer.startswith("进程是资源分配的基本单位")
        assert [(r.text, r.score) for r in q1.rubrics] == [
            ("资源分配的基本单位", 1.0),  # 原文「（2分）」只去掉，不采用
            ("独立的地址空间", 1.0),
        ]

    def test_rubrics_derived_from_answer_when_missing(self):
        q2 = qa_parser_service.parse_qa_document(QA_DOC)[1]
        assert [r.text for r in q2.rubrics] == [
            "线程是调度的基本单位",
            "线程共享进程资源",
            "线程切换开销小",
        ]
        assert all(r.score == 1.0 for r in q2.rubrics)

    def test_numbered_questions(self):
        qs = qa_parser_service.parse_qa_document(NUMBERED_DOC)
        assert [q.stem for q in qs] == ["请说明 TCP 三次握手的目的。", "HTTP 是无状态的吗？"]
        assert qs[1].standard_answer.startswith("是的")

    def test_numbered_lines_inside_answer_do_not_split_explicit_style(self):
        doc = "问：TCP 可靠传输靠什么？\n答：靠下面几点：\n1. 序列号\n2. 确认应答\n3. 超时重传\n"
        qs = qa_parser_service.parse_qa_document(doc)
        assert len(qs) == 1
        assert "超时重传" in qs[0].standard_answer
        assert [r.text for r in qs[0].rubrics] == ["序列号", "确认应答", "超时重传"]

    def test_no_structure_returns_empty(self):
        assert qa_parser_service.parse_qa_document("只是一篇普通文章，没有问答。") == []

    def test_question_without_answer_is_dropped(self):
        assert qa_parser_service.parse_qa_document("问：孤零零的问题？\n") == []


# ---------------------------------------------------------------- 计分 / JSON 容错

RUBRICS = [RubricItem(id="r1", text="A", score=1), RubricItem(id="r2", text="B", score=1)]


class TestGrading:
    def test_partial_score(self):
        checks = [
            RubricCheck(rubric_id="r1", status="full"),
            RubricCheck(rubric_id="r2", status="partial"),
        ]
        result = grading_service.score_checks(RUBRICS, checks)
        assert result.score == 1.5 and result.max_score == 2
        assert result.ratio == 0.75
        assert result.auto_wrong is False

    def test_every_rubric_is_one_point_regardless_of_input(self):
        rubrics = [RubricItem(id="r1", text="A", score=5), RubricItem(id="r2", text="B", score=0.5)]
        assert [r.score for r in rubrics] == [1.0, 1.0]
        result = grading_service.score_checks(rubrics, [RubricCheck(rubric_id="r1", status="full")])
        assert result.score == 1.0 and result.max_score == 2.0

    def test_missing_checks_count_as_missed_and_extra_ignored(self):
        checks = [RubricCheck(rubric_id="r1", status="full"), RubricCheck(rubric_id="zz", status="full")]
        result = grading_service.score_checks(RUBRICS, checks)
        assert result.score == 1.0
        assert result.auto_wrong is True  # 50% < 60%
        assert [c.rubric_id for c in result.checks] == ["r1", "r2"]
        assert result.checks[1].status == "missed"

    def test_empty_answer_short_circuit(self):
        result = grading_service.grade_empty_answer(RUBRICS)
        assert result.score == 0 and result.auto_wrong is True

    def test_extract_json_from_fenced_and_noisy_text(self):
        raw = '好的，结果如下：\n```json\n{"checks": [{"rubric_id": "r1", "status": "full"}]}\n```\n谢谢'
        assert grading_service.extract_json(raw)["checks"][0]["status"] == "full"

    def test_extract_json_bare_object_with_trailing_text(self):
        raw = '{"a": {"b": [1, 2]}} 以上'
        assert grading_service.extract_json(raw) == {"a": {"b": [1, 2]}}

    def test_extract_json_strips_think_tags(self):
        raw = '<think>考虑 {"checks": [] } 的格式</think>{"checks": [{"rubric_id": "r1", "status": "full"}]}'
        assert grading_service.extract_json(raw)["checks"][0]["rubric_id"] == "r1"

    def test_extract_json_invalid(self):
        with pytest.raises(ValueError):
            grading_service.extract_json("没有 json")

    def test_parse_rubric_grade_normalizes_status(self):
        data = {"checks": [{"rubric_id": "r1", "status": "FULL"}, {"rubric_id": "r2", "status": "命中一半"}]}
        checks = grading_service.parse_rubric_checks(data)
        assert [c.status for c in checks] == ["full", "missed"]


# ---------------------------------------------------------------- SM-2

NOW = datetime(2026, 11, 29, 12, 0, 0)


class TestSm2:
    def test_new_card(self):
        card = study_sm2.new_card_state(NOW)
        assert card.next_review_at == NOW + timedelta(days=1)
        assert card.status == "active" and card.repetition == 0

    def test_good_progression_and_mastery(self):
        card = study_sm2.new_card_state(NOW)
        card = study_sm2.review(card, "good", NOW)
        assert card.interval_days == 1 and card.good_streak == 1
        card = study_sm2.review(card, "good", NOW)
        assert card.interval_days == 3
        card = study_sm2.review(card, "good", NOW)
        assert card.status == "mastered"
        assert card.interval_days >= 7

    def test_again_resets(self):
        card = study_sm2.new_card_state(NOW)
        card = study_sm2.review(card, "good", NOW)
        card = study_sm2.review(card, "good", NOW)
        ef_before = card.ease_factor
        card = study_sm2.review(card, "again", NOW)
        assert card.repetition == 0 and card.interval_days == 1 and card.good_streak == 0
        assert card.ease_factor < ef_before
        assert card.next_review_at == NOW + timedelta(days=1)

    def test_hard_shorter_than_good_and_ef_floor(self):
        card = study_sm2.new_card_state(NOW)
        for _ in range(20):
            card = study_sm2.review(card, "again", NOW)
        assert card.ease_factor == pytest.approx(1.3)
        base = study_sm2.new_card_state(NOW)
        base = study_sm2.review(base, "good", NOW)
        base = study_sm2.review(base, "good", NOW)
        hard = study_sm2.review(base, "hard", NOW)
        good = study_sm2.review(base, "good", NOW)
        assert hard.interval_days < good.interval_days
        assert hard.good_streak == 0

    def test_reactivate_mastered_card(self):
        card = study_sm2.new_card_state(NOW)
        card.status = "mastered"
        card.good_streak = 3
        again = study_sm2.reactivate(card, NOW)
        assert again.status == "active" and again.good_streak == 0
        assert again.next_review_at == NOW + timedelta(days=1)

    def test_invalid_rating(self):
        with pytest.raises(ValueError):
            study_sm2.review(study_sm2.new_card_state(NOW), "perfect", NOW)


# ---------------------------------------------------------------- 分轮


class TestRoundLogic:
    def test_first_round_full(self):
        assert round_logic.pick_round_questions(["a", "b"], None, "errors_only") == ("full", ["a", "b"])

    def test_errors_only(self):
        assert round_logic.pick_round_questions(["a", "b", "c"], {"b"}, "errors_only") == (
            "errors_only",
            ["b"],
        )

    def test_errors_only_falls_back_when_no_errors(self):
        assert round_logic.pick_round_questions(["a", "b"], set(), "errors_only") == ("full", ["a", "b"])

    def test_explicit_full(self):
        assert round_logic.pick_round_questions(["a", "b"], {"a"}, "full") == ("full", ["a", "b"])

    def test_errors_only_ignores_inactive(self):
        assert round_logic.pick_round_questions(["a"], {"x"}, "errors_only") == ("full", ["a"])

    def test_is_error(self):
        assert round_logic.is_error(auto_wrong=True, manual_flag=False)
        assert round_logic.is_error(auto_wrong=False, manual_flag=True)
        assert not round_logic.is_error(auto_wrong=False, manual_flag=False)

    def test_sanitize_draft(self):
        draft = round_logic.sanitize_draft({"a": "x" * 30000, "b": 3, "zz": "y"}, allowed={"a", "b"})
        assert set(draft) == {"a", "b"}
        assert len(draft["a"]) == round_logic.MAX_ANSWER_CHARS
        assert draft["b"] == "3"


# ---------------------------------------------------------------- 学习方法指南


class TestStarterGuide:
    def test_guide_is_complete_and_consistent(self):
        guide = starter_guide_service.build_starter_guide()
        assert "学习方法指南" in guide.title
        assert len(guide.chapters) >= 2
        for ch in guide.chapters:
            assert ch.handout_markdown.strip()
            assert ch.questions
            for q in ch.questions:
                assert isinstance(q, ExtractedQuestion)
                assert q.rubrics and q.standard_answer
                assert q.source_anchor and q.source_anchor in ch.handout_markdown
