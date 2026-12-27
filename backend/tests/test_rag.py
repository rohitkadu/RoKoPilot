"""Offline unit and API tests for the domain-agnostic RAG pipeline and evals."""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from rokopilot import api, core, llm, rag
from rokopilot.main import app

EVALS_DIR = Path(__file__).resolve().parents[1] / "evals"
if str(EVALS_DIR) not in sys.path:
    sys.path.insert(0, str(EVALS_DIR))

import rag_eval  # noqa: E402

client = TestClient(app)


class FakeEmbedder:
    """Deterministic L2-normalized token-hash embedder for offline tests."""

    model_name = "fake-gemini-embedding-001"

    def __init__(self, dimensions: int = 128) -> None:
        self.dimensions = dimensions

    def _encode(self, text: str) -> list[float]:
        vec = [0.0] * self.dimensions
        for tok in rag.tokenize(text):
            digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
            idx = int.from_bytes(digest[:4], "big") % self.dimensions
            sign = 1.0 if digest[4] % 2 == 0 else -1.0
            vec[idx] += sign
        norm = math.sqrt(sum(v * v for v in vec))
        return [v / norm for v in vec] if norm > 0 else vec

    async def embed_documents(self, texts: Any) -> list[list[float]]:
        return [self._encode(t) for t in texts]

    async def embed_query(self, text: str) -> list[float]:
        return self._encode(text)


@pytest.fixture
def rag_service() -> rag.RAGService:
    return rag.RAGService(
        embedder=FakeEmbedder(),
        store=rag.InMemoryVectorStore(),
        reranker=rag.LexicalFusionReranker(),
    )


def test_clean_text_and_hash() -> None:
    raw = "Reim-\nbursement   policy\x00\n\n\n\nDetails here."
    cleaned = rag.clean_text(raw)
    assert cleaned == "Reimbursement policy\n\nDetails here."
    assert rag.compute_content_hash(raw) == rag.compute_content_hash(cleaned)


def test_parse_formats() -> None:
    md = rag.parse_document(b"# Leave\nEmployees get 24 paid days.", "handbook.md")
    assert "24 paid days" in md[0].text

    csv_secs = rag.parse_document(b"policy,days\nannual,24\nsick,12", "leave.csv")
    assert "policy: annual" in csv_secs[0].text

    json_secs = rag.parse_document(b'{"waiting_months": 36}', "rules.json")
    assert "36" in json_secs[0].text

    jsonl_secs = rag.parse_document(b'{"q": "PTO", "a": "24 days"}\n', "faq.jsonl")
    assert "24 days" in jsonl_secs[0].text

    with pytest.raises(rag.RAGError):
        rag.parse_document(b"not-a-pdf", "bad.pdf")

    with pytest.raises(rag.RAGError):
        rag.parse_document(b"data", "malware.exe")


def test_markdown_chunking_preserves_headers() -> None:
    md_text = (
        "# Benefits\nGeneral overview of benefits.\n\n"
        "## Annual Leave\nFull-time staff accrue 24 days annually."
    )
    chunks = rag.chunk_sections(
        [rag.ParsedSection(text=md_text)],
        domain="Employee",
        source="handbook.md",
        chunk_size=120,
        chunk_overlap=20,
        is_markdown=True,
    )
    assert chunks
    assert all(c.metadata.domain == "employee" for c in chunks)
    assert any("Annual Leave" in c.metadata.section for c in chunks)


def test_ingest_dedup_domain_isolation_and_delete(rag_service: rag.RAGService) -> None:
    async def run() -> None:
        first = await rag_service.ingest_text(
            rag.IngestRequest(
                domain="insurance",
                source="policy.md",
                text="Pre-existing diseases carry a 36-month waiting period.",
                content_type="text/markdown",
            )
        )
        assert first.chunks_indexed >= 1
        assert not first.deduplicated

        dup = await rag_service.ingest_text(
            rag.IngestRequest(
                domain="insurance",
                source="policy.md",
                text="Pre-existing diseases carry a 36-month waiting period.",
                content_type="text/markdown",
            )
        )
        assert dup.deduplicated
        assert dup.chunks_indexed == 0

        # Same content in a different domain is NOT deduplicated and stays isolated.
        emp = await rag_service.ingest_text(
            rag.IngestRequest(
                domain="employee",
                source="leave.md",
                text="Employees may carry over up to 10 annual leave days.",
                content_type="text/markdown",
            )
        )
        assert not emp.deduplicated

        ins_hits = await rag_service.retrieve_only(
            "waiting period", domain="insurance", top_k_rerank=3
        )
        emp_hits = await rag_service.retrieve_only(
            "waiting period", domain="employee", top_k_rerank=3
        )
        assert ins_hits and ins_hits[0].metadata.domain == "insurance"
        assert all(h.metadata.domain == "employee" for h in emp_hits)

        docs = await rag_service.list_documents(domain="insurance")
        assert len(docs) == 1
        deleted = await rag_service.delete_document(first.doc_id, domain="insurance")
        assert deleted >= 1
        assert await rag_service.list_documents(domain="insurance") == []

    asyncio.run(run())


