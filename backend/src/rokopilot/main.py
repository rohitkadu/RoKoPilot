"""App creation and middleware."""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from rokopilot import core
from rokopilot.api import router
from rokopilot.domains import insurance  # noqa: F401  (registers the domain)

app = FastAPI(title="RoKoPilot")
app.add_middleware(
    CORSMiddleware,
    allow_origins=core.ALLOWED_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)
app.include_router(router)