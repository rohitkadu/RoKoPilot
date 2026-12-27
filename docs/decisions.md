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
| Weaviate Cloud v4 + hybrid search | Native BM25 + dense vector relative-score fusion with domain/tenant filtering |
| `gemini-embedding-001` (768 dims) | Free-tier Google AI Studio embedding model with MRL truncation for speed/storage |
| LangChain + LangGraph for RAG | Standard document/splitter/embedding abstractions plus stateful self-correcting RAG graph |
| Single collection, metadata-scoped domains | Works for insurance, employee, QA, or any new domain with zero schema migrations |
| Auto reranking (Cohere → LLM → Lexical RRF) | Best accuracy when API keys exist, resilient zero-cost fallback otherwise |
| RAGAS + DeepEval in `evals` dependency group | Enterprise evaluation suite without bloating production Render free-tier images |