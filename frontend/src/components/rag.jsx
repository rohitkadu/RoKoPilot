import {
  Database,
  FileText,
  Search,
  Send,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Upload,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { CitedAnswerCard } from '@/components/results'
import {
  deleteRagDocument,
  getRagHealth,
  listRagDocuments,
  queryRag,
  submitFeedback,
  uploadRagDocument,
} from '@/lib/api'

const PRESET_DOMAINS = ['insurance', 'employee', 'qa', 'finance']

export default function KnowledgeBase() {
  const [domain, setDomain] = useState('insurance')
  const [health, setHealth] = useState(null)
  const [docs, setDocs] = useState([])
  const [filter, setFilter] = useState('')
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState(null)
  const [feedback, setFeedback] = useState('')
  const [activeCitation, setActiveCitation] = useState(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    getRagHealth()
      .then(setHealth)
      .catch(() => setHealth(null))
  }, [])

  useEffect(() => {
    if (!health?.weaviate_configured || !health?.gemini_embeddings_configured) {
      return
    }
    listRagDocuments(domain)
      .then(setDocs)
      .catch(() => setDocs([]))
  }, [domain, health])

  async function onUpload(e) {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const res = await uploadRagDocument(domain, file)
      setStatus(
        res.deduplicated
          ? `Already indexed: ${res.source} (skipped duplicate).`
          : `Indexed ${res.chunks_indexed} chunk(s) from ${res.source} into "${res.domain}".`,
      )
      setDocs(await listRagDocuments(domain))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
      input.value = ''
    }
  }

  async function onDelete(docId) {
    setBusy(true)
    setError('')
    try {
      await deleteRagDocument(docId, domain)
      setDocs((prev) => prev.filter((d) => d.doc_id !== docId))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function onAsk(e) {
    e.preventDefault()
    const q = question.trim()
    if (!q || busy) return
    setBusy(true)
    setError('')
    setAnswer(null)
    setFeedback('')
    setActiveCitation(null)
    try {
      setAnswer(await queryRag({ domain, question: q }))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const ready = health?.weaviate_configured && health?.gemini_embeddings_configured
  const visibleDocs = docs.filter((d) => d.source.toLowerCase().includes(filter.toLowerCase()))

  return (
    <div className="flex h-full flex-col overflow-hidden bg-neutral-50">
      <header className="flex h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-200 bg-white px-6">
        <div>
          <h1 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
            <Database className="size-4" />
            Knowledge Manager (RAG)
          </h1>
          <p className="text-xs text-neutral-500">
            Multi-domain hybrid search on Weaviate Cloud + Gemini embeddings + LangGraph verification
          </p>
        </div>
        <div className="flex items-center gap-2">
          {health && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                ready ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'
              }`}
            >
              {ready ? (
                <>
                  <CheckCircle2 className="size-3" />
                  {health.embedding_model} ({health.embedding_dimensions}d)
                </>
              ) : (
                <>
                  <AlertTriangle className="size-3" />
                  Needs Weaviate &amp; Gemini keys
                </>
              )}
            </span>
          )}
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
        {/* Left: Domain Picker + Upload + Indexed Docs */}
        <section className="flex min-h-0 flex-col gap-4 overflow-y-auto border-b border-neutral-200 bg-white p-5 lg:col-span-5 lg:border-r lg:border-b-0">
          <div className="space-y-2">
            <label className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
              Domain namespace
            </label>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_DOMAINS.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDomain(d)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                    domain === d
                      ? 'bg-neutral-900 text-white'
                      : 'border border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100'
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>
            <input
              aria-label="Custom domain name"
              className="w-full rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-xs outline-none focus:border-neutral-400 focus:bg-white"
              placeholder="Or type any custom domain name…"
              value={domain}
              onChange={(e) => setDomain(e.target.value.trim().toLowerCase() || 'qa')}
            />
          </div>

          <label className="flex cursor-pointer flex-col items-center rounded-xl border border-dashed border-neutral-300 bg-neutral-50/70 p-6 text-center transition-colors hover:bg-neutral-100/70">
            <Upload className="size-6 text-neutral-400" />
            <span className="mt-2 text-xs font-semibold text-neutral-800">
              Upload document into &ldquo;{domain}&rdquo;
            </span>
            <span className="mt-1 text-[11px] text-neutral-500">
              PDF, Markdown, TXT, CSV, JSON, JSONL
            </span>
            <input
              type="file"
              accept=".pdf,.md,.markdown,.txt,.csv,.json,.jsonl"
              disabled={busy}
              onChange={onUpload}
              className="hidden"
            />
          </label>

          {status && (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {status}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
            >
              {error}
            </p>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
                Indexed documents ({visibleDocs.length})
              </h2>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1.5 size-3 text-neutral-400" />
                <input
                  className="h-6 w-36 rounded-md border border-neutral-200 bg-neutral-50 pl-6 pr-2 text-[11px] outline-none focus:border-neutral-400"
                  placeholder="Filter…"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>
            </div>

            {visibleDocs.length === 0 ? (
              <p className="rounded-lg border border-dashed border-neutral-200 p-4 text-center text-xs text-neutral-400">
                No documents indexed in &ldquo;{domain}&rdquo; yet.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {visibleDocs.map((d) => (
                  <li
                    key={d.doc_id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-neutral-50/50 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="size-3.5 shrink-0 text-neutral-400" />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-neutral-800">{d.source}</p>
                        <p className="text-[11px] text-neutral-500">{d.chunk_count} chunk(s)</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onDelete(d.doc_id)}
                      className="rounded p-1 text-neutral-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                      aria-label={`Delete ${d.source}`}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Right: Retrieval & Grounded Answer Playground */}
        <section className="flex min-h-0 flex-col gap-4 overflow-y-auto bg-neutral-50 p-5 lg:col-span-7">
          <form onSubmit={onAsk} className="flex gap-2">
            <input
              aria-label="Knowledge base question"
              className="h-10 flex-1 rounded-xl border border-neutral-300 bg-white px-4 text-sm outline-none focus:border-neutral-900"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={`Ask a grounded question across "${domain}" documents…`}
            />
            <button
              className="inline-flex items-center gap-1.5 rounded-xl bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
              disabled={busy || !question.trim()}
            >
              <Send className="size-3.5" />
              {busy ? 'Searching…' : 'Ask'}
            </button>
          </form>

          {answer ? (
            <div className="space-y-2">
              <CitedAnswerCard
                result={answer}
                activeCitation={activeCitation}
                onSelectCitation={setActiveCitation}
              />
              <div className="flex items-center justify-end gap-2 text-xs text-neutral-500">
                <span>Was this grounded answer helpful?</span>
                {['up', 'down'].map((rating) => {
                  const Icon = rating === 'up' ? ThumbsUp : ThumbsDown
                  return (
                    <button
                      key={rating}
                      type="button"
                      aria-label={rating === 'up' ? 'Helpful' : 'Not helpful'}
                      onClick={() => {
                        setFeedback(rating)
                        submitFeedback({
                          module: 'rag',
                          rating,
                          question: answer.trace?.original_query || question,
                          answer: answer.answer,
                          domain: answer.domain,
                          citations: (answer.citations ?? []).map((c) => c.source),
                          model_used: answer.trace?.model_used ?? null,
                        }).catch(() => {})
                      }}
                      className={`rounded-md border p-1.5 hover:bg-neutral-100 ${
                        feedback === rating
                          ? rating === 'up'
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                            : 'border-red-300 bg-red-50 text-red-700'
                          : 'border-neutral-200 bg-white'
                      }`}
                    >
                      <Icon className="size-3.5" />
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-neutral-300 bg-white/70 p-8 text-center">
              <Database className="size-7 text-neutral-300" />
              <p className="mt-2 text-sm font-medium text-neutral-700">
                Hybrid RAG Query Playground
              </p>
              <p className="mt-1 max-w-sm text-xs text-neutral-500">
                Runs rewrite → Weaviate hybrid search (BM25 + Gemini vectors) → reranking →
                relevance grading → grounded generation → citation verification.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