def test_langgraph_grounded_answer_with_verified_citations(
    rag_service: rag.RAGService, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_complete_json(
        refs: list[str], messages: list[dict[str, Any]]
    ) -> tuple[str, str]:
        sys_msg = str(messages[0]["content"])
        if "search query" in sys_msg.lower() or "reformulate" in sys_msg.lower():
            return json.dumps({"query": "pre-existing diseases waiting period"}), "fake:rewrite"
        return (
            json.dumps(
                {
                    "answer": (
                        "Pre-existing diseases carry a 36-month waiting period [1]. "
                        "Invalid citation removed [99]."
                    ),
                    "cannot_answer": False,
                }
            ),
            "fake:gen",
        )

    monkeypatch.setattr(llm, "complete_json", fake_complete_json)

    async def run() -> None:
        await rag_service.ingest_text(
            rag.IngestRequest(
                domain="insurance",
                source="policy.md",
                text="Pre-existing diseases carry a 36-month waiting period from inception.",
                content_type="text/markdown",
            )
        )
        res = await rag_service.query(
            rag.RAGQueryRequest(
                question="What is the waiting period for pre-existing diseases?",
                domain="insurance",
                rerank_provider="lexical",
            )
        )
        assert not res.abstained
        assert "[1]" in res.answer
        assert "[99]" not in res.answer
        assert len(res.citations) == 1
        assert res.citations[0].source == "policy.md"
        assert res.trace.model_used == "fake:gen"
        assert res.trace.candidates_retrieved >= 1

    asyncio.run(run())


def test_langgraph_abstains_when_no_context(
    rag_service: rag.RAGService, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = 0

    async def fake_complete_json(
        refs: list[str], messages: list[dict[str, Any]]
    ) -> tuple[str, str]:
        nonlocal calls
        calls += 1
        return json.dumps({"query": "unrelated query"}), "fake:rewrite"

    monkeypatch.setattr(llm, "complete_json", fake_complete_json)

    async def run() -> None:
        res = await rag_service.query(
            rag.RAGQueryRequest(
                question="What is the capital of Mars?",
                domain="qa",
                max_rewrites=1,
                rerank_provider="lexical",
            )
        )
        assert res.abstained
        assert res.citations == []
        assert res.trace.rewrites_used == 1
        assert calls >= 2

    asyncio.run(run())


def test_rag_api_endpoints_end_to_end(
    rag_service: rag.RAGService, monkeypatch: pytest.MonkeyPatch
) -> None:
    api._hits.clear()
    monkeypatch.setattr(rag, "get_default_service", lambda: rag_service)

    health_resp = client.get("/api/rag/health")
    assert health_resp.status_code == 200
    assert health_resp.json()["embedding_model"] == core.EMBEDDING_MODEL

    ingest_resp = client.post(
        "/api/rag/ingest",
        json={
            "domain": "employee",
            "source": "leave_policy.md",
            "text": "Employees receive 24 annual leave days and 12 sick days.",
            "content_type": "text/markdown",
        },
    )
    assert ingest_resp.status_code == 200
    doc_id = ingest_resp.json()["doc_id"]

    upload_resp = client.post(
        "/api/rag/upload/qa",
        files={"file": ("notes.txt", b"RoKoPilot uses Weaviate Cloud and Gemini embeddings.")},
    )
    assert upload_resp.status_code == 200
    assert upload_resp.json()["domain"] == "qa"

    docs_resp = client.get("/api/rag/documents", params={"domain": "employee"})
    assert docs_resp.status_code == 200
    assert len(docs_resp.json()) == 1

    async def fake_complete_json(
        refs: list[str], messages: list[dict[str, Any]]
    ) -> tuple[str, str]:
        sys_msg = str(messages[0]["content"])
        if "search query" in sys_msg.lower() or "reformulate" in sys_msg.lower():
            return json.dumps({"query": "annual leave days"}), "fake:r"
        return (
            json.dumps(
                {"answer": "Employees receive 24 annual leave days [1].", "cannot_answer": False}
            ),
            "fake:g",
        )

    monkeypatch.setattr(llm, "complete_json", fake_complete_json)
    query_resp = client.post(
        "/api/rag/query",
        json={
            "domain": "employee",
            "question": "How many annual leave days do employees get?",
            "rerank_provider": "lexical",
        },
    )
    assert query_resp.status_code == 200
    assert query_resp.json()["citations"][0]["source"] == "leave_policy.md"

    del_resp = client.delete(f"/api/rag/documents/{doc_id}", params={"domain": "employee"})
    assert del_resp.status_code == 200
    assert del_resp.json()["chunks_deleted"] >= 1


def test_ir_metrics_math() -> None:
    retrieved = ["a.md", "b.md", "c.md"]
    relevant = {"b.md"}
    assert rag_eval.recall_at_k(retrieved, relevant, 3) == 1.0
    assert rag_eval.hit_rate_at_k(retrieved, relevant, 1) == 0.0
    assert rag_eval.hit_rate_at_k(retrieved, relevant, 2) == 1.0
    assert rag_eval.reciprocal_rank(retrieved, relevant) == 0.5
    assert round(rag_eval.ndcg_at_k(retrieved, relevant, 3), 4) == round(1.0 / math.log2(3), 4)
    assert round(rag_eval.precision_at_k(retrieved, relevant, 2), 4) == 0.5


def test_offline_retrieval_eval_passes_gates() -> None:
    cases = rag_eval.load_golden_cases()
    report, passed = asyncio.run(rag_eval.run_retrieval_eval(cases, k=3, use_live=False))
    assert passed, report
    assert report["recall@3"] >= rag_eval.MIN_RECALL_AT_K
    assert report["mrr"] >= rag_eval.MIN_MRR
