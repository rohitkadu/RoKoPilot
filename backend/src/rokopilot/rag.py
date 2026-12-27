"""Enterprise domain-agnostic RAG pipeline.

Architecture:
- Parsing & cleaning: PDF (page-aware via pypdf), Markdown, TXT, CSV, JSON, JSONL.
- Chunking: LangChain MarkdownHeaderTextSplitter + RecursiveCharacterTextSplitter.
- Embeddings: Google Gemini free-tier `gemini-embedding-001` (MRL truncated dimensions,
  distinct RETRIEVAL_DOCUMENT / RETRIEVAL_QUERY task types, batched retries).
- Vector DB: Weaviate Cloud v4 native client with BM25 + dense vector hybrid search
  (RELATIVE_SCORE fusion), deterministic UUIDv5 upsert, content-hash deduplication,
  and multi-domain / multi-tenant metadata filtering. Includes an InMemoryVectorStore
  implementing the same protocol for offline tests and CI retrieval evals.
- Reranking: Auto cascade across Cohere Rerank API -> configured LLM listwise reranker
  -> deterministic lexical + hybrid score fusion reranker.
- Orchestration: LangGraph StateGraph implementing Corrective/Adaptive RAG:
  rewrite -> retrieve -> rerank -> grade -> [rewrite loop | abstain | generate -> verify].
"""

from __future__ import annotations

import asyncio
import csv
import hashlib
import io
import json
import logging
import math
import re
import time
import uuid
from collections import Counter
from collections.abc import Sequence
from datetime import UTC, datetime
from functools import lru_cache
from typing import Any, Literal, Protocol, TypedDict

import httpx
import weaviate
from langchain_core.documents import Document
from langchain_google_genai import GoogleGenerativeAIEmbeddings
from langchain_text_splitters import MarkdownHeaderTextSplitter, RecursiveCharacterTextSplitter
from langchain_weaviate import WeaviateVectorStore
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, Field, SecretStr
from pypdf import PdfReader
from weaviate.classes.config import Configure, DataType, Property
from weaviate.classes.init import Auth
from weaviate.classes.query import Filter, HybridFusion, MetadataQuery
from weaviate.classes.tenants import Tenant
from weaviate.util import generate_uuid5

from rokopilot import core, llm

logger = logging.getLogger(__name__)

DEFAULT_TENANT = "default"
SUPPORTED_EXTENSIONS = {".pdf", ".md", ".markdown", ".txt", ".json", ".jsonl", ".csv"}
_TOKEN_RE = re.compile(r"[a-z0-9]+")
_CITATION_RE = re.compile(r"\[(\d+)\]")
_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "for",
        "from",
        "in",
        "is",
        "it",
        "of",
        "on",
        "or",
        "that",
        "the",
        "this",
        "to",
        "was",
        "were",
        "what",
        "when",
        "where",
        "which",
        "who",
        "why",
        "with",
    }
)


# ---------------------------------------------------------------------------
# Errors & schemas
# ---------------------------------------------------------------------------


class RAGError(ValueError):
    """Safe, user-facing RAG processing error."""


class RAGNotConfiguredError(RuntimeError):
    """Raised when Weaviate Cloud or Gemini embedding credentials are missing."""


class RAGRateLimitError(RuntimeError):
    """Raised when an upstream embedding or reranking quota is temporarily exhausted."""


class ChunkMetadata(BaseModel):
    domain: str = Field(min_length=1, max_length=64)
    tenant_id: str = Field(default=DEFAULT_TENANT, min_length=1, max_length=64)
    doc_id: str
    source: str
    title: str
    content_hash: str
    chunk_index: int = Field(ge=0)
    page: int | None = None
    section: str = ""
    created_at: str
    extra: dict[str, Any] = Field(default_factory=dict)


class IndexedChunk(BaseModel):
    chunk_id: str
    text: str
    metadata: ChunkMetadata


class RetrievedChunk(BaseModel):
    chunk_id: str
    text: str
    metadata: ChunkMetadata
    score: float = 0.0
    rerank_score: float | None = None
    search_mode: Literal["hybrid", "vector", "bm25"] = "hybrid"


ChunkingStrategy = Literal["heading", "fixed", "semantic", "parent_child", "table_aware"]
Visibility = Literal["private", "shared", "public"]


class IngestRequest(BaseModel):
    domain: str = Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    text: str = Field(min_length=1, max_length=500_000)
    source: str = Field(min_length=1, max_length=255)
    title: str | None = Field(default=None, max_length=255)
    tenant_id: str = Field(default=DEFAULT_TENANT, min_length=1, max_length=64)
    doc_id: str | None = Field(default=None, max_length=128)
    content_type: Literal["text/plain", "text/markdown"] = "text/plain"
    chunking_strategy: ChunkingStrategy = "heading"
    chunk_size: int | None = Field(default=None, ge=100, le=4000)
    chunk_overlap: int | None = Field(default=None, ge=0, le=1000)
    folder: str = Field(default="Root", max_length=128)
    tags: list[str] = Field(default_factory=list, max_length=20)
    visibility: Visibility = "private"
    extra: dict[str, Any] = Field(default_factory=dict)


class UrlIngestRequest(BaseModel):
    domain: str = Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    url: str = Field(min_length=8, max_length=1000)
    title: str | None = Field(default=None, max_length=255)
    tenant_id: str = Field(default=DEFAULT_TENANT, min_length=1, max_length=64)
    folder: str = Field(default="Web", max_length=128)
    tags: list[str] = Field(default_factory=list, max_length=20)
    visibility: Visibility = "private"
    chunking_strategy: ChunkingStrategy = "heading"


class PreviewChunksRequest(BaseModel):
    text: str = Field(min_length=1, max_length=200_000)
    source: str = Field(default="preview.md", max_length=255)
    chunking_strategy: ChunkingStrategy = "heading"
    chunk_size: int = Field(default=1000, ge=100, le=4000)
    chunk_overlap: int = Field(default=200, ge=0, le=1000)
    is_markdown: bool = True


class ChunkPreview(BaseModel):
    chunk_index: int
    section: str
    page: int | None = None
    char_count: int
    text: str
    parent_chars: int | None = None


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=4000)
    domain: str = Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    tenant_id: str = Field(default=DEFAULT_TENANT, min_length=1, max_length=64)
    doc_ids: list[str] | None = None
    alpha: float | None = Field(default=None, ge=0.0, le=1.0)
    top_k_retrieve: int | None = Field(default=None, ge=1, le=50)
    top_k_rerank: int | None = Field(default=None, ge=1, le=20)
    rerank_provider: Literal["auto", "cohere", "llm", "lexical"] | None = None


class IngestResult(BaseModel):
    doc_id: str
    domain: str
    tenant_id: str
    source: str
    content_hash: str
    chunks_indexed: int
    deduplicated: bool = False
    embedding_model: str
    embedding_dimensions: int


class DocumentSummary(BaseModel):
    doc_id: str
    domain: str
    tenant_id: str
    source: str
    title: str
    content_hash: str
    chunk_count: int
    created_at: str
    folder: str = "Root"
    tags: list[str] = Field(default_factory=list)
    visibility: str = "private"
    chunking_strategy: str = "heading"


class RAGQueryRequest(BaseModel):
    question: str = Field(min_length=1, max_length=4000)
    domain: str = Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    tenant_id: str = Field(default=DEFAULT_TENANT, min_length=1, max_length=64)
    source: str | None = Field(default=None, max_length=255)
    doc_id: str | None = Field(default=None, max_length=128)
    doc_ids: list[str] | None = None
    alpha: float | None = Field(default=None, ge=0.0, le=1.0)
    top_k_retrieve: int | None = Field(default=None, ge=1, le=50)
    top_k_rerank: int | None = Field(default=None, ge=1, le=20)
    max_rewrites: int | None = Field(default=None, ge=0, le=3)
    rerank_provider: Literal["auto", "cohere", "llm", "lexical"] | None = None
    domain_instructions: str | None = Field(default=None, max_length=2000)
    history: list[dict[str, str]] = Field(default_factory=list, max_length=20)


class ToolCallRecord(BaseModel):
    name: str
    status: Literal["ok", "skipped", "retry", "abstained", "error"] = "ok"
    duration_ms: float = 0.0
    input_summary: str = ""
    output_summary: str = ""


class Citation(BaseModel):
    index: int
    chunk_id: str
    doc_id: str
    source: str
    title: str
    page: int | None = None
    section: str = ""
    excerpt: str
    score: float


class RAGTrace(BaseModel):
    original_query: str
    rewritten_queries: list[str]
    rewrites_used: int
    candidates_retrieved: int
    chunks_used: int
    reranker_used: str
    model_used: str | None = None
    grounded: bool
    grounding_score: float
    abstained: bool
    rewrite_ms: float = 0.0
    retrieve_ms: float = 0.0
    rerank_ms: float = 0.0
    grade_ms: float = 0.0
    generate_ms: float = 0.0
    verify_ms: float = 0.0
    total_ms: float = 0.0
    route_chosen: str = "corrective_rag"
    rules_applied: list[str] = Field(default_factory=list)
    abstain_reason: str | None = None
    estimated_tokens: int = 0
    cache_hit: bool = False
    tool_calls: list[ToolCallRecord] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class RAGAnswer(BaseModel):
    answer: str
    domain: str
    tenant_id: str
    citations: list[Citation]
    contexts: list[str]
    grounded: bool
    abstained: bool
    trace: RAGTrace


class RAGHealth(BaseModel):
    weaviate_configured: bool
    weaviate_ready: bool
    gemini_embeddings_configured: bool
    embedding_model: str
    embedding_dimensions: int
    collection: str
    rerank_provider: str
    cohere_configured: bool


# ---------------------------------------------------------------------------
# Protocols (dependency injection for tests, evals, and future backends)
# ---------------------------------------------------------------------------


class Embedder(Protocol):
    model_name: str
    dimensions: int

    async def embed_documents(self, texts: Sequence[str]) -> list[list[float]]: ...

    async def embed_query(self, text: str) -> list[float]: ...


