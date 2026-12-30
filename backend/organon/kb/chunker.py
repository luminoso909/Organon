"""Structure-aware chunker that protects LaTeX display math blocks and Markdown tables."""

from __future__ import annotations

import re
from dataclasses import dataclass

from organon.kb.parser import ParsedDocument

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+)$")


@dataclass
class ChunkDraft:
    chunk_index: int
    page_start: int
    page_end: int
    heading_path: str
    content: str


def _split_atomic_units(markdown: str) -> list[str]:
    """Split markdown into atomic blocks so display math, fenced code, and tables stay intact."""
    lines = markdown.splitlines()
    units: list[str] = []
    buf: list[str] = []
    i = 0
    n = len(lines)

    def flush() -> None:
        text = "\n".join(buf).strip()
        if text:
            units.append(text)
        buf.clear()

    while i < n:
        line = lines[i]
        stripped = line.strip()

        # Fenced code block
        if stripped.startswith("```"):
            flush()
            block = [line]
            i += 1
            while i < n:
                block.append(lines[i])
                if lines[i].strip().startswith("```"):
                    i += 1
                    break
                i += 1
            units.append("\n".join(block).strip())
            continue

        # Multi-line display math $$ ... $$
        if stripped.startswith("$$"):
            flush()
            if stripped.endswith("$$") and len(stripped) > 2:
                units.append(line.strip())
                i += 1
            else:
                block = [line]
                i += 1
                while i < n:
                    block.append(lines[i])
                    if lines[i].strip().endswith("$$"):
                        i += 1
                        break
                    i += 1
                units.append("\n".join(block).strip())
            continue

        # Multi-line \[ ... \] math block
        if stripped.startswith(r"\["):
            flush()
            block = [line]
            i += 1
            if not stripped.endswith(r"\]"):
                while i < n:
                    block.append(lines[i])
                    if lines[i].strip().endswith(r"\]"):
                        i += 1
                        break
                    i += 1
            units.append("\n".join(block).strip())
            continue

        # LaTeX \begin{...} ... \end{...} environment
        env_match = re.match(r"^\\begin\{([^}]+)\}", stripped)
        if env_match:
            flush()
            env_name = env_match.group(1)
            end_marker = f"\\end{{{env_name}}}"
            block = [line]
            i += 1
            if end_marker not in stripped:
                while i < n:
                    block.append(lines[i])
                    if end_marker in lines[i]:
                        i += 1
                        break
                    i += 1
            units.append("\n".join(block).strip())
            continue

        # Markdown pipe table block
        if stripped.startswith("|") and "|" in stripped[1:]:
            flush()
            block = [line]
            i += 1
            while i < n and lines[i].strip().startswith("|"):
                block.append(lines[i])
                i += 1
            units.append("\n".join(block).strip())
            continue

        # Heading starts a clean boundary
        if _HEADING_RE.match(stripped):
            flush()
            units.append(stripped)
            i += 1
            continue

        # Blank line finishes paragraph
        if not stripped:
            flush()
            i += 1
            continue

        buf.append(line)
        i += 1

    flush()
    return units


def chunk_parsed_document(
    doc: ParsedDocument,
    max_chars: int = 900,
    overlap_chars: int = 120,
) -> list[ChunkDraft]:
    """Chunk a parsed document while preserving math blocks, tables, headings, and page ranges."""
    heading_stack: list[tuple[int, str]] = []
    tagged_units: list[tuple[int, str, str]] = []  # (page_no, heading_path, text)

    for page in doc.pages:
        for unit in _split_atomic_units(page.markdown):
            h_match = _HEADING_RE.match(unit)
            if h_match:
                lvl = len(h_match.group(1))
                title = h_match.group(2).strip()
                heading_stack = [item for item in heading_stack if item[0] < lvl]
                heading_stack.append((lvl, title))
            heading_path = " > ".join(item[1] for item in heading_stack) or doc.title
            tagged_units.append((page.page_number, heading_path, unit))

    chunks: list[ChunkDraft] = []
    current_parts: list[str] = []
    current_len = 0
    page_start = 1
    page_end = 1
    current_heading = doc.title

    def emit_chunk() -> None:
        nonlocal current_parts, current_len, page_start
        if not current_parts:
            return
        content = "\n\n".join(current_parts).strip()
        if not content:
            return
        chunks.append(
            ChunkDraft(
                chunk_index=len(chunks),
                page_start=page_start,
                page_end=page_end,
                heading_path=current_heading,
                content=content,
            )
        )
        # Keep trailing overlap unit if it is short prose (avoid duplicating tables/display math)
        tail = current_parts[-1]
        is_special = tail.startswith(("|", "$$", r"\[", r"\begin{", "```"))
        if overlap_chars > 0 and len(tail) <= overlap_chars * 2 and not is_special:
            page_start = page_end
            current_parts = [tail]
            current_len = len(tail)
        else:
            current_parts = []
            current_len = 0

    for page_no, heading_path, unit in tagged_units:
        if not current_parts:
            page_start = page_no
            page_end = page_no
            current_heading = heading_path

        # Start new chunk on major heading transition if current chunk already has content
        if (
            _HEADING_RE.match(unit)
            and current_len > max_chars // 3
        ):
            emit_chunk()
            current_parts = [unit]
            current_len = len(unit)
            page_start = page_no
            page_end = page_no
            current_heading = heading_path
            continue

        if current_parts and current_len + len(unit) + 2 > max_chars:
            emit_chunk()
            if not current_parts:
                page_start = page_no
                current_heading = heading_path

        current_parts.append(unit)
        current_len += len(unit) + 2
        page_end = page_no
        current_heading = heading_path

    if current_parts:
        # Flush final chunk without duplicating an overlap-only tail
        content = "\n\n".join(current_parts).strip()
        if content and (not chunks or chunks[-1].content != content):
            chunks.append(
                ChunkDraft(
                    chunk_index=len(chunks),
                    page_start=page_start,
                    page_end=page_end,
                    heading_path=current_heading,
                    content=content,
                )
            )

    return chunks
