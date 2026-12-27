import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  Coins,
  Download,
  FileText,
  HelpCircle,
  Package,
  SkipForward,
  Wrench,
  XCircle,
} from 'lucide-react'
import { useState } from 'react'
import { ExtractionCard } from '@/components/results'

const TABS = [
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'sources', label: 'Sources', icon: BookOpen },
  { id: 'tools', label: 'Tools', icon: Wrench },
  { id: 'why', label: 'Why', icon: HelpCircle },
  { id: 'cost', label: 'Cost', icon: Coins },
  { id: 'artifacts', label: 'Artifacts', icon: Package },
]

function StepIcon({ status }) {
  if (status === 'ok') return <CheckCircle2 className="size-3.5 text-emerald-600" />
  if (status === 'retry') return <Clock className="size-3.5 text-amber-600" />
  if (status === 'abstained') return <AlertTriangle className="size-3.5 text-amber-600" />
  if (status === 'skipped') return <SkipForward className="size-3.5 text-neutral-400" />
  return <XCircle className="size-3.5 text-red-600" />
}

function downloadFile(name, content, type = 'application/json') {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

export default function RunPanel({
  run,
  activeTab,
  onTabChange,
  activeCitation,
  onSelectCitation,
  onOpenQueue,
}) {
  const [localTab, setLocalTab] = useState('activity')
  const tab = activeTab ?? localTab
  const setTab = onTabChange ?? setLocalTab

  const trace = run?.type === 'rag' ? run.data?.trace : null
  const toolCalls = trace?.tool_calls ?? run?.toolCalls ?? []
  const citations = run?.type === 'rag' ? run.data?.citations ?? [] : []
  const artifacts = run?.artifacts ?? []

  return (
    <aside className="flex h-full flex-col border-l border-neutral-200 bg-neutral-50/80">
      <header className="shrink-0 border-b border-neutral-200 bg-white px-3 pt-2.5">
        <div className="mb-2 flex items-center justify-between px-1">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-600">
            Run Panel
          </h2>
          {trace && (
            <span className="font-mono text-[10px] tabular-nums text-neutral-400">
              {Math.round(trace.total_ms ?? 0)} ms
            </span>
          )}
        </div>
        <div className="grid grid-cols-6 gap-0.5">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`flex flex-col items-center gap-0.5 border-b-2 px-1 py-1.5 text-[10px] font-medium transition-colors ${
                tab === id
                  ? 'border-neutral-900 text-neutral-900'
                  : 'border-transparent text-neutral-400 hover:text-neutral-700'
              }`}
            >
              <Icon className="size-3.5" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
      </header>

      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {!run && (
          <div className="flex h-full min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-neutral-300 bg-white/70 p-6 text-center">
            <Activity className="size-6 text-neutral-300" />
            <p className="mt-2.5 text-xs font-semibold text-neutral-700">
              Evidence &amp; Execution Inspector
            </p>
            <p className="mt-1 text-[11px] text-neutral-500">
              Every explanation here comes strictly from recorded events, retrieved passages, and
              verification checks—never from the model describing its own reasoning.
            </p>
          </div>
        )}

        {/* Activity */}
        {run && tab === 'activity' && (
          <div className="space-y-2">
            {toolCalls.length === 0 ? (
              <div className="rounded-xl border border-neutral-200 bg-white p-4 text-xs text-neutral-500">
                Direct {run.type} run completed
                {run.latencyMs ? ` in ${Math.round(run.latencyMs)} ms` : ''}.
              </div>
            ) : (
              toolCalls.map((step, i) => (
                <div
                  key={`${step.name}-${i}`}
                  className="rounded-xl border border-neutral-200 bg-white p-3 shadow-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-xs font-medium text-neutral-900">
                      <StepIcon status={step.status} />
                      {step.name}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-neutral-400">
                      {Math.round(step.duration_ms ?? 0)} ms
                    </span>
                  </div>
                  <p className="mt-1 truncate text-[11px] text-neutral-500">
                    {step.output_summary || step.input_summary}
                  </p>
                </div>
              ))
            )}
          </div>
        )}

        {/* Sources */}
        {run && tab === 'sources' && (
          <div className="space-y-2">
            {citations.length === 0 ? (
              <div className="space-y-2.5">
                <p className="rounded-xl border border-dashed border-neutral-200 bg-white p-4 text-center text-xs text-neutral-500">
                  {run.type === 'chat'
                    ? 'Direct model reply — no external RAG documents or web sources were retrieved.'
                    : 'No cited passages for this run.'}
                </p>
                {run.meta?.memory_items?.length > 0 && (
                  <div className="rounded-xl border border-neutral-200 bg-white p-3 text-xs">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
                      Active user memory ({run.meta.memory_items.length})
                    </p>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] text-neutral-600">
                      {run.meta.memory_items.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              citations.map((c) => {
                const selected = activeCitation === c.index
                return (
                  <button
                    key={c.chunk_id}
                    type="button"
                    onClick={() => onSelectCitation?.(c.index)}
                    className={`w-full rounded-xl border p-3 text-left transition-colors ${
                      selected
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                        : 'border-neutral-200 bg-white hover:border-neutral-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex min-w-0 items-center gap-1.5 font-medium text-neutral-900">
                        <span className="inline-flex size-4 shrink-0 items-center justify-center rounded bg-neutral-900 text-[10px] text-white">
                          {c.index}
                        </span>
                        <span className="truncate">{c.source}</span>
                        {c.page && <span className="text-neutral-400">p.{c.page}</span>}
                      </span>
                      <span className="font-mono text-[10px] text-neutral-500">
                        {Number(c.score ?? 0).toFixed(2)}
                      </span>
                    </div>
                    {c.section && (
                      <p className="mt-1 text-[10px] font-medium uppercase tracking-wide text-neutral-400">
                        {c.section}
                      </p>
                    )}
                    <p className="mt-1.5 text-xs leading-relaxed text-neutral-700">
                      <mark className="rounded bg-amber-100/80 px-0.5 text-neutral-900">
                        {c.excerpt}
                      </mark>
                    </p>
                  </button>
                )
              })
            )}
          </div>
        )}

        {/* Tools */}
        {run && tab === 'tools' && (
          <div className="space-y-2">
            {toolCalls.length === 0 ? (
              <p className="rounded-xl border border-dashed border-neutral-200 bg-white p-4 text-center text-xs text-neutral-400">
                No tool calls recorded for this run.
              </p>
            ) : (
              toolCalls.map((t, i) => (
                <div
                  key={`${t.name}-${i}`}
                  className="space-y-1.5 rounded-xl border border-neutral-200 bg-white p-3 text-[11px]"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-neutral-800">{t.name}</span>
                    <span className="rounded bg-neutral-100 px-1.5 py-0.5 capitalize text-neutral-600">
                      {t.status}
                    </span>
                  </div>
                  <div className="rounded bg-neutral-50 p-2 font-mono text-[10px] text-neutral-600">
                    <div>in: {t.input_summary || '—'}</div>
                    <div>out: {t.output_summary || '—'}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Why */}
        {run && tab === 'why' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-neutral-200 bg-white p-3.5 space-y-2">
              <div className="flex justify-between">
                <span className="text-neutral-500">Route chosen</span>
                <span className="font-mono font-semibold text-neutral-900">
                  {trace?.route_chosen ?? run.meta?.route_chosen ?? run.type}
                </span>
              </div>
              {run.meta?.history_turns != null && (
                <div className="flex justify-between">
                  <span className="text-neutral-500">History turns sent</span>
                  <span className="font-mono text-neutral-800">{run.meta.history_turns}</span>
                </div>
              )}
              {run.meta?.max_output_tokens != null && (
                <div className="flex justify-between">
                  <span className="text-neutral-500">Max output tokens</span>
                  <span className="font-mono text-neutral-800">{run.meta.max_output_tokens}</span>
                </div>
              )}
              {trace && (
                <>
                  <div className="flex justify-between">
                    <span className="text-neutral-500">Grounding score</span>
                    <span className="font-mono font-semibold text-neutral-900">
                      {Math.round((trace.grounding_score ?? 0) * 100)}%
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-500">Rewrites used</span>
                    <span className="font-mono text-neutral-800">{trace.rewrites_used}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-500">Candidates → Used</span>
                    <span className="font-mono text-neutral-800">
                      {trace.candidates_retrieved} → {trace.chunks_used}
                    </span>
                  </div>
                </>
              )}
            </div>

            {run.meta?.system_prompt && (
              <div className="rounded-xl border border-neutral-200 bg-white p-3.5">
                <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
                  System prompt used
                </h4>
                <pre className="whitespace-pre-wrap rounded bg-neutral-50 p-2 font-mono text-[11px] leading-relaxed text-neutral-700 border border-neutral-200">
                  {run.meta.system_prompt}
                </pre>
              </div>
            )}

            {(trace?.rules_applied?.length > 0 || run.meta?.rules_applied?.length > 0) && (
              <div className="rounded-xl border border-neutral-200 bg-white p-3.5">
                <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
                  Rules applied
                </h4>
                <div className="flex flex-wrap gap-1">
                  {(trace?.rules_applied ?? run.meta?.rules_applied ?? []).map((r) => (
                    <span
                      key={r}
                      className="rounded border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 font-mono text-[10px] text-neutral-700"
                    >
                      {r}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {trace?.abstain_reason && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900">
                <p className="font-semibold">Reason for abstaining</p>
                <p className="mt-1 text-[11px]">{trace.abstain_reason}</p>
              </div>
            )}

            {trace?.warnings?.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-[11px] text-amber-900">
                <p className="font-semibold">Signals &amp; warnings</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {trace.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Cost */}
        {run && tab === 'cost' && (
          <div className="rounded-xl border border-neutral-200 bg-white p-4 space-y-2.5 text-xs">
            <div className="flex justify-between">
              <span className="text-neutral-500">Model</span>
              <span className="font-mono text-neutral-900">
                {trace?.model_used ?? run.model ?? run.meta?.model ?? '—'}
              </span>
            </div>
            {run.usage?.prompt_tokens != null && (
              <div className="flex justify-between">
                <span className="text-neutral-500">
                  Prompt tokens {run.usage.estimated ? '(est.)' : ''}
                </span>
                <span className="font-mono tabular-nums text-neutral-900">
                  {run.usage.prompt_tokens}
                </span>
              </div>
            )}
            {run.usage?.completion_tokens != null && (
              <div className="flex justify-between">
                <span className="text-neutral-500">
                  Completion tokens {run.usage.estimated ? '(est.)' : ''}
                </span>
                <span className="font-mono tabular-nums text-neutral-900">
                  {run.usage.completion_tokens}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-neutral-500">Total tokens (est.)</span>
              <span className="font-mono tabular-nums text-neutral-900">
                {run.usage?.total_tokens ?? trace?.estimated_tokens ?? '—'}
              </span>
            </div>
            {run.usage?.ttft_ms != null && (
              <div className="flex justify-between">
                <span className="text-neutral-500">Time to first token</span>
                <span className="font-mono tabular-nums text-neutral-900">
                  {Math.round(run.usage.ttft_ms)} ms
                </span>
              </div>
            )}
            {run.usage?.tokens_per_sec != null && (
              <div className="flex justify-between">
                <span className="text-neutral-500">Throughput</span>
                <span className="font-mono tabular-nums text-neutral-900">
                  {run.usage.tokens_per_sec} tok/s
                </span>
              </div>
            )}
            {run.usage?.chunks_streamed != null && (
              <div className="flex justify-between">
                <span className="text-neutral-500">Stream chunks / chars</span>
                <span className="font-mono tabular-nums text-neutral-900">
                  {run.usage.chunks_streamed} / {run.usage.output_chars}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-neutral-500">Total latency</span>
              <span className="font-mono tabular-nums text-neutral-900">
                {Math.round(run.usage?.total_ms ?? trace?.total_ms ?? run.latencyMs ?? 0)} ms
              </span>
            </div>
            {trace?.reranker_used && (
              <div className="flex justify-between">
                <span className="text-neutral-500">Reranker</span>
                <span className="font-mono text-neutral-900">{trace.reranker_used}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-neutral-500">Cache hit</span>
              <span className="font-mono text-neutral-900">{trace?.cache_hit ? 'Yes' : 'No'}</span>
            </div>
            <div className="flex justify-between border-t border-neutral-100 pt-2">
              <span className="text-neutral-500">Est. cost</span>
              <span className="font-mono text-emerald-700">
                ${Number(run.usage?.estimated_cost_usd ?? 0).toFixed(4)} (free tier)
              </span>
            </div>
          </div>
        )}

        {/* Artifacts */}
        {run && tab === 'artifacts' && (
          <div className="space-y-3">
            {run.type === 'extraction' && run.data && (
              <ExtractionCard result={run.data} onAction={onOpenQueue} />
            )}
            <div className="rounded-xl border border-neutral-200 bg-white p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-medium text-neutral-800">
                  <FileText className="size-3.5 text-neutral-400" />
                  Run report (JSON)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    downloadFile(
                      `rokopilot-run-${Date.now()}.json`,
                      JSON.stringify(run, null, 2),
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-neutral-200 px-2 py-1 text-[11px] font-medium hover:bg-neutral-50"
                >
                  <Download className="size-3" />
                  Export
                </button>
              </div>
              {artifacts.length > 0 && (
                <ul className="mt-2 space-y-1 border-t pt-2 text-[11px] text-neutral-500">
                  {artifacts.map((a, i) => (
                    <li key={i}>{a.name}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}
