"""All HTTP routes."""

import json
import logging
import subprocess
import sys
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from rokopilot import core, eval_store, extraction, llm, rag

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
        first_token_ms: float | None = None
        output_chars = 0
        chunks_count = 0
        prompt_chars = sum(len(m["content"]) for m in messages)
        prompt_tokens_est = max(1, prompt_chars // 4)
        ok = True
        route_meta: dict[str, object] = {
            "route_chosen": "direct_chat",
            "provider": provider.id,
            "model": f"{provider.id}:{model}",
            "system_prompt": core.SYSTEM_PROMPT,
            "history_turns": len(body.messages),
            "max_output_tokens": core.MAX_OUTPUT_TOKENS,
            "prompt_tokens_est": prompt_tokens_est,
            "rules_applied": [
                "client_system_role=blocked",
                f"history_cap={len(body.messages)}/30",
                f"max_output_tokens={core.MAX_OUTPUT_TOKENS}",
                f"rate_limit={core.RATE_LIMIT_PER_MINUTE}/min",
            ],
        }
        yield sse({"meta": route_meta})
        try:
            async for delta in llm.stream_chat(provider, model, messages, core.MAX_OUTPUT_TOKENS):
                if first_token_ms is None:
                    first_token_ms = round((time.perf_counter() - start) * 1000, 1)
                output_chars += len(delta)
                chunks_count += 1
                yield sse({"delta": delta})
            total_ms = round((time.perf_counter() - start) * 1000, 1)
            completion_tokens_est = max(1, output_chars // 4) if output_chars else 0
            total_tokens_est = prompt_tokens_est + completion_tokens_est
            tok_per_sec = (
                round(completion_tokens_est / (total_ms / 1000.0), 1)
                if total_ms > 0 and completion_tokens_est > 0
                else 0.0
            )
            est_cost = eval_store.estimate_cost_usd(provider.id, total_tokens_est)
            yield sse(
                {
                    "done": True,
                    "usage": {
                        "prompt_tokens": prompt_tokens_est,
                        "completion_tokens": completion_tokens_est,
                        "total_tokens": total_tokens_est,
                        "estimated": True,
                        "ttft_ms": first_token_ms,
                        "total_ms": total_ms,
                        "tokens_per_sec": tok_per_sec,
                        "output_chars": output_chars,
                        "chunks_streamed": chunks_count,
                        "estimated_cost_usd": est_cost,
                    },
                }
            )
        except Exception:
            ok = False
            # Details go to the server log only; they can contain account information.
            logger.exception("LLM call failed provider=%s model=%s", provider.id, model)
            yield sse({"error": f"{provider.label} failed. Try another model or provider."})
        finally:
            seconds = time.perf_counter() - start
            eval_store.record_event(
                module="chat",
                latency_ms=seconds * 1000,
                provider=provider.id,
                model=model,
                success=ok,
            )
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
    start = time.perf_counter()
    try:
        result = await extraction.extract(domain, data)
        eval_store.record_event(
            module="extraction",
            latency_ms=(time.perf_counter() - start) * 1000,
            model=result.model,
            success=True,
            needs_review=result.needs_review,
        )
        return result
    except extraction.DocumentError as exc:
        eval_store.record_event(
            module="extraction",
            latency_ms=(time.perf_counter() - start) * 1000,
            success=False,
        )
        raise HTTPException(422, str(exc)) from exc
    except RuntimeError as exc:
        eval_store.record_event(
            module="extraction",
            latency_ms=(time.perf_counter() - start) * 1000,
            success=False,
        )
        raise HTTPException(503, str(exc)) from exc


# ---------------------------------------------------------------------------
# Enterprise domain-agnostic RAG endpoints
# ---------------------------------------------------------------------------


@router.get("/rag/health")
def rag_health() -> rag.RAGHealth:
    return rag.health()


@router.post("/rag/ingest", dependencies=[Depends(rate_limit)])
async def rag_ingest(body: rag.IngestRequest) -> rag.IngestResult:
    try:
        service = rag.get_default_service()
        return await service.ingest_text(body)
    except rag.RAGError as exc:
        raise HTTPException(422, str(exc)) from exc
    except rag.RAGRateLimitError as exc:
        raise HTTPException(429, str(exc)) from exc
    except rag.RAGNotConfiguredError as exc:
        raise HTTPException(503, str(exc)) from exc


@router.post("/rag/upload/{domain_id}", dependencies=[Depends(rate_limit)])
async def rag_upload(
    domain_id: str,
    file: UploadFile,
    tenant_id: str = rag.DEFAULT_TENANT,
    title: str | None = None,
    folder: str = "Root",
    tags: str = "",
    visibility: rag.Visibility = "private",
    chunking_strategy: rag.ChunkingStrategy = "heading",
) -> rag.IngestResult:
    data = await file.read(core.RAG_MAX_UPLOAD_BYTES + 1)
    if len(data) > core.RAG_MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File is too large")
    filename = file.filename or "document.txt"
    tag_list = [t.strip() for t in tags.split(",") if t.strip()]
    try:
        service = rag.get_default_service()
        return await service.ingest_file(
            domain=domain_id,
            data=data,
            filename=filename,
            content_type=file.content_type,
            tenant_id=tenant_id,
            title=title,
            folder=folder,
            tags=tag_list,
            visibility=visibility,
            chunking_strategy=chunking_strategy,
        )
    except rag.RAGError as exc:
        raise HTTPException(422, str(exc)) from exc
    except rag.RAGRateLimitError as exc:
        raise HTTPException(429, str(exc)) from exc
    except rag.RAGNotConfiguredError as exc:
        raise HTTPException(503, str(exc)) from exc


@router.post("/rag/ingest-url", dependencies=[Depends(rate_limit)])
async def rag_ingest_url(body: rag.UrlIngestRequest) -> rag.IngestResult:
    try:
        service = rag.get_default_service()
        return await service.ingest_url(body)
    except rag.RAGError as exc:
        raise HTTPException(422, str(exc)) from exc
    except rag.RAGRateLimitError as exc:
        raise HTTPException(429, str(exc)) from exc
    except rag.RAGNotConfiguredError as exc:
        raise HTTPException(503, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(422, f"Could not fetch URL: {exc}") from exc


@router.post("/rag/preview-chunks")
def rag_preview_chunks(body: rag.PreviewChunksRequest) -> list[rag.ChunkPreview]:
    try:
        return rag.preview_chunks(body)
    except rag.RAGError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/rag/search", dependencies=[Depends(rate_limit)])
async def rag_search(body: rag.SearchRequest) -> list[rag.RetrievedChunk]:
    try:
        service = rag.get_default_service()
        return await service.retrieve_only(
            body.query,
            domain=body.domain,
            tenant_id=body.tenant_id,
            doc_ids=body.doc_ids,
            alpha=body.alpha,
            top_k_retrieve=body.top_k_retrieve,
            top_k_rerank=body.top_k_rerank,
            rerank_provider=body.rerank_provider,
        )
    except rag.RAGError as exc:
        raise HTTPException(422, str(exc)) from exc
    except rag.RAGRateLimitError as exc:
        raise HTTPException(429, str(exc)) from exc
    except rag.RAGNotConfiguredError as exc:
        raise HTTPException(503, str(exc)) from exc


@router.get("/rag/documents/{doc_id}/chunks")
async def rag_document_chunks(
    doc_id: str,
    domain: str | None = None,
    tenant_id: str | None = None,
) -> list[rag.IndexedChunk]:
    try:
        service = rag.get_default_service()
        return await service.get_document_chunks(doc_id, domain=domain, tenant_id=tenant_id)
    except rag.RAGError as exc:
        raise HTTPException(422, str(exc)) from exc
    except rag.RAGNotConfiguredError as exc:
        raise HTTPException(503, str(exc)) from exc


@router.get("/rag/documents")
async def rag_list_documents(
    domain: str | None = None,
    tenant_id: str | None = None,
) -> list[rag.DocumentSummary]:
    try:
        service = rag.get_default_service()
        return await service.list_documents(domain=domain, tenant_id=tenant_id)
    except rag.RAGError as exc:
        raise HTTPException(422, str(exc)) from exc
    except rag.RAGNotConfiguredError as exc:
        raise HTTPException(503, str(exc)) from exc


@router.delete("/rag/documents/{doc_id}")
async def rag_delete_document(
    doc_id: str,
    domain: str | None = None,
    tenant_id: str | None = None,
) -> dict[str, object]:
    try:
        service = rag.get_default_service()
        deleted = await service.delete_document(doc_id, domain=domain, tenant_id=tenant_id)
    except rag.RAGError as exc:
        raise HTTPException(422, str(exc)) from exc
    except rag.RAGNotConfiguredError as exc:
        raise HTTPException(503, str(exc)) from exc
    if deleted == 0:
        raise HTTPException(404, "Document not found")
    return {"doc_id": doc_id, "chunks_deleted": deleted}


@router.post("/rag/query", dependencies=[Depends(rate_limit)])
async def rag_query(body: rag.RAGQueryRequest) -> rag.RAGAnswer:
    start = time.perf_counter()
    try:
        service = rag.get_default_service()
        answer = await service.query(body)
        eval_store.record_event(
            module="rag",
            latency_ms=(time.perf_counter() - start) * 1000,
            model=answer.trace.model_used,
            success=True,
            fallback_used=answer.trace.reranker_used == "lexical"
            and core.RAG_RERANK_PROVIDER != "lexical",
            grounding_score=answer.trace.grounding_score,
            abstained=answer.abstained,
        )
        return answer
    except rag.RAGError as exc:
        eval_store.record_event(
            module="rag",
            latency_ms=(time.perf_counter() - start) * 1000,
            success=False,
        )
        raise HTTPException(422, str(exc)) from exc
    except rag.RAGRateLimitError as exc:
        eval_store.record_event(
            module="rag",
            latency_ms=(time.perf_counter() - start) * 1000,
            success=False,
        )
        raise HTTPException(429, str(exc)) from exc
    except rag.RAGNotConfiguredError as exc:
        raise HTTPException(503, str(exc)) from exc


# ---------------------------------------------------------------------------
# Evaluation, Governance & Online Feedback Loop endpoints
# ---------------------------------------------------------------------------


_OFFLINE_EVAL_SCRIPTS: dict[str, list[str]] = {
    "retrieval": [str(Path("evals") / "rag_eval.py"), "--mode", "retrieval"],
    "safety": [str(Path("evals") / "safety_eval.py")],
}


@router.get("/evals/dashboard")
def evals_dashboard() -> dict[str, Any]:
    return eval_store.get_dashboard_snapshot()


@router.post("/evals/run/{suite}")
def evals_run(suite: str) -> dict[str, Any]:
    args = _OFFLINE_EVAL_SCRIPTS.get(suite)
    if args is None:
        raise HTTPException(404, "Only 'retrieval' and 'safety' offline suites are allowed.")
    proc = subprocess.run(
        [sys.executable, *args],
        cwd=eval_store.BACKEND_ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    return {
        "suite": suite,
        "passed": proc.returncode == 0,
        "exit_code": proc.returncode,
        "dashboard": eval_store.get_dashboard_snapshot(),
    }


@router.post("/feedback")
def submit_feedback(body: eval_store.FeedbackSubmission) -> eval_store.FeedbackRecord:
    return eval_store.save_feedback(body)


@router.get("/feedback")
def get_feedback(limit: int = 50) -> list[dict[str, Any]]:
    return eval_store.list_feedback(limit=min(limit, 200))


@router.post("/feedback/{feedback_id}/promote")
def promote_feedback(feedback_id: str) -> dict[str, Any]:
    candidate = eval_store.promote_feedback(feedback_id)
    if candidate is None:
        raise HTTPException(404, "Feedback item not found")
    return candidate
