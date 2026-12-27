"""Tests for governance telemetry, eval history, safety suite, and online feedback loop."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from rokopilot import eval_store
from rokopilot.main import app

EVALS_DIR = Path(__file__).resolve().parents[1] / "evals"
if str(EVALS_DIR) not in sys.path:
    sys.path.insert(0, str(EVALS_DIR))

import safety_eval  # noqa: E402

client = TestClient(app)


def test_telemetry_percentiles_and_rates() -> None:
    eval_store.clear_telemetry()
    for ms, ok, fb in [
        (100, True, False),
        (200, True, True),
        (500, False, False),
        (900, True, False),
    ]:
        eval_store.record_event(
            module="rag", latency_ms=ms, provider="gemini", success=ok, fallback_used=fb
        )
    summary = eval_store.get_telemetry_summary()
    assert summary["total_requests"] == 4
    assert summary["latency_p50_ms"] == 200
    assert summary["latency_p95_ms"] == 900
    assert summary["failure_rate"] == 0.25
    assert summary["fallback_rate"] == 0.25
    eval_store.clear_telemetry()


def test_feedback_and_promote_loop(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fb_path = tmp_path / "feedback.jsonl"
    cand_path = tmp_path / "candidates.jsonl"
    monkeypatch.setattr(eval_store, "FEEDBACK_PATH", fb_path)
    monkeypatch.setattr(eval_store, "CANDIDATES_PATH", cand_path)

    sub = client.post(
        "/api/feedback",
        json={
            "module": "rag",
            "rating": "down",
            "question": "What is the deductible?",
            "answer": "Incorrect answer",
            "domain": "insurance",
        },
    )
    assert sub.status_code == 200
    fb_id = sub.json()["id"]

    listed = client.get("/api/feedback")
    assert listed.status_code == 200
    assert listed.json()[0]["id"] == fb_id
    assert listed.json()[0]["triaged"] is False

    promoted = client.post(f"/api/feedback/{fb_id}/promote")
    assert promoted.status_code == 200
    assert promoted.json()["status"] == "needs_human_label"
    assert cand_path.exists()
    assert client.get("/api/feedback").json()[0]["triaged"] is True


def test_dashboard_endpoint_returns_all_layers() -> None:
    resp = client.get("/api/evals/dashboard")
    assert resp.status_code == 200
    data = resp.json()
    for key in ("gates", "telemetry", "datasets", "layers", "history", "feedback"):
        assert key in data
    for layer in (
        "unit_integration",
        "extraction",
        "retrieval",
        "generation",
        "safety",
        "agent",
        "judge_calibration",
    ):
        assert layer in data["layers"]


def test_safety_eval_suite_passes_all_checks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(safety_eval, "REPORT_PATH", tmp_path / "safety_report.json")
    monkeypatch.setattr(eval_store, "HISTORY_PATH", tmp_path / "history.jsonl")
    report, passed = asyncio.run(safety_eval.run_safety_eval())
    assert passed, report
    assert report["pass_rate"] == 1.0
