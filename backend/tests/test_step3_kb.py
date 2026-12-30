"""Step 3 tests: PyMuPDF parsing, chunking, single-category enforcement & hybrid RAG."""

from __future__ import annotations

from pathlib import Path

import pymupdf
import pytest
from fastapi.testclient import TestClient

from organon.db.connection import Database
from organon.db.schema import init_db
from organon.kb.chunker import chunk_parsed_document
from organon.kb.embedder import BaseEmbedder
from organon.kb.parser import ParsedDocument, ParsedPage
from organon.kb.retriever import KBService
from organon.main import create_app
from organon.models.settings import EmbeddingConfig


class FakeEmbedder(BaseEmbedder):
    name = "fake-4d"

    async def embed(self, texts: list[str]) -> list[list[float]]:
        vecs: list[list[float]] = []
        for t in texts:
            low = t.lower()
            vecs.append(
                [
                    1.0 if ("eigen" in low or "spectral" in low) else 0.05,
                    1.0 if ("gradient" in low or "loss" in low) else 0.05,
                    1.0 if ("attention" in low or "rope" in low) else 0.05,
                    0.5,
                ]
            )
        return vecs


def _make_sample_pdf(path: Path) -> bytes:
    doc = pymupdf.open()
    p1 = doc.new_page()
    p1.insert_text((72, 72), "Chapter 1 Spectral Theorem", fontsize=18)
    p1.insert_text(
        (72, 110),
        "Every Hermitian matrix admits an orthonormal eigenbasis with real eigenvalues.",
        fontsize=11,
    )
    p2 = doc.new_page()
    p2.insert_text((72, 72), "Chapter 2 Rotary Position Embeddings", fontsize=18)
    p2.insert_text(
        (72, 110),
        "RoPE encodes relative positional information by rotating query and key vectors.",
        fontsize=11,
    )
    doc.set_toc([[1, "Chapter 1 Spectral Theorem", 1], [1, "Chapter 2 RoPE", 2]])
    raw = doc.tobytes()
    path.write_bytes(raw)
    doc.close()
    return raw


def test_chunker_protects_latex_and_tables() -> None:
    md = """# Linear Algebra

Intro paragraph discussing orthogonality and matrix decompositions in detail.

$$
A = Q \\Lambda Q^\\top = \\sum_{i=1}^{n} \\lambda_i q_i q_i^\\top
$$

| Property | Symmetric | Unitary |
| --- | --- | --- |
| Eigenvalues | Real | Unit circle |
| Inverse | Any | Conjugate transpose |

Closing paragraph explaining numerical stability of Householder reflections.
"""
    doc = ParsedDocument(
        title="Test",
        parser_type="markdown",
        page_count=1,
        pages=[ParsedPage(page_number=1, markdown=md)],
        markdown=md,
    )
    chunks = chunk_parsed_document(doc, max_chars=220, overlap_chars=40)
    assert len(chunks) >= 2
    math_chunks = [c for c in chunks if "Q \\Lambda Q^\\top" in c.content]
    assert len(math_chunks) == 1
    assert math_chunks[0].content.count("$$") == 2
    table_chunks = [c for c in chunks if "| Property | Symmetric | Unitary |" in c.content]
    assert len(table_chunks) == 1
    assert "| Inverse | Any | Conjugate transpose |" in table_chunks[0].content


@pytest.mark.asyncio
async def test_kb_category_enforcement_and_hybrid_search(tmp_path: Path) -> None:
    db = Database(tmp_path / "organon.db")
    init_db(db)
    kb = KBService(db, tmp_path / "kb")
    pdf_bytes = _make_sample_pdf(tmp_path / "sample.pdf")

    # 1. Ingest uncategorized first -> MUST NOT be searchable by RAG until categorized
    doc1 = await kb.ingest_bytes(
        filename="sample.pdf",
        content=pdf_bytes,
        embedding_cfg=EmbeddingConfig(provider="disabled"),
        embedder_override=FakeEmbedder(),
    )
    assert doc1["category_id"] is None
    assert (tmp_path / "kb" / f"kb_{doc1['id']}" / "parsed.md").is_file()

    uncat_hits = await kb.search(
        query="Hermitian eigenvalues",
        embedding_cfg=EmbeddingConfig(provider="disabled"),
        embedder_override=FakeEmbedder(),
    )
    assert uncat_hits == []

    # 2. Create two categories and assign doc1 -> Cat A, doc2 -> Cat B
    cat_a = kb.create_category("Linear Algebra", "Matrices & spectral theory")
    cat_b = kb.create_category("Optimization", "Gradient methods")

    assigned = kb.assign_document_category(doc1["id"], cat_a["id"])
    assert assigned is not None and assigned["category_id"] == cat_a["id"]

    doc2 = await kb.ingest_bytes(
        filename="optim.md",
        content=b"# Optimization\n\nStochastic gradient descent minimizes empirical loss.",
        embedding_cfg=EmbeddingConfig(provider="disabled"),
        category_id=cat_b["id"],
        embedder_override=FakeEmbedder(),
    )
    assert doc2["category_id"] == cat_b["id"]

    # 3. Search scoped to Category A returns only doc1
    hits_a = await kb.search(
        query="Hermitian eigenvalues",
        embedding_cfg=EmbeddingConfig(provider="disabled"),
        category_ids=[cat_a["id"]],
        embedder_override=FakeEmbedder(),
    )
    assert hits_a
    assert all(h["doc_id"] == doc1["id"] for h in hits_a)
    assert hits_a[0]["category_id"] == cat_a["id"]
    if db.vec_available:
        assert hits_a[0]["match_source"] == "hybrid"

        class MovingEmbedder(FakeEmbedder):
            async def embed(self, texts):
                kb.assign_document_category(doc1["id"], self.destination)
                return await super().embed(texts)

        for destination in (None, cat_b["id"]):
            embedder = MovingEmbedder()
            embedder.destination = destination
            kb.assign_document_category(doc1["id"], cat_a["id"])
            assert not await kb.search(
                query="Hermitian eigenvalues",
                embedding_cfg=EmbeddingConfig(provider="disabled"),
                category_ids=[cat_a["id"]],
                embedder_override=embedder,
            )

    # 4. Reassign doc1 to Category B (single category only)
    kb.assign_document_category(doc1["id"], cat_b["id"])
    assert (
        await kb.search(
            query="Hermitian eigenvalues",
            embedding_cfg=EmbeddingConfig(provider="disabled"),
            category_ids=[cat_a["id"]],
            embedder_override=FakeEmbedder(),
        )
        == []
    )

    # 5. Deleting Category B safely uncategorizes docs instead of deleting them
    assert kb.delete_category(cat_b["id"]) is True
    doc1_after = kb.get_document(doc1["id"])
    assert doc1_after is not None and doc1_after["category_id"] is None


