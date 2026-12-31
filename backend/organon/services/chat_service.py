"""Context-aware streaming companion Chat service with reference back-linking."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import aclosing
from typing import Any

from organon.kb.retriever import KBService
from organon.models.settings import AppSettings
from organon.providers.llm import BaseLLMProvider, LLMMessage, resolve_llm_provider
from organon.services.course_service import CourseService


class ChatService:
    def __init__(self, kb: KBService, course_service: CourseService) -> None:
        self.kb = kb
        self.course_service = course_service

    async def stream_reply(
        self,
        settings: AppSettings,
        messages: list[dict[str, str]],
        course_id: str | None = None,
        references: list[dict[str, Any]] | None = None,
        use_kb: bool = True,
        llm_override: BaseLLMProvider | None = None,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        refs = references or []
        course = self.course_service.get_course(course_id) if course_id else None

        last_user = ""
        for m in reversed(messages):
            if m.get("role") == "user":
                last_user = m.get("content", "")
                break

        rag_hits: list[dict[str, Any]] = []
        if use_kb and last_user.strip():
            if course_id is not None and course is None:
                yield ("error", {"message": "课程不存在，已停止知识库检索"})
                return
            cat_ids = (course["mounted_category_ids"] or []) if course else None
            rag_hits = await self.kb.search(
                query=last_user,
                embedding_cfg=settings.models.embedding,
                category_ids=cat_ids,
                top_k=settings.rag.chat_top_k,
                enable_doc_diversity=settings.rag.enable_doc_diversity,
            )

        ref_lines = []
        for idx, r in enumerate(refs, start=1):
            ch_id = r.get("chapter_id", "")
            blk_id = r.get("block_id", "")
            ch_title = r.get("chapter_title", "正文")
            quote = r.get("quote_text", "")
            ref_lines.append(
                f"[引用{idx}] 位置: chapter_id={ch_id}, block_id={blk_id}（{ch_title}）\n"
                f"摘录原文：{quote}"
            )

        kb_lines = [
            f"[资料: {h['doc_title']} p.{h['page_start']}] {h['content'][:380]}" for h in rag_hits
        ]

        sys_prompt = (
            "你是 Organon 工作台右侧的精准伴读助手，擅长全学科精读、机制剖析与直觉拆解。\n"
            "回答要求：\n"
            "1. 简洁直击核心，行内公式用 $...$，独立公式用 $$...$$；\n"
            "2. 当你回指用户引用的正文片段时，在合适处插入可点击反向定位锚点，"
            "严格使用格式 `[[ref:<chapter_id>:<block_id>|简短定位标签]]`（例如 "
            "`[[ref:ch123:blk456|回到该定理]]`），前端会将其渲染为可点击定位按钮；\n"
            "3. 若参考了外挂知识库，注明文档名与页码。"
        )
        if course:
            diff_map = {"beginner": "入门", "intermediate": "进阶", "research": "研究"}
            diff_label = diff_map.get(course.get("difficulty", "intermediate"), "进阶")
            sys_prompt += (
                f"\n\n当前课程：《{course['title']}》\n"
                f"课程难度：{diff_label}\n"
                f"课程简述：{course['brief']}"
            )
        if ref_lines:
            sys_prompt += "\n\n=== 用户从主面板引用的正文片段 ===\n" + "\n\n".join(ref_lines)
        if kb_lines:
            sys_prompt += "\n\n=== 知识库检索参考 ===\n" + "\n\n".join(kb_lines)

        llm_msgs: list[LLMMessage] = [LLMMessage("system", sys_prompt)]
        for m in messages[-12:]:
            role = m.get("role", "user")
            if role in {"user", "assistant"}:
                llm_msgs.append(LLMMessage(role, str(m.get("content", ""))))  # type: ignore[arg-type]

        if rag_hits:
            yield (
                "sources",
                {
                    "hits": [
                        {
                            "doc_title": h["doc_title"],
                            "page_start": h["page_start"],
                            "heading_path": h["heading_path"],
                        }
                        for h in rag_hits
                    ]
                },
            )

        llm = llm_override or resolve_llm_provider(settings, role="chat")
        async with aclosing(llm.stream(llm_msgs, temperature=0.4)) as tokens:
            async for delta in tokens:
                yield ("delta", {"delta": delta})

        yield ("done", {})
