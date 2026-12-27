"""Runtime telemetry, evaluation history, dataset inventory, and online feedback loop.

All metrics surfaced by this module are real, measured values read from runtime
observations or versioned evaluation reports on disk. Never returns fabricated scores.
"""

from __future__ import annotations

import json
import math
import subprocess
import uuid
from collections import deque
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

BACKEND_ROOT = Path(__file__).resolve().parents[2]
EVALS_DIR = BACKEND_ROOT / "evals"
DATASETS_DIR = EVALS_DIR / "datasets"
RAG_REPORT_PATH = EVALS_DIR / "rag_report.json"
EXTRACTION_REPORT_PATH = EVALS_DIR / "report.json"
SAFETY_REPORT_PATH = EVALS_DIR / "safety_report.json"
HISTORY_PATH = EVALS_DIR / "history.jsonl"
FEEDBACK_PATH = EVALS_DIR / "feedback.jsonl"
CANDIDATES_PATH = DATASETS_DIR / "candidates.jsonl"

# Free-tier estimates in USD per 1K tokens; updated when paid providers are added.
_COST_PER_1K_USD: dict[str, float] = {
    "groq": 0.0,
    "gemini": 0.0,
    "openrouter": 0.0,
    "nvidia": 0.0,
    "cloudflare": 0.0,
}

# Dataset targets per governance strategy
DATASET_TARGETS: dict[str, int] = {
    "insurance_claims.jsonl": 100,
    "rag_golden.jsonl": 50,
    "safety_cases.jsonl": 25,
    "judge_calibration.jsonl": 30,
    "rag_corpus.jsonl": 20,
}


class TelemetryEvent(BaseModel):
    timestamp: str
    module: Literal["chat", "rag", "extraction"]
    latency_ms: float
    provider: str | None = None
    model: str | None = None
    success: bool = True
    fallback_used: bool = False
    estimated_cost_usd: float = 0.0
    grounding_score: float | None = None
    abstained: bool | None = None
    needs_review: bool | None = None


class FeedbackSubmission(BaseModel):
    module: Literal["chat", "rag", "extraction"]
    rating: Literal["up", "down"]
    question: str = Field(min_length=1, max_length=4000)
    answer: str = Field(min_length=1, max_length=8000)
    domain: str | None = Field(default=None, max_length=64)
    correction: str | None = Field(default=None, max_length=4000)
    citations: list[str] = Field(default_factory=list, max_length=20)
    model_used: str | None = Field(default=None, max_length=128)


class FeedbackRecord(FeedbackSubmission):
    id: str
    created_at: str
    triaged: bool = False


_EVENTS: deque[TelemetryEvent] = deque(maxlen=500)


def estimate_cost_usd(provider_id: str | None, approx_tokens: int = 800) -> float:
    if not provider_id:
        return 0.0
    rate = _COST_PER_1K_USD.get(provider_id.split(":", 1)[0].lower(), 0.0)
    return round((approx_tokens / 1000.0) * rate, 6)


def record_event(
    *,
    module: Literal["chat", "rag", "extraction"],
    latency_ms: float,
    provider: str | None = None,
    model: str | None = None,
    success: bool = True,
    fallback_used: bool = False,
    estimated_cost_usd: float | None = None,
    grounding_score: float | None = None,
    abstained: bool | None = None,
    needs_review: bool | None = None,
) -> None:
    cost = (
        estimated_cost_usd
        if estimated_cost_usd is not None
        else estimate_cost_usd(provider or model)
    )
    _EVENTS.append(
        TelemetryEvent(
            timestamp=datetime.now(UTC).isoformat(),
            module=module,
            latency_ms=round(max(0.0, latency_ms), 2),
            provider=provider,
            model=model,
            success=success,
            fallback_used=fallback_used,
            estimated_cost_usd=cost,
            grounding_score=grounding_score,
            abstained=abstained,
            needs_review=needs_review,
        )
    )


def clear_telemetry() -> None:
    _EVENTS.clear()


def _percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    idx = max(0, min(len(ordered) - 1, math.ceil(pct * len(ordered)) - 1))
    return round(ordered[idx], 2)


