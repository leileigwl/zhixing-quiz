"""V4.1 整书切分第二层：章节内 token 上限分块（整句边界 + 小重叠）与章内小节树。

第一层是 outline_splitter_service（书 → 章，决定学习 / 抽取的单位）；
本层把一章再切成 LLM 一次能稳定处理的块（章 → 块），只记录偏移量与内容哈希，不复制正文。

设计要点：
- token 估算不依赖模型分词器：CJK 字符≈1 token，其余字符≈4 个 1 token（偏保守，足够做预算）。
- 永远在句末切（。！？；… 以及后随空白的 . ! ?），句子超长才退到逗号 / 硬切。
- 相邻块重叠最后几整句（overlap_tokens 以内），保证跨块的因果句不被拆散；起点严格前进，不会死循环。
"""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass

_CJK_RE = re.compile(r"[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]")
_CLAUSE_END = set("，,、：:")

_SECTION_PATTERNS = [
    re.compile(r"^#{1,6}\s+(.+?)\s*#*\s*$"),
    re.compile(r"^(第[0-9一二三四五六七八九十百零〇两]+[节讲课篇部分单元章回].{0,40})$"),
    re.compile(r"^(\d{1,3}(?:\.\d{1,3})+\s*\S.{0,50})$"),
    re.compile(r"^([一二三四五六七八九十]+、\S.{0,40})$"),
    re.compile(r"^([（(][一二三四五六七八九十]+[）)]\s*\S.{0,40})$"),
]


@dataclass(frozen=True)
class Chunk:
    seq: int
    start: int
    end: int
    token_estimate: int
    content_hash: str
    section_title: str = ""


@dataclass(frozen=True)
class Section:
    title: str
    start: int


def estimate_tokens(text: str) -> int:
    if not text:
        return 0
    cjk = len(_CJK_RE.findall(text))
    return cjk + math.ceil((len(text) - cjk) / 4)


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


_BOUNDARY_RE = re.compile(
    r"(?:[。！？；!?;…]+|\.(?=[”’\"'』」)）】》]*(?:\s|$))|\n)[”’\"'』」)）】》]*\s*"
)


def _is_cjk(ch: str) -> bool:
    return _CJK_RE.match(ch) is not None


def sentence_spans(text: str) -> list[tuple[int, int]]:
    """把全文切成连续覆盖的整句区间 [start, end)；尾随引号 / 空白归前一句（正则扫描，整书也是线性）。"""
    spans: list[tuple[int, int]] = []
    start = 0
    for m in _BOUNDARY_RE.finditer(text):
        end = m.end()
        if end > start:
            spans.append((start, end))
            start = end
    if start < len(text):
        spans.append((start, len(text)))
    return spans


def _hard_cut(text: str, start: int, end: int, max_tokens: int) -> list[tuple[int, int]]:
    """无标点的超长片段按 token 预算逐字累加硬切（线性）。"""
    pieces: list[tuple[int, int]] = []
    pos, cjk, other = start, 0, 0
    for idx in range(start, end):
        c = _is_cjk(text[idx])
        ncjk, nother = cjk + c, other + (not c)
        if idx > pos and ncjk + math.ceil(nother / 4) > max_tokens:
            pieces.append((pos, idx))
            pos, cjk, other = idx, int(c), int(not c)
        else:
            cjk, other = ncjk, nother
    pieces.append((pos, end))
    return pieces


def _split_oversized(text: str, start: int, end: int, max_tokens: int) -> list[tuple[int, int]]:
    """单句超过预算：先按逗号类分句打包，分句仍超长再硬切（唯一会切在句中的情况）。"""
    clauses: list[tuple[int, int]] = []
    s = start
    for i in range(start, end):
        if text[i] in _CLAUSE_END:
            clauses.append((s, i + 1))
            s = i + 1
    if s < end:
        clauses.append((s, end))

    pieces: list[tuple[int, int, int]] = []
    for cs, ce in clauses:
        tok = estimate_tokens(text[cs:ce])
        if tok <= max_tokens:
            pieces.append((cs, ce, tok))
        else:
            pieces.extend((ps, pe, estimate_tokens(text[ps:pe])) for ps, pe in _hard_cut(text, cs, ce, max_tokens))
    merged: list[tuple[int, int, int]] = []
    for ps, pe, tok in pieces:
        if merged and merged[-1][2] + tok <= max_tokens:
            merged[-1] = (merged[-1][0], pe, merged[-1][2] + tok)
        else:
            merged.append((ps, pe, tok))
    return [(ms, me) for ms, me, _ in merged]


def chunk_text(text: str, *, max_tokens: int, overlap_tokens: int) -> list[Chunk]:
    """按整句打包成 ≤max_tokens 的块，相邻块重叠 ≤overlap_tokens 的尾部整句。"""
    if not text.strip():
        return []
    units: list[tuple[int, int, int]] = []
    for s, e in sentence_spans(text):
        tok = estimate_tokens(text[s:e])
        if tok > max_tokens:
            for ps, pe in _split_oversized(text, s, e, max_tokens):
                units.append((ps, pe, estimate_tokens(text[ps:pe])))
        else:
            units.append((s, e, tok))

    chunks: list[Chunk] = []
    i, n = 0, len(units)
    while i < n:
        j, tok = i, 0
        while j < n and (j == i or tok + units[j][2] <= max_tokens):
            tok += units[j][2]
            j += 1
        start, end = units[i][0], units[j - 1][1]
        piece = text[start:end]
        chunks.append(Chunk(len(chunks) + 1, start, end, estimate_tokens(piece), content_hash(piece)))
        if j >= n:
            break
        k, back = j, 0
        while k - 1 > i and back + units[k - 1][2] <= overlap_tokens:
            k -= 1
            back += units[k][2]
        i = k
    return chunks


def detect_sections(text: str, *, chapter_title: str) -> list[Section]:
    """章内小节（二级标题 / 第X节 / 1.2 编号 / 一、 /（一））；没有小节时整章一节。"""
    sections: list[Section] = []
    offset = 0
    in_code = False
    for line in text.splitlines(keepends=True):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_code = not in_code
        elif not in_code and 0 < len(stripped) <= 60:
            for pattern in _SECTION_PATTERNS:
                m = pattern.match(stripped)
                if m:
                    sections.append(Section(re.sub(r"\s+", " ", m.group(1)).strip()[:120], offset))
                    break
        offset += len(line)
    if not sections or text[: sections[0].start].strip():
        sections.insert(0, Section(chapter_title[:120], 0))
    return sections


def build_chapter_chunks(
    text: str, *, chapter_title: str, max_tokens: int, overlap_tokens: int
) -> list[Chunk]:
    """章 → 块，并给每块打上「块起点所在小节」标签（用于章节树展示）。"""
    sections = detect_sections(text, chapter_title=chapter_title)
    labelled = []
    for c in chunk_text(text, max_tokens=max_tokens, overlap_tokens=overlap_tokens):
        title = next((s.title for s in reversed(sections) if s.start <= c.start), chapter_title)
        labelled.append(Chunk(c.seq, c.start, c.end, c.token_estimate, c.content_hash, title))
    return labelled
