import { AlertTriangle, CheckCircle2, ClipboardCheck, FileText, Pencil, XCircle } from 'lucide-react'
import { useState } from 'react'

const SAMPLE_ITEMS = [
  {
    id: 'CLM-1042',
    module: 'insurance',
    title: 'Hospital Bill — Sunrise Hospital',
    reason: 'Low confidence on diagnosis (0.62) & discharge date rule flag',
    status: 'pending',
    sourceText:
      'Patient: Asha Rao\nPolicy No: HL-1001\nHospital: Sunrise Hospital\nDiagnosis: Acute viral fever (illegible)\nAdmitted: 2026-03-02\nDischarged: 2026-03-01\nTotal: Rs. 45,200',
    fields: [
      { label: 'Patient', value: 'Asha Rao', confidence: 0.96, issue: null },
      { label: 'Policy No', value: 'HL-1001', confidence: 0.94, issue: null },
      { label: 'Diagnosis', value: 'Acute viral fever', confidence: 0.62, issue: 'Low confidence' },
      {
        label: 'Discharge Date',
        value: '2026-03-01',
        confidence: 0.88,
        issue: 'Discharge is before admission',
      },
      { label: 'Total Amount', value: 'Rs. 45,200', confidence: 0.95, issue: null },
    ],
  },
  {
    id: 'RAG-2089',
    module: 'employee',
    title: 'Policy Answer — Parental Leave Carryover',
    reason: 'Unverified citation flagged by citation verifier',
    status: 'pending',
    sourceText:
      'Primary caregivers receive 26 weeks of paid parental leave. Up to 10 unused annual leave days may be carried over into the following year; excess days lapse on December 31.',
    fields: [
      { label: 'Question', value: 'Can parental leave carry over?', confidence: 0.99, issue: null },
      {
        label: 'Draft Answer',
        value: 'Up to 10 days may carry over into the next year [1].',
        confidence: 0.58,
        issue: 'Conflates annual leave clause with parental leave',
      },
    ],
  },
]

export default function ReviewQueuePage() {
  const [items, setItems] = useState(SAMPLE_ITEMS)
  const [selectedId, setSelectedId] = useState(SAMPLE_ITEMS[0].id)
  const selected = items.find((i) => i.id === selectedId) ?? items[0]

  function setStatus(id, status) {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, status } : item)))
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-neutral-50">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-neutral-200 bg-white px-6">
        <div>
          <h1 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
            <ClipboardCheck className="size-4" />
            Human-in-the-Loop Review Queue
          </h1>
          <p className="text-xs text-neutral-500">
            Sample skeleton — source document beside AI output with approve / edit / reject workflow
          </p>
        </div>
        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900">
          {items.filter((i) => i.status === 'pending').length} pending
        </span>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
        {/* Queue List */}
        <aside className="overflow-y-auto border-b border-neutral-200 bg-white p-3 lg:col-span-3 lg:border-r lg:border-b-0">
          <div className="space-y-2">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedId(item.id)}
                className={`w-full rounded-xl border p-3 text-left transition-colors ${
                  selected?.id === item.id
                    ? 'border-neutral-900 bg-neutral-50'
                    : 'border-neutral-200 hover:bg-neutral-50/70'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-mono font-medium text-neutral-600">{item.id}</span>
                  <span className="rounded bg-neutral-100 px-1.5 py-0.5 capitalize text-neutral-600">
                    {item.module}
                  </span>
                </div>
                <p className="mt-1 text-xs font-semibold text-neutral-900">{item.title}</p>
                <p className="mt-0.5 text-[11px] text-neutral-500">{item.reason}</p>
                <span
                  className={`mt-2 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium capitalize ${
                    item.status === 'approved'
                      ? 'bg-emerald-100 text-emerald-800'
                      : item.status === 'rejected'
                        ? 'bg-red-100 text-red-700'
                        : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {item.status}
                </span>
              </button>
            ))}
          </div>
        </aside>

        {/* Source Document */}
        <section className="flex min-h-0 flex-col border-b border-neutral-200 bg-neutral-100/60 p-4 lg:col-span-4 lg:border-r lg:border-b-0">
          <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-600">
            <FileText className="size-3.5" />
            Source Document
          </h2>
          <pre className="flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl border border-neutral-200 bg-white p-4 font-mono text-xs leading-relaxed text-neutral-800">
            {selected?.sourceText}
          </pre>
        </section>

        {/* AI Output + Actions */}
        <section className="flex min-h-0 flex-col justify-between overflow-y-auto bg-white p-5 lg:col-span-5">
          <div className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-600">
              AI Output &amp; Flags
            </h2>
            {selected?.fields.map((f) => (
              <div
                key={f.label}
                className={`rounded-xl border p-3 ${
                  f.issue ? 'border-amber-300 bg-amber-50/70' : 'border-neutral-200 bg-neutral-50/50'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] text-neutral-500">
                  <span className="font-medium">{f.label}</span>
                  <span className="tabular-nums">{Math.round(f.confidence * 100)}%</span>
                </div>
                <p className="mt-1 text-sm font-medium text-neutral-900">{f.value}</p>
                {f.issue && (
                  <p className="mt-1 flex items-center gap-1 text-xs text-amber-800">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    {f.issue}
                  </p>
                )}
              </div>
            ))}
          </div>

          <div className="mt-6 flex flex-wrap gap-2 border-t border-neutral-200 pt-4">
            <button
              type="button"
              onClick={() => setStatus(selected.id, 'approved')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800"
            >
              <CheckCircle2 className="size-3.5" />
              Approve
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
            >
              <Pencil className="size-3.5" />
              Edit (coming with DB)
            </button>
            <button
              type="button"
              onClick={() => setStatus(selected.id, 'rejected')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-medium text-red-700 hover:bg-red-100"
            >
              <XCircle className="size-3.5" />
              Reject
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
