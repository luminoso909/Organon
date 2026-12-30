"""Pluggable document parsing pipeline (Level 1 PyMuPDF + Level 2 MinerU/Audit hooks)."""

from __future__ import annotations

import re
import threading
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pymupdf


@dataclass
class TOCItem:
    level: int
    title: str
    page: int


@dataclass
class ParsedPage:
    page_number: int
    markdown: str


@dataclass
class ParsedDocument:
    title: str
    parser_type: str
    page_count: int
    toc: list[TOCItem] = field(default_factory=list)
    pages: list[ParsedPage] = field(default_factory=list)
    markdown: str = ""
    meta: dict[str, Any] = field(default_factory=dict)


PostParseAuditHook = Callable[[ParsedDocument], Awaitable[ParsedDocument]]


class BaseDocumentParser(ABC):
    name: str = "base"

    @abstractmethod
    def parse(self, file_path: Path, title: str | None = None) -> ParsedDocument:
        """Parse a file into normalized Markdown, TOC, and page-mapped blocks."""


_PDF_LOCK = threading.Lock()


class PyMuPDFParser(BaseDocumentParser):
    """Level 1 zero-ops default parser using PyMuPDF (fitz)."""

    name = "pymupdf"

    def parse(self, file_path: Path, title: str | None = None) -> ParsedDocument:
        suffix = file_path.suffix.lower()
        doc_title = title or file_path.stem

        if suffix in {".md", ".markdown", ".txt"}:
            text = file_path.read_text(encoding="utf-8", errors="replace")
            toc = self._extract_markdown_toc(text)
            return ParsedDocument(
                title=doc_title,
                parser_type="markdown",
                page_count=1,
                toc=toc,
                pages=[ParsedPage(page_number=1, markdown=text)],
                markdown=text,
            )

        with _PDF_LOCK:
            return self._parse_pdf(file_path, title, doc_title)

    def _parse_pdf(self, file_path: Path, title: str | None, doc_title: str) -> ParsedDocument:
        pdf = pymupdf.open(str(file_path))
        try:
            meta_title = (pdf.metadata or {}).get("title")
            if not title and meta_title and meta_title.strip():
                doc_title = meta_title.strip()

            raw_toc = pdf.get_toc(simple=True) or []
            toc: list[TOCItem] = [
                TOCItem(level=int(lvl), title=str(t).strip(), page=max(1, int(p)))
                for lvl, t, p in raw_toc
                if str(t).strip()
            ]

            pages: list[ParsedPage] = []
            heuristic_toc: list[TOCItem] = []

            for idx, page in enumerate(pdf, start=1):
                page_md, detected_headings = self._extract_page_markdown(page, idx)
                pages.append(ParsedPage(page_number=idx, markdown=page_md))
                if not toc:
                    heuristic_toc.extend(detected_headings)

            final_toc = toc if toc else heuristic_toc[:80]
            full_md = "\n\n".join(
                f"<!-- page:{p.page_number} -->\n{p.markdown}" for p in pages if p.markdown.strip()
            )
            return ParsedDocument(
                title=doc_title,
                parser_type=self.name,
                page_count=len(pdf),
                toc=final_toc,
                pages=pages,
                markdown=full_md,
            )
        finally:
            pdf.close()

    def _extract_page_markdown(
        self, page: pymupdf.Page, page_number: int
    ) -> tuple[str, list[TOCItem]]:
        data = page.get_text("dict")
        blocks = data.get("blocks", [])
        font_sizes: list[float] = []
        for blk in blocks:
            for line in blk.get("lines", []):
                for span in line.get("spans", []):
                    if span.get("text", "").strip():
                        font_sizes.append(float(span.get("size", 11.0)))

        body_size = sorted(font_sizes)[len(font_sizes) // 2] if font_sizes else 11.0
        lines_out: list[str] = []
        headings: list[TOCItem] = []

        for blk in blocks:
            if blk.get("type", 0) != 0:
                continue
            para_lines: list[str] = []
            max_span_size = 0.0
            for line in blk.get("lines", []):
                text_parts = []
                for span in line.get("spans", []):
                    txt = span.get("text", "")
                    if txt:
                        text_parts.append(txt)
                        if txt.strip():
                            max_span_size = max(max_span_size, float(span.get("size", body_size)))
                joined = "".join(text_parts).strip()
                if joined:
                    para_lines.append(joined)

            if not para_lines:
                continue
            block_text = "\n".join(para_lines)
            single_line = " ".join(para_lines)
            if (
                len(single_line) <= 90
                and len(para_lines) <= 2
                and max_span_size >= body_size * 1.28
                and not single_line.endswith((".", "。", ",", "，", ";"))
            ):
                level = 1 if max_span_size >= body_size * 1.55 else 2
                prefix = "#" * level
                lines_out.append(f"{prefix} {single_line}")
                headings.append(TOCItem(level=level, title=single_line, page=page_number))
            else:
                lines_out.append(block_text)

        return "\n\n".join(lines_out), headings

    def _extract_markdown_toc(self, text: str) -> list[TOCItem]:
        toc: list[TOCItem] = []
        for line in text.splitlines():
            m = re.match(r"^(#{1,4})\s+(.+)$", line.strip())
            if m:
                toc.append(TOCItem(level=len(m.group(1)), title=m.group(2).strip(), page=1))
        return toc


class ParserRegistry:
    """Registry allowing future Level 2 parsers (MinerU / VLM) without changing callers."""

    def __init__(self) -> None:
        self._parsers: dict[str, BaseDocumentParser] = {}
        self.register(PyMuPDFParser())

    def register(self, parser: BaseDocumentParser) -> None:
        self._parsers[parser.name] = parser

    def get(self, name: str = "pymupdf") -> BaseDocumentParser:
        return self._parsers.get(name, self._parsers["pymupdf"])

    def list_names(self) -> list[str]:
        return sorted(self._parsers.keys())


default_parser_registry = ParserRegistry()
