# Decisions

| Decision | Reason |
|---|---|
| `openai` SDK only, no LLM framework | All providers used here expose OpenAI-style APIs |
| Providers and models in `providers.toml` | One place to edit; visitors can only use listed models |
| Mistral disabled | API access needs a paid plan |
| Health insurance first | Default in the project brief |
| Added `extraction.py` | Separate concern from retrieval and agents |
| `pypdf`, `python-multipart` | PDF text and file uploads |
| JSON mode plus Pydantic validation | Works across providers |
| Grounding check on evidence | Catches invented values without a second model call |