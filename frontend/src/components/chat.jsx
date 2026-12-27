import { useEffect, useState } from 'react'
import { getProviders, streamChat } from '@/lib/api'

export default function Chat() {
  const [providers, setProviders] = useState([])
  const [providerId, setProviderId] = useState('')
  const [model, setModel] = useState('')
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    getProviders()
      .then((data) => {
        setProviders(data.providers)
        const first = data.providers.find((p) => p.id === data.default_provider)
        if (!first) return setError('No provider is configured on the server.')
        setProviderId(first.id)
        setModel(first.models[0])
      })
      .catch(() => setError('Cannot reach the server. It may be waking up; refresh in a minute.'))
  }, [])

  const models = providers.find((p) => p.id === providerId)?.models ?? []

  function changeProvider(id) {
    setProviderId(id)
    setModel(providers.find((p) => p.id === id).models[0])
  }

  async function send(e) {
    e.preventDefault()
    const text = input.trim()
    if (!text || busy || !providerId) return

    const history = [...messages, { role: 'user', content: text }]
    let reply = ''
    const show = () => setMessages([...history, { role: 'assistant', content: reply }])
    setInput('')
    setError('')
    setBusy(true)
    show()

    try {
      await streamChat(
        // the server accepts at most 30 messages of 8000 characters each
        {
          provider: providerId,
          model,
          messages: history.slice(-29).map((m) => ({ ...m, content: m.content.slice(0, 8000) })),
        },
        (delta) => {
          reply += delta
          show()
        },
      )
      if (!reply) throw new Error('The model returned an empty reply. Try another one.')
    } catch (err) {
      setError(err.message)
      // keep a partial reply; otherwise undo the turn and give the text back
      if (!reply) {
        setMessages(messages)
        setInput(text)
      }
    } finally {
      setBusy(false)
    }
  }

  const field = 'rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm'

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <header className="flex flex-wrap items-center justify-end gap-2">
        <select aria-label="Provider" className={field} value={providerId} disabled={busy}
          onChange={(e) => changeProvider(e.target.value)}>
          {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        <select aria-label="Model" className={`${field} max-w-full`} value={model} disabled={busy}
          onChange={(e) => setModel(e.target.value)}>
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </header>

      <main className="flex-1 space-y-3 overflow-y-auto">
        {messages.length === 0 && <p className="text-neutral-500">Ask me anything.</p>}
        {messages.map((m, i) => (
          <div key={i} className={`w-fit max-w-[85%] whitespace-pre-wrap rounded-lg px-4 py-2 ${m.role === 'user' ? 'ml-auto bg-neutral-900 text-white' : 'bg-neutral-100'
            }`}>
            {m.content || 'Thinking…'}
          </div>
        ))}
      </main>

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

      <form onSubmit={send} className="flex gap-2">
        <input aria-label="Message" className={`${field} flex-1`} value={input} maxLength={8000}
          placeholder="Type a message" onChange={(e) => setInput(e.target.value)} />
        <button className="rounded-md bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50"
          disabled={busy || !providerId}>
          Send
        </button>
      </form>
      <p className="text-xs text-neutral-500">
        Do not enter personal or confidential data. Messages are sent to third-party AI providers.
      </p>
    </div>
  )
}