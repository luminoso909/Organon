"""Dual-engine LLM abstraction: Direct API + compliant Headless CLI + web search."""

from __future__ import annotations

import asyncio
import codecs
import json
import logging
import os
import re
import shutil
import signal
import tempfile
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import anyio
import httpx
from openai import AsyncOpenAI

from organon.config import get_env_secret
from organon.models.settings import APIProviderConfig, AppSettings

logger = logging.getLogger(__name__)

TaskRole = Literal["chat", "outline", "chapter", "practice"]


@dataclass
class LLMMessage:
    role: Literal["system", "user", "assistant"]
    content: str


class BaseLLMProvider:
    context_length: int = 128000

    async def complete(
        self, messages: list[LLMMessage], temperature: float = 0.3
    ) -> str:  # pragma: no cover - abstract
        raise NotImplementedError

    async def complete_multimodal(
        self,
        system_prompt: str,
        user_text: str,
        image_data_urls: list[str],
        temperature: float = 0.2,
    ) -> str:
        """Default fallback when a provider does not natively support image inputs."""
        if not image_data_urls:
            return await self.complete(
                [LLMMessage("system", system_prompt), LLMMessage("user", user_text)],
                temperature=temperature,
            )
        raise RuntimeError(
            "当前练习题模型为命令行 CLI 或不支持图像输入，请在「设置 → 模型 → 练习题模型」"
            "选择支持视觉的 Direct API 模型后再进行图片识别。"
        )

    async def stream(
        self, messages: list[LLMMessage], temperature: float = 0.4
    ) -> AsyncIterator[str]:  # pragma: no cover - abstract
        raise NotImplementedError
        yield ""


class DirectAPIProvider(BaseLLMProvider):
    """OpenAI-compatible Direct API provider (DeepSeek / OpenAI / Ollama / custom)."""

    def __init__(self, config: APIProviderConfig, model: str) -> None:
        self.config = config
        self.model = model
        self.context_length = max(2048, int(getattr(config, "context_length", 128000) or 128000))
        direct_key = config.api_key.strip() if config.api_key else ""
        env_key = get_env_secret(config.api_key_env) if config.api_key_env else None
        api_key = direct_key or env_key or ("ollama" if config.kind == "ollama" else None)
        if config.kind != "ollama" and not api_key:
            raise RuntimeError(
                f"未配置 {config.name} 的 API Key，"
                "请在「设置 → 模型」中直接填入 API Key 或切换为本机 CLI 引擎。"
            )
        self._client = AsyncOpenAI(
            api_key=api_key or "not-needed",
            base_url=config.base_url.rstrip("/"),
            timeout=120.0,
        )

    def _trim_messages(
        self, messages: list[LLMMessage], *, image_count: int = 0
    ) -> list[dict[str, str]]:
        """Trim middle history messages when total prompt size exceeds configured context_length."""
        # Approximate text budget, reserving room for output and vision tokens.
        max_chars = int((self.context_length * 0.75 - image_count * 1024) * 2.2)
        total = sum(len(m.content) for m in messages)
        if total <= max_chars:
            return [{"role": m.role, "content": m.content} for m in messages]

        system_msgs = [m for m in messages if m.role == "system"]
        non_system = [m for m in messages if m.role != "system"]
        if not non_system:
            raise ValueError("系统提示超过模型上下文预算")

        kept_tail: list[LLMMessage] = [non_system[-1]]
        budget = max_chars - sum(len(m.content) for m in system_msgs) - len(non_system[-1].content)
        if budget < 0:
            raise ValueError("本次输入超过模型上下文预算，请缩短内容或选用更长上下文的模型")
        for m in reversed(non_system[:-1]):
            if budget - len(m.content) < 0:
                break
            kept_tail.append(m)
            budget -= len(m.content)
        kept_tail.reverse()
        return [{"role": m.role, "content": m.content} for m in [*system_msgs, *kept_tail]]

    async def complete(self, messages: list[LLMMessage], temperature: float = 0.3) -> str:
        resp = await self._client.chat.completions.create(
            model=self.model,
            messages=self._trim_messages(messages),
            temperature=temperature,
        )
        return resp.choices[0].message.content or ""

    async def complete_multimodal(
        self,
        system_prompt: str,
        user_text: str,
        image_data_urls: list[str],
        temperature: float = 0.2,
    ) -> str:
        if not image_data_urls:
            return await self.complete(
                [LLMMessage("system", system_prompt), LLMMessage("user", user_text)],
                temperature=temperature,
            )
        self._trim_messages(
            [LLMMessage("system", system_prompt), LLMMessage("user", user_text)],
            image_count=len(image_data_urls),
        )
        user_parts: list[dict[str, Any]] = [{"type": "text", "text": user_text}]
        for url in image_data_urls:
            user_parts.append({"type": "image_url", "image_url": {"url": url}})
        resp = await self._client.chat.completions.create(
            model=self.model,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_parts},
            ],
            temperature=temperature,
        )
        return resp.choices[0].message.content or ""

    async def stream(
        self, messages: list[LLMMessage], temperature: float = 0.4
    ) -> AsyncIterator[str]:
        stream = await self._client.chat.completions.create(
            model=self.model,
            messages=self._trim_messages(messages),
            temperature=temperature,
            stream=True,
        )
        async for chunk in stream:
            delta = chunk.choices[0].delta.content if chunk.choices else None
            if delta:
                yield delta


