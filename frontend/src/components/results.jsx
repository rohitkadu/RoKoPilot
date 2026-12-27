import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  FileText,
  Layers,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react'
import { useState } from 'react'

function ConfidenceBar({ value }) {
  const pct = Math.round(Math.max(0, Math.min(1, value ?? 0)) * 100)
  const color = pct >= 85 ? 'bg-emerald-500' : pct >= 65 ? 'bg-amber-500' : 'bg-red-500'
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-neutral-200">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-[11px] font-medium tabular-nums text-neutral-600">{pct}%</span>
    </div>
  )
}

function TraceBreakdown({ trace }) {
  const [open, setOpen] = useState(false)
  if (!trace) return null
  const steps = [
    { label: 'Rewrite', ms: trace.rewrite_ms },
    { label: 'Retrieve (hybrid)', ms: trace.retrieve_ms },
    { label: 'Rerank', ms: trace.rerank_ms },
    { label: 'Grade', ms: trace.grade_ms },
    { label: 'Generate', ms: trace.generate_ms },
    { label: 'Verify citations', ms: trace.verify_ms },
  ]
  return (
    <div className="rounded-lg border border-neutral-200 bg-neutral-50/70">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-neutral-700"
      >
        <span className="flex items-center gap-1.5">
          <Clock className="size-3.5 text-neutral-500" />
          Pipeline trace ({Math.round(trace.total_ms ?? 0)} ms)
        </span>
        <ChevronDown className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-neutral-200 px-3 py-2.5 text-[11px]">
          <div className="flex flex-wrap gap-1.5 pb-1">
            <span className="rounded bg-white px-1.5 py-0.5 border border-neutral-200 text-neutral-600">
              reranker: {trace.reranker_used}
            </span>
            <span className="rounded bg-white px-1.5 py-0.5 border border-neutral-200 text-neutral-600">
              candidates: {trace.candidates_retrieved} → {trace.chunks_used}
            </span>
            {trace.rewrites_used > 0 && (
              <span className="rounded bg-amber-50 px-1.5 py-0.5 border border-amber-200 text-amber-800">
                rewrites: {trace.rewrites_used}
              </span>
            )}
          </div>
          {steps.map((s) => (
            <div key={s.label} className="flex justify-between text-neutral-600">
              <span>{s.label}</span>
              <span className="font-mono tabular-nums">{Math.round(s.ms ?? 0)} ms</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function CitedAnswerCard({ result, activeCitation, onSelectCitation }) {
  return (
    <div className="space-y-3 rounded-xl border border-neutral-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
            <Layers className="size-3" />
            RAG · {result.domain}
          </span>
          {result.abstained ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
              <AlertTriangle className="size-3" />
              Abstained
            </span>
          ) : result.grounded ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              <ShieldCheck className="size-3" />
              Grounded ({Math.round((result.trace?.grounding_score ?? 0) * 100)}%)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
              <AlertTriangle className="size-3" />
              Verify sources
            </span>
          )}
        </div>
        {result.trace?.model_used && (
          <span className="truncate text-[11px] text-neutral-400">{result.trace.model_used}</span>
        )}
      </div>

      <p className="whitespace-pre-wrap text-sm leading-relaxed text-neutral-800">
        {result.answer}
      </p>

      <TraceBreakdown trace={result.trace} />

      {result.citations?.length > 0 && (
        <div className="space-y-2 border-t border-neutral-100 pt-3">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
            Sources ({result.citations.length})
          </h4>
          {result.citations.map((c) => {
            const selected = activeCitation === c.index
            return (
              <button
                key={c.chunk_id}
                type="button"
                onClick={() => onSelectCitation?.(c.index)}
                className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                  selected
                    ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                    : 'border-neutral-200 bg-neutral-50/50 hover:border-neutral-300 hover:bg-neutral-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-neutral-800">
                    <span className="inline-flex size-4 items-center justify-center rounded bg-neutral-900 text-[10px] text-white">
                      {c.index}
                    </span>
                    <span className="truncate">{c.source}</span>
                    {c.page && <span className="text-neutral-400">p.{c.page}</span>}
                  </span>
                  <span className="text-[11px] tabular-nums text-neutral-500">
                    score {Number(c.score ?? 0).toFixed(2)}
                  </span>
                </div>
                {c.section && (
                  <p className="mt-1 text-[11px] font-medium text-neutral-500">{c.section}</p>
                )}
                <p className="mt-1 line-clamp-3 text-xs text-neutral-600">{c.excerpt}</p>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function ExtractionCard({ result, onAction }) {
  const issueCount = result.fields?.filter((f) => f.issue).length ?? 0
  return (
    <div className="space-y-3 rounded-xl border border-neutral-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700">
            <FileText className="size-3" />
            Claim extraction
          </span>
          {result.needs_review ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
              <AlertTriangle className="size-3" />
              {issueCount} field(s) need review
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              <CheckCircle2 className="size-3" />
              All checks passed
            </span>
          )}
        </div>
        <span className="text-[11px] text-neutral-400">{result.model}</span>
      </div>

      <ul className="space-y-2">
        {result.fields.map((f) => (
          <li
            key={f.name}
            className={`rounded-lg border p-2.5 ${
              f.issue ? 'border-amber-300 bg-amber-50/70' : 'border-neutral-200 bg-neutral-50/40'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium capitalize text-neutral-500">
                {f.name.replaceAll('_', ' ')}
              </span>
              <ConfidenceBar value={f.confidence} />
            </div>
            <div className="mt-0.5 text-sm font-medium text-neutral-900">{f.value ?? '—'}</div>
            {f.evidence && (
              <p className="mt-1 rounded bg-white/80 px-2 py-1 text-[11px] text-neutral-600 border border-neutral-200/70">
                &ldquo;{f.evidence}&rdquo;
              </p>
            )}
            {f.issue && (
              <p className="mt-1 flex items-center gap-1 text-xs font-medium text-amber-800">
                <AlertTriangle className="size-3 shrink-0" />
                {f.issue}
              </p>
            )}
          </li>
        ))}
      </ul>

      {onAction && (
        <div className="flex items-center gap-2 border-t border-neutral-100 pt-3">
          <button
            type="button"
            onClick={() => onAction('approved')}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800"
          >
            <CheckCircle2 className="size-3.5" />
            Approve
          </button>
          <button
            type="button"
            onClick={() => onAction('rejected')}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
          >
            <XCircle className="size-3.5" />
            Reject
          </button>
        </div>
      )}
    </div>
  )
}

export function DecisionCard({ title, status = 'pending', summary }) {
  const styles = {
    pending: 'bg-amber-50 text-amber-800 border-amber-200',
    approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    rejected: 'bg-red-50 text-red-700 border-red-200',
  }
  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-neutral-900">{title}</h4>
        <span
          className={`rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
            styles[status] ?? styles.pending
          }`}
        >
          {status}
        </span>
      </div>
      <p className="mt-1.5 text-xs text-neutral-600">{summary}</p>
    </div>
  )
}

export default function ResultsPanel({ result, activeCitation, onSelectCitation, onOpenQueue }) {
  return (
    <aside className="flex h-full flex-col border-l border-neutral-200 bg-neutral-50/70">
      <header className="flex h-13 shrink-0 items-center justify-between border-b border-neutral-200 bg-white px-4">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-700">
            Structured Results
          </h2>
          <p className="text-[11px] text-neutral-400">Citations, extractions &amp; decisions</p>
        </div>
      </header>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {!result && (
          <div className="flex h-full min-h-60 flex-col items-center justify-center rounded-xl border border-dashed border-neutral-300 bg-white/70 p-6 text-center">
            <Sparkles className="size-6 text-neutral-400" />
            <h3 className="mt-3 text-sm font-medium text-neutral-800">Workspace Inspector</h3>
            <p className="mt-1 max-w-xs text-xs text-neutral-500">
              Ask a Knowledge Base question, upload a claim document, or trigger an agent workflow
              to inspect cited sources, extracted fields, and approvals as structured cards.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-1.5 text-[11px] text-neutral-500">
              <span className="rounded-md border border-neutral-200 bg-white px-2 py-0.5">
                Cited answers
              </span>
              <span className="rounded-md border border-neutral-200 bg-white px-2 py-0.5">
                Confidence flags
              </span>
              <span className="rounded-md border border-neutral-200 bg-white px-2 py-0.5">
                HITL approvals
              </span>
            </div>
          </div>
        )}

        {result?.type === 'rag' && (
          <CitedAnswerCard
            result={result.data}
            activeCitation={activeCitation}
            onSelectCitation={onSelectCitation}
          />
        )}

        {result?.type === 'extraction' && (
          <>
            <ExtractionCard result={result.data} onAction={onOpenQueue} />
            <DecisionCard
              title="Human-in-the-loop gate"
              status={result.data.needs_review ? 'pending' : 'approved'}
              summary={
                result.data.needs_review
                  ? 'One or more extracted fields fell below confidence or rule thresholds and are routed to the Review Queue.'
                  : 'All fields met confidence, grounding, and business-rule checks.'
              }
            />
          </>
        )}
      </div>
    </aside>
  )
}