def test_kb_category_rest_endpoints(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    client = TestClient(app)

    cat = client.post("/api/kb/categories", json={"name": "ML Systems"}).json()
    cat_id = cat["id"]

    res = client.post(
        "/api/kb/upload",
        files={"file": ("notes.md", b"# Attention\n\nScaled dot-product attention.", "text/plain")},
        data={"title": "Transformer Notes", "category_id": cat_id},
    )
    assert res.status_code == 200
    doc = res.json()
    assert doc["category_id"] == cat_id

    # Rename category
    renamed = client.patch(
        f"/api/kb/categories/{cat_id}", json={"name": "LLM Systems"}
    ).json()
    assert renamed["name"] == "LLM Systems"

    # Category-scoped search works
    search = client.post("/api/kb/search", json={"query": "dot-product", "category_ids": [cat_id]})
    assert search.status_code == 200
    assert len(search.json()["hits"]) >= 1

    # Uncategorize document -> excluded from RAG search
    uncat = client.patch(f"/api/kb/documents/{doc['id']}/category", json={"category_id": None})
    assert uncat.status_code == 200
    assert uncat.json()["category_id"] is None
    search2 = client.post("/api/kb/search", json={"query": "dot-product"})
    assert search2.json()["hits"] == []


def test_overlap_page_and_rejected_upload_cleanup(tmp_path: Path) -> None:
    pages = [ParsedPage(i, text) for i, text in enumerate(["a" * 22, "tail", "b" * 22], 1)]
    doc = ParsedDocument("book", "pymupdf", 3, [], pages, "")
    chunks = chunk_parsed_document(doc, max_chars=32, overlap_chars=4)
    assert [(c.page_start, c.page_end) for c in chunks] == [(1, 2), (2, 3)]

    client = TestClient(create_app(tmp_path, enable_watcher=False))
    with pymupdf.open() as blank:
        blank.new_page()
        for content in (blank.tobytes(), b"not a PDF", b""):
            response = client.post("/api/kb/upload", files={"file": ("test.pdf", content)})
            assert response.status_code == 400, response.text
            assert not list((tmp_path / "kb").iterdir())


@pytest.mark.asyncio
async def test_scoped_vector_neighbors_and_dimension_guard(tmp_path: Path) -> None:
    db = Database(tmp_path / "organon.db")
    init_db(db)
    if not db.vec_available:
        pytest.skip("sqlite-vec unavailable")
    kb = KBService(db, tmp_path / "kb")
    config = EmbeddingConfig(provider="disabled")
    small = kb.create_category("small")["id"]
    large = kb.create_category("large")["id"]

    async def ingest(cat, content, embedder):
        return await kb.ingest_bytes(
            "book.md", content, config, category_id=cat, embedder_override=embedder
        )

    for _ in range(6):
        await ingest(large, b"spectral", FakeEmbedder())
    one = await ingest(small, b"attention", FakeEmbedder())

    class Different(FakeEmbedder):
        async def embed(self, texts):
            return [[1.0, 0.0] for _ in texts]

    with pytest.raises(ValueError, match="维"):
        await ingest(small, b"new book", Different())
    assert len(list((tmp_path / "kb").iterdir())) == 7
    hits = await kb.search(
        "eigen", config, category_ids=[small], top_k=1, embedder_override=FakeEmbedder()
    )
    assert [(h["doc_id"], h["match_source"]) for h in hits] == [(one["id"], "vec")]
