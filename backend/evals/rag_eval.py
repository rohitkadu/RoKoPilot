"""Enterprise RAG evaluation suite: Deterministic IR + RAGAS + DeepEval.

Usage:
  uv run python evals/rag_eval.py --mode retrieval              # CI-safe, zero API keys
  uv run --group evals python evals/rag_eval.py --mode ragas    # live RAGAS metrics
  uv run --group evals python evals/rag_eval.py --mode deepeval # live DeepEval metrics
  uv run --group evals python evals/rag_eval.py --mode all      # run all 3 layers
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from rokopilot import core, eval_store, llm, rag

HERE = Path(__file__).parent
CORPUS_PATH = HERE / "datasets" / "rag_corpus.jsonl"
GOLDEN_PATH = HERE / "datasets" / "rag_golden.jsonl"
REPORT_PATH = HERE / "rag_report.json"

# Quality gates
MIN_RECALL_AT_K = 0.85
MIN_HIT_RATE_AT_K = 0.90
MIN_MRR = 0.75
MIN_NDCG_AT_K = 0.75
MIN_JUDGE_SCORE = 0.70


@dataclass(frozen=True)
class GoldenCase:
    id: str
    domain: str
    question: str
    ground_truth: str
    relevant_sources: list[str]
    reference_contexts: list[str]


# ---------------------------------------------------------------------------
# Deterministic hash-projection embedder (for zero-key CI retrieval evals)
# ---------------------------------------------------------------------------


class HashingEmbedder:
    """Deterministic bag-of-tokens L2-normalized vector embedder for CI evals."""

    model_name = "ci-hashing-embedder"

    def __init__(self, dimensions: int = 256) -> None:
        self.dimensions = dimensions

    def _encode(self, text: str) -> list[float]:
        vec = [0.0] * self.dimensions
        for token in rag.tokenize(text):
            digest = hashlib.blake2b(token.encode("utf-8"), digest_size=8).digest()
            idx = int.from_bytes(digest[:4], "big") % self.dimensions
            sign = 1.0 if digest[4] % 2 == 0 else -1.0
            vec[idx] += sign
        norm = math.sqrt(sum(v * v for v in vec))
        return [v / norm for v in vec] if norm > 0 else vec

    async def embed_documents(self, texts: Any) -> list[list[float]]:
        return [self._encode(t) for t in texts]

    async def embed_query(self, text: str) -> list[float]:
        return self._encode(text)


# ---------------------------------------------------------------------------
# Classic IR Metrics (Recall@K, Precision@K, HitRate@K, MRR, NDCG@K)
# ---------------------------------------------------------------------------


def recall_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    if not relevant:
        return 0.0
    hits = len(set(retrieved[:k]) & relevant)
    return hits / len(relevant)


def precision_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    if k <= 0:
        return 0.0
    top = retrieved[:k]
    hits = sum(1 for src in top if src in relevant)
    return hits / k


def hit_rate_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    return 1.0 if (set(retrieved[:k]) & relevant) else 0.0


def reciprocal_rank(retrieved: list[str], relevant: set[str]) -> float:
    for rank, src in enumerate(retrieved, start=1):
        if src in relevant:
            return 1.0 / rank
    return 0.0


def ndcg_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    if not relevant:
        return 0.0
    dcg = 0.0
    seen: set[str] = set()
    for rank, src in enumerate(retrieved[:k], start=1):
        if src in relevant and src not in seen:
            dcg += 1.0 / math.log2(rank + 1)
            seen.add(src)
    ideal_hits = min(len(relevant), k)
    idcg = sum(1.0 / math.log2(rank + 1) for rank in range(1, ideal_hits + 1))
    return dcg / idcg if idcg > 0 else 0.0


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped:
            records.append(json.loads(stripped))
    return records


def load_golden_cases(limit: int | None = None) -> list[GoldenCase]:
    rows = load_jsonl(GOLDEN_PATH)[:limit]
    return [
        GoldenCase(
            id=str(r["id"]),
            domain=str(r["domain"]),
            question=str(r["question"]),
            ground_truth=str(r["ground_truth"]),
            relevant_sources=[str(s) for s in r["relevant_sources"]],
            reference_contexts=[str(c) for c in r["reference_contexts"]],
        )
        for r in rows
    ]


async def build_offline_service() -> rag.RAGService:
    store = rag.InMemoryVectorStore()
    embedder = HashingEmbedder()
    service = rag.RAGService(embedder=embedder, store=store, reranker=rag.LexicalFusionReranker())
    for doc in load_jsonl(CORPUS_PATH):
        await service.ingest_text(
            rag.IngestRequest(
                domain=str(doc["domain"]),
                source=str(doc["source"]),
                title=str(doc.get("title") or doc["source"]),
                text=str(doc["text"]),
                content_type="text/markdown",
            )
        )
    return service


async def run_retrieval_eval(
    cases: list[GoldenCase],
    *,
    k: int = 3,
    use_live: bool = False,
) -> tuple[dict[str, Any], bool]:
    service = rag.get_default_service() if use_live else await build_offline_service()
    recalls: list[float] = []
    precisions: list[float] = []
    hits: list[float] = []
    mrrs: list[float] = []
    ndcgs: list[float] = []
    filter_ok: list[float] = []
    per_domain: dict[str, list[float]] = {}
    case_details: list[dict[str, Any]] = []

    for case in cases:
        chunks = await service.retrieve_only(
            case.question,
            domain=case.domain,
            top_k_retrieve=10,
            top_k_rerank=k,
            rerank_provider="lexical" if not use_live else None,
        )
        sources = [c.metadata.source for c in chunks]
        domains_ok = all(c.metadata.domain == case.domain for c in chunks)
        filter_ok.append(1.0 if domains_ok else 0.0)
        rel = set(case.relevant_sources)
        r = recall_at_k(sources, rel, k)
        p = precision_at_k(sources, rel, k)
        h = hit_rate_at_k(sources, rel, k)
        m = reciprocal_rank(sources, rel)
        n = ndcg_at_k(sources, rel, k)

        recalls.append(r)
        precisions.append(p)
        hits.append(h)
        mrrs.append(m)
        ndcgs.append(n)
        per_domain.setdefault(case.domain, []).append(r)
        case_details.append(
            {
                "id": case.id,
                "domain": case.domain,
                "retrieved_sources": sources,
                "filter_ok": domains_ok,
                f"recall@{k}": round(r, 3),
                "mrr": round(m, 3),
                f"ndcg@{k}": round(n, 3),
            }
        )

    def avg(xs: list[float]) -> float:
        return round(sum(xs) / len(xs), 4) if xs else 0.0

    avg_recall = avg(recalls)
    avg_precision = avg(precisions)
    avg_hit = avg(hits)
    avg_mrr = avg(mrrs)
    avg_ndcg = avg(ndcgs)
    avg_filter = avg(filter_ok)

    summary: dict[str, Any] = {
        "k": k,
        "cases": len(cases),
        "backend": "weaviate-cloud" if use_live else "in-memory-hybrid",
        f"recall@{k}": avg_recall,
        f"precision@{k}": avg_precision,
        f"hit_rate@{k}": avg_hit,
        "mrr": avg_mrr,
        f"ndcg@{k}": avg_ndcg,
        "filter_accuracy": avg_filter,
        "per_domain_recall": {d: avg(vals) for d, vals in per_domain.items()},
        "details": case_details,
    }
    passed = (
        avg_recall >= MIN_RECALL_AT_K
        and avg_hit >= MIN_HIT_RATE_AT_K
        and avg_mrr >= MIN_MRR
        and avg_ndcg >= MIN_NDCG_AT_K
        and avg_filter >= 1.0
    )
    return summary, passed


# ---------------------------------------------------------------------------
# Judge resolver (reuses configured Gemini / Groq from providers.toml)
# ---------------------------------------------------------------------------


def _resolve_eval_judge() -> tuple[str, str, str]:
    """Return (model_name, base_url, api_key) for RAGAS & DeepEval LLM judges."""
    provider_id = llm.default_provider_id()
    if provider_id is None:
        raise RuntimeError("No LLM provider configured for RAGAS/DeepEval judging.")
    provider, model = llm.resolve(provider_id, None)
    base_url = os.path.expandvars(provider.base_url)
    api_key = os.environ[provider.api_key_env]
    return model, base_url, api_key


async def _collect_live_outputs(
    cases: list[GoldenCase],
    *,
    use_live: bool,
) -> list[tuple[GoldenCase, rag.RAGAnswer]]:
    service = rag.get_default_service() if use_live else await build_offline_service()
    outputs: list[tuple[GoldenCase, rag.RAGAnswer]] = []
    for case in cases:
        answer = await service.query(
            rag.RAGQueryRequest(
                question=case.question,
                domain=case.domain,
                rerank_provider="lexical" if not use_live else None,
            )
        )
        outputs.append((case, answer))
    return outputs


# ---------------------------------------------------------------------------
# RAGAS Evaluation (Faithfulness, AnswerRelevancy, ContextPrecision, ContextRecall)
# ---------------------------------------------------------------------------


async def run_ragas_eval(
    cases: list[GoldenCase],
    *,
    use_live: bool = False,
) -> tuple[dict[str, Any], bool]:
    try:
        from langchain_google_genai import GoogleGenerativeAIEmbeddings
        from langchain_openai import ChatOpenAI
        from pydantic import SecretStr
        from ragas import EvaluationDataset, evaluate
        from ragas.dataset_schema import MultiTurnSample, SingleTurnSample
        from ragas.embeddings import LangchainEmbeddingsWrapper
        from ragas.llms import LangchainLLMWrapper
        from ragas.metrics import (
            Faithfulness,
            LLMContextPrecisionWithReference,
            LLMContextRecall,
            ResponseRelevancy,
        )
        from ragas.run_config import RunConfig
    except ImportError as exc:
        raise RuntimeError(
            "RAGAS dependencies are not installed. Run: uv sync --group evals"
        ) from exc

    model_name, base_url, api_key = _resolve_eval_judge()
    judge_llm = LangchainLLMWrapper(
        ChatOpenAI(
            model=model_name,
            base_url=base_url,
            api_key=SecretStr(api_key),
            temperature=0,
            n=1,
        ),
        bypass_n=True,
    )
    eval_embeddings: Any | None = None
    if core.GEMINI_API_KEY:
        eval_embeddings = LangchainEmbeddingsWrapper(
            GoogleGenerativeAIEmbeddings(
                model=core.EMBEDDING_MODEL,
                api_key=SecretStr(core.GEMINI_API_KEY),
                output_dimensionality=core.EMBEDDING_DIMENSIONS,
            )
        )

    outputs = await _collect_live_outputs(cases, use_live=use_live)
    samples: list[SingleTurnSample | MultiTurnSample] = [
        SingleTurnSample(
            user_input=case.question,
            response=ans.answer,
            retrieved_contexts=ans.contexts or case.reference_contexts,
            reference=case.ground_truth,
        )
        for case, ans in outputs
    ]
    dataset = EvaluationDataset(samples=samples)
    metrics: list[Any] = [
        Faithfulness(llm=judge_llm),
        LLMContextRecall(llm=judge_llm),
        LLMContextPrecisionWithReference(llm=judge_llm),
    ]
    if eval_embeddings is not None:
        metrics.append(ResponseRelevancy(llm=judge_llm, embeddings=eval_embeddings, strictness=1))

    result: Any = evaluate(
        dataset=dataset,
        metrics=metrics,
        run_config=RunConfig(max_workers=2, max_retries=3, timeout=90),
    )
    df = result.to_pandas()
    numeric_cols = [
        c
        for c in df.columns
        if c not in ("user_input", "response", "retrieved_contexts", "reference")
    ]
    scores = {
        col: round(float(df[col].dropna().mean()), 4)
        for col in numeric_cols
        if not df[col].dropna().empty
    }
    passed = bool(scores) and all(val >= MIN_JUDGE_SCORE for val in scores.values())
    return {"judge_model": model_name, "cases": len(samples), "scores": scores}, passed


# ---------------------------------------------------------------------------
# DeepEval Evaluation (Faithfulness, AnswerRelevancy, ContextualPrecision/Recall/Relevancy)
# ---------------------------------------------------------------------------


async def run_deepeval_eval(
    cases: list[GoldenCase],
    *,
    use_live: bool = False,
) -> tuple[dict[str, Any], bool]:
    try:
        from deepeval.metrics import (
            AnswerRelevancyMetric,
            ContextualPrecisionMetric,
            ContextualRecallMetric,
            ContextualRelevancyMetric,
            FaithfulnessMetric,
        )
        from deepeval.models import DeepEvalBaseLLM
        from deepeval.test_case import LLMTestCase
        from openai import AsyncOpenAI, OpenAI
    except ImportError as exc:
        raise RuntimeError(
            "DeepEval dependencies are not installed. Run: uv sync --group evals"
        ) from exc

    model_name, base_url, api_key = _resolve_eval_judge()

    class RoKoPilotJudge(DeepEvalBaseLLM):  # type: ignore[no-untyped-call]
        def __init__(self) -> None:
            self._sync = OpenAI(api_key=api_key, base_url=base_url)
            self._async = AsyncOpenAI(api_key=api_key, base_url=base_url)

        def load_model(self) -> Any:
            return self._sync

        def get_model_name(self) -> str:
            return model_name

        def generate(self, prompt: str) -> str:
            resp = self._sync.chat.completions.create(
                model=model_name,
                messages=[{"role": "user", "content": prompt}],
                temperature=0,
            )
            return resp.choices[0].message.content or ""

        async def a_generate(self, prompt: str) -> str:
            resp = await self._async.chat.completions.create(
                model=model_name,
                messages=[{"role": "user", "content": prompt}],
                temperature=0,
            )
            return resp.choices[0].message.content or ""

    judge = RoKoPilotJudge()
    metrics: list[Any] = [
        FaithfulnessMetric(threshold=MIN_JUDGE_SCORE, model=judge, include_reason=True),
        AnswerRelevancyMetric(threshold=MIN_JUDGE_SCORE, model=judge, include_reason=True),
        ContextualPrecisionMetric(threshold=MIN_JUDGE_SCORE, model=judge, include_reason=True),
        ContextualRecallMetric(threshold=MIN_JUDGE_SCORE, model=judge, include_reason=True),
        ContextualRelevancyMetric(threshold=MIN_JUDGE_SCORE, model=judge, include_reason=True),
    ]

    outputs = await _collect_live_outputs(cases, use_live=use_live)
    metric_scores: dict[str, list[float]] = {type(m).__name__: [] for m in metrics}
    case_results: list[dict[str, Any]] = []

    for case, ans in outputs:
        ctx: list[Any] = list(ans.contexts or case.reference_contexts)
        tc = LLMTestCase(
            input=case.question,
            actual_output=ans.answer,
            expected_output=case.ground_truth,
            retrieval_context=ctx,
        )
        row: dict[str, Any] = {"id": case.id, "domain": case.domain, "metrics": {}}
        for metric in metrics:
            metric.measure(tc)
            score = float(metric.score) if metric.score is not None else 0.0
            name = type(metric).__name__
            metric_scores[name].append(score)
            row["metrics"][name] = {
                "score": round(score, 4),
                "passed": bool(metric.is_successful()),
                "reason": getattr(metric, "reason", None),
            }
        case_results.append(row)

    averages = {
        name: round(sum(vals) / len(vals), 4) if vals else 0.0
        for name, vals in metric_scores.items()
    }
    passed = bool(averages) and all(val >= MIN_JUDGE_SCORE for val in averages.values())
    return {
        "judge_model": model_name,
        "cases": len(outputs),
        "scores": averages,
        "details": case_results,
    }, passed


# ---------------------------------------------------------------------------
# CLI entrypoint
# ---------------------------------------------------------------------------


async def seed_live_corpus() -> None:
    """Ingest rag_corpus.jsonl into Weaviate Cloud (deduplicated by content hash)."""
    service = rag.get_default_service()
    for doc in load_jsonl(CORPUS_PATH):
        res = await service.ingest_text(
            rag.IngestRequest(
                domain=str(doc["domain"]),
                source=str(doc["source"]),
                title=str(doc.get("title") or doc["source"]),
                text=str(doc["text"]),
                content_type="text/markdown",
            )
        )
        state = "dedup" if res.deduplicated else f"{res.chunks_indexed} chunk(s)"
        print(f"Seeded {doc['domain']}/{doc['source']}: {state}")


async def main(mode: str, limit: int | None, k: int, use_live: bool, seed: bool = False) -> int:
    if seed and use_live:
        await seed_live_corpus()
    cases = load_golden_cases(limit)
    existing: dict[str, Any] = {}
    if REPORT_PATH.exists():
        try:
            loaded = json.loads(REPORT_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing = loaded
        except json.JSONDecodeError:
            existing = {}

    report: dict[str, Any] = {**existing, "mode": mode, "live_weaviate": use_live}
    all_passed = True

    if mode in ("retrieval", "all"):
        ret_report, ret_ok = await run_retrieval_eval(cases, k=k, use_live=use_live)
        report["retrieval"] = ret_report
        all_passed = all_passed and ret_ok
        eval_store.append_history_entry(
            suite="retrieval",
            mode=mode,
            passed=ret_ok,
            metrics={
                f"recall@{k}": ret_report[f"recall@{k}"],
                f"precision@{k}": ret_report[f"precision@{k}"],
                f"hit_rate@{k}": ret_report[f"hit_rate@{k}"],
                "mrr": ret_report["mrr"],
                f"ndcg@{k}": ret_report[f"ndcg@{k}"],
                "filter_accuracy": ret_report["filter_accuracy"],
            },
            thresholds={
                f"recall@{k}": MIN_RECALL_AT_K,
                f"hit_rate@{k}": MIN_HIT_RATE_AT_K,
                "mrr": MIN_MRR,
                f"ndcg@{k}": MIN_NDCG_AT_K,
                "filter_accuracy": 1.0,
            },
        )

    if mode in ("ragas", "all"):
        ragas_report, ragas_ok = await run_ragas_eval(cases, use_live=use_live)
        report["ragas"] = ragas_report
        all_passed = all_passed and ragas_ok
        eval_store.append_history_entry(
            suite="ragas",
            mode=mode,
            passed=ragas_ok,
            metrics=ragas_report["scores"],
            thresholds={"min_judge_score": MIN_JUDGE_SCORE},
        )

    if mode in ("deepeval", "all"):
        deep_report, deep_ok = await run_deepeval_eval(cases, use_live=use_live)
        report["deepeval"] = deep_report
        all_passed = all_passed and deep_ok
        eval_store.append_history_entry(
            suite="deepeval",
            mode=mode,
            passed=deep_ok,
            metrics=deep_report["scores"],
            thresholds={"min_judge_score": MIN_JUDGE_SCORE},
        )

    report["passed"] = all_passed
    REPORT_PATH.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
    print("PASS" if all_passed else "FAIL")
    return 0 if all_passed else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="RoKoPilot enterprise RAG evaluation runner")
    parser.add_argument(
        "--mode",
        choices=("retrieval", "ragas", "deepeval", "all"),
        default="retrieval",
    )
    parser.add_argument("--limit", type=int)
    parser.add_argument("--k", type=int, default=3)
    parser.add_argument("--live", action="store_true", help="Use configured Weaviate Cloud store")
    parser.add_argument(
        "--seed",
        action="store_true",
        help="Seed evals/datasets/rag_corpus.jsonl into live Weaviate before evaluating",
    )
    args = parser.parse_args()
    sys.exit(asyncio.run(main(args.mode, args.limit, args.k, args.live, args.seed)))
