"""API route definitions for RoKoPilot."""

from fastapi import APIRouter

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/health")
def health_check() -> dict[str, str]:
    """Liveness endpoint used by local checks, CI, and deployment platforms."""
    return {"status": "ok"}