class VectorStore(Protocol):
    async def upsert(
        self, chunks: Sequence[IndexedChunk], vectors: Sequence[list[float]]
    ) -> int: ...

    async def has_content_hash(self, content_hash: str, domain: str, tenant_id: str) -> bool: ...

    async def hybrid_search(
        self,
        query: str,
        vector: list[float],
        *,
        domain: str,
        tenant_id: str = DEFAULT_TENANT,
        limit: int = 20,
        alpha: float = 0.5,
        source: str | None = None,
        doc_id: str | None = None,
    ) -> list[RetrievedChunk]: ...

    async def list_documents(
        self, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[DocumentSummary]: ...

    async def get_document_chunks(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[IndexedChunk]: ...

    async def delete_document(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> int: ...


class Reranker(Protocol):
    name: str

    async def rerank(
        self, query: str, chunks: Sequence[RetrievedChunk], top_k: int
    ) -> tuple[list[RetrievedChunk], str]: ...


# ---------------------------------------------------------------------------
# Text parsing, cleaning, hashing & LangChain chunking
# ---------------------------------------------------------------------------


class ParsedSection(BaseModel):
    text: str
    page: int | None = None
    section: str = ""


def clean_text(text: str) -> str:
    """Normalize whitespace, remove control characters, and fix hyphenated line wraps."""
    cleaned = text.replace("\x00", "").replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]", "", cleaned)
    cleaned = re.sub(r"(\w)-\n(\w)", r"\1\2", cleaned)
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def compute_content_hash(text: str) -> str:
    """Return a deterministic SHA-256 hash over normalized text."""
    return hashlib.sha256(clean_text(text).encode("utf-8")).hexdigest()


def tokenize(text: str) -> list[str]:
    """Lowercase alphanumeric tokenizer with light stopword removal for BM25/reranking."""
    return [tok for tok in _TOKEN_RE.findall(text.lower()) if tok not in _STOPWORDS]


def _normalise_domain(domain: str) -> str:
    value = domain.strip().lower()
    if not value or not re.fullmatch(r"[a-z0-9_-]+", value):
        raise RAGError("Domain must contain only letters, digits, hyphens, or underscores.")
    return value


def _decode_utf8(data: bytes) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("latin-1")


def _parse_pdf(data: bytes) -> list[ParsedSection]:
    if not data.startswith(b"%PDF-"):
        raise RAGError("Invalid PDF file.")
    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception as exc:
        raise RAGError("Could not read PDF file.") from exc
    if len(reader.pages) > core.RAG_MAX_PDF_PAGES:
        raise RAGError(f"PDF has too many pages (max {core.RAG_MAX_PDF_PAGES}).")
    sections: list[ParsedSection] = []
    for idx, page in enumerate(reader.pages, start=1):
        text = clean_text(page.extract_text() or "")
        if text:
            sections.append(ParsedSection(text=text, page=idx, section=f"Page {idx}"))
    if not sections:
        raise RAGError("No selectable text found in PDF.")
    return sections


def _parse_csv(text: str) -> list[ParsedSection]:
    reader = csv.DictReader(io.StringIO(text))
    rows: list[str] = []
    for row in reader:
        parts = [f"{k}: {v}" for k, v in row.items() if k and v is not None and str(v).strip()]
        if parts:
            rows.append(" | ".join(parts))
    combined = clean_text("\n".join(rows))
    return [ParsedSection(text=combined)] if combined else []


def _parse_json(text: str) -> list[ParsedSection]:
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise RAGError("Invalid JSON file.") from exc
    if isinstance(parsed, list):
        entries = [json.dumps(item, ensure_ascii=False) for item in parsed]
        return [ParsedSection(text=clean_text("\n".join(entries)))] if entries else []
    return [ParsedSection(text=clean_text(json.dumps(parsed, indent=2, ensure_ascii=False)))]


def _parse_jsonl(text: str) -> list[ParsedSection]:
    lines: list[str] = []
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            continue
        try:
            obj = json.loads(stripped)
        except json.JSONDecodeError as exc:
            raise RAGError("Invalid JSONL line.") from exc
        if isinstance(obj, dict):
            parts = [f"{k}: {v}" for k, v in obj.items() if v is not None and str(v).strip()]
            lines.append(" | ".join(parts))
        else:
            lines.append(str(obj))
    combined = clean_text("\n".join(lines))
    return [ParsedSection(text=combined)] if combined else []


def parse_document(
    data: bytes, filename: str, content_type: str | None = None
) -> list[ParsedSection]:
    """Parse PDF, Markdown, TXT, CSV, JSON, or JSONL bytes into structured sections."""
    if not data:
        raise RAGError("Uploaded document is empty.")
    ext = ("." + filename.rsplit(".", 1)[-1].lower()) if "." in filename else ""
    if ext == ".pdf" or content_type == "application/pdf":
        return _parse_pdf(data)
    if ext and ext not in SUPPORTED_EXTENSIONS:
        supported = ", ".join(sorted(SUPPORTED_EXTENSIONS))
        raise RAGError(f"Unsupported file type '{ext}'. Supported: {supported}.")

    raw = _decode_utf8(data)
    if ext == ".csv" or content_type == "text/csv":
        sections = _parse_csv(raw)
    elif ext == ".json" or content_type == "application/json":
        sections = _parse_json(raw)
    elif ext == ".jsonl":
        sections = _parse_jsonl(raw)
    else:
        cleaned = clean_text(raw)
        sections = [ParsedSection(text=cleaned)] if cleaned else []

    if not sections:
        raise RAGError("Document contains no extractable text.")
    return sections


def _make_doc_id(domain: str, tenant_id: str, source: str, content_hash: str) -> str:
    seed = f"{domain}:{tenant_id}:{source}:{content_hash[:16]}"
    return str(uuid.uuid5(uuid.NAMESPACE_URL, seed))


def _make_chunk_id(doc_id: str, chunk_index: int, text: str) -> str:
    return str(generate_uuid5(f"{doc_id}:{chunk_index}:{hashlib.sha1(text.encode()).hexdigest()}"))


def _split_semantic(text: str, size: int) -> list[str]:
    """Group adjacent sentences/paragraphs until vocabulary shifts or chunk budget fills."""
    paragraphs = [p.strip() for p in re.split(r"\n{2,}", text) if p.strip()]
    if len(paragraphs) <= 1:
        paragraphs = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    chunks: list[str] = []
    current: list[str] = []
    prev_tokens: set[str] = set()
    for para in paragraphs:
        cur_tokens = set(tokenize(para))
        overlap_ratio = (
            len(prev_tokens & cur_tokens) / max(len(prev_tokens | cur_tokens), 1)
            if prev_tokens and cur_tokens
            else 1.0
        )
        candidate_len = sum(len(p) + 2 for p in current) + len(para)
        topic_shift = bool(current) and overlap_ratio < 0.08 and len(" ".join(current)) >= size // 3
        if current and (candidate_len > size or topic_shift):
            chunks.append("\n\n".join(current))
            current = [para]
        else:
            current.append(para)
        prev_tokens = prev_tokens | cur_tokens if not topic_shift else cur_tokens
    if current:
        chunks.append("\n\n".join(current))
    return chunks


def _split_table_aware(text: str, splitter: RecursiveCharacterTextSplitter) -> list[str]:
    """Keep Markdown pipe tables intact in their own chunks while splitting prose normally."""
    lines = text.splitlines()
    blocks: list[tuple[bool, list[str]]] = []
    for line in lines:
        is_row = "|" in line and line.strip().startswith("|")
        if blocks and blocks[-1][0] == is_row:
            blocks[-1][1].append(line)
        else:
            blocks.append((is_row, [line]))
    out: list[str] = []
    for is_table, block_lines in blocks:
        joined = "\n".join(block_lines).strip()
        if not joined:
            continue
        if is_table:
            out.append(joined)
        else:
            out.extend(p.strip() for p in splitter.split_text(joined) if p.strip())
    return out


def chunk_sections(
    sections: Sequence[ParsedSection],
    *,
    domain: str,
    source: str,
    title: str | None = None,
    tenant_id: str = DEFAULT_TENANT,
    doc_id: str | None = None,
    content_hash: str | None = None,
    chunk_size: int | None = None,
    chunk_overlap: int | None = None,
    is_markdown: bool = False,
    chunking_strategy: ChunkingStrategy = "heading",
    extra: dict[str, Any] | None = None,
) -> list[IndexedChunk]:
    """Split parsed sections into overlapping LangChain Documents with rich metadata."""
    norm_domain = _normalise_domain(domain)
    size = chunk_size or core.RAG_CHUNK_SIZE
    overlap = min(chunk_overlap if chunk_overlap is not None else core.RAG_CHUNK_OVERLAP, size // 2)
    full_text = "\n\n".join(s.text for s in sections if s.text.strip())
    if not full_text:
        raise RAGError("Cannot chunk an empty document.")

    digest = content_hash or compute_content_hash(full_text)
    resolved_doc_id = doc_id or _make_doc_id(norm_domain, tenant_id, source, digest)
    resolved_title = (title or source).strip()
    created_at = datetime.now(UTC).isoformat()

    child_size = max(160, size // 2) if chunking_strategy == "parent_child" else size
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=child_size,
        chunk_overlap=min(overlap, child_size // 2),
        separators=["\n\n", "\n", ". ", "? ", "! ", "; ", " ", ""],
    )
    md_splitter = MarkdownHeaderTextSplitter(
        headers_to_split_on=[("#", "h1"), ("##", "h2"), ("###", "h3")],
        strip_headers=False,
    )

    use_md = chunking_strategy == "heading" and (
        is_markdown or source.lower().endswith((".md", ".markdown"))
    )
    lc_docs: list[Document] = []
    for section in sections:
        if chunking_strategy == "semantic":
            for piece in _split_semantic(section.text, size):
                lc_docs.append(
                    Document(
                        page_content=piece,
                        metadata={"page": section.page, "section": section.section},
                    )
                )
        elif chunking_strategy == "table_aware":
            for piece in _split_table_aware(section.text, splitter):
                lc_docs.append(
                    Document(
                        page_content=piece,
                        metadata={"page": section.page, "section": section.section},
                    )
                )
        elif use_md:
            header_docs = md_splitter.split_text(section.text)
            for hdoc in header_docs:
                heading_path = " > ".join(
                    str(hdoc.metadata[k]) for k in ("h1", "h2", "h3") if k in hdoc.metadata
                )
                for piece in splitter.split_text(hdoc.page_content):
                    piece = piece.strip()
                    if piece:
                        lc_docs.append(
                            Document(
                                page_content=piece,
                                metadata={
                                    "page": section.page,
                                    "section": heading_path or section.section,
                                },
                            )
                        )
        else:
            parent_text = section.text[:4000] if chunking_strategy == "parent_child" else None
            for piece in splitter.split_text(section.text):
                piece = piece.strip()
                if piece:
                    lc_docs.append(
                        Document(
                            page_content=piece,
                            metadata={
                                "page": section.page,
                                "section": section.section,
                                "parent_text": parent_text,
                            },
                        )
                    )

    chunks: list[IndexedChunk] = []
    base_extra = dict(extra or {})
    base_extra.setdefault("chunking_strategy", chunking_strategy)
    for idx, doc in enumerate(lc_docs):
        chunk_extra = dict(base_extra)
        if doc.metadata.get("parent_text"):
            chunk_extra["parent_chars"] = len(str(doc.metadata["parent_text"]))
        meta = ChunkMetadata(
            domain=norm_domain,
            tenant_id=tenant_id,
            doc_id=resolved_doc_id,
            source=source,
            title=resolved_title,
            content_hash=digest,
            chunk_index=idx,
            page=doc.metadata.get("page"),
            section=str(doc.metadata.get("section") or ""),
            created_at=created_at,
            extra=chunk_extra,
        )
        chunks.append(
            IndexedChunk(
                chunk_id=_make_chunk_id(resolved_doc_id, idx, doc.page_content),
                text=doc.page_content,
                metadata=meta,
            )
        )
    return chunks


# ---------------------------------------------------------------------------
# Gemini free-tier embeddings (LangChain GoogleGenerativeAIEmbeddings)
# ---------------------------------------------------------------------------


_RETRY_DELAY_RE = re.compile(r"retry(?:Delay['\"]?:\s*['\"]|\s+in\s+)(\d+(?:\.\d+)?)s", re.I)


def _extract_retry_seconds(exc: Exception) -> float | None:
    match = _RETRY_DELAY_RE.search(str(exc))
    if not match:
        return None
    return float(match.group(1))


def _is_rate_limit_error(exc: Exception) -> bool:
    msg = str(exc)
    return "429" in msg or "RESOURCE_EXHAUSTED" in msg or "rate limit" in msg.lower()


class GeminiEmbedder:
    """Google Gemini free-tier embedder using `gemini-embedding-001` with MRL dimensions."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model: str | None = None,
        dimensions: int | None = None,
        batch_size: int = 20,
        inter_batch_delay: float = 0.25,
    ) -> None:
        resolved_key = (api_key or core.GEMINI_API_KEY).strip()
        if not resolved_key:
            raise RAGNotConfiguredError(
                "GEMINI_API_KEY is required for Gemini embeddings (free tier available)."
            )
        self.model_name = (model or core.EMBEDDING_MODEL).strip()
        self.dimensions = dimensions or core.EMBEDDING_DIMENSIONS
        self._batch_size = batch_size
        self._inter_batch_delay = inter_batch_delay
        self._doc_client = GoogleGenerativeAIEmbeddings(
            model=self.model_name,
            api_key=SecretStr(resolved_key),
            task_type="RETRIEVAL_DOCUMENT",
            output_dimensionality=self.dimensions,
        )
        self._query_client = GoogleGenerativeAIEmbeddings(
            model=self.model_name,
            api_key=SecretStr(resolved_key),
            task_type="RETRIEVAL_QUERY",
            output_dimensionality=self.dimensions,
        )

    def _call_with_quota_guard(self, fn: Any, *args: Any) -> Any:
        try:
            return fn(*args)
        except Exception as exc:
            if _is_rate_limit_error(exc):
                delay = _extract_retry_seconds(exc)
                wait_hint = f" Retry in ~{math.ceil(delay)}s." if delay else " Wait a minute."
                raise RAGRateLimitError(
                    f"Gemini embedding free-tier rate limit reached (100 req/min).{wait_hint} "
                    "Try a smaller document or wait for the quota window to reset."
                ) from exc
            raise

    def _embed_batch_sync(self, batch: list[str]) -> list[list[float]]:
        vectors: list[list[float]] = self._call_with_quota_guard(
            self._doc_client.embed_documents, batch
        )
        return vectors

    def _embed_query_sync(self, text: str) -> list[float]:
        vector: list[float] = self._call_with_quota_guard(self._query_client.embed_query, text)
        return vector

    async def embed_documents(self, texts: Sequence[str]) -> list[list[float]]:
        vectors: list[list[float]] = []
        items = list(texts)
        for start in range(0, len(items), self._batch_size):
            batch = items[start : start + self._batch_size]
            batch_vecs = await asyncio.to_thread(self._embed_batch_sync, batch)
            vectors.extend(batch_vecs)
            if start + self._batch_size < len(items) and self._inter_batch_delay > 0:
                await asyncio.sleep(self._inter_batch_delay)
        return vectors

    async def embed_query(self, text: str) -> list[float]:
        return await asyncio.to_thread(self._embed_query_sync, text)


# ---------------------------------------------------------------------------
# Vector stores: Weaviate Cloud v4 + InMemoryVectorStore (hybrid BM25 + dense)
# ---------------------------------------------------------------------------


def _cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(y * y for y in b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def _bm25_scores(
    query: str, corpus: Sequence[str], k1: float = 1.5, b: float = 0.75
) -> list[float]:
    q_tokens = tokenize(query)
    if not q_tokens or not corpus:
        return [0.0] * len(corpus)
    doc_tokens = [tokenize(text) for text in corpus]
    n_docs = len(doc_tokens)
    avgdl = sum(len(dt) for dt in doc_tokens) / max(n_docs, 1)
    df: Counter[str] = Counter()
    for dt in doc_tokens:
        for tok in set(dt):
            df[tok] += 1
    scores: list[float] = []
    for dt in doc_tokens:
        tf = Counter(dt)
        dl = len(dt)
        score = 0.0
        for tok in q_tokens:
            freq = tf.get(tok, 0)
            if freq == 0:
                continue
            idf = math.log((n_docs - df[tok] + 0.5) / (df[tok] + 0.5) + 1.0)
            denom = freq + k1 * (1.0 - b + b * (dl / max(avgdl, 1.0)))
            score += idf * (freq * (k1 + 1.0)) / denom
        scores.append(score)
    return scores


def _rrf_fuse(
    dense_scores: Sequence[float],
    bm25_scores: Sequence[float],
    *,
    alpha: float,
    k: int = 60,
) -> list[float]:
    n = len(dense_scores)
    if n == 0:
        return []
    dense_order = sorted(range(n), key=lambda i: dense_scores[i], reverse=True)
    bm25_order = sorted(range(n), key=lambda i: bm25_scores[i], reverse=True)
    dense_rank = {idx: rank for rank, idx in enumerate(dense_order, start=1)}
    bm25_rank = {idx: rank for rank, idx in enumerate(bm25_order, start=1)}
    fused: list[float] = []
    max_possible = 1.0 / (k + 1.0)
    for i in range(n):
        d_part = alpha * (1.0 / (k + dense_rank[i]))
        b_part = (1.0 - alpha) * (1.0 / (k + bm25_rank[i])) if bm25_scores[i] > 0 else 0.0
        fused.append((d_part + b_part) / max_possible)
    return fused


class InMemoryVectorStore:
    """Thread-safe hybrid (BM25 + cosine + RRF) store for tests and offline evals."""

    def __init__(self) -> None:
        self._items: dict[str, tuple[IndexedChunk, list[float]]] = {}

    async def upsert(self, chunks: Sequence[IndexedChunk], vectors: Sequence[list[float]]) -> int:
        if len(chunks) != len(vectors):
            raise RAGError("Chunk count and vector count must match.")
        for chunk, vector in zip(chunks, vectors, strict=True):
            self._items[chunk.chunk_id] = (chunk, list(vector))
        return len(chunks)

    async def has_content_hash(self, content_hash: str, domain: str, tenant_id: str) -> bool:
        norm = _normalise_domain(domain)
        return any(
            c.metadata.content_hash == content_hash
            and c.metadata.domain == norm
            and c.metadata.tenant_id == tenant_id
            for c, _ in self._items.values()
        )

    async def hybrid_search(
        self,
        query: str,
        vector: list[float],
        *,
        domain: str,
        tenant_id: str = DEFAULT_TENANT,
        limit: int = 20,
        alpha: float = 0.5,
        source: str | None = None,
        doc_id: str | None = None,
    ) -> list[RetrievedChunk]:
        norm = _normalise_domain(domain)
        candidates = [
            (chunk, vec)
            for chunk, vec in self._items.values()
            if chunk.metadata.domain == norm
            and chunk.metadata.tenant_id == tenant_id
            and (source is None or chunk.metadata.source == source)
            and (doc_id is None or chunk.metadata.doc_id == doc_id)
        ]
        if not candidates:
            return []
        texts = [c.text for c, _ in candidates]
        dense = [_cosine_similarity(vector, vec) for _, vec in candidates]
        sparse = _bm25_scores(query, texts)
        fused = _rrf_fuse(dense, sparse, alpha=alpha)
        ranked = sorted(
            zip(candidates, fused, strict=True),
            key=lambda item: item[1],
            reverse=True,
        )[:limit]
        return [
            RetrievedChunk(
                chunk_id=chunk.chunk_id,
                text=chunk.text,
                metadata=chunk.metadata,
                score=round(float(score), 6),
                search_mode="hybrid",
            )
            for (chunk, _), score in ranked
        ]

    async def list_documents(
        self, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[DocumentSummary]:
        norm = _normalise_domain(domain) if domain else None
        grouped: dict[str, list[IndexedChunk]] = {}
        for chunk, _ in self._items.values():
            if norm and chunk.metadata.domain != norm:
                continue
            if tenant_id and chunk.metadata.tenant_id != tenant_id:
                continue
            grouped.setdefault(chunk.metadata.doc_id, []).append(chunk)
        summaries: list[DocumentSummary] = []
        for d_id, docs in grouped.items():
            first = docs[0].metadata
            tags_raw = first.extra.get("tags")
            summaries.append(
                DocumentSummary(
                    doc_id=d_id,
                    domain=first.domain,
                    tenant_id=first.tenant_id,
                    source=first.source,
                    title=first.title,
                    content_hash=first.content_hash,
                    chunk_count=len(docs),
                    created_at=first.created_at,
                    folder=str(first.extra.get("folder") or "Root"),
                    tags=list(tags_raw) if isinstance(tags_raw, list) else [],
                    visibility=str(first.extra.get("visibility") or "private"),
                    chunking_strategy=str(first.extra.get("chunking_strategy") or "heading"),
                )
            )
        return sorted(summaries, key=lambda s: s.created_at, reverse=True)

    async def get_document_chunks(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[IndexedChunk]:
        norm = _normalise_domain(domain) if domain else None
        out = [
            chunk
            for chunk, _ in self._items.values()
            if chunk.metadata.doc_id == doc_id
            and (norm is None or chunk.metadata.domain == norm)
            and (tenant_id is None or chunk.metadata.tenant_id == tenant_id)
        ]
        return sorted(out, key=lambda c: c.metadata.chunk_index)

    async def delete_document(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> int:
        norm = _normalise_domain(domain) if domain else None
        to_delete = [
            cid
            for cid, (chunk, _) in self._items.items()
            if chunk.metadata.doc_id == doc_id
            and (norm is None or chunk.metadata.domain == norm)
            and (tenant_id is None or chunk.metadata.tenant_id == tenant_id)
        ]
        for cid in to_delete:
            del self._items[cid]
        return len(to_delete)


_REQUIRED_PROPERTIES: tuple[Property, ...] = (
    Property(name="text", data_type=DataType.TEXT),
    Property(name="domain", data_type=DataType.TEXT),
    Property(name="tenant_id", data_type=DataType.TEXT),
    Property(name="doc_id", data_type=DataType.TEXT),
    Property(name="source", data_type=DataType.TEXT),
    Property(name="title", data_type=DataType.TEXT),
    Property(name="content_hash", data_type=DataType.TEXT),
    Property(name="chunk_index", data_type=DataType.INT),
    Property(name="page", data_type=DataType.INT),
    Property(name="section", data_type=DataType.TEXT),
    Property(name="created_at", data_type=DataType.TEXT),
    Property(name="extra_json", data_type=DataType.TEXT),
)


class WeaviateCloudStore:
    """Weaviate Cloud v4 vector store with native BM25 + dense vector hybrid search."""

    def __init__(
        self,
        *,
        cluster_url: str | None = None,
        api_key: str | None = None,
        collection_name: str | None = None,
    ) -> None:
        self._url = (cluster_url or core.WEAVIATE_URL).strip()
        self._api_key = (api_key or core.WEAVIATE_API_KEY).strip()
        self.collection_name = (collection_name or core.WEAVIATE_COLLECTION).strip()
        self._client: weaviate.WeaviateClient | None = None
        self._schema_ensured = False
        self._multi_tenancy = False
        self._known_tenants: set[str] = set()

    @property
    def is_configured(self) -> bool:
        return bool(self._url and self._api_key)

    def _connect(self) -> weaviate.WeaviateClient:
        if not self.is_configured:
            raise RAGNotConfiguredError(
                "WEAVIATE_URL and WEAVIATE_API_KEY must be set for Weaviate Cloud."
            )
        if self._client is None or not self._client.is_connected():
            self._client = weaviate.connect_to_weaviate_cloud(
                cluster_url=self._url,
                auth_credentials=Auth.api_key(self._api_key),
            )
            self._schema_ensured = False
            self._multi_tenancy = False
            self._known_tenants.clear()
        if not self._schema_ensured:
            self._ensure_collection(self._client)
            self._schema_ensured = True
        return self._client

    def _ensure_collection(self, client: weaviate.WeaviateClient) -> None:
        if not client.collections.exists(self.collection_name):
            client.collections.create(
                name=self.collection_name,
                vector_config=Configure.Vectors.self_provided(),
                properties=list(_REQUIRED_PROPERTIES),
            )
            logger.info("Created Weaviate collection=%s", self.collection_name)
            return

        collection = client.collections.get(self.collection_name)
        config = collection.config.get(simple=False)
        mt_cfg = getattr(config, "multi_tenancy_config", None)
        self._multi_tenancy = bool(getattr(mt_cfg, "enabled", False))
        logger.info(
            "Connected Weaviate collection=%s multi_tenancy=%s",
            self.collection_name,
            self._multi_tenancy,
        )
        existing_names = {p.name for p in config.properties}
        missing = [prop for prop in _REQUIRED_PROPERTIES if prop.name not in existing_names]
        for prop in missing:
            collection.config.add_property(prop)
            logger.info(
                "Added missing Weaviate property=%s to collection=%s",
                prop.name,
                self.collection_name,
            )

    def _get_collection(self, client: weaviate.WeaviateClient, tenant_id: str | None) -> Any:
        collection = client.collections.get(self.collection_name)
        if not self._multi_tenancy:
            return collection
        resolved = tenant_id or DEFAULT_TENANT
        if resolved not in self._known_tenants:
            if not collection.tenants.exists(resolved):
                collection.tenants.create([Tenant(name=resolved)])
                logger.info(
                    "Created Weaviate tenant=%s in collection=%s",
                    resolved,
                    self.collection_name,
                )
            self._known_tenants.add(resolved)
        return collection.with_tenant(resolved)

    def as_langchain_store(self, embedder: GeminiEmbedder) -> WeaviateVectorStore:
        """Expose a LangChain WeaviateVectorStore wrapper for interoperability."""
        client = self._connect()
        return WeaviateVectorStore(
            client=client,
            index_name=self.collection_name,
            text_key="text",
            embedding=embedder._query_client,
        )

    def is_ready(self) -> bool:
        if not self.is_configured:
            return False
        try:
            client = self._connect()
            return bool(client.is_ready())
        except Exception:
            logger.warning("Weaviate Cloud readiness check failed", exc_info=True)
            return False

    def close(self) -> None:
        if self._client is not None:
            self._client.close()
            self._client = None

    def _build_filter(
        self,
        *,
        domain: str | None = None,
        tenant_id: str | None = None,
        source: str | None = None,
        doc_id: str | None = None,
        content_hash: str | None = None,
    ) -> Any:
        parts: list[Any] = []
        if domain:
            parts.append(Filter.by_property("domain").equal(_normalise_domain(domain)))
        if tenant_id:
            parts.append(Filter.by_property("tenant_id").equal(tenant_id))
        if source:
            parts.append(Filter.by_property("source").equal(source))
        if doc_id:
            parts.append(Filter.by_property("doc_id").equal(doc_id))
        if content_hash:
            parts.append(Filter.by_property("content_hash").equal(content_hash))
        if not parts:
            return None
        combined = parts[0]
        for nxt in parts[1:]:
            combined = combined & nxt
        return combined

    def _upsert_sync(self, chunks: Sequence[IndexedChunk], vectors: Sequence[list[float]]) -> int:
        client = self._connect()
        by_tenant: dict[str, list[tuple[IndexedChunk, list[float]]]] = {}
        for chunk, vector in zip(chunks, vectors, strict=True):
            by_tenant.setdefault(chunk.metadata.tenant_id, []).append((chunk, vector))
        for t_id, items in by_tenant.items():
            collection = self._get_collection(client, t_id)
            with collection.batch.dynamic() as batch:
                for chunk, vector in items:
                    meta = chunk.metadata
                    batch.add_object(
                        uuid=chunk.chunk_id,
                        vector=vector,
                        properties={
                            "text": chunk.text,
                            "domain": meta.domain,
                            "tenant_id": meta.tenant_id,
                            "doc_id": meta.doc_id,
                            "source": meta.source,
                            "title": meta.title,
                            "content_hash": meta.content_hash,
                            "chunk_index": meta.chunk_index,
                            "page": meta.page if meta.page is not None else -1,
                            "section": meta.section,
                            "created_at": meta.created_at,
                            "extra_json": json.dumps(meta.extra, ensure_ascii=False),
                        },
                    )
            failed = collection.batch.failed_objects
            if failed:
                first_err = getattr(failed[0], "message", "Unknown Weaviate batch error")
                raise RAGError(
                    f"Weaviate failed to insert {len(failed)}/{len(items)} chunk(s): {first_err}"
                )
        return len(chunks)

    async def upsert(self, chunks: Sequence[IndexedChunk], vectors: Sequence[list[float]]) -> int:
        if len(chunks) != len(vectors):
            raise RAGError("Chunk count and vector count must match.")
        return await asyncio.to_thread(self._upsert_sync, chunks, vectors)

    def _has_hash_sync(self, content_hash: str, domain: str, tenant_id: str) -> bool:
        client = self._connect()
        collection = self._get_collection(client, tenant_id)
        flt = self._build_filter(domain=domain, tenant_id=tenant_id, content_hash=content_hash)
        res = collection.query.fetch_objects(filters=flt, limit=1)
        return bool(res.objects)

    async def has_content_hash(self, content_hash: str, domain: str, tenant_id: str) -> bool:
        return await asyncio.to_thread(self._has_hash_sync, content_hash, domain, tenant_id)

    def _hybrid_sync(
        self,
        query: str,
        vector: list[float],
        *,
        domain: str,
        tenant_id: str,
        limit: int,
        alpha: float,
        source: str | None,
        doc_id: str | None,
    ) -> list[RetrievedChunk]:
        client = self._connect()
        collection = self._get_collection(client, tenant_id)
        flt = self._build_filter(domain=domain, tenant_id=tenant_id, source=source, doc_id=doc_id)
        response = collection.query.hybrid(
            query=query,
            vector=vector,
            alpha=alpha,
            limit=limit,
            filters=flt,
            fusion_type=HybridFusion.RELATIVE_SCORE,
            return_metadata=MetadataQuery(score=True),
        )
        results: list[RetrievedChunk] = []
        for obj in response.objects:
            props = obj.properties
            page_raw = props.get("page")
            page_val = int(page_raw) if isinstance(page_raw, int) and page_raw >= 0 else None
            extra_raw = props.get("extra_json")
            extra_val: dict[str, Any] = {}
            if isinstance(extra_raw, str) and extra_raw:
                try:
                    loaded = json.loads(extra_raw)
                    if isinstance(loaded, dict):
                        extra_val = loaded
                except json.JSONDecodeError:
                    extra_val = {}
            meta = ChunkMetadata(
                domain=str(props.get("domain") or domain),
                tenant_id=str(props.get("tenant_id") or tenant_id),
                doc_id=str(props.get("doc_id") or ""),
                source=str(props.get("source") or ""),
                title=str(props.get("title") or ""),
                content_hash=str(props.get("content_hash") or ""),
                chunk_index=int(str(props.get("chunk_index") or 0)),
                page=page_val,
                section=str(props.get("section") or ""),
                created_at=str(props.get("created_at") or ""),
                extra=extra_val,
            )
            score = float(obj.metadata.score) if obj.metadata and obj.metadata.score else 0.0
            results.append(
                RetrievedChunk(
                    chunk_id=str(obj.uuid),
                    text=str(props.get("text") or ""),
                    metadata=meta,
                    score=round(score, 6),
                    search_mode="hybrid",
                )
            )
        return results

    async def hybrid_search(
        self,
        query: str,
        vector: list[float],
        *,
        domain: str,
        tenant_id: str = DEFAULT_TENANT,
        limit: int = 20,
        alpha: float = 0.5,
        source: str | None = None,
        doc_id: str | None = None,
    ) -> list[RetrievedChunk]:
        return await asyncio.to_thread(
            self._hybrid_sync,
            query,
            vector,
            domain=domain,
            tenant_id=tenant_id,
            limit=limit,
            alpha=alpha,
            source=source,
            doc_id=doc_id,
        )

    def _list_sync(
        self, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[DocumentSummary]:
        client = self._connect()
        collection = self._get_collection(client, tenant_id)
        flt = self._build_filter(domain=domain, tenant_id=tenant_id)
        res = collection.query.fetch_objects(filters=flt, limit=1000)
        grouped: dict[str, tuple[DocumentSummary, int]] = {}
        for obj in res.objects:
            p = obj.properties
            d_id = str(p.get("doc_id") or "")
            if not d_id:
                continue
            if d_id in grouped:
                summary, count = grouped[d_id]
                grouped[d_id] = (summary, count + 1)
            else:
                extra_val: dict[str, Any] = {}
                extra_raw = p.get("extra_json")
                if isinstance(extra_raw, str) and extra_raw:
                    try:
                        loaded = json.loads(extra_raw)
                        if isinstance(loaded, dict):
                            extra_val = loaded
                    except json.JSONDecodeError:
                        extra_val = {}
                tags_raw = extra_val.get("tags")
                grouped[d_id] = (
                    DocumentSummary(
                        doc_id=d_id,
                        domain=str(p.get("domain") or ""),
                        tenant_id=str(p.get("tenant_id") or DEFAULT_TENANT),
                        source=str(p.get("source") or ""),
                        title=str(p.get("title") or ""),
                        content_hash=str(p.get("content_hash") or ""),
                        chunk_count=1,
                        created_at=str(p.get("created_at") or ""),
                        folder=str(extra_val.get("folder") or "Root"),
                        tags=list(tags_raw) if isinstance(tags_raw, list) else [],
                        visibility=str(extra_val.get("visibility") or "private"),
                        chunking_strategy=str(extra_val.get("chunking_strategy") or "heading"),
                    ),
                    1,
                )
        summaries = [s.model_copy(update={"chunk_count": count}) for s, count in grouped.values()]
        return sorted(summaries, key=lambda s: s.created_at, reverse=True)

    async def list_documents(
        self, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[DocumentSummary]:
        return await asyncio.to_thread(self._list_sync, domain=domain, tenant_id=tenant_id)

    def _get_chunks_sync(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[IndexedChunk]:
        client = self._connect()
        collection = self._get_collection(client, tenant_id)
        flt = self._build_filter(doc_id=doc_id, domain=domain, tenant_id=tenant_id)
        res = collection.query.fetch_objects(filters=flt, limit=200)
        chunks: list[IndexedChunk] = []
        for obj in res.objects:
            p = obj.properties
            page_raw = p.get("page")
            page_val = int(page_raw) if isinstance(page_raw, int) and page_raw >= 0 else None
            extra_val: dict[str, Any] = {}
            extra_raw = p.get("extra_json")
            if isinstance(extra_raw, str) and extra_raw:
                try:
                    loaded = json.loads(extra_raw)
                    if isinstance(loaded, dict):
                        extra_val = loaded
                except json.JSONDecodeError:
                    extra_val = {}
            chunks.append(
                IndexedChunk(
                    chunk_id=str(obj.uuid),
                    text=str(p.get("text") or ""),
                    metadata=ChunkMetadata(
                        domain=str(p.get("domain") or ""),
                        tenant_id=str(p.get("tenant_id") or DEFAULT_TENANT),
                        doc_id=str(p.get("doc_id") or doc_id),
                        source=str(p.get("source") or ""),
                        title=str(p.get("title") or ""),
                        content_hash=str(p.get("content_hash") or ""),
                        chunk_index=int(str(p.get("chunk_index") or 0)),
                        page=page_val,
                        section=str(p.get("section") or ""),
                        created_at=str(p.get("created_at") or ""),
                        extra=extra_val,
                    ),
                )
            )
        return sorted(chunks, key=lambda c: c.metadata.chunk_index)

    async def get_document_chunks(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[IndexedChunk]:
        return await asyncio.to_thread(
            self._get_chunks_sync, doc_id, domain=domain, tenant_id=tenant_id
        )

    def _delete_sync(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> int:
        client = self._connect()
        collection = self._get_collection(client, tenant_id)
        flt = self._build_filter(doc_id=doc_id, domain=domain, tenant_id=tenant_id)
        if flt is None:
            raise RAGError("doc_id is required to delete a document.")
        res = collection.data.delete_many(where=flt)
        return int(res.successful or 0)

    async def delete_document(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> int:
        return await asyncio.to_thread(
            self._delete_sync, doc_id, domain=domain, tenant_id=tenant_id
        )


# ---------------------------------------------------------------------------
# Reranking (Cohere -> LLM listwise -> Deterministic Lexical Fusion)
# ---------------------------------------------------------------------------


def _lexical_overlap_score(query: str, text: str) -> float:
    q_tokens = tokenize(query)
    if not q_tokens:
        return 0.0
    t_tokens = set(tokenize(text))
    coverage = sum(1 for tok in set(q_tokens) if tok in t_tokens) / len(set(q_tokens))
    phrase_bonus = 0.2 if query.strip().lower() in text.lower() else 0.0
    q_bigrams = {f"{a} {b}" for a, b in zip(q_tokens, q_tokens[1:], strict=False)}
    t_lower = text.lower()
    bigram_bonus = (
        0.15 * (sum(1 for bg in q_bigrams if bg in t_lower) / len(q_bigrams)) if q_bigrams else 0.0
    )
    return min(1.0, coverage + phrase_bonus + bigram_bonus)


class LexicalFusionReranker:
    """Deterministic zero-latency reranker blending hybrid score and lexical precision."""

    name = "lexical"

    async def rerank(
        self, query: str, chunks: Sequence[RetrievedChunk], top_k: int
    ) -> tuple[list[RetrievedChunk], str]:
        scored: list[RetrievedChunk] = []
        max_base = max((c.score for c in chunks), default=1.0) or 1.0
        for chunk in chunks:
            norm_base = max(0.0, chunk.score) / max_base
            lex = _lexical_overlap_score(query, chunk.text)
            final = round(0.55 * norm_base + 0.45 * lex, 6)
            scored.append(chunk.model_copy(update={"rerank_score": final}))
        scored.sort(key=lambda c: c.rerank_score or 0.0, reverse=True)
        return scored[:top_k], self.name


class CohereReranker:
    """Cohere Rerank API v2 cross-encoder reranker."""

    name = "cohere"

    def __init__(self, api_key: str | None = None, model: str = "rerank-v3.5") -> None:
        self._api_key = (api_key or core.COHERE_API_KEY).strip()
        self._model = model

    async def rerank(
        self, query: str, chunks: Sequence[RetrievedChunk], top_k: int
    ) -> tuple[list[RetrievedChunk], str]:
        if not self._api_key:
            raise RAGNotConfiguredError("COHERE_API_KEY is not configured.")
        if not chunks:
            return [], self.name
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.post(
                "https://api.cohere.com/v2/rerank",
                headers={"Authorization": f"Bearer {self._api_key}"},
                json={
                    "model": self._model,
                    "query": query,
                    "documents": [c.text for c in chunks],
                    "top_n": min(top_k, len(chunks)),
                },
            )
            response.raise_for_status()
            payload = response.json()
        reranked: list[RetrievedChunk] = []
        for item in payload.get("results", []):
            idx = int(item["index"])
            rel = float(item["relevance_score"])
            reranked.append(chunks[idx].model_copy(update={"rerank_score": round(rel, 6)}))
        reranked.sort(key=lambda c: c.rerank_score or 0.0, reverse=True)
        return reranked[:top_k], self.name


class LLMReranker:
    """Listwise relevance reranker reusing RoKoPilot's configured LLM failover pool."""

    name = "llm"

    def __init__(self, refs: list[str] | None = None) -> None:
        self._refs = refs

    async def rerank(
        self, query: str, chunks: Sequence[RetrievedChunk], top_k: int
    ) -> tuple[list[RetrievedChunk], str]:
        if not chunks:
            return [], self.name
        refs = self._refs or llm.extraction_models("text")
        numbered = "\n\n".join(f"[{i}] {c.text[:600]}" for i, c in enumerate(chunks))
        messages: list[dict[str, Any]] = [
            {
                "role": "system",
                "content": (
                    "Score each numbered passage from 0 to 10 for how directly it helps answer "
                    'the question. Reply ONLY with JSON: {"scores": [{"id": 0, "score": 8}, ...]}.'
                ),
            },
            {
                "role": "user",
                "content": f"Question: {query}\n\nPassages:\n{numbered}",
            },
        ]
        reply, _ = await llm.complete_json(refs, messages)
        parsed = json.loads(reply)
        score_map: dict[int, float] = {}
        for row in parsed.get("scores", []):
            if isinstance(row, dict) and "id" in row and "score" in row:
                idx = int(row["id"])
                score_map[idx] = max(0.0, min(1.0, float(row["score"]) / 10.0))
        if not score_map:
            raise RAGError("LLM reranker returned no scores.")
        reranked = [
            chunk.model_copy(update={"rerank_score": round(score_map.get(i, 0.0), 6)})
            for i, chunk in enumerate(chunks)
        ]
        reranked.sort(key=lambda c: c.rerank_score or 0.0, reverse=True)
        return reranked[:top_k], self.name


class AutoReranker:
    """Selects Cohere -> LLM -> Lexical fusion with graceful error fallback."""

    name = "auto"

    def __init__(self, preference: str | None = None) -> None:
        self._preference = (preference or core.RAG_RERANK_PROVIDER).lower()
        self._cohere = CohereReranker()
        self._llm = LLMReranker()
        self._lexical = LexicalFusionReranker()

    async def rerank(
        self, query: str, chunks: Sequence[RetrievedChunk], top_k: int
    ) -> tuple[list[RetrievedChunk], str]:
        if not chunks:
            return [], "none"
        pref = self._preference
        order: list[Reranker]
        if pref == "lexical":
            order = [self._lexical]
        elif pref == "cohere":
            order = [self._cohere, self._lexical]
        elif pref == "llm":
            order = [self._llm, self._lexical]
        else:
            order = []
            if core.COHERE_API_KEY:
                order.append(self._cohere)
            order.extend([self._llm, self._lexical])

        for reranker in order:
            try:
                return await reranker.rerank(query, chunks, top_k)
            except Exception:
                logger.warning("Reranker '%s' failed; falling back", reranker.name, exc_info=True)
        return await self._lexical.rerank(query, chunks, top_k)


# ---------------------------------------------------------------------------
# Query rewriting, citation verification & LangGraph Corrective RAG workflow
# ---------------------------------------------------------------------------


class _RAGState(TypedDict, total=False):
    request: RAGQueryRequest
    current_query: str
    rewritten_queries: list[str]
    rewrites_used: int
    candidates: dict[str, RetrievedChunk]
    ranked_chunks: list[RetrievedChunk]
    reranker_used: str
    grade_decision: Literal["generate", "rewrite", "abstain"]
    answer: str
    cited_indices: list[int]
    model_used: str | None
    citations: list[Citation]
    grounded: bool
    grounding_score: float
    abstained: bool
    timings: dict[str, float]
    warnings: list[str]


def _default_system_prompt(domain: str, domain_instructions: str | None) -> str:
    parts = [core.RAG_DEFAULT_PROMPT, f"Active domain: {domain}."]
    registered = core.DOMAINS.get(domain)
    if registered and registered.rag_prompt:
        parts.append(registered.rag_prompt)
    if domain_instructions:
        parts.append(domain_instructions.strip())
    return "\n".join(parts)


def verify_citations(
    answer: str, chunks: Sequence[RetrievedChunk]
) -> tuple[str, list[Citation], float, bool]:
    """Validate inline [N] citations against retrieved chunks and measure grounding."""
    if not chunks:
        return answer, [], 0.0, False
    found_nums = [int(m.group(1)) for m in _CITATION_RE.finditer(answer)]
    unique_valid: list[int] = []
    invalid: list[int] = []
    for num in found_nums:
        if 1 <= num <= len(chunks):
            if num not in unique_valid:
                unique_valid.append(num)
        elif num not in invalid:
            invalid.append(num)

    cleaned_answer = answer
    for bad in invalid:
        cleaned_answer = re.sub(rf"\s*\[{bad}\]", "", cleaned_answer)

    citations: list[Citation] = []
    for num in unique_valid:
        chunk = chunks[num - 1]
        excerpt = chunk.text[:240].replace("\n", " ").strip()
        if len(chunk.text) > 240:
            excerpt += "..."
        citations.append(
            Citation(
                index=num,
                chunk_id=chunk.chunk_id,
                doc_id=chunk.metadata.doc_id,
                source=chunk.metadata.source,
                title=chunk.metadata.title,
                page=chunk.metadata.page,
                section=chunk.metadata.section,
                excerpt=excerpt,
                score=chunk.rerank_score if chunk.rerank_score is not None else chunk.score,
            )
        )

    # Blend citation validity with lexical support between answer and cited context.
    citation_validity = (
        len(unique_valid) / (len(unique_valid) + len(invalid)) if (unique_valid or invalid) else 0.0
    )
    support_text = " ".join(chunks[n - 1].text for n in unique_valid) or " ".join(
        c.text for c in chunks
    )
    ans_tokens = set(tokenize(cleaned_answer))
    ctx_tokens = set(tokenize(support_text))
    overlap = len(ans_tokens & ctx_tokens) / max(len(ans_tokens), 1) if ans_tokens else 0.0
    grounding_score = round(0.5 * citation_validity + 0.5 * overlap, 3)
    grounded = bool(unique_valid) and not invalid and grounding_score >= 0.35
    return cleaned_answer.strip(), citations, grounding_score, grounded


def build_rag_graph(
    *,
    embedder: Embedder,
    store: VectorStore,
    reranker: Reranker | None = None,
    llm_refs: list[str] | None = None,
) -> Any:
    """Compile the LangGraph Corrective/Adaptive RAG StateGraph."""
    active_reranker: Reranker = reranker or AutoReranker()

    async def rewrite_node(state: _RAGState) -> dict[str, Any]:
        t0 = time.perf_counter()
        req = state["request"]
        existing = list(state.get("rewritten_queries", []))
        rewrites_used = state.get("rewrites_used", 0)
        warnings = list(state.get("warnings", []))
        is_retry = bool(existing)
        new_query = req.question

        if is_retry:
            rewrites_used += 1
            mode = (
                "Reformulate the query with synonyms and specific domain terms for better recall."
            )
        else:
            mode = "Rewrite the question into a concise, keyword-rich search query."

        try:
            refs = llm_refs or llm.extraction_models("text")
            messages: list[dict[str, Any]] = [
                {
                    "role": "system",
                    "content": (
                        f'{mode} Domain: {req.domain}. Return JSON only: {{"query": "..."}}.'
                    ),
                },
                {
                    "role": "user",
                    "content": (f"Original question: {req.question}\nPrevious queries: {existing}"),
                },
            ]
            reply, _ = await llm.complete_json(refs, messages)
            data = json.loads(reply)
            candidate = str(data.get("query") or "").strip()
            if candidate:
                new_query = candidate
        except Exception:
            if is_retry:
                warnings.append("Query expansion fell back to keyword terms.")
                terms = tokenize(req.question)
                new_query = " ".join(terms) or req.question
            else:
                new_query = req.question

        existing.append(new_query)
        timings = dict(state.get("timings", {}))
        timings["rewrite_ms"] = timings.get("rewrite_ms", 0.0) + (time.perf_counter() - t0) * 1000
        return {
            "current_query": new_query,
            "rewritten_queries": existing,
            "rewrites_used": rewrites_used,
            "timings": timings,
            "warnings": warnings,
        }

    async def retrieve_node(state: _RAGState) -> dict[str, Any]:
        t0 = time.perf_counter()
        req = state["request"]
        query = state["current_query"]
        alpha = req.alpha if req.alpha is not None else core.RAG_HYBRID_ALPHA
        limit = req.top_k_retrieve or core.RAG_TOP_K_RETRIEVE
        vec = await embedder.embed_query(query)
        hits = await store.hybrid_search(
            query,
            vec,
            domain=req.domain,
            tenant_id=req.tenant_id,
            limit=limit,
            alpha=alpha,
            source=req.source,
            doc_id=req.doc_id,
        )
        if req.doc_ids is not None:
            allowed_ids = set(req.doc_ids)
            hits = [h for h in hits if h.metadata.doc_id in allowed_ids]
        candidates = dict(state.get("candidates", {}))
        for hit in hits:
            prev = candidates.get(hit.chunk_id)
            if prev is None or hit.score > prev.score:
                candidates[hit.chunk_id] = hit
        timings = dict(state.get("timings", {}))
        timings["retrieve_ms"] = timings.get("retrieve_ms", 0.0) + (time.perf_counter() - t0) * 1000
        return {"candidates": candidates, "timings": timings}

    async def rerank_node(state: _RAGState) -> dict[str, Any]:
        t0 = time.perf_counter()
        req = state["request"]
        top_k = req.top_k_rerank or core.RAG_TOP_K_RERANK
        pool = list(state.get("candidates", {}).values())
        active = AutoReranker(req.rerank_provider) if req.rerank_provider else active_reranker
        ranked, used = await active.rerank(req.question, pool, top_k)
        timings = dict(state.get("timings", {}))
        timings["rerank_ms"] = timings.get("rerank_ms", 0.0) + (time.perf_counter() - t0) * 1000
        return {"ranked_chunks": ranked, "reranker_used": used, "timings": timings}

    def grade_node(state: _RAGState) -> dict[str, Any]:
        t0 = time.perf_counter()
        req = state["request"]
        ranked = state.get("ranked_chunks", [])
        rewrites_used = state.get("rewrites_used", 0)
        max_rewrites = req.max_rewrites if req.max_rewrites is not None else core.RAG_MAX_REWRITES
        best_score = max(
            ((c.rerank_score if c.rerank_score is not None else c.score) for c in ranked),
            default=0.0,
        )
        best_lex = max((_lexical_overlap_score(req.question, c.text) for c in ranked), default=0.0)
        sufficient = bool(ranked) and (best_score >= core.RAG_MIN_RELEVANCE or best_lex >= 0.35)
        if sufficient:
            decision: Literal["generate", "rewrite", "abstain"] = "generate"
        elif rewrites_used < max_rewrites:
            decision = "rewrite"
        else:
            decision = "abstain"
        timings = dict(state.get("timings", {}))
        timings["grade_ms"] = timings.get("grade_ms", 0.0) + (time.perf_counter() - t0) * 1000
        return {"grade_decision": decision, "timings": timings}

    def route_after_grade(state: _RAGState) -> Literal["generate", "rewrite", "abstain"]:
        return state.get("grade_decision", "abstain")

    async def generate_node(state: _RAGState) -> dict[str, Any]:
        t0 = time.perf_counter()
        req = state["request"]
        chunks = state.get("ranked_chunks", [])
        warnings = list(state.get("warnings", []))
        context_blocks = [
            (
                f"[{i}] (source: {c.metadata.source}"
                + (f", page: {c.metadata.page}" if c.metadata.page else "")
                + (f", section: {c.metadata.section}" if c.metadata.section else "")
                + f")\n{c.text}"
            )
            for i, c in enumerate(chunks, start=1)
        ]
        system_prompt = _default_system_prompt(req.domain, req.domain_instructions)
        messages: list[dict[str, Any]] = [
            {
                "role": "system",
                "content": (
                    f"{system_prompt}\n"
                    'Respond ONLY with JSON: {"answer": "...", "cannot_answer": false}. '
                    "Set cannot_answer to true if the context lacks sufficient evidence."
                ),
            },
            {
                "role": "user",
                "content": (
                    f"Context:\n{chr(10).join(context_blocks)}\n\nQuestion: {req.question}"
                ),
            },
        ]
        refs = llm_refs or llm.extraction_models("text")
        model_used: str | None = None
        abstained = False
        answer = ""
        try:
            raw, model_used = await llm.complete_json(refs, messages)
            payload = json.loads(raw)
            answer = str(payload.get("answer") or "").strip()
            abstained = bool(payload.get("cannot_answer", False))
        except Exception:
            logger.exception("RAG generation failed domain=%s", req.domain)
            warnings.append("Generation model unavailable; returning abstain response.")
            abstained = True
            answer = (
                "I could not generate an answer because no LLM provider is available right now."
            )

        if not answer:
            abstained = True
            answer = "I do not have enough information in the knowledge base to answer this."

        timings = dict(state.get("timings", {}))
        timings["generate_ms"] = (time.perf_counter() - t0) * 1000
        return {
            "answer": answer,
            "model_used": model_used,
            "abstained": abstained,
            "timings": timings,
            "warnings": warnings,
        }

    def verify_node(state: _RAGState) -> dict[str, Any]:
        t0 = time.perf_counter()
        chunks = state.get("ranked_chunks", [])
        answer = state.get("answer", "")
        if state.get("abstained", False):
            cleaned: str = answer
            citations: list[Citation] = []
            score: float = 1.0
            grounded: bool = True
        else:
            cleaned, citations, score, grounded = verify_citations(answer, chunks)
        timings = dict(state.get("timings", {}))
        timings["verify_ms"] = (time.perf_counter() - t0) * 1000
        return {
            "answer": cleaned,
            "citations": citations,
            "grounding_score": score,
            "grounded": grounded,
            "timings": timings,
        }

    def abstain_node(state: _RAGState) -> dict[str, Any]:
        warnings = list(state.get("warnings", []))
        warnings.append("Retrieved context did not meet relevance threshold.")
        return {
            "answer": (
                "I do not have enough relevant information in the knowledge base for "
                f"domain '{state['request'].domain}' to answer that reliably."
            ),
            "citations": [],
            "grounded": True,
            "grounding_score": 1.0,
            "abstained": True,
            "warnings": warnings,
        }

    graph = StateGraph(_RAGState)
    graph.add_node("rewrite", rewrite_node)
    graph.add_node("retrieve", retrieve_node)
    graph.add_node("rerank", rerank_node)
    graph.add_node("grade", grade_node)
    graph.add_node("generate", generate_node)
    graph.add_node("verify", verify_node)
    graph.add_node("abstain", abstain_node)

    graph.add_edge(START, "rewrite")
    graph.add_edge("rewrite", "retrieve")
    graph.add_edge("retrieve", "rerank")
    graph.add_edge("rerank", "grade")
    graph.add_conditional_edges(
        "grade",
        route_after_grade,
        {"generate": "generate", "rewrite": "rewrite", "abstain": "abstain"},
    )
    graph.add_edge("generate", "verify")
    graph.add_edge("verify", END)
    graph.add_edge("abstain", END)
    return graph.compile()


# ---------------------------------------------------------------------------
# High-level RAG service façade
# ---------------------------------------------------------------------------


class RAGService:
    """Domain-agnostic RAG service coordinating ingestion, storage, and LangGraph queries."""

    def __init__(
        self,
        *,
        embedder: Embedder,
        store: VectorStore,
        reranker: Reranker | None = None,
        llm_refs: list[str] | None = None,
    ) -> None:
        self.embedder = embedder
        self.store = store
        self.reranker = reranker or AutoReranker()
        self.graph = build_rag_graph(
            embedder=embedder,
            store=store,
            reranker=self.reranker,
            llm_refs=llm_refs,
        )

    async def ingest_sections(
        self,
        sections: Sequence[ParsedSection],
        *,
        domain: str,
        source: str,
        title: str | None = None,
        tenant_id: str = DEFAULT_TENANT,
        doc_id: str | None = None,
        is_markdown: bool = False,
        chunking_strategy: ChunkingStrategy = "heading",
        chunk_size: int | None = None,
        chunk_overlap: int | None = None,
        extra: dict[str, Any] | None = None,
    ) -> IngestResult:
        norm_domain = _normalise_domain(domain)
        full_text = "\n\n".join(s.text for s in sections if s.text.strip())
        content_hash = compute_content_hash(full_text)
        resolved_doc_id = doc_id or _make_doc_id(norm_domain, tenant_id, source, content_hash)

        if await self.store.has_content_hash(content_hash, norm_domain, tenant_id):
            logger.info("RAG dedup hit domain=%s source=%s", norm_domain, source)
            return IngestResult(
                doc_id=resolved_doc_id,
                domain=norm_domain,
                tenant_id=tenant_id,
                source=source,
                content_hash=content_hash,
                chunks_indexed=0,
                deduplicated=True,
                embedding_model=self.embedder.model_name,
                embedding_dimensions=self.embedder.dimensions,
            )

        chunks = chunk_sections(
            sections,
            domain=norm_domain,
            source=source,
            title=title,
            tenant_id=tenant_id,
            doc_id=resolved_doc_id,
            content_hash=content_hash,
            is_markdown=is_markdown,
            chunking_strategy=chunking_strategy,
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
            extra=extra,
        )
        vectors = await self.embedder.embed_documents([c.text for c in chunks])
        count = await self.store.upsert(chunks, vectors)
        logger.info(
            "RAG ingested domain=%s tenant=%s source=%s chunks=%d",
            norm_domain,
            tenant_id,
            source,
            count,
        )
        return IngestResult(
            doc_id=resolved_doc_id,
            domain=norm_domain,
            tenant_id=tenant_id,
            source=source,
            content_hash=content_hash,
            chunks_indexed=count,
            deduplicated=False,
            embedding_model=self.embedder.model_name,
            embedding_dimensions=self.embedder.dimensions,
        )

    async def ingest_text(self, req: IngestRequest) -> IngestResult:
        cleaned = clean_text(req.text)
        if not cleaned:
            raise RAGError("Document text cannot be empty.")
        merged_extra = {
            **req.extra,
            "folder": req.folder or "Root",
            "tags": req.tags,
            "visibility": req.visibility,
            "chunking_strategy": req.chunking_strategy,
        }
        return await self.ingest_sections(
            [ParsedSection(text=cleaned)],
            domain=req.domain,
            source=req.source,
            title=req.title,
            tenant_id=req.tenant_id,
            doc_id=req.doc_id,
            is_markdown=req.content_type == "text/markdown",
            chunking_strategy=req.chunking_strategy,
            chunk_size=req.chunk_size,
            chunk_overlap=req.chunk_overlap,
            extra=merged_extra,
        )

    async def ingest_file(
        self,
        *,
        domain: str,
        data: bytes,
        filename: str,
        content_type: str | None = None,
        tenant_id: str = DEFAULT_TENANT,
        title: str | None = None,
        folder: str = "Root",
        tags: list[str] | None = None,
        visibility: Visibility = "private",
        chunking_strategy: ChunkingStrategy = "heading",
    ) -> IngestResult:
        sections = parse_document(data, filename, content_type)
        return await self.ingest_sections(
            sections,
            domain=domain,
            source=filename,
            title=title or filename,
            tenant_id=tenant_id,
            is_markdown=filename.lower().endswith((".md", ".markdown")),
            chunking_strategy=chunking_strategy,
            extra={
                "folder": folder or "Root",
                "tags": tags or [],
                "visibility": visibility,
                "chunking_strategy": chunking_strategy,
            },
        )

    async def ingest_url(self, req: UrlIngestRequest) -> IngestResult:
        url = req.url.strip()
        if not url.startswith(("http://", "https://")):
            raise RAGError("Only http:// and https:// URLs are supported.")
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as http_client:
            resp = await http_client.get(url)
            resp.raise_for_status()
            raw = resp.content[: core.RAG_MAX_UPLOAD_BYTES]
        text = _decode_utf8(raw)
        text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", text, flags=re.S | re.I)
        text = re.sub(r"<[^>]+>", " ", text)
        cleaned = clean_text(text)
        if not cleaned:
            raise RAGError("No readable text extracted from URL.")
        return await self.ingest_sections(
            [ParsedSection(text=cleaned, section="Web")],
            domain=req.domain,
            source=url,
            title=req.title or url,
            tenant_id=req.tenant_id,
            chunking_strategy=req.chunking_strategy,
            extra={
                "folder": req.folder or "Web",
                "tags": [*req.tags, "web"],
                "visibility": req.visibility,
                "chunking_strategy": req.chunking_strategy,
            },
        )

    async def retrieve_only(
        self,
        question: str,
        *,
        domain: str,
        tenant_id: str = DEFAULT_TENANT,
        doc_ids: list[str] | None = None,
        alpha: float | None = None,
        top_k_retrieve: int | None = None,
        top_k_rerank: int | None = None,
        rerank_provider: str | None = None,
    ) -> list[RetrievedChunk]:
        """Run hybrid retrieval + reranking without generation (ideal for retrieval evals)."""
        vec = await self.embedder.embed_query(question)
        pool = await self.store.hybrid_search(
            question,
            vec,
            domain=domain,
            tenant_id=tenant_id,
            limit=top_k_retrieve or core.RAG_TOP_K_RETRIEVE,
            alpha=alpha if alpha is not None else core.RAG_HYBRID_ALPHA,
        )
        if doc_ids is not None:
            allowed = set(doc_ids)
            pool = [h for h in pool if h.metadata.doc_id in allowed]
        active = AutoReranker(rerank_provider) if rerank_provider else self.reranker
        ranked, _ = await active.rerank(question, pool, top_k_rerank or core.RAG_TOP_K_RERANK)
        return ranked

    async def query(self, req: RAGQueryRequest) -> RAGAnswer:
        t0 = time.perf_counter()
        norm_domain = _normalise_domain(req.domain)
        norm_req = req.model_copy(update={"domain": norm_domain})
        state: _RAGState = await self.graph.ainvoke(
            {
                "request": norm_req,
                "rewritten_queries": [],
                "rewrites_used": 0,
                "candidates": {},
                "timings": {},
                "warnings": [],
            }
        )
        timings = state.get("timings", {})
        ranked = state.get("ranked_chunks", [])
        abstained = state.get("abstained", False)
        total_ms = (time.perf_counter() - t0) * 1000
        rewritten = state.get("rewritten_queries", [norm_req.question])
        candidates_count = len(state.get("candidates", {}))
        reranker_used = state.get("reranker_used", "none")
        rewrites_used = state.get("rewrites_used", 0)
        max_rw = (
            norm_req.max_rewrites if norm_req.max_rewrites is not None else core.RAG_MAX_REWRITES
        )
        alpha_val = norm_req.alpha if norm_req.alpha is not None else core.RAG_HYBRID_ALPHA
        rules_applied = [
            f"domain_filter={norm_domain}",
            f"tenant={norm_req.tenant_id}",
            f"min_relevance>={core.RAG_MIN_RELEVANCE}",
            f"max_rewrites={max_rw}",
        ]
        if norm_req.doc_ids is not None:
            rules_applied.append(f"scoped_docs={len(norm_req.doc_ids)}")
        abstain_reason = (
            "No retrieved passage met the minimum relevance threshold after rewrite."
            if abstained and not state.get("model_used")
            else (
                "Generation model determined the provided passages lacked sufficient evidence."
                if abstained
                else None
            )
        )
        tool_calls = [
            ToolCallRecord(
                name="query_rewrite",
                status="retry" if rewrites_used > 0 else "ok",
                duration_ms=round(timings.get("rewrite_ms", 0.0), 1),
                input_summary=norm_req.question[:120],
                output_summary=rewritten[-1][:120] if rewritten else "",
            ),
            ToolCallRecord(
                name="weaviate_hybrid_search",
                status="ok",
                duration_ms=round(timings.get("retrieve_ms", 0.0), 1),
                input_summary=f"domain={norm_domain}, alpha={alpha_val}",
                output_summary=f"{candidates_count} candidate chunk(s)",
            ),
            ToolCallRecord(
                name=f"rerank ({reranker_used})",
                status="ok" if ranked else "skipped",
                duration_ms=round(timings.get("rerank_ms", 0.0), 1),
                input_summary=f"{candidates_count} candidates",
                output_summary=f"top {len(ranked)} retained",
            ),
            ToolCallRecord(
                name="relevance_grade",
                status="abstained" if abstained and not state.get("model_used") else "ok",
                duration_ms=round(timings.get("grade_ms", 0.0), 1),
                input_summary=f"threshold={core.RAG_MIN_RELEVANCE}",
                output_summary=state.get("grade_decision", "abstain"),
            ),
            ToolCallRecord(
                name="grounded_generate",
                status="skipped" if abstained and not state.get("model_used") else "ok",
                duration_ms=round(timings.get("generate_ms", 0.0), 1),
                input_summary=f"{len(ranked)} context chunk(s)",
                output_summary=str(state.get("model_used") or "skipped"),
            ),
            ToolCallRecord(
                name="citation_verify",
                status="ok" if state.get("grounded", False) else "abstained",
                duration_ms=round(timings.get("verify_ms", 0.0), 1),
                input_summary=f"{len(state.get('citations', []))} citation(s)",
                output_summary=f"grounding={round(state.get('grounding_score', 0.0) * 100)}%",
            ),
        ]
        ctx_chars = sum(len(c.text) for c in ranked) + len(norm_req.question)
        ans_chars = len(state.get("answer", ""))
        estimated_tokens = max(1, (ctx_chars + ans_chars) // 4)
        trace = RAGTrace(
            original_query=norm_req.question,
            rewritten_queries=rewritten,
            rewrites_used=rewrites_used,
            candidates_retrieved=candidates_count,
            chunks_used=len(ranked),
            reranker_used=reranker_used,
            model_used=state.get("model_used"),
            grounded=state.get("grounded", False),
            grounding_score=state.get("grounding_score", 0.0),
            abstained=abstained,
            rewrite_ms=round(timings.get("rewrite_ms", 0.0), 2),
            retrieve_ms=round(timings.get("retrieve_ms", 0.0), 2),
            rerank_ms=round(timings.get("rerank_ms", 0.0), 2),
            grade_ms=round(timings.get("grade_ms", 0.0), 2),
            generate_ms=round(timings.get("generate_ms", 0.0), 2),
            verify_ms=round(timings.get("verify_ms", 0.0), 2),
            total_ms=round(total_ms, 2),
            route_chosen="abstain" if abstained else "corrective_rag",
            rules_applied=rules_applied,
            abstain_reason=abstain_reason,
            estimated_tokens=estimated_tokens,
            cache_hit=False,
            tool_calls=tool_calls,
            warnings=state.get("warnings", []),
        )
        logger.info(
            "rag_query domain=%s tenant=%s candidates=%d used=%d reranker=%s grounded=%s ms=%.1f",
            norm_domain,
            norm_req.tenant_id,
            trace.candidates_retrieved,
            trace.chunks_used,
            trace.reranker_used,
            trace.grounded,
            trace.total_ms,
        )
        return RAGAnswer(
            answer=state.get("answer", ""),
            domain=norm_domain,
            tenant_id=norm_req.tenant_id,
            citations=state.get("citations", []),
            contexts=[c.text for c in ranked],
            grounded=trace.grounded,
            abstained=trace.abstained,
            trace=trace,
        )

    async def list_documents(
        self, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[DocumentSummary]:
        return await self.store.list_documents(domain=domain, tenant_id=tenant_id)

    async def get_document_chunks(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> list[IndexedChunk]:
        return await self.store.get_document_chunks(doc_id, domain=domain, tenant_id=tenant_id)

    async def delete_document(
        self, doc_id: str, *, domain: str | None = None, tenant_id: str | None = None
    ) -> int:
        return await self.store.delete_document(doc_id, domain=domain, tenant_id=tenant_id)


def preview_chunks(req: PreviewChunksRequest) -> list[ChunkPreview]:
    """Run any chunking strategy without calling embeddings or writing to Weaviate."""
    chunks = chunk_sections(
        [ParsedSection(text=clean_text(req.text))],
        domain="preview",
        source=req.source,
        chunk_size=req.chunk_size,
        chunk_overlap=req.chunk_overlap,
        is_markdown=req.is_markdown,
        chunking_strategy=req.chunking_strategy,
    )
    return [
        ChunkPreview(
            chunk_index=c.metadata.chunk_index,
            section=c.metadata.section,
            page=c.metadata.page,
            char_count=len(c.text),
            text=c.text,
            parent_chars=int(c.metadata.extra["parent_chars"])
            if "parent_chars" in c.metadata.extra
            else None,
        )
        for c in chunks
    ]


def health() -> RAGHealth:
    """Report Weaviate Cloud, Gemini embeddings, and reranker readiness."""
    weaviate_configured = bool(core.WEAVIATE_URL and core.WEAVIATE_API_KEY)
    weaviate_ready = get_default_store().is_ready() if weaviate_configured else False
    return RAGHealth(
        weaviate_configured=weaviate_configured,
        weaviate_ready=weaviate_ready,
        gemini_embeddings_configured=bool(core.GEMINI_API_KEY),
        embedding_model=core.EMBEDDING_MODEL,
        embedding_dimensions=core.EMBEDDING_DIMENSIONS,
        collection=core.WEAVIATE_COLLECTION,
        rerank_provider=core.RAG_RERANK_PROVIDER,
        cohere_configured=bool(core.COHERE_API_KEY),
    )


@lru_cache
def get_default_store() -> WeaviateCloudStore:
    return WeaviateCloudStore()


def get_default_service() -> RAGService:
    """Build the production RAGService backed by Weaviate Cloud + Gemini embeddings."""
    store = get_default_store()
    if not store.is_configured:
        raise RAGNotConfiguredError(
            "WEAVIATE_URL and WEAVIATE_API_KEY must be set in the environment."
        )
    embedder = GeminiEmbedder()
    return RAGService(embedder=embedder, store=store, reranker=AutoReranker())
