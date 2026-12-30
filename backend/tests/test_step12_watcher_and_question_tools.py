"""Step 12 tests: hot-reloading file watchers on path changes + question regen/edit/export."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from organon.main import create_app
from organon.providers.llm import BaseLLMProvider, LLMMessage


class _FakeRegenLLM(BaseLLMProvider):
    async def complete(
        self,
        messages: list[LLMMessage],
        temperature: float = 0.2,
        max_tokens: int | None = None,
    ) -> str:
        sys_txt = messages[0].content
        if "审校专家" in sys_txt:
            user_items = json.loads(messages[-1].content)
            return json.dumps(
                [
                    {
                        "id": it["id"],
                        "ok": True,
                        "note": "单题重生成数值核验通过",
                        "fixed_stem_md": "",
                        "fixed_answer_md": "",
                    }
                    for it in user_items
                ],
                ensure_ascii=False,
            )
        return json.dumps(
            {
                "title": "重生成后的三维特征值验证题",
                "knowledge_points": ["特征值", "谱分解"],
                "source_mode": "hybrid",
                "source_citations": ["矩阵论讲义 Ch.1"],
                "sub_question_count": 3,
                "stem_md": "设 $A = \\operatorname{diag}(3, -2, 5)$，(1) 求特征值；(2) 求逆矩阵。",
                "answer_md": (
                    "(1) 特征值为 $3, -2, 5$；"
                    "(2) $A^{-1} = \\operatorname{diag}(1/3, -1/2, 1/5)$。"
                ),
                "interactive_html": "",
            },
            ensure_ascii=False,
        )

    async def stream(
        self,
        messages: list[LLMMessage],
        temperature: float = 0.2,
        max_tokens: int | None = None,
    ) -> AsyncIterator[str]:
        yield await self.complete(messages, temperature=temperature, max_tokens=max_tokens)


def test_hot_reload_watchers_when_general_paths_change(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=True)
    new_courses = tmp_path / "custom_courses"
    new_kb = tmp_path / "custom_kb"
    new_questions = tmp_path / "custom_questions"

    with TestClient(app) as client:
        wm = app.state.watcher_manager
        old_courses = wm.watched_courses_dir
        old_questions = wm.watched_questions_dir
        assert old_courses == (tmp_path / "data" / "courses").resolve()
        assert old_questions == (tmp_path / "data" / "questions").resolve()

        resp = client.patch(
            "/api/settings",
            json={
                "general": {
                    "courses_dir": str(new_courses),
                    "kb_dir": str(new_kb),
                    "questions_dir": str(new_questions),
                }
            },
        )
        assert resp.status_code == 200
        assert wm.watched_courses_dir == new_courses.resolve()
        assert wm.watched_questions_dir == new_questions.resolve()
        assert len(wm._tasks) == 2
        bad = tmp_path / "not-a-folder"
        bad.write_text("file")
        failed = client.patch("/api/settings", json={
            "general": {"courses_dir": str(tmp_path / "unused"), "kb_dir": str(bad)}
        })
        assert failed.status_code == 400
        assert app.state.course_fs.courses_dir == new_courses.resolve()
        assert wm.watched_courses_dir == new_courses.resolve()
        assert client.get("/api/settings").json()["settings"]["general"]["kb_dir"] == str(new_kb)



async def test_single_question_edit_regenerate_and_multi_scope_export(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    db = app.state.db
    qsvc = app.state.question_service

    with TestClient(app) as client:
        course = client.post(
            "/api/courses",
            json={
                "title": "矩阵分析",
                "brief": "特征结构与分解",
                "mounted_category_ids": [],
                "difficulty": "intermediate",
            },
        ).json()
        cid = course["id"]

        # Seed a chapter and 3 questions across 2 rounds
        ch_id = "ch_mat_01"
        with db.session() as conn:
            conn.execute(
                """
                INSERT INTO chapters(
                    id, course_id, chapter_number, title, summary_md, status, updated_at
                )
                VALUES (
                    ?, ?, 1, '特征值与谱分解', '特征值直觉与证明', 'ready',
                    '2026-12-30T00:00:00Z'
                )
                """,
                (ch_id, cid),
            )
            conn.execute(
                """
                INSERT INTO chapter_blocks(
                    id, chapter_id, ord, block_type, content, meta_json, updated_at
                )
                VALUES (
                    'blk_1', ?, 0, 'markdown', '特征值方程 $Av=\\lambda v$',
                    '{"short_title":"特征值定义"}', '2026-12-30T00:00:00Z'
                )
                """,
                (ch_id,),
            )

            for idx, (qid, rnum, title) in enumerate(
                [
                    ("q_one_1", 1, "原题一：特征多项式"),
                    ("q_one_2", 1, "原题二：相似不变量"),
                    ("q_two_1", 2, "二轮题一：正规矩阵"),
                ],
                start=1,
            ):
                blocks = [
                    {"type": "stem", "content": f"题干 {idx}: 验证 $Av=\\lambda v$"},
                    {"type": "idea", "content": f"我的想法 {idx}"},
                    {"type": "answer", "content": f"解析 {idx}: 成立"},
                ]
                conn.execute(
                    """
                    INSERT INTO question_units(
                        id, course_id, chapter_id, chapter_number, round_number,
                        question_type, title, difficulty, status, flagged, answer_revealed,
                        knowledge_points_json, extra_meta_json, blocks_json,
                        review_json, updated_at
                    )
                    VALUES (
                        ?, ?, ?, 1, ?, 'problem', ?, 'medium', 'todo', 0, 0,
                        '["特征值"]', '{}', ?, '{}', '2026-12-30T00:00:00Z'
                    )
                    """,
                    (qid, cid, ch_id, rnum, title, json.dumps(blocks, ensure_ascii=False)),
                )

        # 1. Edit single question via PATCH
        patch_resp = client.patch(
            "/api/questions/q_one_1",
            json={
                "title": "手动微调标题",
                "difficulty": "hard",
                "stem_md": "微调后的题干内容 $A^2 = I$",
                "answer_md": "微调后的解析",
            },
        )
        assert patch_resp.status_code == 200
        edited = patch_resp.json()
        assert edited["title"] == "手动微调标题"
        assert edited["difficulty"] == "hard"
        assert any(b["type"] == "stem" and "$A^2 = I$" in b["content"] for b in edited["blocks"])

        # 2. Regenerate single question (preserves id, round_number, and user's personal idea!)
        from organon.routers.settings import load_settings

        settings = load_settings(db)
        regenerated: dict[str, Any] | None = await qsvc.regenerate_question(
            question_id="q_one_1",
            settings=settings,
            instruction="换一个三维对角矩阵实例",
            difficulty="expert",
            question_type="short_answer",
            llm_override=_FakeRegenLLM(),
        )
        assert regenerated is not None
        assert regenerated["id"] == "q_one_1"
        assert regenerated["round_number"] == 1
        assert regenerated["difficulty"] == "expert"
        assert regenerated["question_type"] == "short_answer"
        assert regenerated["title"] == "重生成后的三维特征值验证题"
        assert regenerated["review"]["verified"] is True
        # Personal idea preserved across regeneration
        idea_blk = next(b for b in regenerated["blocks"] if b["type"] == "idea")
        assert idea_blk["content"] == "我的想法 1"

        # 3. Export across all 5 scopes (single / selected / round / chapter / all)
        exp_single = client.post(
            "/api/questions/export",
            json={"scope": "single", "question_id": "q_one_1", "include_answers": True},
        ).json()
        assert exp_single["count"] == 1
        assert "重生成后的三维特征值验证题" in exp_single["markdown"]
        assert "> [!success]- 参考答案与分步解析" in exp_single["markdown"]
        assert "> [!tip]- 个人想法与解法" in exp_single["markdown"]

        exp_selected = client.post(
            "/api/questions/export",
            json={
                "scope": "selected",
                "question_ids": ["q_one_1", "q_two_1"],
                "include_answers": False,
                "include_ideas": False,
            },
        ).json()
        assert exp_selected["count"] == 2
        assert "二轮题一：正规矩阵" in exp_selected["markdown"]
        assert "参考答案与分步解析" not in exp_selected["markdown"]
        assert "个人想法与解法" not in exp_selected["markdown"]

        exp_round = client.post(
            "/api/questions/export",
            json={"scope": "round", "chapter_id": ch_id, "round_number": 1},
        ).json()
        assert exp_round["count"] == 2

        exp_chapter = client.post(
            "/api/questions/export",
            json={"scope": "chapter", "chapter_id": ch_id},
        ).json()
        assert exp_chapter["count"] == 3

        exp_all = client.post(
            "/api/questions/export",
            json={"scope": "all"},
        ).json()
        assert exp_all["count"] == 3


def test_custom_terminal_shortcuts_probe_assist_and_default_cwd(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)

    with TestClient(app) as client:
        # 1. Default terminal shortcuts start empty and default cwd is client data storage root
        settings_resp = client.get("/api/settings").json()
        assert settings_resp["settings"]["models"]["terminal_shortcuts"] == []

        status_resp = client.get("/api/terminal/status").json()
        assert status_resp["default_cwd"] == str((tmp_path / "data").resolve())

        # 2. Save custom shortcuts (deepseek / tui / codex)
        models = settings_resp["settings"]["models"]
        models["terminal_shortcuts"] = [
            {
                "id": "sc-py",
                "label": "py",
                "command": "python3",
                "notes": "Python REPL",
                "verified": False,
                "last_test_ok": None,
                "last_test_output": "",
            },
            {
                "id": "sc-tui",
                "label": "mytui",
                "command": "nonexistent_custom_tui_999",
                "notes": "",
                "verified": False,
                "last_test_ok": None,
                "last_test_output": "",
            },
        ]
        patch_resp = client.patch("/api/settings", json={"models": models})
        assert patch_resp.status_code == 200
        saved = patch_resp.json()["settings"]["models"]["terminal_shortcuts"]
        assert [s["label"] for s in saved] == ["py", "mytui"]

        # 3. Probe an installed command vs a missing custom command
        ok_probe = client.post(
            "/api/terminal/shortcuts/test",
            json={"label": "py", "command": "python3"},
        ).json()
        assert ok_probe["ok"] is True
        assert ok_probe["resolved_path"]

        miss_probe = client.post(
            "/api/terminal/shortcuts/test",
            json={"label": "mytui", "command": "nonexistent_custom_tui_999"},
        ).json()
        assert miss_probe["ok"] is False
        assert miss_probe["resolved_path"] is None

        # 4. AI assist returns actionable install plan for missing command (including codex recipe)
        assist_codex = client.post(
            "/api/terminal/shortcuts/ai-assist",
            json={"label": "codex", "command": "codex"},
        ).json()
        assert assist_codex["summary"]
        assert isinstance(assist_codex["install_commands"], list)
        assert assist_codex["recommended_command"]


def test_cli_auto_discovery_and_smoke_verification(
    tmp_path: Path, monkeypatch: Any
) -> None:
    import os
    import stat

    bin_dir = tmp_path / "fake_cli_bin"
    bin_dir.mkdir(parents=True, exist_ok=True)

    # Create a fake custom AI CLI and fake gemini CLI
    for name in ("gemini", "mycustomai"):
        exe = bin_dir / name
        exe.write_text(
            "#!/bin/sh\n"
            'if [ "$1" = "--version" ]; then echo "1.2.3"; exit 0; fi\n'
            'echo "OK"\n',
            encoding="utf-8",
        )
        exe.chmod(exe.stat().st_mode | stat.S_IEXEC)

    monkeypatch.setenv("PATH", str(bin_dir))
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)

    with TestClient(app) as client:
        disc = client.post(
            "/api/models/cli/discover",
            json={"verify": True, "custom_commands": ["mycustomai"]},
        )
        assert disc.status_code == 200
        body = disc.json()
        cmds = {a["command"]: a for a in body["agents"]}
        assert "gemini" in cmds
        assert "mycustomai" in cmds
        assert cmds["gemini"]["verified_ok"] is True
        assert cmds["mycustomai"]["verified_ok"] is True

        # Single re-verify endpoint works too
        ver = client.post("/api/models/cli/mycustomai/verify")
        assert ver.status_code == 200
        assert ver.json()["ok"] is True

        # A non-empty error message with exit status 0 is not a successful smoke test.
        (bin_dir / "mycustomai").write_text("#!/bin/sh\necho 'login required'\n")
        failed = client.post("/api/models/cli/mycustomai/verify")
        assert not failed.json()["ok"]

        # Verify persisted into settings
        st = client.get("/api/settings").json()
        reg_cmds = [a["command"] for a in st["settings"]["models"]["registered_cli_agents"]]
        assert "gemini" in reg_cmds
        assert "mycustomai" in reg_cmds
        assert os.path.basename(cmds["gemini"]["path"]) == "gemini"


def test_user_profile_and_avatar_1mb_limit(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)

    with TestClient(app) as client:
        # 1. Save display_name & email
        patch_resp = client.patch(
            "/api/settings",
            json={
                "profile": {
                    "display_name": "Lucius",
                    "email": "lucius@example.com",
                    "avatar_filename": "",
                }
            },
        )
        assert patch_resp.status_code == 200
        prof = patch_resp.json()["settings"]["profile"]
        assert prof["display_name"] == "Lucius"
        assert prof["email"] == "lucius@example.com"

        # 2. Reject avatar > 1MB with HTTP 413
        too_big = b"\x89PNG\r\n\x1a\n" + (b"0" * (1024 * 1024 + 10))
        big_resp = client.post(
            "/api/settings/profile/avatar",
            files={"file": ("big.png", too_big, "image/png")},
        )
        assert big_resp.status_code == 413

        # 3. Accept avatar <= 1MB and serve it back
        tiny_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
        ok_resp = client.post(
            "/api/settings/profile/avatar",
            files={"file": ("me.png", tiny_png, "image/png")},
        )
        assert ok_resp.status_code == 200
        avatar_name = ok_resp.json()["settings"]["profile"]["avatar_filename"]
        assert avatar_name.endswith(".png")

        get_resp = client.get("/api/settings/profile/avatar")
        assert get_resp.status_code == 200
        assert get_resp.content == tiny_png

        # 4. Delete avatar
        del_resp = client.delete("/api/settings/profile/avatar")
        assert del_resp.status_code == 200
        assert del_resp.json()["settings"]["profile"]["avatar_filename"] == ""
        assert client.get("/api/settings/profile/avatar").status_code == 404





def test_verify_merges_only_cli_fields(tmp_path: Path, monkeypatch: Any) -> None:
    from organon.models.settings import RegisteredCLIAgent
    from organon.routers.settings import load_settings, save_settings

    app = create_app(tmp_path, enable_watcher=False)
    db = app.state.db
    initial = load_settings(db)
    initial.models.registered_cli_agents = [
        RegisteredCLIAgent(id="demo", name="Demo", command="demo")
    ]
    save_settings(db, initial)

    async def delayed(agent):
        current = load_settings(db)
        current.profile.display_name = "并发保存"
        save_settings(db, current)
        agent.verified = agent.verified_ok = True
        agent.verify_output = "OK"
        return True, "OK"

    monkeypatch.setattr("organon.routers.settings._verify_single_cli_agent", delayed)
    assert TestClient(app).post("/api/models/cli/demo/verify").is_success
    latest = load_settings(db)
    assert latest.profile.display_name == "并发保存"
    assert latest.models.registered_cli_agents[0].verified_ok is True
