# Architecture Decision Log

Record key technical decisions, alternatives considered, and trade-offs.

---

## 001 — FastAPI + React/Vite Monorepo
- **Status:** Accepted
- **Decision:** Use a Python (`uv`, FastAPI, `ruff`, `mypy`, `pytest`) backend and a React 19 + Vite + Tailwind CSS v4 + shadcn/ui frontend in one repository.
- **Trade-off:** Two toolchains instead of full-stack TypeScript, chosen for stronger Python AI/ML ecosystem support.

## 002 — Flat Backend Modules Before Sub-packages
- **Status:** Accepted
- **Decision:** Keep backend modules flat under `src/rokopilot/` (`api.py`, `core.py`, `db.py`, `llm.py`, `rag.py`, `agent.py`, etc.) and split into sub-packages only when a file grows too large.
- **Trade-off:** Easier navigation and faster iteration early on, with a clear refactor path later.