def _format_cli_prompt(messages: list[LLMMessage]) -> str:
    parts: list[str] = []
    for m in messages:
        if m.role == "system":
            parts.append(f"[SYSTEM INSTRUCTIONS]\n{m.content}")
        elif m.role == "assistant":
            parts.append(f"[ASSISTANT]\n{m.content}")
        else:
            parts.append(f"[USER]\n{m.content}")
    return "\n\n".join(parts)


async def _stop_cli(proc: asyncio.subprocess.Process, *tasks: asyncio.Task) -> None:
    """Reap the entire invocation even when the SSE request is cancelled."""
    with anyio.CancelScope(shield=True):
        try:
            if os.name == "posix":
                os.killpg(proc.pid, signal.SIGKILL)
            elif proc.returncode is None:
                proc.kill()
        except ProcessLookupError:
            pass
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await proc.communicate()


async def _drain_stderr(reader: asyncio.StreamReader) -> bytes:
    preview = bytearray()
    while data := await reader.read(8192):
        preview.extend(data[: 4096 - len(preview)])
    return bytes(preview)


async def _send_prompt(writer: asyncio.StreamWriter, prompt: bytes) -> None:
    try:
        writer.write(prompt)
        await writer.drain()
    except (BrokenPipeError, ConnectionResetError):
        pass
    finally:
        writer.close()


