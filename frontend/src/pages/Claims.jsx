import { AlertTriangle, CheckCircle2, FileText, Pencil, Upload, XCircle } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { extractDocument } from '@/lib/api'

function ConfidenceBadge({ value }) {
  const pct = Math.round(Math.max(0, Math.min(1, value ?? 0)) * 100)
  const cls =
    pct >= 85
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : pct >= 65
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-red-50 text-red-700 border-red-200'
  return (
    <span className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${cls}`}>
      {pct}% confidence
    </span>
  )
}

export default function ClaimsPage({ initialResult = null, onExtracted }) {
  const [file, setFile] = useState(null)
  const [result, setResult] = useState(initialResult)
  const [overrides, setOverrides] = useState({})
  const [editing, setEditing] = useState(false)
  const [decision, setDecision] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : ''), [file])

  useEffect(() => {
    if (!previewUrl) return undefined
    return () => URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  async function handleFile(selected) {
    if (!selected) return
    setFile(selected)
    setBusy(true)
    setError('')
    setResult(null)
    setOverrides({})
    setDecision('')
    setEditing(false)
    try {
      const data = await extractDocument('insurance', selected)
      setResult(data)
      onExtracted?.(data, selected.name)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function onInputChange(e) {
    const selected = e.target.files?.[0]
    e.target.value = ''
    handleFile(selected)
  }

  function onDrop(e) {
    e.preventDefault()
    handleFile(e.dataTransfer.files?.[0])
  }

  const issueCount = result?.fields?.filter((f) => f.issue).length ?? 0
  const isPdf = file?.type === 'application/pdf' || file?.name?.toLowerCase().endsWith('.pdf')

  return (
    <div className="flex h-full flex-col overflow-hidden bg-neutral-50">
      <header className="flex h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-200 bg-white px-6">
        <div>
          <h1 className="text-sm font-semibold text-neutral-900">Health Insurance Claim Extraction</h1>
          <p className="text-xs text-neutral-500">
            Source document side-by-side with typed AI output, evidence quotes, and review controls
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800">
          <Upload className="size-3.5" />
          Upload claim
          <input
            type="file"
            accept=".pdf,.png,.jpg,.jpeg"
            disabled={busy}
            onChange={onInputChange}
            className="hidden"
          />
        </label>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-2">
        {/* Left: Source document viewer */}
        <section
          onDragOver={(e) => e.preventDefault()}
          onDrop={onDrop}
          className="flex min-h-0 flex-col border-b border-neutral-200 bg-neutral-100/70 p-4 lg:border-r lg:border-b-0"
        >
          <div className="mb-2 flex items-center justify-between text-xs text-neutral-600">
            <span className="flex items-center gap-1.5 font-medium">
              <FileText className="size-3.5" />
              {file ? file.name : 'Source document'}
            </span>
            {file && <span>{(file.size / 1024).toFixed(0)} KB</span>}
          </div>

          <div className="flex min-h-64 flex-1 items-center justify-center overflow-hidden rounded-xl border border-dashed border-neutral-300 bg-white">
            {!previewUrl ? (
              <label className="flex cursor-pointer flex-col items-center p-8 text-center">
                <Upload className="size-8 text-neutral-400" />
                <span className="mt-3 text-sm font-medium text-neutral-800">
                  Drop a claim or hospital bill here
                </span>
                <span className="mt-1 text-xs text-neutral-500">
                  PDF, PNG, or JPG · up to 4 MB · synthetic documents only
                </span>
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg"
                  disabled={busy}
                  onChange={onInputChange}
                  className="hidden"
                />
              </label>
            ) : isPdf ? (
              <iframe title={file.name} src={previewUrl} className="h-full w-full" />
            ) : (
              <img
                src={previewUrl}
                alt={file.name}
                className="max-h-full max-w-full object-contain p-2"
              />
            )}
          </div>
          <p className="mt-2 text-[11px] text-neutral-500">
            Files are sent to configured third-party AI providers for extraction. Use synthetic data
            only.
          </p>
        </section>

        {/* Right: Structured AI output & review panel */}
        <section className="flex min-h-0 flex-col overflow-y-auto bg-white p-5">
          {busy && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-neutral-600">
              <div className="size-6 animate-spin rounded-full border-2 border-neutral-300 border-t-neutral-900" />
              <span>Extracting typed fields and validating business rules…</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700"
            >
              <AlertTriangle className="size-4 shrink-0" />
              {error}
            </div>
          )}

          {!busy && !result && !error && (
            <div className="flex flex-1 flex-col items-center justify-center text-center">
              <FileText className="size-7 text-neutral-300" />
              <p className="mt-2 text-sm font-medium text-neutral-700">No document extracted yet</p>
              <p className="mt-1 max-w-xs text-xs text-neutral-500">
                Upload a hospital bill or insurance claim to extract fields with confidence scores,
                source evidence quotes, and policy-rule validation.
              </p>
            </div>
          )}

          {result && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
                <div className="flex items-center gap-2">
                  {result.needs_review ? (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
                      <AlertTriangle className="size-3.5" />
                      Needs human review ({issueCount})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                      <CheckCircle2 className="size-3.5" />
                      All fields passed checks
                    </span>
                  )}
                  <span className="text-xs text-neutral-500">{result.model}</span>
                </div>
                {decision && (
                  <span className="rounded-md bg-neutral-900 px-2 py-0.5 text-xs font-medium capitalize text-white">
                    {decision}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-2">
                {result.fields.map((f) => {
                  const displayValue = overrides[f.name] ?? f.value ?? ''
                  return (
                    <div
                      key={f.name}
                      className={`rounded-xl border p-3 ${
                        f.issue
                          ? 'border-amber-300 bg-amber-50/60'
                          : 'border-neutral-200 bg-neutral-50/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                          {f.name.replaceAll('_', ' ')}
                        </span>
                        <ConfidenceBadge value={f.confidence} />
                      </div>
                      {editing ? (
                        <input
                          className="mt-1.5 w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm text-neutral-900"
                          value={displayValue}
                          onChange={(e) =>
                            setOverrides((prev) => ({ ...prev, [f.name]: e.target.value }))
                          }
                        />
                      ) : (
                        <div className="mt-1 text-sm font-semibold text-neutral-900">
                          {displayValue !== '' ? String(displayValue) : '—'}
                        </div>
                      )}
                      {f.evidence && (
                        <p className="mt-1.5 rounded border border-neutral-200/70 bg-white px-2 py-1 text-[11px] text-neutral-600">
                          Source: &ldquo;{f.evidence}&rdquo;
                        </p>
                      )}
                      {f.issue && (
                        <p className="mt-1.5 flex items-center gap-1 text-xs font-medium text-amber-800">
                          <AlertTriangle className="size-3.5 shrink-0" />
                          {f.issue}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-neutral-200 pt-4">
                <button
                  type="button"
                  onClick={() => setDecision('approved')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800"
                >
                  <CheckCircle2 className="size-3.5" />
                  Approve claim
                </button>
                <button
                  type="button"
                  onClick={() => setEditing((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                >
                  <Pencil className="size-3.5" />
                  {editing ? 'Done editing' : 'Edit fields'}
                </button>
                <button
                  type="button"
                  onClick={() => setDecision('rejected')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-medium text-red-700 hover:bg-red-100"
                >
                  <XCircle className="size-3.5" />
                  Reject
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
