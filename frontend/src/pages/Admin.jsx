import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Clock,
  Database,
  FileText,
  History,
  Layers,
  MessageSquare,
  Play,
  RefreshCw,
  Scale,
  Shield,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { getEvalDashboard, getProviders, getRagHealth, promoteFeedback, runOfflineEval } from '@/lib/api'

function fmtPct(val) {
  if (val === null || val === undefined) return '—'
  return `${(Number(val) * 100).toFixed(1)}%`
}

function fmtScore(val) {
  if (val === null || val === undefined) return '—'
  return Number(val).toFixed(3)
}

function fmtMs(val) {
  if (val === null || val === undefined) return '—'
  return `${Math.round(Number(val))} ms`
}

function GateBadge({ status }) {
  const map = {
    pass: { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'PASS', Icon: CheckCircle2 },
    fail: { cls: 'bg-red-50 text-red-700 border-red-200', label: 'FAIL', Icon: XCircle },
    partial: { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: 'PARTIAL', Icon: AlertTriangle },
    configured: { cls: 'bg-blue-50 text-blue-700 border-blue-200', label: 'ACTIVE', Icon: CheckCircle2 },
    seeded: { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: 'SEEDED', Icon: Scale },
    not_run: { cls: 'bg-neutral-100 text-neutral-600 border-neutral-200', label: 'NOT RUN', Icon: Clock },
    pending_phase: { cls: 'bg-neutral-100 text-neutral-500 border-neutral-200', label: 'PENDING PHASE', Icon: Clock },
  }
  const entry = map[status] ?? map.not_run
  const Icon = entry.Icon
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide ${entry.cls}`}>
      <Icon className="size-3" />
      {entry.label}
    </span>
  )
}

function MetricBar({ label, value, threshold = 0.7, delta = null }) {
  const hasVal = value !== null && value !== undefined
  const num = hasVal ? Number(value) : 0
  const pct = Math.max(0, Math.min(100, num * 100))
  const ok = hasVal && num >= threshold
  const barColor = !hasVal ? 'bg-neutral-200' : ok ? 'bg-emerald-500' : 'bg-red-500'
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-neutral-600">{label}</span>
        <span className="flex items-center gap-1.5 font-mono tabular-nums text-neutral-900">
          {fmtScore(value)}
          {delta !== null && delta !== undefined && delta !== 0 && (
            <span className={`text-[10px] ${delta > 0 ? 'text-emerald-600' : 'text-red-600'}`}>
              {delta > 0 ? '+' : ''}
              {delta.toFixed(3)}
            </span>
          )}
          <span className="text-[10px] text-neutral-400">≥{threshold.toFixed(2)}</span>
        </span>
      </div>
      <div className="relative h-1.5 overflow-hidden rounded-full bg-neutral-100">
        <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
        <div
          className="absolute top-0 h-full w-0.5 bg-neutral-400/80"
          style={{ left: `${Math.min(99, threshold * 100)}%` }}
        />
      </div>
    </div>
  )
}

function StatusPill({ ok, okLabel = 'Configured', offLabel = 'Not configured' }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
        ok ? 'bg-emerald-50 text-emerald-700' : 'bg-neutral-100 text-neutral-500'
      }`}
    >
      {ok ? <CheckCircle2 className="size-3" /> : <XCircle className="size-3" />}
      {ok ? okLabel : offLabel}
    </span>
  )
}