class NativeCLIAgentProvider(BaseLLMProvider):
    """Compliant standalone Headless CLI provider (`agy -p` / `claude -p` / `codex exec`).

    Works without requiring any Direct API key. Supports both `complete()` and incremental
    `stream()` output directly from the native CLI subprocess.
    """

    def __init__(
        self,
        cli_command: str,
        fallback: BaseLLMProvider | None = None,
        timeout_seconds: float = 300.0,
        invocation_style: str | None = None,
        prompt_args: list[str] | None = None,
        binary_path: str | None = None,
        extra_args: list[str] | None = None,
    ) -> None:
        self.cli_command = cli_command
        self.fallback = fallback
        self.timeout_seconds = timeout_seconds
        self.invocation_style = invocation_style or cli_command
        self.prompt_args = list(prompt_args) if prompt_args else []
        self.binary_path = binary_path or ""
        self.extra_args = list(extra_args) if extra_args else []

    def _build_invocation(
        self, prompt: str, codex_out_path: Path | None = None
    ) -> tuple[list[str], bytes | None]:
        resolved = shutil.which(self.cli_command)
        if not resolved and self.binary_path and Path(self.binary_path).is_file():
            resolved = self.binary_path
        if not resolved:
            raise RuntimeError(
                f"未在本机 PATH 中检测到 CLI「{self.cli_command}」，"
                "请先安装该 CLI 或在「设置 → 模型」中自动扫描/切换其他模型。"
            )
        style = self.invocation_style
        if style == "agy":
            return (
                [
                    resolved,
                    "--output-format",
                    "text",
                    "--disable-slash-commands",
                    *self.extra_args,
                    "-p",
                    prompt,
                ],
                None,
            )
        if style == "claude":
            return ([resolved, "-p", "--output-format", "text"], prompt.encode("utf-8"))
        if style == "codex":
            args = [resolved, "exec"]
            if codex_out_path is not None:
                args.extend(["--output-last-message", str(codex_out_path)])
            args.append("-")
            return (args, prompt.encode("utf-8"))
        if style == "gemini":
            return ([resolved, "-p", prompt], None)
        if style == "opencode":
            return ([resolved, "run", prompt], None)
        if style == "qwen":
            return ([resolved, "-p", prompt], None)
        if style == "aider":
            return ([resolved, "--message", prompt, "--yes", "--no-git"], None)
        if style == "goose":
            return ([resolved, "run", "-t", prompt], None)
        if style == "llm":
            return ([resolved, prompt], None)
        if self.prompt_args:
            has_placeholder = any("{prompt}" in a for a in self.prompt_args)
            expanded = [a.replace("{prompt}", prompt) for a in self.prompt_args]
            return (
                [resolved, *expanded],
                None if has_placeholder else prompt.encode("utf-8"),
            )
        return ([resolved, "-p", prompt], None)

    async def complete(self, messages: list[LLMMessage], temperature: float = 0.3) -> str:
        prompt = _format_cli_prompt(messages)
        codex_tmp: Path | None = None
        if self.cli_command == "codex":
            fd, tmp_name = tempfile.mkstemp(prefix="organon_codex_", suffix=".txt")
            os.close(fd)
            codex_tmp = Path(tmp_name)

        try:
            args, stdin_bytes = self._build_invocation(prompt, codex_out_path=codex_tmp)
            proc = await asyncio.create_subprocess_exec(
                *args,
                stdin=(
                    asyncio.subprocess.PIPE
                    if stdin_bytes is not None
                    else asyncio.subprocess.DEVNULL
                ),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                start_new_session=True,
            )
            try:
                stdout, stderr = await asyncio.wait_for(
                    proc.communicate(input=stdin_bytes), timeout=self.timeout_seconds
                )
            except BaseException as exc:
                await _stop_cli(proc)
                if isinstance(exc, TimeoutError):
                    raise RuntimeError(
                        f"CLI「{self.cli_command}」调用超时（>{self.timeout_seconds}s）"
                    ) from exc
                raise
            out = ""
            if codex_tmp is not None and codex_tmp.is_file():
                out = codex_tmp.read_text(encoding="utf-8", errors="replace").strip()
            if not out:
                out = stdout.decode("utf-8", errors="replace").strip()
            if proc.returncode == 0 and out:
                return out
            err_msg = (
                stderr.decode("utf-8", errors="replace").strip()
                or stdout.decode("utf-8", errors="replace").strip()
                or f"exit {proc.returncode}"
            )
            raise RuntimeError(f"CLI「{self.cli_command}」调用失败：{err_msg[:300]}")
        except Exception as exc:
            if self.fallback is not None:
                logger.warning(
                    "CLI '%s' failed (%s); falling back to Direct API.",
                    self.cli_command,
                    exc,
                )
                return await self.fallback.complete(messages, temperature=temperature)
            raise
        finally:
            if codex_tmp is not None:
                codex_tmp.unlink(missing_ok=True)

    async def stream(
        self, messages: list[LLMMessage], temperature: float = 0.4
    ) -> AsyncIterator[str]:
        # For codex, --output-last-message isolates clean final text from CLI progress logs
        if self.cli_command == "codex":
            full = await self.complete(messages, temperature=temperature)
            chunk_size = 64
            for i in range(0, len(full), chunk_size):
                yield full[i : i + chunk_size]
                await asyncio.sleep(0)
            return

        prompt = _format_cli_prompt(messages)
        emitted = False
        try:
            args, stdin_bytes = self._build_invocation(prompt)
            proc = await asyncio.create_subprocess_exec(
                *args,
                stdin=(
                    asyncio.subprocess.PIPE
                    if stdin_bytes is not None
                    else asyncio.subprocess.DEVNULL
                ),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                start_new_session=True,
            )
            assert proc.stdout is not None and proc.stderr is not None
            stderr = asyncio.create_task(_drain_stderr(proc.stderr))
            tasks = [stderr]
            if proc.stdin is not None and stdin_bytes is not None:
                tasks.append(asyncio.create_task(_send_prompt(proc.stdin, stdin_bytes)))
            deadline = asyncio.get_running_loop().time() + self.timeout_seconds
            decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
            try:
                while True:
                    # Never keep a timeout context active across a consumer's yield.
                    async with asyncio.timeout_at(deadline):
                        chunk = await proc.stdout.read(4096)
                    text = decoder.decode(chunk, final=not chunk)
                    if text:
                        emitted = True
                        yield text
                    if not chunk:
                        break
                async with asyncio.timeout_at(deadline):
                    rc = await proc.wait()
                    await asyncio.gather(*tasks)
            except BaseException as exc:
                await _stop_cli(proc, *tasks)
                if isinstance(exc, TimeoutError):
                    raise RuntimeError(f"CLI「{self.cli_command}」调用超时") from exc
                raise
            if rc != 0:
                err_msg = stderr.result().decode("utf-8", errors="replace").strip() or f"exit {rc}"
                raise RuntimeError(f"CLI「{self.cli_command}」执行失败：{err_msg[:300]}")
        except Exception as exc:
            if self.fallback is not None and not emitted:
                logger.warning(
                    "CLI '%s' stream failed (%s); falling back to Direct API.",
                    self.cli_command,
                    exc,
                )
                async for token in self.fallback.stream(messages, temperature=temperature):
                    yield token
                return
            raise


