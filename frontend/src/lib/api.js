const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'

export async function getHealth() {
  const res = await fetch(`${API_URL}/api/health`)
  if (!res.ok) throw new Error('Backend unavailable')
  return res.json()
}

export async function getProviders() {
  const res = await fetch(`${API_URL}/api/providers`)
  if (!res.ok) throw new Error('Could not load providers')
  return res.json()
}

export async function streamChat(body, onDelta, onMeta, signal) {
  const res = await fetch(`${API_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Request failed')
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    const events = buffer.split('\n\n')
    buffer = events.pop()
    for (const event of events) {
      if (!event.startsWith('data: ')) continue
      const data = JSON.parse(event.slice('data: '.length))
      if (data.error) throw new Error(data.error)
      if (data.meta) {
        onMeta?.({ type: 'meta', meta: data.meta })
        continue
      }
      if (data.done) {
        onMeta?.({ type: 'done', usage: data.usage ?? null })
        return data.usage ?? null
      }
      if (data.delta) onDelta(data.delta)
    }
  }
  throw new Error('Connection lost before the reply finished')
}

export async function extractDocument(domain, file) {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch(`${API_URL}/api/extract/${domain}`, { method: 'POST', body: form })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Extraction failed')
  }
  return res.json()
}

export async function getRagHealth() {
  const res = await fetch(`${API_URL}/api/rag/health`)
  if (!res.ok) throw new Error('Could not load RAG health')
  return res.json()
}

export async function listRagDocuments(domain) {
  const params = domain ? `?domain=${encodeURIComponent(domain)}` : ''
  const res = await fetch(`${API_URL}/api/rag/documents${params}`)
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Could not list documents')
  }
  return res.json()
}

export async function uploadRagDocument(domain, file, options = {}) {
  const form = new FormData()
  form.append('file', file)
  const params = new URLSearchParams()
  if (options.folder) params.set('folder', options.folder)
  if (options.tags?.length) params.set('tags', options.tags.join(','))
  if (options.visibility) params.set('visibility', options.visibility)
  if (options.chunking_strategy) params.set('chunking_strategy', options.chunking_strategy)
  if (options.title) params.set('title', options.title)
  const qs = params.toString() ? `?${params.toString()}` : ''
  const res = await fetch(`${API_URL}/api/rag/upload/${encodeURIComponent(domain)}${qs}`, {
    method: 'POST',
    body: form,
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Upload failed')
  }
  return res.json()
}

export async function ingestRagText(payload) {
  const res = await fetch(`${API_URL}/api/rag/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Text ingest failed')
  }
  return res.json()
}

export async function ingestRagUrl(payload) {
  const res = await fetch(`${API_URL}/api/rag/ingest-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'URL ingest failed')
  }
  return res.json()
}

export async function searchRag(payload) {
  const res = await fetch(`${API_URL}/api/rag/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Search failed')
  }
  return res.json()
}

export async function previewChunks(payload) {
  const res = await fetch(`${API_URL}/api/rag/preview-chunks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Chunk preview failed')
  }
  return res.json()
}

export async function getDocumentChunks(docId, domain) {
  const params = domain ? `?domain=${encodeURIComponent(domain)}` : ''
  const res = await fetch(
    `${API_URL}/api/rag/documents/${encodeURIComponent(docId)}/chunks${params}`,
  )
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Could not load document chunks')
  }
  return res.json()
}

export async function deleteRagDocument(docId, domain) {
  const params = domain ? `?domain=${encodeURIComponent(domain)}` : ''
  const res = await fetch(`${API_URL}/api/rag/documents/${encodeURIComponent(docId)}${params}`, {
    method: 'DELETE',
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'Delete failed')
  }
  return res.json()
}

export async function queryRag(body) {
  const res = await fetch(`${API_URL}/api/rag/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : 'RAG query failed')
  }
  return res.json()
}

export async function getEvalDashboard() {
  const res = await fetch(`${API_URL}/api/evals/dashboard`)
  if (!res.ok) throw new Error('Could not load evaluation dashboard')
  return res.json()
}

export async function runOfflineEval(suite) {
  const res = await fetch(`${API_URL}/api/evals/run/${encodeURIComponent(suite)}`, {
    method: 'POST',
  })
  if (!res.ok) {
    const { detail } = await res.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : `Failed to run ${suite} eval`)
  }
  return res.json()
}

export async function submitFeedback(payload) {
  const res = await fetch(`${API_URL}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error('Could not save feedback')
  return res.json()
}

export async function promoteFeedback(feedbackId) {
  const res = await fetch(`${API_URL}/api/feedback/${encodeURIComponent(feedbackId)}/promote`, {
    method: 'POST',
  })
  if (!res.ok) throw new Error('Could not promote feedback item')
  return res.json()
}