def get_telemetry_summary() -> dict[str, Any]:
    events = list(_EVENTS)
    total = len(events)
    if total == 0:
        return {
            "total_requests": 0,
            "latency_p50_ms": None,
            "latency_p95_ms": None,
            "latency_avg_ms": None,
            "failure_rate": None,
            "fallback_rate": None,
            "avg_cost_usd": None,
            "avg_grounding_score": None,
            "abstention_rate": None,
            "by_module": {},
        }

    latencies = [e.latency_ms for e in events]
    failures = sum(1 for e in events if not e.success)
    fallbacks = sum(1 for e in events if e.fallback_used)
    costs = [e.estimated_cost_usd for e in events]
    groundings = [e.grounding_score for e in events if e.grounding_score is not None]
    abstain_vals = [e.abstained for e in events if e.abstained is not None]

    by_module: dict[str, dict[str, Any]] = {}
    for mod in ("chat", "rag", "extraction"):
        subset = [e for e in events if e.module == mod]
        if not subset:
            continue
        mod_lats = [e.latency_ms for e in subset]
        by_module[mod] = {
            "count": len(subset),
            "p50_ms": _percentile(mod_lats, 0.50),
            "p95_ms": _percentile(mod_lats, 0.95),
            "failure_rate": round(sum(1 for e in subset if not e.success) / len(subset), 4),
        }

    return {
        "total_requests": total,
        "latency_p50_ms": _percentile(latencies, 0.50),
        "latency_p95_ms": _percentile(latencies, 0.95),
        "latency_avg_ms": round(sum(latencies) / total, 2),
        "failure_rate": round(failures / total, 4),
        "fallback_rate": round(fallbacks / total, 4),
        "avg_cost_usd": round(sum(costs) / total, 6),
        "avg_grounding_score": (
            round(sum(groundings) / len(groundings), 4) if groundings else None
        ),
        "abstention_rate": (
            round(sum(1 for v in abstain_vals if v) / len(abstain_vals), 4)
            if abstain_vals
            else None
        ),
        "by_module": by_module,
    }


def _git_sha() -> str:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=BACKEND_ROOT.parent,
            stderr=subprocess.DEVNULL,
            timeout=2,
        )
        return out.decode("utf-8").strip()
    except Exception:
        return "local"


def append_history_entry(
    *,
    suite: str,
    passed: bool,
    metrics: dict[str, Any],
    thresholds: dict[str, float] | None = None,
    mode: str | None = None,
) -> dict[str, Any]:
    """Append a real eval run snapshot to evals/history.jsonl for before/after diffs."""
    EVALS_DIR.mkdir(parents=True, exist_ok=True)
    entry: dict[str, Any] = {
        "run_id": uuid.uuid4().hex[:8],
        "timestamp": datetime.now(UTC).isoformat(),
        "git_sha": _git_sha(),
        "suite": suite,
        "mode": mode or suite,
        "passed": passed,
        "metrics": metrics,
        "thresholds": thresholds or {},
    }
    with HISTORY_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry) + "\n")
    return entry


def load_history(limit: int = 25) -> list[dict[str, Any]]:
    if not HISTORY_PATH.exists():
        return []
    entries: list[dict[str, Any]] = []
    for line in HISTORY_PATH.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        try:
            entries.append(json.loads(stripped))
        except json.JSONDecodeError:
            continue
    return list(reversed(entries[-limit:]))


def _read_json(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _count_jsonl(path: Path) -> int:
    if not path.exists():
        return 0
    return sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.strip())


def get_dataset_inventory() -> list[dict[str, Any]]:
    if not DATASETS_DIR.exists():
        return []
    items: list[dict[str, Any]] = []
    for path in sorted(DATASETS_DIR.glob("*.jsonl")):
        count = _count_jsonl(path)
        target = DATASET_TARGETS.get(path.name)
        items.append(
            {
                "name": path.name,
                "count": count,
                "target": target,
                "progress": round(min(1.0, count / target), 3) if target else None,
            }
        )
    return items


