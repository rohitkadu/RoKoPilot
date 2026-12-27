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

# RAG (Weaviate Cloud + Gemini free embeddings + LangGraph pipeline)
WEAVIATE_URL = os.getenv("WEAVIATE_URL", "").strip()
WEAVIATE_API_KEY = os.getenv("WEAVIATE_API_KEY", "").strip()
WEAVIATE_COLLECTION = os.getenv("WEAVIATE_COLLECTION", "RoKoPilotChunk").strip()
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "gemini-embedding-001").strip()
EMBEDDING_DIMENSIONS = int(os.getenv("EMBEDDING_DIMENSIONS", "768"))
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
COHERE_API_KEY = os.getenv("COHERE_API_KEY", "").strip()
RAG_CHUNK_SIZE = int(os.getenv("RAG_CHUNK_SIZE", "1000"))
RAG_CHUNK_OVERLAP = int(os.getenv("RAG_CHUNK_OVERLAP", "200"))
RAG_HYBRID_ALPHA = float(os.getenv("RAG_HYBRID_ALPHA", "0.5"))
RAG_TOP_K_RETRIEVE = int(os.getenv("RAG_TOP_K_RETRIEVE", "20"))
RAG_TOP_K_RERANK = int(os.getenv("RAG_TOP_K_RERANK", "5"))
RAG_MIN_RELEVANCE = float(os.getenv("RAG_MIN_RELEVANCE", "0.20"))
RAG_MAX_REWRITES = int(os.getenv("RAG_MAX_REWRITES", "1"))
RAG_RERANK_PROVIDER = os.getenv("RAG_RERANK_PROVIDER", "auto").strip().lower()
RAG_MAX_UPLOAD_BYTES = int(os.getenv("RAG_MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))
RAG_MAX_PDF_PAGES = int(os.getenv("RAG_MAX_PDF_PAGES", "50"))
RAG_DEFAULT_PROMPT = os.getenv(
    "RAG_DEFAULT_PROMPT",
    (
        "You are RoKoPilot, an enterprise RAG assistant. Answer ONLY from the numbered "
        "context passages provided. Cite every factual claim inline using [1], [2], etc. "
        "If the context does not contain enough evidence to answer accurately, say you "
        "do not have enough information in the knowledge base. Never fabricate facts, "
        "numbers, policy clauses, or citations."
    ),
)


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
    # Optional domain-specific instructions appended to the RAG system prompt.
    rag_prompt: str = ""


DOMAINS: dict[str, Domain] = {}


def register_domain(domain: Domain) -> None:
    DOMAINS[domain.id] = domain
