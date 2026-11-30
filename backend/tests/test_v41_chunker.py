"""V4.1 整书切分：token 估算、整句切分、带重叠的 token 上限分块、章内小节树。"""

from app.services import chunker_service as ck
from app.services import outline_splitter_service

SENT = "进程是资源分配的基本单位。"  # 13 个字符（12 汉字 + 句号）


class TestTokenEstimate:
    def test_cjk_counts_one_token_per_char(self):
        assert ck.estimate_tokens("进程线程") == 4

    def test_latin_is_roughly_four_chars_per_token(self):
        assert ck.estimate_tokens("abcdefgh") == 2
        assert ck.estimate_tokens("") == 0

    def test_mixed(self):
        assert ck.estimate_tokens("进程 abcd") == 2 + 2  # 空格+abcd=5 字符 → ceil(5/4)=2


class TestSentenceSpans:
    def test_spans_cover_text_contiguously(self):
        text = "第一句。第二句！第三句？\n第四句；Fifth sentence. Sixth one"
        spans = ck.sentence_spans(text)
        assert spans[0][0] == 0 and spans[-1][1] == len(text)
        for (_, e), (s, _) in zip(spans, spans[1:], strict=False):
            assert e == s
        pieces = [text[s:e].strip() for s, e in spans]
        assert pieces[:3] == ["第一句。", "第二句！", "第三句？"]
        assert "Fifth sentence." in pieces and "Sixth one" in pieces

    def test_closing_quote_stays_with_sentence(self):
        text = "他说：“好的。”然后走了。"
        pieces = [text[s:e] for s, e in ck.sentence_spans(text)]
        assert pieces == ["他说：“好的。”", "然后走了。"]

    def test_decimal_point_is_not_a_boundary(self):
        text = "版本是 3.14 而不是 2.0. 下一句"
        pieces = [text[s:e].strip() for s, e in ck.sentence_spans(text)]
        assert pieces[0] == "版本是 3.14 而不是 2.0."


class TestChunking:
    def test_short_text_is_one_chunk(self):
        chunks = ck.chunk_text(SENT * 3, max_tokens=100, overlap_tokens=10)
        assert len(chunks) == 1
        assert (chunks[0].start, chunks[0].end) == (0, len(SENT) * 3)

    def test_chunks_respect_budget_and_never_cut_mid_sentence(self):
        text = SENT * 100
        chunks = ck.chunk_text(text, max_tokens=60, overlap_tokens=13)
        assert len(chunks) > 1
        for c in chunks:
            piece = text[c.start:c.end]
            assert c.token_estimate <= 60
            assert piece.endswith("。") and piece.startswith("进程")
        # 全文被覆盖
        assert chunks[0].start == 0 and chunks[-1].end == len(text)

    def test_overlap_repeats_trailing_sentences(self):
        text = SENT * 20
        chunks = ck.chunk_text(text, max_tokens=60, overlap_tokens=13)
        assert chunks[1].start < chunks[0].end  # 有重叠
        assert chunks[0].end - chunks[1].start == len(SENT)  # 只重叠一整句

    def test_progress_even_when_overlap_exceeds_budget(self):
        chunks = ck.chunk_text(SENT * 10, max_tokens=26, overlap_tokens=500)
        starts = [c.start for c in chunks]
        assert starts == sorted(set(starts))  # 严格前进，不会死循环
        assert chunks[-1].end == len(SENT) * 10

    def test_oversized_single_sentence_is_hard_split_at_commas(self):
        long_sentence = "，".join(["这是一个分句"] * 40) + "。"
        chunks = ck.chunk_text(long_sentence, max_tokens=50, overlap_tokens=0)
        assert len(chunks) > 1
        assert all(c.token_estimate <= 50 for c in chunks)
        assert "".join(long_sentence[c.start:c.end] for c in chunks) == long_sentence

    def test_content_hash_is_stable_and_content_based(self):
        a = ck.chunk_text(SENT * 3, max_tokens=100, overlap_tokens=0)[0]
        b = ck.chunk_text(SENT * 3, max_tokens=100, overlap_tokens=0)[0]
        c = ck.chunk_text(SENT * 4, max_tokens=100, overlap_tokens=0)[0]
        assert a.content_hash == b.content_hash != c.content_hash
        assert len(a.content_hash) == 64

    def test_empty_text(self):
        assert ck.chunk_text("   ", max_tokens=10, overlap_tokens=0) == []


class TestSections:
    def test_markdown_subheadings(self):
        text = "导语。\n## 1.1 概念\n" + SENT * 3 + "\n## 1.2 原理\n" + SENT * 3
        sections = ck.detect_sections(text, chapter_title="第一章")
        assert [s.title for s in sections] == ["第一章", "1.1 概念", "1.2 原理"]
        assert sections[1].start == text.index("## 1.1")

    def test_cn_section_and_dotted_numbering(self):
        text = "第一节 定义\n" + SENT + "\n1.2.1 细节\n" + SENT
        titles = [s.title for s in ck.detect_sections(text, chapter_title="章")]
        assert titles == ["第一节 定义", "1.2.1 细节"]

    def test_no_heading_falls_back_to_chapter_title(self):
        sections = ck.detect_sections(SENT * 2, chapter_title="整章")
        assert [(s.title, s.start) for s in sections] == [("整章", 0)]

    def test_build_chapter_chunks_labels_section(self):
        text = "## 甲\n" + SENT * 10 + "\n## 乙\n" + SENT * 10
        chunks = ck.build_chapter_chunks(text, chapter_title="章", max_tokens=60, overlap_tokens=0)
        assert chunks[0].section_title == "甲"
        assert chunks[-1].section_title == "乙"
        assert [c.seq for c in chunks] == list(range(1, len(chunks) + 1))


class TestOutlineSplitterV41:
    LONG = "这是一段足够长的正文内容，用来模拟真实讲义里的段落，确保每一章都超过最小长度阈值。" * 2

    def test_english_chapter_headings(self):
        text = f"Chapter 1 Processes\n{self.LONG}\nChapter 2 Threads\n{self.LONG}\n"
        chapters = outline_splitter_service.split_outline(text, fallback_title="os")
        assert [c.title for c in chapters] == ["Chapter 1 Processes", "Chapter 2 Threads"]

    def test_overlong_single_paragraph_is_cut_at_sentence_end(self):
        para = "这一句话是完整的。" * 2000  # 单段 18000 字
        chapters = outline_splitter_service.split_outline(para, fallback_title="长", max_chars=8000)
        assert len(chapters) >= 3
        assert all(c.text.endswith("。") for c in chapters)
        assert all(len(c.text) <= 8000 for c in chapters)
