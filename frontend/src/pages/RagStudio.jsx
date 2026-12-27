import {
  Activity,
  BarChart3,
  CheckCircle2,
  Database,
  Layers,
  Play,
  RefreshCw,
  Scale,
  Send,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import KnowledgePanel from '@/components/knowledge-panel'
import MarkdownContent from '@/components/markdown'
import RunPanel from '@/components/run-panel'
import {
  deleteRagDocument,
  getEvalDashboard,
  getRagHealth,
  listRagDocuments,
  previewChunks,
  queryRag,
  runOfflineEval,
  submitFeedback,
} from '@/lib/api'

const DEFAULT_WORKSPACES = [
  { id: 'insurance', label: 'Insurance' },
  { id: 'employee', label: 'Employee' },
  { id: 'qa', label: 'QA' },
  { id: 'finance', label: 'Finance' },
  { id: 'general', label: 'General' },
]

const SUB_TABS = [
  { id: 'studio', label: 'Knowledge & Query', icon: Database },
  { id: 'stages', label: 'Stages & Chunking', icon: Layers },
  { id: 'evals', label: 'RAGAS, Evals & Metrics', icon: BarChart3 },
]

const STRATEGIES = ['heading', 'fixed', 'semantic', 'parent_child', 'table_aware']

function fmtScore(val) {
  if (val === null || val === undefined) return '—'
  return Number(val).toFixed(3)
}

function MetricBar({ label, value, threshold = 0.7 }) {
  const hasVal = value !== null && value !== undefined
  const num = hasVal ? Number(value) : 0
  const ok = hasVal && num >= threshold
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-neutral-600">{label}</span>
        <span className="font-mono tabular-nums text-neutral-900">
          {fmtScore(value)}{' '}
          <span className="text-[10px] text-neutral-400">≥{threshold.toFixed(2)}</span>
        </span>
      </div>
      <div className="relative h-1.5 overflow-hidden rounded-full bg-neutral-100">
        <div
          className={`h-full rounded-full ${!hasVal ? 'bg-neutral-200' : ok ? 'bg-emerald-500' : 'bg-red-500'}`}
          style={{ width: `${Math.max(0, Math.min(100, num * 100))}%` }}
        />
        <div
          className="absolute top-0 h-full w-0.5 bg-neutral-400"
          style={{ left: `${Math.min(99, threshold * 100)}%` }}
        />
      </div>
    </div>
  )
}

