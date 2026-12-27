"""Optional live Weaviate Cloud + Gemini integration test.

Skipped by default in CI. Run explicitly with:
  RUN_WEAVIATE_INTEGRATION=1 uv run pytest tests/test_weaviate_integration.py
"""

from __future__ import annotations

import asyncio
import os
import uuid

import pytest

from rokopilot import core, rag

_ENABLED = (
    os.getenv("RUN_WEAVIATE_INTEGRATION") == "1"
    and bool(core.WEAVIATE_URL)
    and bool(core.WEAVIATE_API_KEY)
    and bool(core.GEMINI_API_KEY)
)


@pytest.mark.skipif(not _ENABLED, reason="Set RUN_WEAVIATE_INTEGRATION=1 with live keys to run")
def test_weaviate_cloud_roundtrip() -> None:
    async def run() -> None:
        service = rag.get_default_service()
        domain = f"itest_{uuid.uuid4().hex[:6]}"
        ing = await service.ingest_text(
            rag.IngestRequest(
                domain=domain,
                source="smoke.md",
                text="Integration smoke test: deductible is Rs. 10,000 per policy year.",
                content_type="text/markdown",
            )
        )
        assert ing.chunks_indexed >= 1
        try:
            hits = await service.retrieve_only(
                "deductible per policy year",
                domain=domain,
                top_k_rerank=3,
                rerank_provider="lexical",
            )
            assert hits
            assert hits[0].metadata.domain == domain
            assert hits[0].metadata.source == "smoke.md"
        finally:
            deleted = await service.delete_document(ing.doc_id, domain=domain)
            assert deleted >= 1

    asyncio.run(run())
