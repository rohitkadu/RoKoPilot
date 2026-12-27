"""All HTTP routes."""

import json
import logging
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from rokopilot import core, extraction, llm

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api")

# In-memory limiter: fine for one instance, resets on restart.
_hits: dict[str, deque[float]] = defaultdict(deque)


def rate_limit(request: Request) -> None:
    """The app is public, so protect the free-tier quotas."""
    now = time.monotonic()
    ip = request.client.host if request.client else "unknown"
    limits = [
        (f"ip:{ip}", core.RATE_LIMIT_PER_MINUTE),
        ("global", core.GLOBAL_LIMIT_PER_MINUTE),
    ]
    for key, limit in limits:
        window = _hits[key]
        while window and now - window[0] > 60:
            window.popleft()
        if len(window) >= limit:
            raise HTTPException(429, "Too many requests. Please wait a minute.")
    for key, _ in limits:
        _hits[key].append(now)


class Message(BaseModel):
    role: Literal["user", "assistant"]  # clients cannot inject a system prompt
    content: str = Field(min_length=1, max_length=8000)


class ChatRequest(BaseModel):
    messages: list[Message] = Field(min_length=1, max_length=30)
    provider: str | None = None
    model: str | None = None


def sse(data: dict[str, object]) -> str:
    return f"data: {json.dumps(data)}\n\n"


@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/providers")
def providers() -> dict[str, object]:
    return {
        "default_provider": llm.default_provider_id(),
        "providers": [
            {"id": p.id, "label": p.label, "models": p.models}
            for p in llm.available_providers().values()
        ],
    }


@router.post("/chat", dependencies=[Depends(rate_limit)])
async def chat(body: ChatRequest) -> StreamingResponse:
    try:
        provider, model = llm.resolve(body.provider, body.model)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc

    messages = [{"role": "system", "content": core.SYSTEM_PROMPT}]
    messages += [m.model_dump() for m in body.messages]

    async def events() -> AsyncIterator[str]:
        start = time.perf_counter()
        try:
            async for delta in llm.stream_chat(provider, model, messages, core.MAX_OUTPUT_TOKENS):
                yield sse({"delta": delta})
            yield sse({"done": True})
        except Exception:
            # Details go to the server log only; they can contain account information.
            logger.exception("LLM call failed provider=%s model=%s", provider.id, model)
            yield sse({"error": f"{provider.label} failed. Try another model or provider."})
        finally:
            seconds = time.perf_counter() - start
            logger.info("chat provider=%s model=%s seconds=%.2f", provider.id, model, seconds)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/domains")
def domains() -> list[dict[str, str]]:
    return [{"id": d.id, "label": d.label} for d in core.DOMAINS.values()]


@router.post("/extract/{domain_id}", dependencies=[Depends(rate_limit)])
async def extract(domain_id: str, file: UploadFile) -> extraction.Extraction:
    domain = core.DOMAINS.get(domain_id)
    if domain is None:
        raise HTTPException(404, "Unknown domain")
    data = await file.read(core.MAX_UPLOAD_BYTES + 1)
    if len(data) > core.MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File is too large")
    try:
        return await extraction.extract(domain, data)
    except extraction.DocumentError as exc:
        raise HTTPException(422, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc