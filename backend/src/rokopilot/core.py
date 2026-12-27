"""Settings, logging and the domain registry. Environment variables are loaded here."""

import logging
import os
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from dotenv import load_dotenv

load_dotenv()

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
for noisy in ("httpx2", "openai"):
    logging.getLogger(noisy).setLevel(logging.WARNING)

ALLOWED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.getenv("ALLOWED_ORIGINS", "http://localhost:5173").split(",")
    if origin.strip()
]
RATE_LIMIT_PER_MINUTE = int(os.getenv("RATE_LIMIT_PER_MINUTE", "10"))
GLOBAL_LIMIT_PER_MINUTE = int(os.getenv("GLOBAL_LIMIT_PER_MINUTE", "60"))
MAX_OUTPUT_TOKENS = int(os.getenv("MAX_OUTPUT_TOKENS", "2048"))
SYSTEM_PROMPT = os.getenv(
    "SYSTEM_PROMPT",
    "You are RoKoPilot, a helpful assistant. Be concise. If you do not know, say so.",
)
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_BYTES", str(4 * 1024 * 1024)))
MAX_PDF_PAGES = int(os.getenv("MAX_PDF_PAGES", "5"))
REVIEW_THRESHOLD = float(os.getenv("REVIEW_THRESHOLD", "0.75"))


@dataclass(frozen=True)
class FieldSpec:
    name: str
    kind: Literal["text", "date", "amount"]
    description: str
    required: bool = True


@dataclass(frozen=True)
class Domain:
    """What a domain module plugs into the core. Core never imports domain modules."""

    id: str
    label: str
    document_type: str
    fields: tuple[FieldSpec, ...]
    # Business rules: takes typed values, returns {field name: problem}.
    check: Callable[[dict[str, Any]], dict[str, str]]


DOMAINS: dict[str, Domain] = {}


def register_domain(domain: Domain) -> None:
    DOMAINS[domain.id] = domain