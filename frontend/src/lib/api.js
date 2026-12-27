const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'

export async function getProviders() {
  const res = await fetch(`${API_URL}/api/providers`)
  if (!res.ok) throw new Error('Could not load providers')
  return res.json()
}

export async function streamChat(body, onDelta) {
  const res = await fetch(`${API_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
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
      const data = JSON.parse(event.slice('data: '.length))
      if (data.error) throw new Error(data.error)
      if (data.done) return
      onDelta(data.delta)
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