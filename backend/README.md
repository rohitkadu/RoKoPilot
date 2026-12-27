# RoKoPilot

A portfolio AI copilot platform: a shared core with pluggable domain modules.
All sample data is synthetic. **Do not upload real personal data.**

## Features
- Streaming chat with selectable provider and model (`backend/src/rokopilot/providers.toml`)
- Health insurance claim extraction with typed fields and human-review flags

## Run locally (PowerShell)
```powershell
cd backend
uv sync
Copy-Item .env.example .env   # add your keys
uv run uvicorn rokopilot.main:app --reload
```
```powershell
cd frontend
npm install
npm run dev
```

## Checks
```powershell
cd backend
uv run ruff check .
uv run mypy src scripts evals
uv run pytest
uv run python evals/run.py --limit 5
```

## Deploy (Render)
1. Push to GitHub.
2. In Render: New > Blueprint, pick this repository.
3. Enter the API keys. Set `ALLOWED_ORIGINS` to the web URL and `VITE_API_URL` to the API URL.
4. Redeploy the web service after changing `VITE_API_URL` (it is read at build time).

## Limitations
- No login yet; only in-memory rate limits.
- Review flags are shown, but there is no review queue or storage yet.
- Scanned PDFs are not read; upload the page as PNG or JPG.
- Image results cannot be checked against source text, so they always need review.
- Evals cover text extraction on templated synthetic data only, not images.
- No PII redaction yet; documents go to third-party model providers.