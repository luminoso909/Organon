"""Pluggable document parsing pipeline (Level 1 PyMuPDF + Level 2 MinerU/Audit hooks)."""

from __future__ import annotations

import html
import posixpath
import re
import shutil
import subprocess
import tempfile
import threading
import xml.etree.ElementTree as ET
import zipfile
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from html.parser import HTMLParser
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
_EBOOK_SUFFIXES = {".epub", ".azw3", ".mobi", ".kf8"}


class _HTMLToMarkdownConverter(HTMLParser):
    """Lightweight stdlib HTML-to-Markdown converter tailored for EPUB/MOBI chapters."""

    _SKIP_TAGS = {"script", "style", "head", "title", "noscript", "svg"}
    _BLOCK_TAGS = {"p", "div", "section", "article", "header", "footer", "tr", "hr"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._skip_depth = 0
        self._in_pre = False
        self._list_stack: list[tuple[str, int]] = []
        self._heading_level = 0
        self._in_blockquote = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in self._SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        if t in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            self._heading_level = int(t[1])
            self._parts.append(f"\n\n{'#' * self._heading_level} ")
        elif t == "br":
            self._parts.append("\n")
        elif t == "hr":
            self._parts.append("\n\n---\n\n")
        elif t == "pre":
            self._in_pre = True
            self._parts.append("\n\n```\n")
        elif t == "code" and not self._in_pre:
            self._parts.append("`")
        elif t in {"strong", "b"}:
            self._parts.append("**")
        elif t in {"em", "i"}:
            self._parts.append("*")
        elif t == "blockquote":
            self._in_blockquote = True
            self._parts.append("\n\n> ")
        elif t == "ul":
            self._list_stack.append(("ul", 0))
            self._parts.append("\n")
        elif t == "ol":
            self._list_stack.append(("ol", 0))
            self._parts.append("\n")
        elif t == "li":
            indent = "  " * max(0, len(self._list_stack) - 1)
            if self._list_stack and self._list_stack[-1][0] == "ol":
                kind, cnt = self._list_stack[-1]
                cnt += 1
                self._list_stack[-1] = (kind, cnt)
                self._parts.append(f"\n{indent}{cnt}. ")
            else:
                self._parts.append(f"\n{indent}- ")
        elif t in self._BLOCK_TAGS:
            self._parts.append("\n\n")
        elif t in {"td", "th"}:
            self._parts.append(" | ")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self._SKIP_TAGS:
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth > 0:
            return
        if t in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            self._heading_level = 0
            self._parts.append("\n\n")
        elif t == "pre":
            self._in_pre = False
            self._parts.append("\n```\n\n")
        elif t == "code" and not self._in_pre:
            self._parts.append("`")
        elif t in {"strong", "b"}:
            self._parts.append("**")
        elif t in {"em", "i"}:
            self._parts.append("*")
        elif t == "blockquote":
            self._in_blockquote = False
            self._parts.append("\n\n")
        elif t in {"ul", "ol"}:
            if self._list_stack:
                self._list_stack.pop()
            self._parts.append("\n\n")
        elif t in self._BLOCK_TAGS:
            self._parts.append("\n\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_pre:
            self._parts.append(data)
            return
        cleaned = re.sub(r"[ \t\r\n]+", " ", data)
        if self._in_blockquote:
            cleaned = cleaned.replace("\n", "\n> ")
        self._parts.append(cleaned)

    def to_markdown(self) -> str:
        raw = html.unescape("".join(self._parts))
        lines = [ln.rstrip() for ln in raw.splitlines()]
        out: list[str] = []
        blank_run = 0
        for ln in lines:
            if not ln.strip():
                blank_run += 1
                if blank_run <= 1 and out:
                    out.append("")
            else:
                blank_run = 0
                out.append(ln.lstrip() if not ln.startswith(("  ", "\t")) else ln)
        return "\n".join(out).strip()


def _html_to_markdown(raw_html: str) -> str:
    parser = _HTMLToMarkdownConverter()
    parser.feed(raw_html)
    parser.close()
    return parser.to_markdown()


def _strip_xml_ns(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


class PyMuPDFParser(BaseDocumentParser):
    """Level 1 zero-ops default parser using PyMuPDF (fitz) + native EPUB/AZW3/MOBI support."""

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

        if suffix == ".epub":
            try:
                return self._parse_epub(file_path, title, doc_title)
            except Exception:
                # Fallback to PyMuPDF's built-in EPUB reader if archive structure is unusual
                with _PDF_LOCK:
                    return self._parse_pdf(file_path, title, doc_title, parser_label="epub")

        if suffix in {".azw3", ".mobi", ".kf8"}:
            return self._parse_kindle(file_path, title, doc_title, suffix=suffix.lstrip("."))

        with _PDF_LOCK:
            return self._parse_pdf(file_path, title, doc_title)

    def _parse_epub(self, file_path: Path, title: str | None, doc_title: str) -> ParsedDocument:
        with zipfile.ZipFile(file_path, "r") as zf:
            names_map = {name: name for name in zf.namelist()}

            def read_zip_text(path: str) -> str:
                norm = posixpath.normpath(path).lstrip("/")
                if norm in names_map:
                    return zf.read(norm).decode("utf-8", errors="replace")
                return ""

            # 1. Locate OPF package via META-INF/container.xml
            opf_path = ""
            container_xml = read_zip_text("META-INF/container.xml")
            if container_xml:
                croot = ET.fromstring(container_xml)
                for elem in croot.iter():
                    if _strip_xml_ns(elem.tag) == "rootfile" and elem.attrib.get("full-path"):
                        opf_path = elem.attrib["full-path"]
                        break
            if not opf_path:
                opf_candidates = [n for n in zf.namelist() if n.lower().endswith(".opf")]
                if not opf_candidates:
                    raise ValueError("EPUB 缺少 OPF 清单文件")
                opf_path = opf_candidates[0]

            opf_dir = posixpath.dirname(opf_path)
            opf_xml = read_zip_text(opf_path)
            opf_root = ET.fromstring(opf_xml)

            # Extract metadata title if caller didn't override
            if not title:
                for elem in opf_root.iter():
                    if _strip_xml_ns(elem.tag) == "title" and (elem.text or "").strip():
                        doc_title = (elem.text or "").strip()
                        break

            # Build manifest map (id -> (href, media_type, properties))
            manifest: dict[str, tuple[str, str, str]] = {}
            ncx_href = ""
            nav_href = ""
            for elem in opf_root.iter():
                if _strip_xml_ns(elem.tag) == "item":
                    item_id = elem.attrib.get("id", "")
                    href = elem.attrib.get("href", "")
                    mtype = elem.attrib.get("media-type", "")
                    props = elem.attrib.get("properties", "")
                    if item_id and href:
                        full_href = posixpath.normpath(posixpath.join(opf_dir, href))
                        manifest[item_id] = (full_href, mtype, props)
                        if "nav" in props.split():
                            nav_href = full_href
                        elif mtype == "application/x-dtbncx+xml" or href.lower().endswith(".ncx"):
                            ncx_href = full_href

            # Ordered spine item hrefs
            spine_hrefs: list[str] = []
            for elem in opf_root.iter():
                if _strip_xml_ns(elem.tag) == "itemref":
                    idref = elem.attrib.get("idref", "")
                    if idref in manifest:
                        href, mtype, _ = manifest[idref]
                        if not mtype or "html" in mtype or "xml" in mtype:
                            spine_hrefs.append(href)

            if not spine_hrefs:
                spine_hrefs = sorted(
                    n for n in zf.namelist() if n.lower().endswith((".xhtml", ".html", ".htm"))
                )

            pages: list[ParsedPage] = []
            href_to_page: dict[str, int] = {}
            spine_index_to_page: dict[int, int] = {}
            href_to_spine_idx: dict[str, int] = {}
            heuristic_toc: list[TOCItem] = []

            for spine_idx, href in enumerate(spine_hrefs):
                norm_href = posixpath.normpath(href)
                href_to_spine_idx[norm_href] = spine_idx
                href_to_spine_idx.setdefault(posixpath.basename(norm_href), spine_idx)
                raw_html = read_zip_text(href)
                if not raw_html.strip():
                    continue
                md = _html_to_markdown(raw_html)
                if not md.strip():
                    continue
                page_no = len(pages) + 1
                href_to_page[norm_href] = page_no
                href_to_page[posixpath.basename(norm_href)] = page_no
                spine_index_to_page[spine_idx] = page_no
                pages.append(ParsedPage(page_number=page_no, markdown=md))
                for ln in md.splitlines():
                    m = re.match(r"^(#{1,3})\s+(.+)$", ln.strip())
                    if m:
                        heuristic_toc.append(
                            TOCItem(level=len(m.group(1)), title=m.group(2).strip(), page=page_no)
                        )
                        if len(heuristic_toc) >= 120:
                            break

            if not pages:
                raise ValueError("EPUB 中未提取到有效文本内容")

            def resolve_toc_page(base_dir: str, raw_src: str) -> int | None:
                from urllib.parse import unquote

                clean_src = unquote(raw_src.split("#", 1)[0]).strip()
                if not clean_src:
                    return None
                resolved = posixpath.normpath(posixpath.join(base_dir, clean_src))
                base = posixpath.basename(clean_src)
                if resolved in href_to_page:
                    return href_to_page[resolved]
                if base in href_to_page:
                    return href_to_page[base]
                # Image-only or empty spine item (e.g. cover / backcover): map to nearest
                # preceding text page, or nearest following text page if before first text page.
                s_idx = href_to_spine_idx.get(resolved)
                if s_idx is None:
                    s_idx = href_to_spine_idx.get(base)
                if s_idx is not None:
                    for probe in range(s_idx - 1, -1, -1):
                        if probe in spine_index_to_page:
                            return spine_index_to_page[probe]
                    for probe in range(s_idx + 1, len(spine_hrefs)):
                        if probe in spine_index_to_page:
                            return spine_index_to_page[probe]
                return None

            # Parse NCX TOC if available
            toc: list[TOCItem] = []
            if ncx_href:
                ncx_xml = read_zip_text(ncx_href)
                if ncx_xml:
                    try:
                        ncx_root = ET.fromstring(ncx_xml)
                        ncx_dir = posixpath.dirname(ncx_href)

                        def walk_nav(node: ET.Element, level: int) -> None:
                            for child in node:
                                if _strip_xml_ns(child.tag) == "navPoint":
                                    label = ""
                                    src = ""
                                    for sub in child:
                                        st = _strip_xml_ns(sub.tag)
                                        if st == "navLabel":
                                            label = "".join(sub.itertext()).strip()
                                        elif st == "content":
                                            src = sub.attrib.get("src", "")
                                    if label:
                                        page_num = resolve_toc_page(ncx_dir, src)
                                        if page_num is not None:
                                            toc.append(
                                                TOCItem(
                                                    level=min(level, 4),
                                                    title=label,
                                                    page=page_num,
                                                )
                                            )
                                    walk_nav(child, level + 1)

                        for elem in ncx_root.iter():
                            if _strip_xml_ns(elem.tag) == "navMap":
                                walk_nav(elem, 1)
                                break
                    except ET.ParseError:
                        pass

            # Fallback to EPUB3 nav XHTML if NCX wasn't found
            if not toc and nav_href:
                nav_html = read_zip_text(nav_href)
                nav_dir = posixpath.dirname(nav_href)
                for m in re.finditer(
                    r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>([\s\S]*?)</a>',
                    nav_html,
                    flags=re.IGNORECASE,
                ):
                    src = m.group(1)
                    label = re.sub(r"<[^>]+>", "", html.unescape(m.group(2))).strip()
                    if not label:
                        continue
                    page_num = resolve_toc_page(nav_dir, src)
                    if page_num is not None:
                        toc.append(TOCItem(level=1, title=label, page=page_num))

            final_toc = toc[:160] if toc else heuristic_toc[:120]
            full_md = "\n\n".join(
                f"<!-- page:{p.page_number} -->\n{p.markdown}" for p in pages if p.markdown.strip()
            )
            return ParsedDocument(
                title=doc_title,
                parser_type="epub",
                page_count=len(pages),
                toc=final_toc,
                pages=pages,
                markdown=full_md,
            )

    def _parse_kindle(
        self, file_path: Path, title: str | None, doc_title: str, suffix: str = "mobi"
    ) -> ParsedDocument:
        import mobi

        tempdir = ""
        try:
            tempdir, extracted_path = mobi.extract(str(file_path))
            extracted = Path(extracted_path)
            if extracted.suffix.lower() == ".epub":
                parsed = self._parse_epub(extracted, title, doc_title)
                parsed.parser_type = suffix
                return parsed

            if extracted.is_file():
                raw_html = extracted.read_text(encoding="utf-8", errors="replace")
            else:
                html_files = sorted(Path(tempdir).rglob("*.htm*"))
                if not html_files:
                    raise ValueError(f"无法从 {suffix.upper()} 文件中提取正文内容")
                raw_html = "\n".join(
                    p.read_text(encoding="utf-8", errors="replace") for p in html_files
                )

            full_md = _html_to_markdown(raw_html)
            if not full_md.strip():
                raise ValueError(f"{suffix.upper()} 文件未包含可提取文本（可能受 DRM 加密保护）")

            # Split long single-HTML MOBI into logical chapter pages on H1/H2 headings
            sections = re.split(r"(?m)^(?=#{1,2}\s+)", full_md)
            pages: list[ParsedPage] = []
            toc: list[TOCItem] = []
            for sec in sections:
                sec_clean = sec.strip()
                if not sec_clean:
                    continue
                page_no = len(pages) + 1
                pages.append(ParsedPage(page_number=page_no, markdown=sec_clean))
                first_line = sec_clean.splitlines()[0].strip()
                hm = re.match(r"^(#{1,3})\s+(.+)$", first_line)
                if hm:
                    toc.append(
                        TOCItem(level=len(hm.group(1)), title=hm.group(2).strip(), page=page_no)
                    )

            if not pages:
                pages = [ParsedPage(page_number=1, markdown=full_md)]

            combined_md = "\n\n".join(
                f"<!-- page:{p.page_number} -->\n{p.markdown}" for p in pages if p.markdown.strip()
            )
            return ParsedDocument(
                title=doc_title,
                parser_type=suffix,
                page_count=len(pages),
                toc=toc[:160],
                pages=pages,
                markdown=combined_md,
            )
        finally:
            if tempdir:
                shutil.rmtree(tempdir, ignore_errors=True)

    def _parse_pdf(
        self,
        file_path: Path,
        title: str | None,
        doc_title: str,
        parser_label: str | None = None,
    ) -> ParsedDocument:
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
                parser_type=parser_label or self.name,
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


class MinerUDocumentParser(BaseDocumentParser):
    """Level 2 OCR/layout parser powered by local MinerU CLI (`mineru`)."""

    name = "mineru"

    def __init__(self, command: str = "mineru", timeout_seconds: float = 300.0) -> None:
        self.command = (command or "mineru").strip() or "mineru"
        self.timeout_seconds = timeout_seconds

    def parse(self, file_path: Path, title: str | None = None) -> ParsedDocument:
        resolved = shutil.which(self.command)
        if not resolved:
            raise RuntimeError(
                f"未在本机检测到 MinerU 命令「{self.command}」，"
                "请先安装 MinerU 后再启用扫描版 PDF OCR。"
            )
        doc_title = title or file_path.stem
        with tempfile.TemporaryDirectory(prefix="organon_mineru_") as tmp:
            out_dir = Path(tmp) / "out"
            out_dir.mkdir(parents=True, exist_ok=True)
            proc = subprocess.run(
                [resolved, "-p", str(file_path), "-o", str(out_dir)],
                capture_output=True,
                text=True,
                timeout=self.timeout_seconds,
            )
            if proc.returncode != 0:
                err = (proc.stderr or proc.stdout or "").strip()[:300]
                raise RuntimeError(f"MinerU 解析失败：{err or f'exit {proc.returncode}'}")

            md_files = sorted(out_dir.rglob("*.md"))
            if not md_files:
                raise RuntimeError("MinerU 执行完成但未生成 Markdown 输出文件")
            md_file = max(md_files, key=lambda p: p.stat().st_size)
            md_text = md_file.read_text(encoding="utf-8", errors="replace").strip()

            # Copy extracted images alongside the document folder if present
            dest_images = file_path.parent / "images"
            for img_dir in out_dir.rglob("images"):
                if img_dir.is_dir():
                    dest_images.mkdir(parents=True, exist_ok=True)
                    for img in img_dir.iterdir():
                        if img.is_file():
                            shutil.copy2(img, dest_images / img.name)

        toc: list[TOCItem] = []
        for line in md_text.splitlines():
            m = re.match(r"^(#{1,4})\s+(.+)$", line.strip())
            if m:
                toc.append(TOCItem(level=len(m.group(1)), title=m.group(2).strip(), page=1))
        return ParsedDocument(
            title=doc_title,
            parser_type="mineru",
            page_count=1,
            toc=toc,
            pages=[ParsedPage(page_number=1, markdown=md_text)],
            markdown=md_text,
            meta={"ocr_engine": "mineru"},
        )


def is_likely_scanned_pdf(parsed: ParsedDocument) -> bool:
    """Heuristic check for image-only scanned PDFs with almost no extractable text."""
    if parsed.page_count <= 0:
        return False
    plain = re.sub(r"\s+", "", parsed.markdown or "")
    return (len(plain) / max(1, parsed.page_count)) < 30


def html_to_markdown(raw_html: str) -> tuple[str, str]:
    """Convert raw webpage HTML into (title, clean_markdown) using stdlib HTMLParser."""
    title_match = re.search(r"<title[^>]*>(.*?)</title>", raw_html, flags=re.IGNORECASE | re.DOTALL)
    title = html.unescape(re.sub(r"\s+", " ", title_match.group(1)).strip()) if title_match else ""

    # Strip noisy chrome blocks before conversion
    cleaned = re.sub(
        r"<(script|style|noscript|nav|footer|aside|iframe)\b[^>]*>.*?</\1>",
        "",
        raw_html,
        flags=re.IGNORECASE | re.DOTALL,
    )
    conv = _HTMLToMarkdownConverter()
    conv.feed(cleaned)
    conv.close()
    md = conv.to_markdown()
    return title, md


class ParserRegistry:
    """Registry allowing future Level 2 parsers (MinerU / VLM) without changing callers."""

    def __init__(self) -> None:
        self._parsers: dict[str, BaseDocumentParser] = {}
        self.register(PyMuPDFParser())
        self.register(MinerUDocumentParser())

    def register(self, parser: BaseDocumentParser) -> None:
        self._parsers[parser.name] = parser

    def get(self, name: str = "pymupdf") -> BaseDocumentParser:
        return self._parsers.get(name, self._parsers["pymupdf"])

    def list_names(self) -> list[str]:
        return sorted(self._parsers.keys())


default_parser_registry = ParserRegistry()
