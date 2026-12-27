"""Generic adapter for any OpenAI-compatible LLM provider."""

import logging
import os
import re
import tomllib
from collections.abc import AsyncIterator
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from openai import AsyncOpenAI

logger = logging.getLogger(__name__)
CONFIG_PATH = Path(__file__).with_name("providers.toml")


@dataclass(frozen=True)
class Provider:
    id: str
    label: str
    base_url: str
    api_key_env: str
    models: tuple[str, ...]

    @property
    def required_env(self) -> list[str]:
        return [self.api_key_env, *re.findall(r"\$\{(\w+)\}", self.base_url)]

    @property
    def is_configured(self) -> bool:
        return all(os.getenv(name) for name in self.required_env)


@lru_cache
def load_config() -> tuple[str, dict[str, Provider]]:
    data = tomllib.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    providers = {
        pid: Provider(
            id=pid,
            label=p["label"],
            base_url=p["base_url"],
            api_key_env=p["api_key_env"],
            models=tuple(p["models"]),
        )
        for pid, p in data["providers"].items()
    }
    return data["default_provider"], providers


def available_providers() -> dict[str, Provider]:
    return {pid: p for pid, p in load_config()[1].items() if p.is_configured}


def default_provider_id() -> str | None:
    available = available_providers()
    preferred = load_config()[0]
    return preferred if preferred in available else next(iter(available), None)


def resolve(provider_id: str | None, model: str | None) -> tuple[Provider, str]:
    """Only providers and models listed in providers.toml are accepted."""
    available = available_providers()
    pid = provider_id or default_provider_id()
    if pid is None or pid not in available:
        raise ValueError("Provider is unknown or not configured")
    provider = available[pid]
    chosen = model or provider.models[0]
    if chosen not in provider.models:
        raise ValueError("Model is not allowed for this provider")
    return provider, chosen


@lru_cache
def get_client(provider: Provider) -> AsyncOpenAI:
    return AsyncOpenAI(
        api_key=os.environ[provider.api_key_env],
        base_url=os.path.expandvars(provider.base_url),
        timeout=60,
        max_retries=1,
    )


async def stream_chat(
    provider: Provider, model: str, messages: list[dict[str, str]], max_tokens: int
) -> AsyncIterator[str]:
    payload: Any = messages
    stream = await get_client(provider).chat.completions.create(
        model=model, messages=payload, max_tokens=max_tokens, stream=True
    )
    async with stream:
        async for chunk in stream:
            if chunk.choices and chunk.choices[0].delta.content:
                yield chunk.choices[0].delta.content


def extraction_models(kind: str) -> list[str]:
    data = tomllib.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    refs: list[str] = data["extraction"][kind]
    return refs


async def complete_json(refs: list[str], messages: list[dict[str, Any]]) -> tuple[str, str]:
    """Return (reply, ref used). Fails over to the next model on any provider error."""
    for ref in refs:
        provider_id, model = ref.split(":", 1)
        try:
            provider, model = resolve(provider_id, model)
            payload: Any = messages
            response = await get_client(provider).chat.completions.create(
                model=model,
                messages=payload,
                response_format={"type": "json_object"},
                temperature=0,
                max_tokens=4096,
            )
            content = response.choices[0].message.content
            if content:
                return content, ref
            logger.warning("Empty reply from %s", ref)
        except Exception:
            logger.warning("Extraction model failed: %s", ref, exc_info=True)
    raise RuntimeError("No extraction model is available right now")
