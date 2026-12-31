"""Tests for v1.1.1: 4-chain model routing, context_length, 9 question types & AI practice."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from io import BytesIO
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from organon.main import create_app
from organon.models.settings import APIProviderConfig, AppSettings
from organon.providers.llm import (
    BaseLLMProvider,
    DirectAPIProvider,
    LLMMessage,
    NativeCLIAgentProvider,
    resolve_llm_provider,
)
from organon.services.question_service import (
    QUESTION_TYPES,
    extract_choice_data,
    normalize_question_type,
)


class _StubPracticeLLM(BaseLLMProvider):
    def __init__(self, reply: str, ocr_reply: str = "$$x^2 + y^2 = 1$$") -> None:
        self.reply = reply
        self.ocr_reply = ocr_reply
        self.multimodal_called = False

    async def complete(self, messages: list[LLMMessage], temperature: float = 0.3) -> str:
        return self.reply

    async def complete_multimodal(
        self,
        system_prompt: str,
        user_text: str,
        image_data_urls: list[str],
        temperature: float = 0.2,
    ) -> str:
        self.multimodal_called = True
        return self.ocr_reply

    async def stream(
        self, messages: list[LLMMessage], temperature: float = 0.4
    ) -> AsyncIterator[str]:
        yield self.reply


def _png() -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (2, 2)).save(buffer, "PNG")
    return buffer.getvalue()


def test_four_model_chains_and_context_length(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    with TestClient(app) as client:
        resp = client.get("/api/settings")
        assert resp.status_code == 200
        models = resp.json()["settings"]["models"]
        assert models["providers"][0]["context_length"] == 128000

        models["providers"][0]["context_length"] = 65536
        models["bindings"]["chat_override_api"] = True
        models["bindings"]["chat_provider_id"] = "deepseek"
        models["bindings"]["chat_model"] = "deepseek-chat"
        models["bindings"]["practice_override_api"] = True
        models["bindings"]["practice_provider_id"] = "deepseek"
        models["bindings"]["practice_model"] = "deepseek-reasoner"

        patched = client.patch("/api/settings", json={"models": models})
        assert patched.status_code == 200, patched.text
        saved_models = patched.json()["settings"]["models"]
        assert saved_models["providers"][0]["context_length"] == 65536
        assert saved_models["bindings"]["practice_override_api"] is True
        assert saved_models["bindings"]["practice_model"] == "deepseek-reasoner"
        assert saved_models["bindings"]["pet_enabled"] is False

    # Verify resolve_llm_provider routes `practice` independently and preserves context_length
    s = AppSettings()
    s.models.providers = [
        APIProviderConfig(
            id="p_main",
            name="Main",
            base_url="https://api.example.com/v1",
            api_key="sk-main-key",
            models=["main-model"],
            context_length=200000,
            enabled=True,
        ),
        APIProviderConfig(
            id="p_practice",
            name="Practice",
            base_url="https://api.example.com/v1",
            api_key="sk-practice-key",
            models=["fast-practice"],
            context_length=32768,
            enabled=True,
        ),
    ]
    s.models.bindings.active_provider_id = "p_main"
    s.models.bindings.active_model = "main-model"
    s.models.bindings.practice_override_api = True
    s.models.bindings.practice_provider_id = "p_practice"
    s.models.bindings.practice_model = "fast-practice"

    main_llm = resolve_llm_provider(s, "chapter")
    prac_llm = resolve_llm_provider(s, "practice")
    assert isinstance(main_llm, DirectAPIProvider)
    assert isinstance(prac_llm, DirectAPIProvider)
    assert main_llm.model == "main-model"
    assert main_llm.context_length == 200000
    assert prac_llm.model == "fast-practice"
    assert prac_llm.context_length == 32768
    s.models.bindings.active_engine = "cli"
    s.models.bindings.chat_override_api = True
    s.models.bindings.practice_override_api = False
    assert isinstance(resolve_llm_provider(s, "practice"), NativeCLIAgentProvider)


def test_nine_question_types_order_and_legacy_mapping() -> None:
    assert "translation" not in QUESTION_TYPES
    assert QUESTION_TYPES[-1] == "synthesis"
    assert len(QUESTION_TYPES) == 9
    assert normalize_question_type("problem") == "calculation"
    assert normalize_question_type("creative") == "synthesis"
    assert normalize_question_type("feynman") == "feynman"

    cd = extract_choice_data(
        "下列哪项正确？\nA. 选项甲\nB. 选项乙\nC. 选项丙\nD. 选项丁",
        "正确答案：B。解析略。",
    )
    assert len(cd["options"]) == 4
    assert cd["correct_options"] == ["B"]
    assert cd["multi"] is False


def _seed_question(app, qid: str, qtype: str, stem: str, answer: str) -> None:
    course = app.state.course_service.list_courses()
    cid = course[0]["id"] if course else app.state.course_service.create_course("测试课程")["id"]
    with app.state.db.session() as conn:
        conn.execute(
            """
            INSERT INTO question_units(
                id, course_id, chapter_id, chapter_number, round_number,
                question_type, title, difficulty, status, flagged,
                answer_revealed, knowledge_points_json, extra_meta_json,
                blocks_json, review_json, updated_at
            ) VALUES (?, ?, NULL, 1, 1, ?, '测试题', 'medium', 'todo', 0, 0,
                      '[]', '{}', ?, '{}', '2026-01-01')
            """,
            (
                qid,
                cid,
                qtype,
                json.dumps(
                    [
                        {"type": "stem", "content": stem},
                        {"type": "answer", "content": answer},
                        {"type": "idea", "content": ""},
                    ],
                    ensure_ascii=False,
                ),
            ),
        )


@pytest.mark.asyncio
async def test_practice_evaluate_proof_ocr_and_feynman(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    svc = app.state.question_service
    settings = AppSettings()

    # 1. Calculation AI scoring
    _seed_question(app, "q_calc", "calculation", "求 2+3", "答案：5")
    calc_res = await svc.evaluate_practice_answer(
        "q_calc",
        settings,
        user_answer="5",
        llm_override=_StubPracticeLLM('{"score": 100, "is_correct": true, "summary": "完全正确"}'),
    )
    assert calc_res is not None
    fb = calc_res["extra_meta"]["practice"]["ai_feedback"]
    assert fb["score"] == 100
    assert fb["is_correct"] is True

    # 2. Essay evaluation reveals reference answer and does not score
    _seed_question(app, "q_essay", "essay", "论述某主题", "参考思路：A/B")
    essay_res = await svc.evaluate_practice_answer(
        "q_essay",
        settings,
        user_answer="我的论述内容",
        llm_override=_StubPracticeLLM(
            '{"strengths": ["结构清晰"], "weaknesses": ["缺少反例"], "summary": "整体良好"}'
        ),
    )
    assert essay_res is not None
    assert essay_res["answer_revealed"] is True
    assert "score" not in essay_res["extra_meta"]["practice"]["ai_feedback"]

    # 3. Proof image upload + OCR LaTeX persistence + evaluation
    _seed_question(app, "q_proof", "proof", "证明命题 P", "分步证明略")
    uploaded = svc.upload_proof_image(
        "q_proof", "step1.png", _png()
    )
    assert uploaded is not None
    with pytest.raises(ValueError):
        svc.upload_proof_image("q_proof", "bad.png", b"not an image")
    imgs = uploaded["extra_meta"]["practice"]["proof_images"]
    assert len(imgs) == 1
    stub_proof = _StubPracticeLLM(
        '{"strengths": ["步骤清晰"], "weaknesses": ["补全边界"], "summary": "证明基本成立"}',
        ocr_reply="$$\\forall x \\in \\mathbb{R}, x^2 \\ge 0$$",
    )
    proof_res = await svc.evaluate_practice_answer(
        "q_proof", settings, user_answer="", llm_override=stub_proof
    )
    assert proof_res is not None
    assert stub_proof.multimodal_called is True
    saved_img = proof_res["extra_meta"]["practice"]["proof_images"][0]
    assert "x^2" in saved_img["ocr_latex"]

    # 4. Feynman questioning multi-turn scoring & follow-up
    _seed_question(app, "q_feyn", "feynman", "请用直白语言解释特征值", "评分维度：几何直觉")
    feyn_res = await svc.submit_feynman_turn(
        "q_feyn",
        settings,
        explanation="矩阵作用在特征向量上只做伸缩不旋转",
        llm_override=_StubPracticeLLM(
            '{"ai_score": 86, "ai_feedback": "直觉很好", '
            '"ai_followup": "那如果特征值是负数或复数呢？", "completed": false}'
        ),
    )
    assert feyn_res is not None
    turns = feyn_res["extra_meta"]["practice"]["feynman_turns"]
    assert len(turns) == 1
    assert turns[0]["ai_score"] == 86
    assert "负数" in turns[0]["ai_followup"]


def test_http_practice_routes_legacy_filter_and_context_trim(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    _seed_question(
        app,
        "q_old_prob",
        "problem",
        "老计算题题干",
        "答案：42",
    )
    _seed_question(
        app,
        "q_choice_http",
        "choice",
        "下列哪项正确？\nA. 甲\nB. 乙\nC. 丙\nD. 丁",
        "正确答案：C",
    )

    with TestClient(app) as client:
        # Filtering by `calculation` must also return legacy `problem` rows
        listed = client.get("/api/questions", params={"question_type": "calculation"})
        assert listed.status_code == 200
        ids = [q["id"] for q in listed.json()]
        assert "q_old_prob" in ids
        assert listed.json()[0]["question_type"] == "calculation"

        # Markdown export uses updated Chinese labels for all new types
        exported = client.post("/api/questions/export", json={"scope": "all"})
        assert exported.status_code == 200
        assert "题型：计算" in exported.json()["markdown"]

        # Save choice selection via HTTP route & verify correctness calculation
        saved = client.post(
            "/api/questions/q_choice_http/practice/save",
            json={"choice_selected": ["C"], "choice_checked": True},
        )
        assert saved.status_code == 200
        prac = saved.json()["extra_meta"]["practice"]
        assert prac["choice_selected"] == ["C"]
        assert prac["choice_checked"] is True
        assert prac["choice_correct"] is True

        # Proof image HTTP upload -> GET -> DELETE roundtrip
        up = client.post(
            "/api/questions/q_old_prob/practice/proof-image",
            files={"file": ("hand.png", _png(), "image/png")},
        )
        assert up.status_code == 200
        fname = up.json()["extra_meta"]["practice"]["proof_images"][0]["filename"]
        fetched = client.get(f"/api/questions/q_old_prob/practice/proof-image/{fname}")
        assert fetched.status_code == 200
        assert fetched.content.startswith(b"\x89PNG")
        deleted = client.delete(f"/api/questions/q_old_prob/practice/proof-image/{fname}")
        assert deleted.status_code == 200
        assert deleted.json()["extra_meta"]["practice"]["proof_images"] == []

    # Verify DirectAPIProvider trims old middle turns when context_length is small
    small_cfg = APIProviderConfig(
        id="small",
        name="Small",
        base_url="https://api.example.com/v1",
        api_key="sk-test",
        models=["m"],
        context_length=2048,
        enabled=True,
    )
    provider = DirectAPIProvider(small_cfg, model="m")
    msgs = [
        LLMMessage("system", "sys"),
        LLMMessage("user", "old1 " * 600),
        LLMMessage("assistant", "old2 " * 600),
        LLMMessage("user", "latest question"),
    ]
    trimmed = provider._trim_messages(msgs)
    assert trimmed[0]["role"] == "system"
    assert trimmed[-1]["content"] == "latest question"
    assert len(trimmed) < len(msgs)
    with pytest.raises(ValueError, match="上下文"):
        provider._trim_messages([msgs[0], LLMMessage("user", "x" * 5000)])
    with pytest.raises(ValueError, match="上下文"):
        provider._trim_messages([msgs[0], msgs[-1]], image_count=2)


@pytest.mark.asyncio
async def test_onboarding_unified_dirs_rag_diversity_and_webpage_import(tmp_path: Path) -> None:
    from organon.kb.parser import ParsedDocument, html_to_markdown, is_likely_scanned_pdf

    app = create_app(data_dir=tmp_path / "fresh_data", enable_watcher=False)
    with TestClient(app) as client:
        # 1. Fresh install has onboarding_completed=False and unified notes/private/profile dirs
        s0 = client.get("/api/settings").json()
        assert s0["settings"]["general"]["onboarding_completed"] is False
        assert s0["settings"]["general"]["notes_dir"].endswith("/notes")
        assert s0["settings"]["general"]["private_dir"].endswith("/private")
        assert "ideas_dir" not in s0["settings"]["general"]
        assert s0["settings"]["rag"]["top_k"] == 8
        assert s0["settings"]["rag"]["auto_refresh_before_generation"] is True

        # Complete onboarding & customize RAG top_k
        new_root = tmp_path / "OrganonData"
        patched = client.patch(
            "/api/settings",
            json={
                "general": {"data_root": str(new_root), "onboarding_completed": True},
                "rag": {
                    "top_k": 12,
                    "chapter_top_k": 10,
                    "question_top_k": 9,
                    "chat_top_k": 5,
                    "auto_refresh_before_generation": True,
                    "enable_doc_diversity": True,
                    "mineru_enabled": False,
                    "mineru_command": "mineru",
                },
            },
        )
        assert patched.status_code == 200, patched.text
        g = patched.json()["settings"]["general"]
        assert g["onboarding_completed"] is True
        assert (new_root / "notes").is_dir()
        assert (new_root / "private").is_dir()
        assert not (new_root / "ideas").exists()
        assert (new_root / "profile").is_dir()
        assert patched.json()["settings"]["rag"]["top_k"] == 12

        # 2. SSRF guard rejects localhost/private IPs on /api/kb/import-url
        bad_url = client.post("/api/kb/import-url", json={"url": "http://127.0.0.1:8765/secret"})
        assert bad_url.status_code == 400
        assert "安全限制" in bad_url.json()["detail"]

        # 3. Multi-document diversity recall ensures hits across 4 mounted docs
        cat = client.post("/api/kb/categories", json={"name": "多书测试"}).json()
        kb = app.state.kb
        for idx in range(4):
            body = (
                f"# 教材 {idx}\n\n"
                + ("奇异值分解 核心原理 " * (40 if idx == 0 else 4))
                + f"\n独特结论编号 DOC_{idx}\n"
            )
            await kb.ingest_bytes(
                filename=f"book_{idx}.md",
                content=body.encode("utf-8"),
                embedding_cfg=AppSettings().models.embedding,
                title=f"教材 {idx}",
                category_id=cat["id"],
            )

        hits = await kb.search(
            query="奇异值分解",
            embedding_cfg=AppSettings().models.embedding,
            category_ids=[cat["id"]],
            top_k=4,
            enable_doc_diversity=True,
        )
        hit_doc_titles = {h["doc_title"] for h in hits}
        assert len(hit_doc_titles) == 4

    # 4. HTML-to-Markdown and scanned PDF heuristic
    title, md = html_to_markdown(
        "<html><head><title>测试文章</title><style>body{}</style></head>"
        "<body><nav>导航</nav><article><h1>主标题</h1><p>正文内容段落。</p></article></body></html>"
    )
    assert title == "测试文章"
    assert "主标题" in md and "正文内容段落" in md and "导航" not in md

    scanned = ParsedDocument(title="scan", parser_type="pymupdf", page_count=10, markdown="   ")
    assert is_likely_scanned_pdf(scanned) is True


@pytest.mark.asyncio
async def test_multi_subquestion_choice_and_hint_generation(tmp_path: Path) -> None:
    stem = (
        "本题包含 3 道递进选择题：\n\n"
        "(1) 第一题：\nA. $a_1$\nB. $b_1$\nC. $c_1$\nD. $d_1$\n\n"
        "(2) 第二题：\nA. $a_2$\nB. $b_2$\nC. $c_2$\nD. $d_2$\n\n"
        "(3) 第三题：\nA. $a_3$\nB. $b_3$\nC. $c_3$\nD. $d_3$"
    )
    ans = "(1) 正确答案：B\n解析1\n\n(2) 正确答案：A\n解析2\n\n(3) 正确答案：D\n解析3"
    cd = extract_choice_data(stem, ans)
    assert len(cd["sub_questions"]) == 3
    assert cd["sub_questions"][0]["correct_options"] == ["B"]
    assert cd["sub_questions"][1]["correct_options"] == ["A"]
    assert cd["sub_questions"][2]["correct_options"] == ["D"]

    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    _seed_question(app, "q_multi_c", "choice", stem, ans)
    svc = app.state.question_service

    # Save sub-question 0 (correct B) and sub-question 2 (wrong C) independently
    r0 = svc.save_practice_state(
        "q_multi_c", choice_selected=["B"], choice_checked=True, choice_sub_index=0
    )
    r2 = svc.save_practice_state(
        "q_multi_c", choice_selected=["C"], choice_checked=True, choice_sub_index=2
    )
    assert r0 is not None and r2 is not None
    sub_ans = r2["extra_meta"]["practice"]["choice_sub_answers"]
    assert sub_ans["0"]["correct"] is True
    assert sub_ans["2"]["correct"] is False

    # Hint is authored upfront during question generation rather than generated lazily
    authored = await svc._author_single_question(
        llm=_StubPracticeLLM(
            json.dumps(
                {
                    "title": "基变换与逆矩阵顺序",
                    "knowledge_points": ["基变换"],
                    "source_mode": "llm",
                    "source_citations": [],
                    "sub_question_count": 2,
                    "stem_md": "(1) 验证基变换公式。",
                    "hint_md": "- 先检查基变换矩阵的左右乘顺序。\n- 再验证逆矩阵顺序。",
                    "answer_md": "(1) 推导完毕。",
                    "interactive_html": "",
                },
                ensure_ascii=False,
            )
        ),
        course={"id": "c1", "title": "线性代数"},
        detail={"chapter_number": 1, "title": "基变换"},
        slot={
            "title": "基变换与逆矩阵顺序",
            "difficulty": "medium",
            "question_type": "calculation",
            "knowledge_points": ["基变换"],
            "source_mode": "llm",
            "sub_plan": "递进推导",
        },
        direction="",
        chapter_context="",
        rag_context="",
        prior_titles=[],
    )
    assert "基变换矩阵" in authored["hint_md"]


def test_generate_terminal_shortcuts_from_registered_cli(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    with TestClient(app) as client:
        # Register two CLI agents in settings
        cur = client.get("/api/settings").json()["settings"]["models"]
        cur["registered_cli_agents"] = [
            {
                "id": "codex",
                "name": "Codex CLI",
                "command": "codex",
                "version": "1.0.0",
                "path": "/usr/local/bin/codex",
                "invocation_style": "codex",
                "prompt_args": ["exec", "-"],
            },
            {
                "id": "agy",
                "name": "Antigravity CLI",
                "command": "agy",
                "version": "0.5.0",
                "path": "/usr/local/bin/agy",
                "invocation_style": "agy",
                "prompt_args": ["-p", "{prompt}"],
            },
        ]
        cur["terminal_shortcuts"] = []
        assert client.patch("/api/settings", json={"models": cur}).status_code == 200

        res = client.post("/api/terminal/shortcuts/generate-from-cli")
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["added_count"] == 2
        cmds = {s["command"] for s in data["shortcuts"]}
        assert cmds == {"codex", "agy"}

        # Calling a second time is idempotent and does not duplicate
        res2 = client.post("/api/terminal/shortcuts/generate-from-cli")
        assert res2.status_code == 200
        assert res2.json()["added_count"] == 0


def test_kb_refresh_imports_dropped_files_and_doc_folders(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    with TestClient(app) as client:
        cat = client.post("/api/kb/categories", json={"name": "线性代数"}).json()
        kb_dir: Path = app.state.kb.kb_dir

        # 1. Drop a raw markdown file under category subfolder
        sub = kb_dir / "线性代数"
        sub.mkdir(parents=True, exist_ok=True)
        (sub / "矩阵分解讲义.md").write_text(
            "# 矩阵分解\n\n奇异值分解 SVD 与特征值分解的核心联系。", encoding="utf-8"
        )

        # 2. Drop a pre-existing doc_<id> folder (copied from another data_root)
        copied_dir = kb_dir / "doc_abc12345"
        copied_dir.mkdir(parents=True, exist_ok=True)
        (copied_dir / "original.md").write_text(
            "# 叙事学导论\n\n聚焦视角与不可靠叙述者。", encoding="utf-8"
        )

        r1 = client.post("/api/kb/refresh")
        assert r1.status_code == 200, r1.text
        d1 = r1.json()
        assert d1["imported_count"] == 2
        assert len(d1["documents"]) == 2
        by_title = {doc["title"]: doc for doc in d1["documents"]}
        assert by_title["矩阵分解讲义"]["category_id"] == cat["id"]
        assert "叙事学导论" in by_title or "original" in by_title

        # Second refresh is idempotent
        r2 = client.post("/api/kb/refresh")
        assert r2.status_code == 200
        assert r2.json()["imported_count"] == 0
        assert len(r2.json()["documents"]) == 2


def test_course_archive_zip_restore_and_cross_project_ideas(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    with TestClient(app) as client:
        course = client.post("/api/courses", json={"title": "归档测试课程", "brief": "测试"}).json()
        cid = course["id"]

        # Create an anchored idea annotation and verify global /api/ideas aggregation
        idea_res = client.post(
            f"/api/courses/{cid}/ideas",
            json={
                "source_type": "document",
                "quote_text": "核心命题",
                "content_md": "我的批注笔记",
            },
        )
        assert idea_res.status_code == 200, idea_res.text
        all_ideas = client.get("/api/ideas").json()
        assert len(all_ideas) == 1
        assert all_ideas[0]["course_title"] == "归档测试课程"
        assert all_ideas[0]["content_md"] == "我的批注笔记"

        # Archive course into compressed .zip
        arch = client.post(f"/api/courses/{cid}/archive")
        assert arch.status_code == 200, arch.text
        zip_name = arch.json()["filename"]
        assert zip_name.endswith(".zip")
        assert client.get("/api/courses").json() == []

        archives = client.get("/api/courses/archives").json()
        assert len(archives) == 1
        assert archives[0]["title"] == "归档测试课程"

        # One-click restore brings back course and its ideas
        restored = client.post(f"/api/courses/archives/{zip_name}/restore")
        assert restored.status_code == 200, restored.text
        assert restored.json()["course"]["title"] == "归档测试课程"
        assert len(client.get("/api/courses").json()) == 1
        assert len(client.get("/api/ideas").json()) == 1
        assert client.get("/api/courses/archives").json() == []