def _find_provider(settings: AppSettings, provider_id: str) -> APIProviderConfig:
    provider = next((p for p in settings.models.providers if p.id == provider_id), None)
    if provider is None or not provider.enabled:
        raise RuntimeError(f"模型供应商「{provider_id}」不存在或已禁用，请重新选择")
    return provider


def _try_build_direct_fallback(
    settings: AppSettings, provider_id: str, model: str
) -> BaseLLMProvider | None:
    try:
        return DirectAPIProvider(_find_provider(settings, provider_id), model=model)
    except RuntimeError:
        return None


def _build_cli_provider(
    settings: AppSettings,
    cli_command: str,
    fallback: BaseLLMProvider | None = None,
) -> NativeCLIAgentProvider:
    reg = next(
        (
            a
            for a in settings.models.registered_cli_agents
            if a.command == cli_command or a.id == cli_command
        ),
        None,
    )
    if reg is not None:
        return NativeCLIAgentProvider(
            reg.command,
            fallback=fallback,
            invocation_style=reg.invocation_style,
            prompt_args=reg.prompt_args,
            binary_path=reg.path,
        )
    return NativeCLIAgentProvider(cli_command, fallback=fallback)


def resolve_llm_provider(settings: AppSettings, role: TaskRole) -> BaseLLMProvider:
    bindings = settings.models.bindings

    # Practice role: dedicated Practice Model (Feynman questioning & exercise grading/evaluation)
    if role == "practice":
        if bindings.practice_override_api:
            cfg = _find_provider(settings, bindings.practice_provider_id)
            return DirectAPIProvider(cfg, model=bindings.practice_model)
        if bindings.active_engine == "cli":
            return _build_cli_provider(settings, bindings.active_cli, fallback=None)
        cfg = _find_provider(settings, bindings.active_provider_id)
        return DirectAPIProvider(cfg, model=bindings.active_model)

    # Chat role: dedicated Chat Model when enabled (works regardless of whether main is API or CLI)
    if role == "chat" and bindings.chat_override_api:
        cfg = _find_provider(settings, bindings.chat_provider_id)
        return DirectAPIProvider(cfg, model=bindings.chat_model)

    # 1. Unified Main Model Mode (default)
    if not bindings.use_role_overrides:
        if bindings.active_engine == "cli":
            return _build_cli_provider(settings, bindings.active_cli, fallback=None)

        cfg = _find_provider(settings, bindings.active_provider_id)
        return DirectAPIProvider(cfg, model=bindings.active_model)

    # 2. Legacy Per-Role Overrides Mode
    if role == "outline":
        provider_id, model = bindings.outline_provider_id, bindings.outline_model
    elif role == "chapter":
        provider_id, model = bindings.chapter_provider_id, bindings.chapter_model
    else:
        provider_id, model = bindings.chat_provider_id, bindings.chat_model

    if role in {"outline", "chapter"} and bindings.prefer_cli_for_heavy_tasks:
        fallback = _try_build_direct_fallback(settings, provider_id, model)
        return _build_cli_provider(settings, bindings.preferred_cli, fallback=fallback)

    return DirectAPIProvider(_find_provider(settings, provider_id), model=model)


