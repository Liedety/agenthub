from __future__ import annotations

import re
from dataclasses import dataclass

_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*$")


@dataclass(frozen=True)
class MarkdownChunk:
    chunk_index: int
    heading: str
    content: str


def chunk_markdown(
    content_md: str,
    title: str = "",
    max_chars: int = 600,
    overlap: int = 80,
) -> list[MarkdownChunk]:
    lines = (content_md or "").splitlines()
    sections: list[tuple[str, list[str]]] = []
    heading_stack: list[tuple[int, str]] = []
    current_lines: list[str] = []

    def current_heading() -> str:
        if heading_stack:
            return " > ".join(h for _, h in heading_stack)
        return title.strip()

    for line in lines:
        m = _HEADING_RE.match(line)
        if m:
            if current_lines:
                body = "\n".join(current_lines).strip()
                if body:
                    sections.append((current_heading(), [body]))
                current_lines = []
            level = len(m.group(1))
            text = m.group(2).strip()
            heading_stack = [(lvl, h) for lvl, h in heading_stack if lvl < level]
            heading_stack.append((level, text))
            current_lines.append(line)
        else:
            current_lines.append(line)

    if current_lines:
        body = "\n".join(current_lines).strip()
        if body:
            sections.append((current_heading(), [body]))

    if not sections:
        fallback = title.strip() or "(empty)"
        return [MarkdownChunk(chunk_index=0, heading=title.strip(), content=fallback)]

    chunks: list[MarkdownChunk] = []
    idx = 0
    for heading, parts in sections:
        full_text = "\n".join(parts).strip()
        if len(full_text) <= max_chars:
            chunks.append(MarkdownChunk(chunk_index=idx, heading=heading, content=full_text))
            idx += 1
            continue

        start = 0
        while start < len(full_text):
            end = min(start + max_chars, len(full_text))
            if end < len(full_text):
                split_pos = full_text.rfind("\n", start + max_chars // 2, end)
                if split_pos == -1:
                    split_pos = full_text.rfind(" ", start + max_chars // 2, end)
                if split_pos > start:
                    end = split_pos
            piece = full_text[start:end].strip()
            if piece:
                chunks.append(MarkdownChunk(chunk_index=idx, heading=heading, content=piece))
                idx += 1
            if end >= len(full_text):
                break
            start = max(end - overlap, start + 1)

    return chunks
