import { useState } from 'react'
import { extractDocument } from '@/lib/api'

export default function ClaimExtractor() {
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function onFile(e) {
    const input = e.target
    const file = input.files[0]
    if (!file) return
    setBusy(true)
    setError('')
    setResult(null)
    try {
      setResult(await extractDocument('insurance', file))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
      input.value = '' // allow the same file to be chosen again
    }
  }

  return (
    <section className="space-y-3">
      <label className="block text-sm font-medium">
        Upload a claim or hospital bill (PDF, PNG or JPG, up to 4 MB)
        <input type="file" accept=".pdf,.png,.jpg,.jpeg" disabled={busy} onChange={onFile}
          className="mt-2 block text-sm font-normal" />
      </label>
      <p className="text-xs text-neutral-500">
        Use synthetic documents only. Files are sent to third-party AI providers.
      </p>
      {busy && <p className="text-sm">Reading document…</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {result && (
        <>
          <p className="text-sm font-medium">
            {result.needs_review ? 'Needs human review' : 'All fields passed the checks'}
            <span className="ml-2 font-normal text-neutral-500">{result.model}</span>
          </p>
          <ul className="space-y-2">
            {result.fields.map((f) => (
              <li key={f.name} className={`rounded-lg border p-3 ${f.issue ? 'border-amber-400 bg-amber-50' : 'border-neutral-200'
                }`}>
                <div className="flex justify-between gap-3 text-xs text-neutral-500">
                  <span className="capitalize">{f.name.replaceAll('_', ' ')}</span>
                  <span>model confidence {Math.round(f.confidence * 100)}%</span>
                </div>
                <div className="font-medium">{f.value ?? '—'}</div>
                {f.evidence && <div className="text-xs text-neutral-500">Source: {f.evidence}</div>}
                {f.issue && <div className="text-sm text-amber-800">{f.issue}</div>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}