def _try_parse_json(candidate: str) -> Any:
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        # Remove trailing commas before } or ] (common LLM JSON quirk)
        repaired = re.sub(r",\s*([}\]])", r"\1", candidate)
        return json.loads(repaired)


def extract_json_payload(text: str) -> Any:
    """Extract JSON object or array from an LLM response (handling markdown fences & noise)."""
    cleaned = text.strip()
    if not cleaned:
        raise json.JSONDecodeError("Empty response", cleaned, 0)

    # 1. Try direct parse first
    try:
        return _try_parse_json(cleaned)
    except json.JSONDecodeError:
        pass

    # 2. Try fenced ```json ... ``` blocks
    for match in re.finditer(r"```(?:json)?\s*\n([\s\S]*?)```", cleaned, flags=re.IGNORECASE):
        inner = match.group(1).strip()
        if not inner:
            continue
        try:
            return _try_parse_json(inner)
        except json.JSONDecodeError:
            continue

    # 3. Strip leading fence if unclosed
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE).strip()

    # 4. Scan balanced outermost { ... } or [ ... ]
    start_obj = cleaned.find("{")
    start_arr = cleaned.find("[")
    starts = [idx for idx in (start_obj, start_arr) if idx != -1]
    if not starts:
        raise json.JSONDecodeError("No JSON object or array found", cleaned, 0)

    start = min(starts)
    open_ch = cleaned[start]
    close_ch = "}" if open_ch == "{" else "]"
    depth = 0
    in_string = False
    escape = False
    for idx in range(start, len(cleaned)):
        ch = cleaned[idx]
        if in_string:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                try:
                    return _try_parse_json(cleaned[start : idx + 1])
                except json.JSONDecodeError:
                    break

    end = cleaned.rfind(close_ch)
    if end == -1:
        raise json.JSONDecodeError("Unclosed JSON payload", cleaned, start)
    return _try_parse_json(cleaned[start : end + 1])


async def lightweight_web_search(query: str, max_results: int = 4) -> list[dict[str, str]]:
    """Zero-key best-effort web search via DuckDuckGo HTML endpoint."""
    try:
        async with httpx.AsyncClient(
            timeout=8.0,
            headers={"User-Agent": "Mozilla/5.0 Organon/0.1"},
            follow_redirects=True,
        ) as client:
            resp = await client.get("https://html.duckduckgo.com/html/", params={"q": query})
            if resp.status_code != 200:
                return []
            html = resp.text
    except Exception:
        return []

    matches = re.findall(
        r'<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>[\s\S]*?'
        r'<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)</a>',
        html,
    )
    results: list[dict[str, str]] = []
    for href, title_raw, snippet_raw in matches[:max_results]:
        title = re.sub(r"<[^>]+>", "", title_raw).strip()
        snippet = re.sub(r"<[^>]+>", "", snippet_raw).strip()
        if title or snippet:
            results.append({"title": title, "url": href, "snippet": snippet})
    return results
