from __future__ import annotations

import asyncio
import hashlib
import math
import re
from abc import ABC, abstractmethod
from typing import Sequence

import httpx

from app.config import get_settings

_TOKEN_RE = re.compile(r"[0-9A-Za-zА-Яа-яЁё_]+")


class EmbeddingProvider(ABC):
    @abstractmethod
    async def embed_passages(self, texts: Sequence[str]) -> list[list[float]]:
        raise NotImplementedError

    @abstractmethod
    async def embed_query(self, text: str) -> list[float]:
        raise NotImplementedError


class HashEmbeddingProvider(EmbeddingProvider):
    """Deterministic 384-dim offline provider for fast tests."""

    def __init__(self, dim: int = 384) -> None:
        self.dim = dim

    def _embed_one(self, text: str) -> list[float]:
        vec = [0.0] * self.dim
        tokens = _TOKEN_RE.findall(text.lower())
        if not tokens:
            vec[0] = 1.0
            return vec
        for tok in tokens:
            features = [f"w:{tok}"]
            if len(tok) >= 3:
                features.extend(f"g:{tok[i:i+3]}" for i in range(len(tok) - 2))
            for feat in features:
                digest = hashlib.sha256(feat.encode("utf-8")).digest()
                idx = int.from_bytes(digest[:4], "big") % self.dim
                sign = 1.0 if (digest[4] & 1) == 0 else -1.0
                vec[idx] += sign
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        return [v / norm for v in vec]

    async def embed_passages(self, texts: Sequence[str]) -> list[list[float]]:
        return [self._embed_one(t) for t in texts]

    async def embed_query(self, text: str) -> list[float]:
        return self._embed_one(text)


class FastEmbedProvider(EmbeddingProvider):
    """Local CPU ONNX multilingual embedding provider (supports RU + EN)."""

    def __init__(self, model_name: str, cache_dir: str) -> None:
        self.model_name = model_name
        self.cache_dir = cache_dir
        self._model = None
        self._lock = asyncio.Lock()

    def _load_model(self):
        from fastembed import TextEmbedding

        return TextEmbedding(model_name=self.model_name, cache_dir=self.cache_dir)

    async def _ensure_model(self):
        if self._model is not None:
            return self._model
        async with self._lock:
            if self._model is None:
                self._model = await asyncio.to_thread(self._load_model)
        return self._model

    def _encode_sync(self, model, texts: list[str]) -> list[list[float]]:
        return [vec.tolist() for vec in model.embed(texts)]

    async def embed_passages(self, texts: Sequence[str]) -> list[list[float]]:
        if not texts:
            return []
        model = await self._ensure_model()
        prefixed = [
            f"passage: {t}" if "e5" in self.model_name.lower() else t for t in texts
        ]
        return await asyncio.to_thread(self._encode_sync, model, prefixed)

    async def embed_query(self, text: str) -> list[float]:
        model = await self._ensure_model()
        prefixed = f"query: {text}" if "e5" in self.model_name.lower() else text
        vectors = await asyncio.to_thread(self._encode_sync, model, [prefixed])
        return vectors[0]


class OpenAICompatibleEmbeddingProvider(EmbeddingProvider):
    def __init__(self, base_url: str, api_key: str, model: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model

    async def _request(self, inputs: list[str]) -> list[list[float]]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(
                f"{self.base_url}/embeddings",
                headers=headers,
                json={"model": self.model, "input": inputs},
            )
            resp.raise_for_status()
            data = resp.json()
        return [item["embedding"] for item in sorted(data["data"], key=lambda x: x["index"])]

    async def embed_passages(self, texts: Sequence[str]) -> list[list[float]]:
        return await self._request(list(texts)) if texts else []

    async def embed_query(self, text: str) -> list[float]:
        return (await self._request([text]))[0]


_provider_instance: EmbeddingProvider | None = None


def get_embedding_provider() -> EmbeddingProvider:
    global _provider_instance
    if _provider_instance is not None:
        return _provider_instance
    settings = get_settings()
    kind = settings.embedding_provider.lower().strip()
    if kind == "hash":
        _provider_instance = HashEmbeddingProvider(dim=settings.embedding_dim)
    elif kind == "openai":
        _provider_instance = OpenAICompatibleEmbeddingProvider(
            base_url=settings.openai_embedding_base_url,
            api_key=settings.openai_embedding_api_key,
            model=settings.embedding_model,
        )
    else:
        _provider_instance = FastEmbedProvider(
            model_name=settings.embedding_model,
            cache_dir=settings.fastembed_cache_dir,
        )
    return _provider_instance


def reset_embedding_provider() -> None:
    global _provider_instance
    _provider_instance = None