# ---------------------------------------------------------------------------
# Online feedback loop & triage into golden candidate eval cases
# ---------------------------------------------------------------------------


def save_feedback(sub: FeedbackSubmission) -> FeedbackRecord:
    EVALS_DIR.mkdir(parents=True, exist_ok=True)
    record = FeedbackRecord(
        id=uuid.uuid4().hex[:10],
        created_at=datetime.now(UTC).isoformat(),
        triaged=False,
        **sub.model_dump(),
    )
    with FEEDBACK_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(record.model_dump()) + "\n")
    return record


def list_feedback(limit: int = 50) -> list[dict[str, Any]]:
    if not FEEDBACK_PATH.exists():
        return []
    records: list[dict[str, Any]] = []
    for line in FEEDBACK_PATH.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        try:
            records.append(json.loads(stripped))
        except json.JSONDecodeError:
            continue
    return list(reversed(records[-limit:]))


def promote_feedback(feedback_id: str) -> dict[str, Any] | None:
    """Promote a feedback record into datasets/candidates.jsonl for human review."""
    if not FEEDBACK_PATH.exists():
        return None
    all_records: list[dict[str, Any]] = []
    found: dict[str, Any] | None = None
    for line in FEEDBACK_PATH.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        rec = json.loads(stripped)
        if rec.get("id") == feedback_id:
            rec["triaged"] = True
            found = rec
        all_records.append(rec)

    if found is None:
        return None

    DATASETS_DIR.mkdir(parents=True, exist_ok=True)
    candidate = {
        "id": f"fb-{found['id']}",
        "source_feedback_id": found["id"],
        "module": found.get("module"),
        "domain": found.get("domain") or "general",
        "question": found.get("question"),
        "model_output": found.get("answer"),
        "expected_correction": found.get("correction") or "",
        "rating": found.get("rating"),
        "citations": found.get("citations", []),
        "created_at": found.get("created_at"),
        "status": "needs_human_label",
    }
    with CANDIDATES_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(candidate) + "\n")

    with FEEDBACK_PATH.open("w", encoding="utf-8") as fh:
        for rec in all_records:
            fh.write(json.dumps(rec) + "\n")
    return candidate


# ---------------------------------------------------------------------------
# Full governance snapshot for Admin & Quality dashboard
# ---------------------------------------------------------------------------


def _compute_deltas(history: list[dict[str, Any]], suite: str) -> dict[str, float]:
    matching = [h for h in history if h.get("suite") == suite]
    if len(matching) < 2:
        return {}
    latest = matching[0].get("metrics", {})
    prev = matching[1].get("metrics", {})
    deltas: dict[str, float] = {}
    for key, val in latest.items():
        if isinstance(val, (int, float)) and isinstance(prev.get(key), (int, float)):
            deltas[key] = round(float(val) - float(prev[key]), 4)
    return deltas


def _build_gate_status(
    rag_report: dict[str, Any] | None,
    extraction_report: dict[str, Any] | None,
    safety_report: dict[str, Any] | None,
) -> dict[str, Any]:
    states: list[str] = []
    if rag_report and "retrieval" in rag_report:
        states.append("pass" if rag_report.get("passed") else "fail")
    if extraction_report:
        ok = (
            float(extraction_report.get("field_accuracy", 0.0)) >= 0.90
            and float(extraction_report.get("accepted_accuracy", 0.0)) >= 0.95
        )
        states.append("pass" if ok else "fail")
    if safety_report:
        states.append("pass" if safety_report.get("passed") else "fail")

    if not states:
        overall = "not_run"
    elif any(s == "fail" for s in states):
        overall = "fail"
    elif len(states) < 3:
        overall = "partial"
    else:
        overall = "pass"
    return {
        "overall": overall,
        "passing_suites": sum(1 for s in states if s == "pass"),
        "evaluated_suites": len(states),
    }


