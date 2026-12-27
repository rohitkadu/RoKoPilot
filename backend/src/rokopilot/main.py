"""App creation, lifespan cleanup, and middleware."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from rokopilot import core, rag
from rokopilot.api import router
from rokopilot.domains import insurance  # noqa: F401  (registers the domain)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    yield
    rag.get_default_store().close()


app = FastAPI(title="RoKoPilot", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=core.ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type", "Authorization"],
)
app.include_router(router)
