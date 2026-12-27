import { Clock, FileText, Layers, MessageSquare, Search } from 'lucide-react'
import { useState } from 'react'

const SAMPLE_RUNS = [
  {
    id: 'run-1',
    type: 'rag',
    module: 'insurance',
    title: 'Waiting period for pre-existing diseases',
    status: 'grounded',
    latency: '420 ms',
    time: 'Today, 19:42',
  },
  {
    id: 'run-2',
    type: 'extraction',
    module: 'insurance',
    title: 'sunrise_hospital_bill.pdf',
    status: 'needs_review',
    latency: '1.8 s',
    time: 'Today, 18:15',
  },
  {
    id: 'run-3',
    type: 'chat',
    module: 'general',
    title: 'Draft claim summary email for adjuster',
    status: 'completed',
    latency: '680 ms',
    time: 'Yesterday',
  },
]

const ICON_BY_TYPE = {
  rag: Layers,
  extraction: FileText,
  chat: MessageSquare,
}

export default function HistoryPage() {
  const [query, setQuery] = useState('')
  const filtered = SAMPLE_RUNS.filter(
    (r) =>
      r.title.toLowerCase().includes(query.toLowerCase()) ||
      r.module.toLowerCase().includes(query.toLowerCase()),
  )

  return (
    <div className="flex h-full flex-col overflow-hidden bg-neutral-50">
      <header className="flex h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-200 bg-white px-6">
        <div>
          <h1 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
            <Clock className="size-4" />
            Session &amp; Run History
          </h1>
          <p className="text-xs text-neutral-500">
            Audit trail skeleton — will persist conversations, citations, and approvals with the DB
            phase
          </p>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 size-3.5 text-neutral-400" />
          <input
            className="h-8 rounded-lg border border-neutral-200 bg-neutral-50 pl-8 pr-3 text-xs outline-none focus:border-neutral-400 focus:bg-white"
            placeholder="Filter history…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-neutral-200 bg-neutral-50 text-[11px] uppercase tracking-wider text-neutral-500">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Run</th>
                <th className="px-4 py-2.5 font-semibold">Module</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
                <th className="px-4 py-2.5 font-semibold">Latency</th>
                <th className="px-4 py-2.5 font-semibold">When</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {filtered.map((r) => {
                const Icon = ICON_BY_TYPE[r.type] ?? MessageSquare
                return (
                  <tr key={r.id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3 font-medium text-neutral-900">
                      <span className="flex items-center gap-2">
                        <Icon className="size-3.5 text-neutral-400" />
                        {r.title}
                      </span>
                    </td>
                    <td className="px-4 py-3 capitalize text-neutral-600">{r.module}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-md bg-neutral-100 px-2 py-0.5 text-[11px] capitalize text-neutral-700">
                        {r.status.replaceAll('_', ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-neutral-600">
                      {r.latency}
                    </td>
                    <td className="px-4 py-3 text-neutral-500">{r.time}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
