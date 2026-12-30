"""Pluggable embedding backends with graceful FTS5-only fallback."""

from __future__ import annotations

import logging
from abc import ABC, abstractmethod

import httpx

from organon.config import get_env_secret
from organon.models.settings import EmbeddingConfig

logger = logging.getLogger(__name__)


class BaseEmbedder(ABC):
    name: str = "none"

    @abstractmethod
    async def embed(self, texts: list[str]) -> list[list[float]] | None:
        """Return list of dense vectors matching texts, or None if unavailable."""


class NullEmbedder(BaseEmbedder):
    name = "fts-only"

    async def embed(self, texts: list[str]) -> list[list[float]] | None:
        return None


class OllamaEmbedder(BaseEmbedder):
    def __init__(self, base_url: str, model: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.name = f"ollama:{model}"

    async def embed(self, texts: list[str]) -> list[list[float]] | None:
        if not texts:
            return []
        batch_size = 32
        all_embeddings: list[list[float]] = []
        try:
            # trust_env=False avoids system HTTP proxies intercepting localhost Ollama
            async with httpx.AsyncClient(timeout=25.0, trust_env=False) as client:
                for start in range(0, len(texts), batch_size):
                    batch = texts[start : start + batch_size]
                    resp = await client.post(
                        f"{self.base_url}/api/embed",
                        json={"model": self.model, "input": batch},
                    )
                    if resp.status_code != 200:
                        logger.warning(
                            "Ollama embed returned %s: %s", resp.status_code, resp.text[:200]
                        )
                        return None
                    data = resp.json()
                    embeddings = data.get("embeddings")
                    if not isinstance(embeddings, list) or len(embeddings) != len(batch):
                        return None
                    all_embeddings.extend(embeddings)
            return all_embeddings
        except Exception as exc:
            logger.info("Ollama embedder unavailable (%s); falling back to FTS5 only.", exc)
            return None


class OpenAICompatibleEmbedder(BaseEmbedder):
    def __init__(self, base_url: str, model: str, api_key_env: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key_env = api_key_env
        self.name = f"openai:{model}"

    async def embed(self, texts: list[str]) -> list[list[float]] | None:
        if not texts:
            return []
        api_key = get_env_secret(self.api_key_env) if self.api_key_env else None
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        try:
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(
                    f"{self.base_url}/embeddings",
                    headers=headers,
                    json={"model": self.model, "input": texts},
                )
                if resp.status_code != 200:
                    logger.warning("OpenAI embed returned %s", resp.status_code)
                    return None
                data = resp.json().get("data", [])
                data.sort(key=lambda item: item.get("index", 0))
                return [item["embedding"] for item in data]
        except Exception as exc:
            logger.warning("OpenAI-compatible embedder failed: %s", exc)
            return None


def build_embedder(cfg: EmbeddingConfig) -> BaseEmbedder:
    if cfg.provider == "disabled":
        return NullEmbedder()
    if cfg.provider == "openai-compatible":
        return OpenAICompatibleEmbedder(cfg.base_url, cfg.model, cfg.api_key_env)
    return OllamaEmbedder(cfg.base_url, cfg.model)
