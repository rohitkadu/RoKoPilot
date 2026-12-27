"""Tests for FastAPI API routes."""

from fastapi.testclient import TestClient

from rokopilot.main import app


def test_health_check() -> None:
    """Health endpoint returns 200 with ok status."""
    client = TestClient(app)
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
