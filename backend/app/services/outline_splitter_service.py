"""本地秒级章节目录切分器（不调用 LLM）。

优先级：Markdown 标题 → 中文「第X章/节/讲/课/篇」→ 英文「Chapter N」→ 「一、」「1.」行首编号标题 → 整篇 1 章。
超长章节按段落切为「标题（续 n）」（固定窗口兜底），单段超长时在窗口内最后一个句末切，避免单次 AI 拆解超时。
章内再按 token 上限分块见 chunker_service（V4.1）。
"""

from __future__ import annotations

import re

from app.models.study import OutlineChapter

MIN_SECTION_CHARS = 40
DEFAULT_MAX_CHARS = 20000

_MD_HEADING = re.compile(r"^(#{1,3})\s+(.+?)\s*#*\s*$")
_CN_CHAPTER = re.compile(
    r"^\s*(第[0-9一二三四五六七八九十百零〇两]+[章节讲课篇回部单元]+)[\s:：、.]*(.{0,40})$"
)
_EN_CHAPTER = re.compile(
    r"^\s*(?:chapter|part|lecture|unit)\s+(?:\d{1,3}|[ivxlcdm]{1,8})\b.{0,60}$", re.IGNORECASE
)
_NUMBERED = re.compile(r"^\s*(?:[一二三四五六七八九十]+、|\d{1,2}[.、](?!\d))\s*\S.{0,40}$")


def _section_by(lines: list[str], is_heading) -> list[tuple[str, list[str]]]:
    sections: list[tuple[str, list[str]]] = [("", [])]
    for line in lines:
        title = is_heading(line)
        if title:
            sections.append((title, []))
        else:
            sections[-1][1].append(line)
    return sections


def _finalize(sections: list[tuple[str, list[str]]]) -> list[tuple[str, str]]:
    result: list[tuple[str, str]] = []
    for index, (title, body) in enumerate(sections):
        text = "\n".join(body).strip()
        if index == 0 and not title:
            # 第一个标题前的前言：够长才保留
            if len(text) >= MIN_SECTION_CHARS:
                result.append(("前言", text))
            continue
        if not text:
            continue
        result.append((title.strip(), text))
    return result


def _try_markdown(lines: list[str]) -> list[tuple[str, str]] | None:
    levels: dict[int, int] = {}
    in_code = False
    for line in lines:
        if line.strip().startswith("```"):
            in_code = not in_code
            continue
        m = _MD_HEADING.match(line)
        if m and not in_code:
            levels[len(m.group(1))] = levels.get(len(m.group(1)), 0) + 1
    if not levels:
        return None
    # 选择第一个出现次数 ≥2 的层级；只有一个 # 书名时降到 ##
    target = next((lvl for lvl in sorted(levels) if levels[lvl] >= 2), None)
    if target is None:
        return None

    state = {"code": False}

    def heading(line: str) -> str | None:
        if line.strip().startswith("```"):
            state["code"] = not state["code"]
            return None
        if state["code"]:
            return None
        m = _MD_HEADING.match(line)
        if m and len(m.group(1)) == target:
            return m.group(2)
        return None

    # 更高层级标题（如书名 #）不作为章节，直接丢弃该行
    def is_higher(line: str) -> bool:
        m = _MD_HEADING.match(line)
        return bool(m and len(m.group(1)) < target)

    filtered = [ln for ln in lines if not is_higher(ln)]
    sections = _finalize(_section_by(filtered, heading))
    # 被丢弃的高层标题之后、第一个目标标题前的文字算前言
    return sections if len([s for s in sections if s[0] != "前言"]) >= 2 else None


def _try_regex(lines: list[str], pattern: re.Pattern) -> list[tuple[str, str]] | None:
    def heading(line: str) -> str | None:
        stripped = line.strip()
        if pattern.match(stripped):
            return re.sub(r"\s+", " ", stripped)
        return None

    sections = _finalize(_section_by(lines, heading))
    real = [s for s in sections if s[0] != "前言"]
    if len(real) < 2:
        return None
    if any(len(text) < MIN_SECTION_CHARS for _, text in real):
        return None
    return sections


_SENTENCE_END = "。！？；!?;…\n"


def _sentence_cut(para: str, max_chars: int) -> int:
    window = para[:max_chars]
    idx = max(window.rfind(ch) for ch in _SENTENCE_END)
    return idx + 1 if idx >= max_chars // 2 else max_chars


def _split_long(title: str, text: str, max_chars: int) -> list[tuple[str, str]]:
    if len(text) <= max_chars:
        return [(title, text)]
    paragraphs = [p for p in re.split(r"\n\s*\n", text) if p.strip()]
    chunks: list[str] = []
    current = ""
    for para in paragraphs:
        while len(para) > max_chars:  # 单段超长：窗口内最后一个句末切，找不到句末才硬切
            if current:
                chunks.append(current)
                current = ""
            cut = _sentence_cut(para, max_chars)
            chunks.append(para[:cut])
            para = para[cut:]
        candidate = f"{current}\n\n{para}" if current else para
        if len(candidate) > max_chars:
            chunks.append(current)
            current = para
        else:
            current = candidate
    if current:
        chunks.append(current)
    return [(title if i == 0 else f"{title}（续 {i + 1}）", c) for i, c in enumerate(chunks)]


def split_outline(
    text: str, fallback_title: str, max_chars: int = DEFAULT_MAX_CHARS
) -> list[OutlineChapter]:
    """把全文切成有序章节骨架。"""
    lines = text.replace("\r\n", "\n").split("\n")
    sections = (
        _try_markdown(lines)
        or _try_regex(lines, _CN_CHAPTER)
        or _try_regex(lines, _EN_CHAPTER)
        or _try_regex(lines, _NUMBERED)
        or [(fallback_title.strip() or "未命名", text.strip())]
    )
    expanded: list[tuple[str, str]] = []
    for title, body in sections:
        expanded.extend(_split_long(title[:120], body, max_chars))
    return [
        OutlineChapter(order_index=i + 1, title=title, text=body)
        for i, (title, body) in enumerate(expanded)
    ]