def get_dashboard_snapshot() -> dict[str, Any]:
    """Aggregate real eval reports, history, datasets, telemetry, and feedback."""
    rag_report = _read_json(RAG_REPORT_PATH)
    extraction_report = _read_json(EXTRACTION_REPORT_PATH)
    safety_report = _read_json(SAFETY_REPORT_PATH)
    history = load_history(limit=30)
    datasets = get_dataset_inventory()
    telemetry = get_telemetry_summary()
    feedback = list_feedback(limit=50)

    calibration_count = _count_jsonl(DATASETS_DIR / "judge_calibration.jsonl")

    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "gates": _build_gate_status(rag_report, extraction_report, safety_report),
        "telemetry": telemetry,
        "datasets": datasets,
        "deltas": {
            "retrieval": _compute_deltas(history, "retrieval"),
            "safety": _compute_deltas(history, "safety"),
            "extraction": _compute_deltas(history, "extraction"),
        },
        "layers": {
            "unit_integration": {
                "status": "configured",
                "pytest_suites": [
                    "tests/test_api.py",
                    "tests/test_core.py",
                    "tests/test_extraction.py",
                    "tests/test_rag.py",
                ],
                "weaviate_integration_test": "tests/test_weaviate_integration.py",
                "command": "uv run pytest -q",
            },
            "extraction": {
                "status": (
                    "pass"
                    if extraction_report
                    and float(extraction_report.get("field_accuracy", 0.0)) >= 0.90
                    and float(extraction_report.get("accepted_accuracy", 0.0)) >= 0.95
                    else ("fail" if extraction_report else "not_run")
                ),
                "report": extraction_report,
                "thresholds": {"field_accuracy": 0.90, "accepted_accuracy": 0.95},
                "dataset_count": _count_jsonl(DATASETS_DIR / "insurance_claims.jsonl"),
                "dataset_target": 100,
                "command": "uv run python evals/run.py",
            },
            "retrieval": {
                "status": (
                    "pass"
                    if rag_report and rag_report.get("retrieval") and rag_report.get("passed")
                    else ("fail" if rag_report and rag_report.get("retrieval") else "not_run")
                ),
                "report": rag_report.get("retrieval") if rag_report else None,
                "thresholds": {
                    "recall@3": 0.85,
                    "hit_rate@3": 0.90,
                    "mrr": 0.75,
                    "ndcg@3": 0.75,
                    "filter_accuracy": 1.0,
                },
                "command": "uv run python evals/rag_eval.py --mode retrieval",
            },
            "generation": {
                "ragas": rag_report.get("ragas") if rag_report else None,
                "deepeval": rag_report.get("deepeval") if rag_report else None,
                "thresholds": {"min_judge_score": 0.70},
                "commands": {
                    "ragas": "uv run --group evals python evals/rag_eval.py --mode ragas --live",
                    "deepeval": (
                        "uv run --group evals python evals/rag_eval.py --mode deepeval --live"
                    ),
                },
            },
            "safety": {
                "status": (
                    "pass"
                    if safety_report and safety_report.get("passed")
                    else ("fail" if safety_report else "not_run")
                ),
                "report": safety_report,
                "thresholds": {"pass_rate": 1.0},
                "command": "uv run python evals/safety_eval.py",
            },
            "agent": {
                "status": "pending_phase",
                "planned_metrics": [
                    "Tool-call correctness",
                    "Trajectory quality",
                    "Decision agreement vs ground truth",
                    "Correct escalation to human",
                ],
            },
            "judge_calibration": {
                "status": ("seeded" if calibration_count > 0 else "not_run"),
                "labeled_cases": calibration_count,
                "target_cases": 30,
                "cohens_kappa": (
                    rag_report.get("calibration", {}).get("cohens_kappa") if rag_report else None
                ),
                "note": (
                    "Human-labeled calibration dataset seeded. Run live judge calibration "
                    "before trusting automated LLM-as-judge scores in release gates."
                ),
            },
        },
        "history": history,
        "feedback": {
            "total": len(feedback),
            "thumbs_up": sum(1 for f in feedback if f.get("rating") == "up"),
            "thumbs_down": sum(1 for f in feedback if f.get("rating") == "down"),
            "pending_triage": sum(1 for f in feedback if not f.get("triaged")),
            "candidates_count": _count_jsonl(CANDIDATES_PATH),
            "items": feedback[:20],
        },
    }