function GatePill({ ok, label }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
        ok ? 'bg-emerald-50 text-emerald-700' : 'bg-neutral-100 text-neutral-500'
      }`}
    >
      {ok ? <CheckCircle2 className="size-3" /> : <XCircle className="size-3" />}
      {label}
    </span>
  )
}

export default function RagStudioPage({ onOpenQueue }) {
  const [subTab, setSubTab] = useState('studio')
  const [workspaces, setWorkspaces] = useState(DEFAULT_WORKSPACES)
  const [activeId, setActiveId] = useState('employee')
  const [docs, setDocs] = useState([])
  const [selectedDocIds, setSelectedDocIds] = useState([])
  const [ragHealth, setRagHealth] = useState(null)
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [answer, setAnswer] = useState(null)
  const [run, setRun] = useState(null)
  const [runTab, setRunTab] = useState('activity')
  const [activeCitation, setActiveCitation] = useState(null)
  const [feedback, setFeedback] = useState('')

  // Chunking lab
  const [labText, setLabText] = useState(
    '# Employee Leave Policy\n\nFull-time staff accrue 24 paid annual leave days per year.\n\n## Table of Allowances\n| Benefit | Limit |\n| --- | --- |\n| Travel Meals | $75/day |\n| Home Office | $1,000 |\n\n## Security Reporting\nReport lost devices within 1 hour to security@company.example.',
  )
  const [labStrategy, setLabStrategy] = useState('heading')
  const [labSize, setLabSize] = useState(400)
  const [labOverlap, setLabOverlap] = useState(80)
  const [labChunks, setLabChunks] = useState([])

  // Evals
  const [dashboard, setDashboard] = useState(null)
  const [runningEval, setRunningEval] = useState('')

  const activeWorkspace = workspaces.find((w) => w.id === activeId) ?? workspaces[0]

  useEffect(() => {
    getRagHealth()
      .then(setRagHealth)
      .catch(() => setRagHealth(null))
  }, [])

  useEffect(() => {
    if (!ragHealth?.weaviate_configured || !ragHealth?.gemini_embeddings_configured) return
    let cancelled = false
    listRagDocuments(activeWorkspace.id)
      .then((data) => {
        if (!cancelled) setDocs(data)
      })
      .catch(() => {
        if (!cancelled) setDocs([])
      })
    return () => {
      cancelled = true
    }
  }, [activeWorkspace.id, ragHealth])

  const loadDashboard = useCallback(async () => {
    try {
      setDashboard(await getEvalDashboard())
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    if (subTab !== 'evals') return
    let active = true
    getEvalDashboard()
      .then((d) => {
        if (active) setDashboard(d)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [subTab])

  async function refreshDocs() {
    if (!ragHealth?.weaviate_configured || !ragHealth?.gemini_embeddings_configured) return
    try {
      setDocs(await listRagDocuments(activeWorkspace.id))
    } catch {
      setDocs([])
    }
  }

  async function handleDeleteDoc(docId) {
    await deleteRagDocument(docId, activeWorkspace.id)
    setDocs((prev) => prev.filter((d) => d.doc_id !== docId))
    setSelectedDocIds((prev) => prev.filter((id) => id !== docId))
  }

  async function handleAsk(e) {
    e.preventDefault()
    const q = question.trim()
    if (!q || busy) return
    setBusy(true)
    setError('')
    setFeedback('')
    setActiveCitation(null)
    try {
      const res = await queryRag({
        domain: activeWorkspace.id,
        question: q,
        doc_ids: selectedDocIds.length ? selectedDocIds : null,
      })
      setAnswer(res)
      setRun({ type: 'rag', data: res })
      setRunTab('activity')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function runChunkLab() {
    setBusy(true)
    setError('')
    try {
      setLabChunks(
        await previewChunks({
          text: labText,
          chunking_strategy: labStrategy,
          chunk_size: Number(labSize),
          chunk_overlap: Number(labOverlap),
          is_markdown: true,
        }),
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function triggerEval(suite) {
    setRunningEval(suite)
    try {
      const res = await runOfflineEval(suite)
      setDashboard(res.dashboard)
    } catch (err) {
      setError(err.message)
    } finally {
      setRunningEval('')
    }
  }

  const retrieval = dashboard?.layers?.retrieval?.report
  const safety = dashboard?.layers?.safety?.report
  const ragas = dashboard?.layers?.generation?.ragas
  const deepeval = dashboard?.layers?.generation?.deepeval
  const telemetry = dashboard?.telemetry

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-neutral-50">
      {/* Studio Top Bar */}
      <header className="flex h-13 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-200 bg-white px-5">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <Database className="size-4 text-neutral-900" />
            <h1 className="text-sm font-semibold text-neutral-900">RAG Studio</h1>
          </div>
          <nav className="flex items-center gap-1 rounded-lg bg-neutral-100 p-0.5">
            {SUB_TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  subTab === id ? 'bg-white text-neutral-900 shadow-xs' : 'text-neutral-500'
                }`}
              >
                <Icon className="size-3.5" />
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-neutral-500">
          <GatePill
            ok={Boolean(ragHealth?.weaviate_configured && ragHealth?.gemini_embeddings_configured)}
            label={
              ragHealth?.weaviate_configured
                ? `Weaviate · ${ragHealth.embedding_model} (${ragHealth.embedding_dimensions}d)`
                : 'Configure Weaviate & Gemini'
            }
          />
        </div>
      </header>

      {/* Sub-Tab 1: Knowledge Base + RAG Query Playground + 6-Tab Run Panel */}
      {subTab === 'studio' && (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="h-full w-80 shrink-0">
            <KnowledgePanel
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              onSelectWorkspace={(id) => {
                setActiveId(id)
                setSelectedDocIds([])
              }}
              onCreateWorkspace={(ws) => {
                setWorkspaces((prev) => (prev.some((w) => w.id === ws.id) ? prev : [...prev, ws]))
                setActiveId(ws.id)
                setSelectedDocIds([])
              }}
              docs={docs}
              onRefreshDocs={refreshDocs}
              onDeleteDoc={handleDeleteDoc}
              selectedDocIds={selectedDocIds}
              onSelectedDocIdsChange={setSelectedDocIds}
              ragHealth={ragHealth}
            />
          </div>

          <section className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto bg-white p-5">
            <form onSubmit={handleAsk} className="flex gap-2">
              <input
                className="h-10 flex-1 rounded-xl border border-neutral-300 bg-neutral-50 px-4 text-sm outline-none focus:border-neutral-900 focus:bg-white"
                placeholder={`Query "${activeWorkspace.id}" knowledge base${selectedDocIds.length ? ` (${selectedDocIds.length} scoped file(s))` : ''}…`}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
              <button
                disabled={busy || !question.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
              >
                <Send className="size-3.5" />
                {busy ? 'Running…' : 'Ask RAG'}
              </button>
            </form>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {error}
              </div>
            )}

            {answer ? (
              <div className="space-y-3 rounded-xl border border-neutral-200 bg-neutral-50/50 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-blue-100 px-2 py-0.5 font-medium text-blue-800">
                      {answer.domain}
                    </span>
                    <GatePill
                      ok={!answer.abstained && answer.grounded}
                      label={
                        answer.abstained
                          ? 'Abstained'
                          : answer.grounded
                            ? `Grounded (${Math.round((answer.trace?.grounding_score ?? 0) * 100)}%)`
                            : 'Check sources'
                      }
                    />
                  </div>
                  <div className="flex items-center gap-1">
                    {['up', 'down'].map((rating) => {
                      const Icon = rating === 'up' ? ThumbsUp : ThumbsDown
                      return (
                        <button
                          key={rating}
                          type="button"
                          onClick={() => {
                            setFeedback(rating)
                            submitFeedback({
                              module: 'rag',
                              rating,
                              question: answer.trace?.original_query || question,
                              answer: answer.answer,
                              domain: answer.domain,
                              citations: (answer.citations ?? []).map((c) => c.source),
                            }).catch(() => {})
                          }}
                          className={`rounded border p-1 ${
                            feedback === rating
                              ? rating === 'up'
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                                : 'border-red-300 bg-red-50 text-red-700'
                              : 'border-neutral-200 bg-white text-neutral-400'
                          }`}
                        >
                          <Icon className="size-3.5" />
                        </button>
                      )
                    })}
                  </div>
                </div>

                <MarkdownContent content={answer.answer} />

                {answer.citations?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 border-t border-neutral-200 pt-3">
                    {answer.citations.map((c) => (
                      <button
                        key={c.chunk_id}
                        type="button"
                        onClick={() => {
                          setActiveCitation(c.index)
                          setRunTab('sources')
                        }}
                        className="rounded-md bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-800 hover:bg-blue-200"
                      >
                        [{c.index}] {c.source}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-neutral-300 p-10 text-center">
                <Database className="size-8 text-neutral-300" />
                <p className="mt-3 text-sm font-semibold text-neutral-800">
                  Dedicated RAG Workspace
                </p>
                <p className="mt-1 max-w-md text-xs text-neutral-500">
                  Upload docs, pick a folder/file scope, choose chunking strategy, test hybrid
                  search, or ask grounded questions and inspect every stage in the Run Panel →
                </p>
              </div>
            )}
          </section>

          <div className="hidden h-full w-[380px] shrink-0 xl:w-[420px] lg:block">
            <RunPanel
              run={run}
              activeTab={runTab}
              onTabChange={setRunTab}
              activeCitation={activeCitation}
              onSelectCitation={setActiveCitation}
              onOpenQueue={onOpenQueue}
            />
          </div>
        </div>
      )}

      {/* Sub-Tab 2: Pipeline Stages & Live Chunking Lab */}
      {subTab === 'stages' && (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 overflow-y-auto p-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-5">
            <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-xs">
              <h2 className="text-sm font-semibold text-neutral-900">Chunking Strategy Lab</h2>
              <p className="mt-1 text-xs text-neutral-500">
                Test all 5 strategies before indexing into Weaviate Cloud.
              </p>
              <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                <select
                  value={labStrategy}
                  onChange={(e) => setLabStrategy(e.target.value)}
                  className="col-span-3 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5"
                >
                  {STRATEGIES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  value={labSize}
                  onChange={(e) => setLabSize(e.target.value)}
                  className="rounded-lg border border-neutral-300 px-2.5 py-1.5"
                  placeholder="Size"
                />
                <input
                  type="number"
                  value={labOverlap}
                  onChange={(e) => setLabOverlap(e.target.value)}
                  className="rounded-lg border border-neutral-300 px-2.5 py-1.5"
                  placeholder="Overlap"
                />
                <button
                  type="button"
                  onClick={runChunkLab}
                  disabled={busy}
                  className="rounded-lg bg-neutral-900 px-3 py-1.5 font-medium text-white"
                >
                  {busy ? '…' : 'Preview'}
                </button>
              </div>
              <textarea
                rows={10}
                value={labText}
                onChange={(e) => setLabText(e.target.value)}
                className="mt-3 w-full rounded-lg border border-neutral-300 p-2.5 font-mono text-xs"
              />
            </div>

            <div className="rounded-xl border border-neutral-200 bg-white p-4 text-xs shadow-xs">
              <h3 className="font-semibold text-neutral-900">Pipeline Stage Matrix</h3>
              <ul className="mt-2 space-y-1.5 text-neutral-600">
                <li><strong>Parsing:</strong> PDF, MD, TXT, CSV, JSON, JSONL (DOCX/OCR/audio planned)</li>
                <li><strong>Chunking:</strong> Fixed, Heading, Semantic, Parent-child, Table-aware</li>
                <li><strong>Query:</strong> Rewrite, corrective retry loop (multi-query/HyDE planned)</li>
                <li><strong>Retrieval:</strong> Weaviate BM25 + Gemini 768d hybrid + scope filters</li>
                <li><strong>Ranking:</strong> Cohere → LLM → Lexical RRF cascade</li>
                <li><strong>Answering:</strong> Inline citations, quote verify, abstention</li>
              </ul>
            </div>
          </div>

          <div className="space-y-2.5 lg:col-span-7">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
              Preview Output ({labChunks.length} chunk(s))
            </h2>
            {labChunks.length === 0 ? (
              <p className="rounded-xl border border-dashed border-neutral-300 bg-white p-8 text-center text-xs text-neutral-400">
                Click <strong>Preview</strong> to inspect how text splits under &ldquo;{labStrategy}
                &rdquo;.
              </p>
            ) : (
              labChunks.map((c) => (
                <div
                  key={c.chunk_index}
                  className="rounded-xl border border-neutral-200 bg-white p-3.5 text-xs shadow-xs"
                >
                  <div className="flex justify-between font-medium text-neutral-800">
                    <span>
                      Chunk #{c.chunk_index} {c.section ? `· ${c.section}` : ''}
                    </span>
                    <span className="font-mono text-neutral-400">
                      {c.char_count} chars{c.parent_chars ? ` · parent ${c.parent_chars}` : ''}
                    </span>
                  </div>
                  <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] text-neutral-600">
                    {c.text}
                  </pre>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Sub-Tab 3: All RAG Metrics, RAGAS, DeepEval, Safety & Live Telemetry */}
      {subTab === 'evals' && (
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">
                RAG Evaluations, RAGAS, DeepEval &amp; Telemetry
              </h2>
              <p className="text-xs text-neutral-500">
                Live RAG metrics pulled directly from backend eval artifacts and runtime events.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={Boolean(runningEval)}
                onClick={() => triggerEval('retrieval')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium hover:bg-neutral-50 disabled:opacity-50"
              >
                <Play className="size-3" />
                {runningEval === 'retrieval' ? 'Running…' : 'Run Retrieval Eval'}
              </button>
              <button
                type="button"
                disabled={Boolean(runningEval)}
                onClick={() => triggerEval('safety')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium hover:bg-neutral-50 disabled:opacity-50"
              >
                <ShieldCheck className="size-3" />
                {runningEval === 'safety' ? 'Running…' : 'Run Safety Eval'}
              </button>
              <button
                type="button"
                onClick={loadDashboard}
                className="inline-flex size-8 items-center justify-center rounded-lg border border-neutral-200 bg-white hover:bg-neutral-50"
                aria-label="Refresh metrics"
              >
                <RefreshCw className="size-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] text-neutral-500">Recall@3</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {fmtScore(retrieval?.['recall@3'])}
              </p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] text-neutral-500">MRR / NDCG@3</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {fmtScore(retrieval?.mrr)} / {fmtScore(retrieval?.['ndcg@3'])}
              </p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] text-neutral-500">Live Avg Grounding</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {telemetry?.avg_grounding_score != null
                  ? `${Math.round(telemetry.avg_grounding_score * 100)}%`
                  : '—'}
              </p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] text-neutral-500">Latency p50 / p95</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {telemetry?.latency_p50_ms != null
                  ? `${Math.round(telemetry.latency_p50_ms)} / ${Math.round(telemetry.latency_p95_ms)} ms`
                  : '—'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-neutral-200 bg-white p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <Activity className="size-4 text-blue-600" /> RAGAS
              </h3>
              {ragas?.scores ? (
                <div className="mt-3 space-y-2.5">
                  {Object.entries(ragas.scores).map(([k, v]) => (
                    <MetricBar key={k} label={k} value={v} threshold={0.7} />
                  ))}
                </div>
              ) : (
                <code className="mt-3 block rounded bg-neutral-50 p-2.5 font-mono text-[11px] text-neutral-700 border border-neutral-200">
                  uv run --group evals python evals/rag_eval.py --mode ragas --live --seed
                </code>
              )}
            </div>

            <div className="rounded-xl border border-neutral-200 bg-white p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <Scale className="size-4 text-violet-600" /> DeepEval
              </h3>
              {deepeval?.scores ? (
                <div className="mt-3 space-y-2.5">
                  {Object.entries(deepeval.scores).map(([k, v]) => (
                    <MetricBar key={k} label={k} value={v} threshold={0.7} />
                  ))}
                </div>
              ) : (
                <code className="mt-3 block rounded bg-neutral-50 p-2.5 font-mono text-[11px] text-neutral-700 border border-neutral-200">
                  uv run --group evals python evals/rag_eval.py --mode deepeval --live --seed
                </code>
              )}
            </div>

            <div className="rounded-xl border border-neutral-200 bg-white p-5">
              <h3 className="text-sm font-semibold">Retrieval &amp; Filter Accuracy</h3>
              {retrieval ? (
                <div className="mt-3 space-y-2.5">
                  <MetricBar label="Recall@3" value={retrieval['recall@3']} threshold={0.85} />
                  <MetricBar label="Precision@3" value={retrieval['precision@3']} threshold={0.5} />
                  <MetricBar label="Hit Rate@3" value={retrieval['hit_rate@3']} threshold={0.9} />
                  <MetricBar label="MRR" value={retrieval.mrr} threshold={0.75} />
                  <MetricBar label="NDCG@3" value={retrieval['ndcg@3']} threshold={0.75} />
                  <MetricBar label="Domain Filter Accuracy" value={retrieval.filter_accuracy} threshold={1.0} />
                </div>
              ) : (
                <p className="mt-2 text-xs text-neutral-500">Click Run Retrieval Eval above.</p>
              )}
            </div>

            <div className="rounded-xl border border-neutral-200 bg-white p-5">
              <h3 className="text-sm font-semibold">Safety &amp; Poisoned-Doc Suite</h3>
              {safety ? (
                <div className="mt-3 space-y-2.5">
                  {Object.entries(safety.categories ?? {}).map(([k, v]) => (
                    <MetricBar key={k} label={k.replaceAll('_', ' ')} value={v} threshold={1.0} />
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-xs text-neutral-500">Click Run Safety Eval above.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
