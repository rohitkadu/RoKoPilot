# RoKoPilot — Design Document

## Problem
Describe the problem RoKoPilot solves and who the target users are.

## Scope
- Multi-domain AI copilot (initial domains: `insurance`, `finance`).
- Retrieval-augmented generation (RAG), tool-calling agents with human-in-the-loop approvals, and guardrails.
- FastAPI backend + React/Vite/Tailwind/shadcn/ui frontend.

## Architecture
- **API & Runtime:** `backend/src/rokopilot/` (`main.py`, `api.py`, `core.py`)
- **Data:** `db.py` (relational DB + Alembic migrations) and `rag.py` (embeddings + Qdrant)
- **AI Layer:** `llm.py` (routing/failover/caching/cost), `agent.py` (supervisor & approvals), `guardrails.py`
- **Domains:** `domains/insurance.py`, `domains/finance.py`
- **UI:** `frontend/src/` (`pages/`, `components/`, `lib/`)

## Non-Goals
List explicit out-of-scope items here to prevent scope creep.