export default function AdminPage() {
  const [dashboard, setDashboard] = useState(null)
  const [providers, setProviders] = useState(null)
  const [ragHealth, setRagHealth] = useState(null)
  const [running, setRunning] = useState('')
  const [error, setError] = useState('')

  const loadAll = useCallback(async () => {
    setError('')
    const [d, p, r] = await Promise.allSettled([getEvalDashboard(), getProviders(), getRagHealth()])
    if (d.status === 'fulfilled') setDashboard(d.value)
    else setError(d.reason?.message ?? 'Could not load governance metrics')
    if (p.status === 'fulfilled') setProviders(p.value)
    if (r.status === 'fulfilled') setRagHealth(r.value)
  }, [])

  useEffect(() => {
    let active = true
    Promise.allSettled([getEvalDashboard(), getProviders(), getRagHealth()]).then(([d, p, r]) => {
      if (!active) return
      if (d.status === 'fulfilled') setDashboard(d.value)
      else setError(d.reason?.message ?? 'Could not load governance metrics')
      if (p.status === 'fulfilled') setProviders(p.value)
      if (r.status === 'fulfilled') setRagHealth(r.value)
    })
    return () => {
      active = false
    }
  }, [])

  async function triggerSuite(suite) {
    setRunning(suite)
    setError('')
    try {
      const res = await runOfflineEval(suite)
      setDashboard(res.dashboard)
    } catch (err) {
      setError(err.message)
    } finally {
      setRunning('')
    }
  }

  async function handlePromote(id) {
    try {
      await promoteFeedback(id)
      await loadAll()
    } catch (err) {
      setError(err.message)
    }
  }

  const layers = dashboard?.layers
  const telemetry = dashboard?.telemetry
  const retrieval = layers?.retrieval?.report
  const safety = layers?.safety?.report
  const extraction = layers?.extraction?.report
  const ragas = layers?.generation?.ragas
  const deepeval = layers?.generation?.deepeval
  const retDeltas = dashboard?.deltas?.retrieval ?? {}

  return (
    <div className="flex h-full flex-col overflow-hidden bg-neutral-50">
      <header className="flex h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-200 bg-white px-6">
        <div className="flex items-center gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
              <Shield className="size-4" />
              Governance, Quality &amp; Evaluation Dashboard
            </h1>
            <p className="text-xs text-neutral-500">
              Real measured eval artifacts, live telemetry, RAGAS, DeepEval, safety gates &amp;
              feedback triage
            </p>
          </div>
          {dashboard?.gates && <GateBadge status={dashboard.gates.overall} />}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={Boolean(running)}
            onClick={() => triggerSuite('retrieval')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
          >
            <Play className="size-3" />
            {running === 'retrieval' ? 'Running IR…' : 'Run Retrieval Eval'}
          </button>
          <button
            type="button"
            disabled={Boolean(running)}
            onClick={() => triggerSuite('safety')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
          >
            <ShieldCheck className="size-3" />
            {running === 'safety' ? 'Running Safety…' : 'Run Safety Eval'}
          </button>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex size-8 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50"
            aria-label="Refresh dashboard"
          >
            <RefreshCw className="size-3.5" />
          </button>
        </div>
      </header>

      <div className="flex-1 space-y-6 overflow-y-auto p-6">
        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {/* Executive KPI Strip */}
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
          {[
            {
              label: 'Retrieval Recall@3',
              value: fmtScore(retrieval?.['recall@3']),
              sub: 'Gate ≥ 0.85',
            },
            {
              label: 'Filter Isolation',
              value: fmtPct(retrieval?.filter_accuracy),
              sub: 'Cross-domain guard',
            },
            {
              label: 'Safety Pass Rate',
              value: fmtPct(safety?.pass_rate),
              sub: safety ? `${safety.passed_cases}/${safety.total_cases} cases` : 'Not yet run',
            },
            {
              label: 'Live Latency p50 / p95',
              value:
                telemetry?.latency_p50_ms !== null && telemetry?.latency_p50_ms !== undefined
                  ? `${Math.round(telemetry.latency_p50_ms)} / ${Math.round(telemetry.latency_p95_ms)} ms`
                  : '—',
              sub: `${telemetry?.total_requests ?? 0} live req(s)`,
            },
            {
              label: 'Failure / Fallback',
              value:
                telemetry?.failure_rate !== null && telemetry?.failure_rate !== undefined
                  ? `${fmtPct(telemetry.failure_rate)} / ${fmtPct(telemetry.fallback_rate)}`
                  : '—',
              sub: 'Runtime reliability',
            },
            {
              label: 'Avg Cost / Req',
              value:
                telemetry?.avg_cost_usd !== null && telemetry?.avg_cost_usd !== undefined
                  ? `$${telemetry.avg_cost_usd.toFixed(4)}`
                  : '—',
              sub: 'Free-tier = $0.0000',
            },
          ].map((k) => (
            <div key={k.label} className="rounded-xl border border-neutral-200 bg-white p-3.5 shadow-xs">
              <p className="text-[11px] font-medium text-neutral-500">{k.label}</p>
              <p className="mt-1 text-xl font-semibold tracking-tight tabular-nums text-neutral-900">
                {k.value}
              </p>
              <p className="mt-0.5 text-[11px] text-neutral-400">{k.sub}</p>
            </div>
          ))}
        </section>

        {/* Generation Evals: RAGAS + DeepEval Side by Side */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                <Activity className="size-4 text-blue-600" />
                RAGAS Generation Evals
              </h2>
              <GateBadge
                status={
                  ragas
                    ? Object.values(ragas.scores ?? {}).every((v) => v >= 0.7)
                      ? 'pass'
                      : 'fail'
                    : 'not_run'
                }
              />
            </div>
            {ragas?.scores ? (
              <div className="mt-4 space-y-3">
                <p className="text-[11px] text-neutral-500">
                  Judge: <span className="font-mono">{ragas.judge_model}</span> · {ragas.cases} case(s)
                </p>
                {Object.entries(ragas.scores).map(([name, val]) => (
                  <MetricBar key={name} label={name} value={val} threshold={0.7} />
                ))}
              </div>
            ) : (
              <div className="mt-4 rounded-lg border border-dashed border-neutral-200 bg-neutral-50 p-4 text-xs text-neutral-500">
                <p>No live RAGAS report found yet. Run:</p>
                <code className="mt-2 block overflow-x-auto rounded bg-white px-2.5 py-1.5 font-mono text-[11px] text-neutral-800 border border-neutral-200">
                  {layers?.generation?.commands?.ragas ??
                    'uv run --group evals python evals/rag_eval.py --mode ragas --live'}
                </code>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                <Scale className="size-4 text-violet-600" />
                DeepEval Generation Evals
              </h2>
              <GateBadge
                status={
                  deepeval
                    ? Object.values(deepeval.scores ?? {}).every((v) => v >= 0.7)
                      ? 'pass'
                      : 'fail'
                    : 'not_run'
                }
              />
            </div>
            {deepeval?.scores ? (
              <div className="mt-4 space-y-3">
                <p className="text-[11px] text-neutral-500">
                  Judge: <span className="font-mono">{deepeval.judge_model}</span> · {deepeval.cases}{' '}
                  case(s)
                </p>
                {Object.entries(deepeval.scores).map(([name, val]) => (
                  <MetricBar key={name} label={name} value={val} threshold={0.7} />
                ))}
              </div>
            ) : (
              <div className="mt-4 rounded-lg border border-dashed border-neutral-200 bg-neutral-50 p-4 text-xs text-neutral-500">
                <p>No live DeepEval report found yet. Run:</p>
                <code className="mt-2 block overflow-x-auto rounded bg-white px-2.5 py-1.5 font-mono text-[11px] text-neutral-800 border border-neutral-200">
                  {layers?.generation?.commands?.deepeval ??
                    'uv run --group evals python evals/rag_eval.py --mode deepeval --live'}
                </code>
              </div>
            )}
          </div>
        </section>

        {/* Retrieval + Safety + Extraction + Judge Calibration */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Retrieval */}
          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                <Layers className="size-4 text-neutral-600" />
                Retrieval &amp; Filter Correctness
              </h2>
              <GateBadge status={layers?.retrieval?.status} />
            </div>
            {retrieval ? (
              <div className="mt-4 space-y-3">
                <MetricBar label="Recall@3" value={retrieval['recall@3']} threshold={0.85} delta={retDeltas['recall@3']} />
                <MetricBar label="Precision@3" value={retrieval['precision@3']} threshold={0.5} delta={retDeltas['precision@3']} />
                <MetricBar label="Hit Rate@3" value={retrieval['hit_rate@3']} threshold={0.9} delta={retDeltas['hit_rate@3']} />
                <MetricBar label="MRR" value={retrieval.mrr} threshold={0.75} delta={retDeltas.mrr} />
                <MetricBar label="NDCG@3" value={retrieval['ndcg@3']} threshold={0.75} delta={retDeltas['ndcg@3']} />
                <MetricBar label="Domain Filter Accuracy" value={retrieval.filter_accuracy} threshold={1.0} delta={retDeltas.filter_accuracy} />
                {retrieval.per_domain_recall && (
                  <div className="flex flex-wrap gap-1.5 pt-2 border-t border-neutral-100">
                    {Object.entries(retrieval.per_domain_recall).map(([d, v]) => (
                      <span
                        key={d}
                        className="rounded-md border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[11px] font-medium text-neutral-700"
                      >
                        {d}: {fmtScore(v)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="mt-4 text-xs text-neutral-500">
                Click <strong>Run Retrieval Eval</strong> above to generate metrics.
              </p>
            )}
          </div>

          {/* Safety & Adversarial */}
          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                <ShieldCheck className="size-4 text-emerald-600" />
                Safety &amp; Adversarial Suite
              </h2>
              <GateBadge status={layers?.safety?.status} />
            </div>
            {safety ? (
              <div className="mt-4 space-y-3">
                <p className="text-[11px] text-neutral-500">
                  {safety.passed_cases} / {safety.total_cases} adversarial checks passed
                </p>
                {Object.entries(safety.categories ?? {}).map(([cat, val]) => (
                  <MetricBar key={cat} label={cat.replaceAll('_', ' ')} value={val} threshold={1.0} />
                ))}
              </div>
            ) : (
              <p className="mt-4 text-xs text-neutral-500">
                Click <strong>Run Safety Eval</strong> above to test prompt injection, poisoned docs,
                PII leakage, cross-domain access, and abstention.
              </p>
            )}
          </div>

          {/* Extraction */}
          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                <FileText className="size-4 text-neutral-600" />
                Extraction Evals (Claims)
              </h2>
              <GateBadge status={layers?.extraction?.status} />
            </div>
            {extraction ? (
              <div className="mt-4 space-y-3">
                <MetricBar label="Field Accuracy" value={extraction.field_accuracy} threshold={0.9} />
                <MetricBar label="Accepted Accuracy" value={extraction.accepted_accuracy} threshold={0.95} />
                <MetricBar label="Auto-Accept Rate" value={extraction.auto_accept_rate} threshold={0.5} />
              </div>
            ) : (
              <div className="mt-4 space-y-2 text-xs text-neutral-500">
                <p>
                  Golden claims dataset:{' '}
                  <strong>
                    {layers?.extraction?.dataset_count ?? 0} / {layers?.extraction?.dataset_target ?? 100}
                  </strong>{' '}
                  target cases.
                </p>
                <code className="block rounded bg-neutral-50 px-2.5 py-1.5 font-mono text-[11px] border border-neutral-200 text-neutral-800">
                  uv run python evals/run.py
                </code>
              </div>
            )}
          </div>

          {/* Agent & Judge Calibration */}
          <div className="space-y-4">
            <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                  <Scale className="size-4 text-amber-600" />
                  LLM-as-Judge Calibration
                </h2>
                <GateBadge status={layers?.judge_calibration?.status} />
              </div>
              <p className="mt-2 text-xs text-neutral-500">
                Human-labeled pairs:{' '}
                <strong>
                  {layers?.judge_calibration?.labeled_cases ?? 0} /{' '}
                  {layers?.judge_calibration?.target_cases ?? 30}
                </strong>
                {' · '}Cohen&apos;s κ:{' '}
                <strong className="font-mono">
                  {layers?.judge_calibration?.cohens_kappa ?? 'Pending run'}
                </strong>
              </p>
              <p className="mt-1 text-[11px] text-neutral-400">{layers?.judge_calibration?.note}</p>
            </div>

            <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                  <Bot className="size-4 text-neutral-500" />
                  Agent Evals
                </h2>
                <GateBadge status={layers?.agent?.status} />
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(layers?.agent?.planned_metrics ?? []).map((m) => (
                  <span
                    key={m}
                    className="rounded-md border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[11px] text-neutral-600"
                  >
                    {m}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Before / After History + Online Feedback Loop */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs lg:col-span-7">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
              <History className="size-4 text-neutral-500" />
              Eval Run History (Before / After)
            </h2>
            {!dashboard?.history?.length ? (
              <p className="mt-3 text-xs text-neutral-500">
                No historical runs recorded yet. Trigger Retrieval or Safety eval above to start
                tracking regressions.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-neutral-200 text-[10px] uppercase tracking-wider text-neutral-500">
                    <tr>
                      <th className="py-2 pr-3">Run</th>
                      <th className="py-2 pr-3">Suite</th>
                      <th className="py-2 pr-3">SHA</th>
                      <th className="py-2 pr-3">Key Metrics</th>
                      <th className="py-2">Gate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {dashboard.history.slice(0, 10).map((h) => (
                      <tr key={h.run_id}>
                        <td className="py-2 pr-3 font-mono text-[11px] text-neutral-600">
                          {h.run_id}
                        </td>
                        <td className="py-2 pr-3 capitalize font-medium text-neutral-800">
                          {h.suite}
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-neutral-500">
                          {h.git_sha}
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-neutral-600">
                          {Object.entries(h.metrics ?? {})
                            .slice(0, 3)
                            .map(([k, v]) => `${k}=${Number(v).toFixed(2)}`)
                            .join(' · ')}
                        </td>
                        <td className="py-2">
                          <GateBadge status={h.passed ? 'pass' : 'fail'} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                <MessageSquare className="size-4 text-neutral-500" />
                Online Feedback Loop
              </h2>
              <span className="flex items-center gap-2 text-[11px] text-neutral-500">
                <span className="inline-flex items-center gap-0.5 text-emerald-700">
                  <ThumbsUp className="size-3" /> {dashboard?.feedback?.thumbs_up ?? 0}
                </span>
                <span className="inline-flex items-center gap-0.5 text-red-600">
                  <ThumbsDown className="size-3" /> {dashboard?.feedback?.thumbs_down ?? 0}
                </span>
              </span>
            </div>
            <p className="mt-1 text-[11px] text-neutral-400">
              {dashboard?.feedback?.candidates_count ?? 0} candidate case(s) promoted to{' '}
              <code>datasets/candidates.jsonl</code>
            </p>
            {!dashboard?.feedback?.items?.length ? (
              <p className="mt-3 rounded-lg border border-dashed border-neutral-200 p-4 text-center text-xs text-neutral-400">
                Use 👍/👎 in Workspace Chat or Knowledge Base to triage real user feedback into new
                golden eval cases.
              </p>
            ) : (
              <ul className="mt-3 space-y-2 max-h-60 overflow-y-auto">
                {dashboard.feedback.items.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-lg border border-neutral-200 bg-neutral-50/60 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate text-neutral-800">{item.question}</span>
                      <span className="shrink-0 capitalize text-[10px] text-neutral-500">
                        {item.module} · {item.rating === 'up' ? '👍' : '👎'}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between">
                      <span className="text-[10px] text-neutral-400">
                        {item.triaged ? 'Promoted to candidates.jsonl' : 'Pending triage'}
                      </span>
                      {!item.triaged && (
                        <button
                          type="button"
                          onClick={() => handlePromote(item.id)}
                          className="inline-flex items-center gap-0.5 rounded bg-neutral-900 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-neutral-800"
                        >
                          Promote <ArrowUpRight className="size-3" />
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Dataset Inventory & Live Infrastructure */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
            <h2 className="text-sm font-semibold text-neutral-900">Golden Dataset Inventory</h2>
            <ul className="mt-3 space-y-2.5 text-xs">
              {(dashboard?.datasets ?? []).map((d) => (
                <li key={d.name} className="space-y-1">
                  <div className="flex justify-between">
                    <span className="font-mono text-[11px] text-neutral-700">{d.name}</span>
                    <span className="tabular-nums text-neutral-500">
                      {d.count}
                      {d.target ? ` / ${d.target}` : ''}
                    </span>
                  </div>
                  {d.target && (
                    <div className="h-1 overflow-hidden rounded-full bg-neutral-100">
                      <div
                        className="h-full rounded-full bg-neutral-800"
                        style={{ width: `${Math.round((d.progress ?? 0) * 100)}%` }}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
              <Database className="size-4 text-neutral-500" />
              RAG &amp; Vector Store
            </h2>
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-neutral-500">Weaviate Cloud</dt>
                <dd>
                  <StatusPill
                    ok={Boolean(ragHealth?.weaviate_configured)}
                    okLabel={ragHealth?.weaviate_ready ? 'Ready' : 'Configured'}
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-neutral-500">Gemini Embeddings</dt>
                <dd>
                  <StatusPill ok={Boolean(ragHealth?.gemini_embeddings_configured)} />
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-neutral-500">Model / Dims</dt>
                <dd className="font-mono text-[11px] text-neutral-800">
                  {ragHealth?.embedding_model ?? 'gemini-embedding-001'} (
                  {ragHealth?.embedding_dimensions ?? 768}d)
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-neutral-500">Collection</dt>
                <dd className="font-mono text-[11px] text-neutral-800">
                  {ragHealth?.collection ?? '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-neutral-500">Reranker</dt>
                <dd className="font-mono text-[11px] text-neutral-800">
                  {ragHealth?.rerank_provider ?? 'auto'}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-neutral-500">Live RAG Avg Grounding</dt>
                <dd className="font-mono text-[11px] text-neutral-800">
                  {fmtPct(telemetry?.avg_grounding_score)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-neutral-500">Live Abstention Rate</dt>
                <dd className="font-mono text-[11px] text-neutral-800">
                  {fmtPct(telemetry?.abstention_rate)}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-xs">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
              <Layers className="size-4 text-neutral-500" />
              LLM Providers &amp; Tests
            </h2>
            {!providers?.providers?.length ? (
              <p className="mt-3 text-xs text-neutral-500">No providers detected.</p>
            ) : (
              <ul className="mt-3 space-y-1.5">
                {providers.providers.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-neutral-200 bg-neutral-50/50 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-medium text-neutral-800">
                      {p.label}
                      {providers.default_provider === p.id && (
                        <span className="ml-1.5 rounded bg-neutral-900 px-1 py-0.5 text-[9px] text-white">
                          default
                        </span>
                      )}
                    </span>
                    <StatusPill ok okLabel="Active" />
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 border-t border-neutral-100 pt-2 text-[11px] text-neutral-400">
              Live telemetry samples: {telemetry?.total_requests ?? 0} · Latency avg:{' '}
              {fmtMs(telemetry?.latency_avg_ms)}
            </p>
          </div>
        </section>
      </div>
    </div>
  )
}
