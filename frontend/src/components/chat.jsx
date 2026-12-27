import {
  Brain,
  Copy,
  Download,
  GitBranch,
  History,
  Mic,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Send,
  Share2,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import MarkdownContent from '@/components/markdown'
import {
  extractDocument,
  getProviders,
  queryRag,
  streamChat,
  submitFeedback,
  uploadRagDocument,
} from '@/lib/api'

const MODES = [
  { id: 'auto', label: 'Auto' },
  { id: 'quick', label: 'Quick' },
  { id: 'rag', label: 'Ask docs' },
  { id: 'research', label: 'Research' },
  { id: 'agent', label: 'Agent' },
  { id: 'extract', label: 'Extract' },
  { id: 'compare', label: 'Compare' },
]

const SLASH_COMMANDS = [
  { cmd: '/rag ', desc: 'Ask scoped knowledge base documents' },
  { cmd: '/quick ', desc: 'Fast direct answer from LLM' },
  { cmd: '/research ', desc: 'Deep multi-step grounded answer' },
  { cmd: '/agent ', desc: 'Plan & tool workflow (preview)' },
  { cmd: '/extract ', desc: 'Extract structured claim fields' },
  { cmd: '/compare ', desc: 'Compare sources or options' },
]

const AGENTS = ['@claims_agent', '@policy_rag', '@researcher', '@auditor']

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

export default function Chat({
  workspace,
  docs = [],
  selectedDocIds = [],
  onRun,
  onSelectCitation,
  onOpenQueue,
  onRefreshDocs,
  showRight,
  onToggleRight,
}) {
  const [providers, setProviders] = useState([])
  const [providerId, setProviderId] = useState('')
  const [model, setModel] = useState('')
  const [mode, setMode] = useState('auto')
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [waking, setWaking] = useState(true)
  const [error, setError] = useState('')
  const [lastPrompt, setLastPrompt] = useState('')
  const [feedback, setFeedback] = useState({})
  const [drawer, setDrawer] = useState(null) // 'history' | 'memory' | null
  const [tempChat, setTempChat] = useState(false)
  const [sessions, setSessions] = useState(() => loadJson('rokopilot_sessions', []))
  const [historySearch, setHistorySearch] = useState('')
  const [memories, setMemories] = useState(() =>
    loadJson('rokopilot_memories', [
      { id: 'm-1', text: 'Prefer concise, citation-backed answers.', enabled: true },
    ]),
  )
  const [newMemory, setNewMemory] = useState('')
  const [listening, setListening] = useState(false)
  const [editingMsgId, setEditingMsgId] = useState(null)
  const [editingText, setEditingText] = useState('')
  const abortRef = useRef(false)
  const controllerRef = useRef(null)

  useEffect(() => {
    getProviders()
      .then((data) => {
        setProviders(data.providers)
        const first = data.providers.find((p) => p.id === data.default_provider)
        if (!first) return setError('No provider is configured on the server.')
        setProviderId(first.id)
        setModel(first.models[0])
      })
      .catch(() => setError('Cannot reach backend yet. Free-tier servers may take ~30s to wake.'))
      .finally(() => setWaking(false))
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('rokopilot_memories', JSON.stringify(memories))
    } catch {
      /* ignore storage errors */
    }
  }, [memories])

  useEffect(() => {
    if (tempChat || messages.length === 0) return
    try {
      const title = messages[0]?.content?.slice(0, 48) || 'New chat'
      setSessions((prev) => {
        const next = [
          {
            id: `ws-${workspace.id}`,
            title,
            workspace: workspace.id,
            updatedAt: new Date().toISOString(),
            pinned: prev.find((s) => s.id === `ws-${workspace.id}`)?.pinned ?? false,
            messages: messages.slice(-30),
          },
          ...prev.filter((s) => s.id !== `ws-${workspace.id}`),
        ].slice(0, 20)
        localStorage.setItem('rokopilot_sessions', JSON.stringify(next))
        return next
      })
    } catch {
      /* ignore */
    }
  }, [messages, tempChat, workspace.id])

  const models = providers.find((p) => p.id === providerId)?.models ?? []
  const showSlash = input.startsWith('/') && !input.includes(' ')
  const mentionMatch = input.match(/@([\w.-]*)$/)
  const mentionOptions = mentionMatch
    ? [...AGENTS, ...docs.map((d) => `@${d.source}`)].filter((o) =>
        o.toLowerCase().includes(mentionMatch[1].toLowerCase()),
      )
    : []

  function resolveRoute(raw) {
    if (raw.startsWith('/rag ')) return { target: 'rag', text: raw.slice(5).trim() }
    if (raw.startsWith('/research ')) return { target: 'rag', text: raw.slice(10).trim(), rewrites: 2 }
    if (raw.startsWith('/quick ')) return { target: 'chat', text: raw.slice(7).trim() }
    if (raw.startsWith('/compare ')) return { target: 'rag', text: `Compare: ${raw.slice(9).trim()}` }
    if (mode === 'rag' || mode === 'research' || mode === 'compare') {
      return { target: 'rag', text: raw, rewrites: mode === 'research' ? 2 : 1 }
    }
    if (mode === 'auto' && selectedDocIds.length > 0) return { target: 'rag', text: raw }
    return { target: 'chat', text: raw }
  }

  async function runPrompt(rawText, historyOverride = null) {
    const text = rawText.trim()
    if (!text || busy) return
    const { target, text: cleanText, rewrites = 1 } = resolveRoute(text)
    if (!cleanText) return

    abortRef.current = false
    setLastPrompt(text)
    setInput('')
    setError('')
    setBusy(true)

    const baseList = historyOverride ?? messages
    const userMsg = { id: `u-${Date.now()}`, role: 'user', content: text, module: target }
    const nextHistory = [...baseList, userMsg]
    const assistantId = `a-${Date.now() + 1}`
    const t0 = performance.now()

    if (target === 'rag') {
      setMessages([
        ...nextHistory,
        { id: assistantId, role: 'assistant', module: 'rag', content: 'Searching knowledge base…' },
      ])
      try {
        const res = await queryRag({
          domain: workspace.id,
          question: cleanText,
          doc_ids: selectedDocIds.length ? selectedDocIds : null,
          max_rewrites: rewrites,
        })
        onRun?.({ type: 'rag', data: res })
        setMessages([
          ...nextHistory,
          {
            id: assistantId,
            role: 'assistant',
            module: 'rag',
            content: res.answer,
            citations: res.citations,
            model: res.trace?.model_used,
          },
        ])
      } catch (err) {
        setError(err.message)
        setMessages(baseList)
        setInput(text)
      } finally {
        setBusy(false)
      }
      return
    }

    if (!providerId) {
      setError('No LLM provider configured.')
      setBusy(false)
      return
    }

    let reply = ''
    const show = () =>
      setMessages([
        ...nextHistory,
        { id: assistantId, role: 'assistant', module: 'chat', content: reply, model },
      ])
    show()

    try {
      const activeMemories = memories.filter((m) => m.enabled).map((m) => m.text)
      const memNote = activeMemories.map((t) => `- ${t}`).join('\n')
      const outgoing = nextHistory.slice(-29).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 8000),
      }))
      if (memNote && outgoing.length > 0 && outgoing[0].role === 'user') {
        outgoing[0] = {
          ...outgoing[0],
          content: `[User preferences:\n${memNote}]\n\n${outgoing[0].content}`.slice(0, 8000),
        }
      }
      const controller = new AbortController()
      controllerRef.current = controller
      let serverMeta = null
      let serverUsage = null
      await streamChat(
        { provider: providerId, model, messages: outgoing },
        (delta) => {
          if (abortRef.current) return
          reply += delta
          show()
        },
        (evt) => {
          if (evt.type === 'meta') {
            serverMeta = { ...evt.meta, memory_items: activeMemories }
            onRun?.({
              type: 'chat',
              model: serverMeta.model,
              meta: serverMeta,
              toolCalls: [
                {
                  name: 'route_decision',
                  status: 'ok',
                  duration_ms: 0,
                  input_summary: `mode=${mode}`,
                  output_summary: serverMeta.route_chosen,
                },
                {
                  name: 'llm_stream_chat',
                  status: 'retry',
                  duration_ms: 0,
                  input_summary: cleanText.slice(0, 100),
                  output_summary: 'streaming…',
                },
              ],
            })
          }
          if (evt.type === 'done') {
            serverUsage = evt.usage
          }
        },
        controller.signal,
      )
      const elapsed = serverUsage?.total_ms ?? performance.now() - t0
      onRun?.({
        type: 'chat',
        model: serverMeta?.model ?? `${providerId}:${model}`,
        meta: serverMeta,
        usage: serverUsage,
        latencyMs: elapsed,
        toolCalls: [
          {
            name: 'route_decision',
            status: 'ok',
            duration_ms: 0,
            input_summary: `mode=${mode}, turns=${outgoing.length}`,
            output_summary: serverMeta?.route_chosen ?? 'direct_chat',
          },
          {
            name: 'context_assembly',
            status: 'ok',
            duration_ms: 0,
            input_summary: `${activeMemories.length} memory pref(s)`,
            output_summary: `${serverUsage?.prompt_tokens ?? serverMeta?.prompt_tokens_est ?? '?'} est. prompt tokens`,
          },
          {
            name: 'llm_stream_chat',
            status: abortRef.current ? 'abstained' : 'ok',
            duration_ms: Math.round(elapsed),
            input_summary: cleanText.slice(0, 100),
            output_summary: `${serverUsage?.completion_tokens ?? Math.max(1, Math.round(reply.length / 4))} est. tokens · ${serverUsage?.tokens_per_sec ?? '—'} tok/s`,
          },
        ],
      })
      if (!reply && !abortRef.current) throw new Error('Model returned an empty reply.')
    } catch (err) {
      if (err.name !== 'AbortError' && !abortRef.current) setError(err.message)
      if (!reply) {
        setMessages(baseList)
        setInput(text)
      }
    } finally {
      controllerRef.current = null
      setBusy(false)
    }
  }

  async function handleFile(file) {
    if (!file || busy) return
    setBusy(true)
    setError('')
    const isClaim = /\.(pdf|png|jpe?g)$/i.test(file.name) && (mode === 'extract' || workspace.id === 'insurance')
    try {
      if (isClaim) {
        const res = await extractDocument('insurance', file)
        onRun?.({ type: 'extraction', data: res, artifacts: [{ name: file.name }] })
        setMessages((prev) => [
          ...prev,
          { id: `u-${Date.now()}`, role: 'user', module: 'extraction', content: `Uploaded ${file.name}` },
          {
            id: `a-${Date.now() + 1}`,
            role: 'assistant',
            module: 'extraction',
            content: res.needs_review
              ? `Extracted ${res.fields.length} fields from ${file.name}. Flagged for human review — inspect Artifacts in the Run Panel.`
              : `Extracted ${res.fields.length} fields from ${file.name}. All checks passed.`,
            needsApproval: res.needs_review,
          },
        ])
      } else {
        const res = await uploadRagDocument(workspace.id, file)
        await onRefreshDocs?.()
        setMessages((prev) => [
          ...prev,
          { id: `u-${Date.now()}`, role: 'user', module: 'rag', content: `Added ${file.name}` },
          {
            id: `a-${Date.now() + 1}`,
            role: 'assistant',
            module: 'rag',
            content: res.deduplicated
              ? `${file.name} was already indexed in "${res.domain}".`
              : `Indexed ${res.chunks_indexed} chunk(s) into "${res.domain}". Ask with /rag or Ask docs mode.`,
          },
        ])
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function startVoice() {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Rec) {
      setError('Voice input is not supported in this browser.')
      return
    }
    const rec = new Rec()
    rec.lang = 'en-US'
    setListening(true)
    rec.onresult = (e) => setInput((prev) => `${prev} ${e.results[0][0].transcript}`.trim())
    rec.onerror = () => setListening(false)
    rec.onend = () => setListening(false)
    rec.start()
  }

  function exportMarkdown() {
    const md = messages.map((m) => `### ${m.role.toUpperCase()}\n\n${m.content}`).join('\n\n---\n\n')
    const blob = new Blob([md], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `rokopilot-${workspace.id}-chat.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  const visibleSessions = sessions
    .filter((s) => s.title.toLowerCase().includes(historySearch.toLowerCase()))
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0))

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col bg-white">
      {/* Top Toolbar */}
      <header className="flex h-13 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-200 px-4">
        <div className="flex items-center gap-1.5">
          <span className="mr-1.5 text-sm font-semibold tracking-tight text-neutral-900">
            Chat
          </span>
          <button
            type="button"
            onClick={() => setDrawer((d) => (d === 'history' ? null : 'history'))}
            aria-label="Toggle history"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-neutral-200 px-2 text-xs text-neutral-600 hover:bg-neutral-100"
          >
            <History className="size-3.5" />
            <span className="hidden sm:inline">History</span>
          </button>
          <button
            type="button"
            onClick={() => setDrawer((d) => (d === 'memory' ? null : 'memory'))}
            aria-label="Toggle memory"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-neutral-200 px-2 text-xs text-neutral-600 hover:bg-neutral-100"
          >
            <Brain className="size-3.5" />
            <span className="hidden sm:inline">Memory</span>
          </button>
          <button
            type="button"
            onClick={() => setMessages([])}
            aria-label="New chat"
            className="inline-flex size-8 items-center justify-center rounded-lg border border-neutral-200 text-neutral-600 hover:bg-neutral-100"
            title="New chat"
          >
            <Plus className="size-3.5" />
          </button>
        </div>

        {/* Mode Picker */}
        <div className="hidden items-center gap-0.5 rounded-lg border border-neutral-200 bg-neutral-100 p-0.5 xl:flex">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                mode === m.id ? 'bg-white text-neutral-900 shadow-xs' : 'text-neutral-500'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Model + Run Panel Toggle */}
        <div className="flex items-center gap-1.5">
          <select
            aria-label="Provider"
            className="h-8 rounded-lg border border-neutral-200 bg-white px-2 text-xs text-neutral-700"
            value={providerId}
            disabled={busy || !providers.length}
            onChange={(e) => {
              setProviderId(e.target.value)
              setModel(providers.find((p) => p.id === e.target.value).models[0])
            }}
          >
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Model"
            className="h-8 max-w-40 rounded-lg border border-neutral-200 bg-white px-2 text-xs text-neutral-700"
            value={model}
            disabled={busy || !models.length}
            onChange={(e) => setModel(e.target.value)}
          >
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={exportMarkdown}
            disabled={!messages.length}
            title="Export chat as Markdown"
            className="inline-flex size-8 items-center justify-center rounded-lg border border-neutral-200 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40"
          >
            <Download className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleRight}
            aria-label="Toggle run panel"
            className={`inline-flex size-8 items-center justify-center rounded-lg border text-neutral-600 hover:bg-neutral-100 ${
              showRight ? 'border-neutral-300 bg-neutral-100' : 'border-neutral-200 bg-white'
            }`}
          >
            <PanelRight className="size-4" />
          </button>
        </div>
      </header>

      {/* Slide-over Drawers (History / Memory) */}
      {drawer === 'history' && (
        <div className="absolute left-0 top-13 z-20 flex h-[calc(100%-3.25rem)] w-72 flex-col border-r border-neutral-200 bg-white p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold">Chat History</h3>
            <button type="button" onClick={() => setDrawer(null)}>
              <X className="size-4 text-neutral-400" />
            </button>
          </div>
          <input
            className="mb-2 h-7 rounded-md border border-neutral-200 px-2 text-xs"
            placeholder="Search sessions…"
            value={historySearch}
            onChange={(e) => setHistorySearch(e.target.value)}
          />
          <label className="mb-2 flex items-center gap-1.5 text-[11px] text-neutral-600">
            <input type="checkbox" checked={tempChat} onChange={(e) => setTempChat(e.target.checked)} />
            Temporary chat (do not save)
          </label>
          <div className="flex-1 space-y-1.5 overflow-y-auto">
            {visibleSessions.map((s) => (
              <div key={s.id} className="rounded-lg border border-neutral-200 p-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMessages(s.messages ?? [])
                    setDrawer(null)
                  }}
                  className="block w-full truncate text-left font-medium text-neutral-800"
                >
                  {s.pinned ? '📌 ' : ''}
                  {s.title}
                </button>
                <div className="mt-1 flex items-center justify-between text-[10px] text-neutral-400">
                  <span>{s.workspace}</span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setSessions((prev) =>
                          prev.map((x) => (x.id === s.id ? { ...x, pinned: !x.pinned } : x)),
                        )
                      }
                    >
                      <Pin className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSessions((prev) => prev.filter((x) => x.id !== s.id))}
                    >
                      <Trash2 className="size-3 text-red-500" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {drawer === 'memory' && (
        <div className="absolute left-0 top-13 z-20 flex h-[calc(100%-3.25rem)] w-72 flex-col border-r border-neutral-200 bg-white p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold">User Memory</h3>
            <button type="button" onClick={() => setDrawer(null)}>
              <X className="size-4 text-neutral-400" />
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!newMemory.trim()) return
              setMemories((prev) => [
                ...prev,
                { id: `m-${Date.now()}`, text: newMemory.trim(), enabled: true },
              ])
              setNewMemory('')
            }}
            className="mb-2 flex gap-1"
          >
            <input
              className="h-7 flex-1 rounded-md border border-neutral-200 px-2 text-xs"
              placeholder="Add preference…"
              value={newMemory}
              onChange={(e) => setNewMemory(e.target.value)}
            />
            <button className="rounded-md bg-neutral-900 px-2 text-[11px] text-white">Add</button>
          </form>
          <div className="flex-1 space-y-1.5 overflow-y-auto">
            {memories.map((m) => (
              <div key={m.id} className="flex items-start gap-2 rounded-lg border border-neutral-200 p-2 text-xs">
                <input
                  type="checkbox"
                  checked={m.enabled}
                  onChange={() =>
                    setMemories((prev) =>
                      prev.map((x) => (x.id === m.id ? { ...x, enabled: !x.enabled } : x)),
                    )
                  }
                  className="mt-0.5"
                />
                <span className={`flex-1 ${m.enabled ? 'text-neutral-800' : 'text-neutral-400 line-through'}`}>
                  {m.text}
                </span>
                <button
                  type="button"
                  onClick={() => setMemories((prev) => prev.filter((x) => x.id !== m.id))}
                >
                  <Trash2 className="size-3 text-red-500" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Messages Stream */}
      <main className="flex-1 space-y-4 overflow-y-auto px-5 py-6">
        {waking && (
          <div className="mx-auto max-w-md rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs text-amber-800">
            Connecting to backend… (cold start may take a few seconds)
          </div>
        )}

        {messages.length === 0 && !waking && (
          <div className="mx-auto flex max-w-xl flex-col items-center py-12 text-center">
            <div className="flex size-10 items-center justify-center rounded-xl bg-neutral-900 text-white">
              <Sparkles className="size-5" />
            </div>
            <h1 className="mt-4 text-lg font-semibold text-neutral-900">
              {workspace.label} Workspace
            </h1>
            <p className="mt-1 text-xs text-neutral-500">
              Try <code className="rounded bg-neutral-100 px-1">/rag</code> to query scoped docs,{' '}
              <code className="rounded bg-neutral-100 px-1">@</code> to mention files or agents, or
              paste/drop a claim document.
            </p>
            {selectedDocIds.length > 0 && (
              <p className="mt-2 rounded-full bg-blue-50 px-3 py-1 text-[11px] font-medium text-blue-700">
                Scoped to {selectedDocIds.length} checked document(s) — Auto mode routes to RAG
              </p>
            )}
          </div>
        )}

        {messages.map((m, idx) => (
          <div
            key={m.id}
            className={`group flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            <div
              className={`max-w-[84%] rounded-2xl px-4 py-2.5 ${
                m.role === 'user'
                  ? 'bg-neutral-900 text-white'
                  : 'border border-neutral-200 bg-neutral-50 text-neutral-800'
              }`}
            >
              {editingMsgId === m.id ? (
                <div className="space-y-2">
                  <textarea
                    rows={3}
                    className="w-full rounded border bg-white p-2 text-xs text-neutral-900"
                    value={editingText}
                    onChange={(e) => setEditingText(e.target.value)}
                  />
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingMsgId(null)
                        runPrompt(editingText, messages.slice(0, idx))
                      }}
                      className="rounded bg-blue-600 px-2 py-1 text-[11px] text-white"
                    >
                      Save &amp; resend
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingMsgId(null)}
                      className="rounded bg-neutral-200 px-2 py-1 text-[11px] text-neutral-700"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <MarkdownContent content={m.content || 'Thinking…'} isUser={m.role === 'user'} />
              )}

              {m.citations?.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {m.citations.map((c) => (
                    <button
                      key={c.chunk_id}
                      type="button"
                      onClick={() => onSelectCitation?.(c.index)}
                      className="rounded bg-blue-100 px-1.5 py-0.5 text-[11px] font-medium text-blue-800 hover:bg-blue-200"
                    >
                      [{c.index}] {c.source}
                    </button>
                  ))}
                </div>
              )}

              {m.needsApproval && (
                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <span>Human review required</span>
                  <button
                    type="button"
                    onClick={onOpenQueue}
                    className="rounded bg-amber-900 px-2 py-0.5 text-[11px] text-white"
                  >
                    Open queue
                  </button>
                </div>
              )}
            </div>

            {/* Per-message Action Bar */}
            <div className="mt-1 flex items-center gap-1 px-1 text-neutral-400">
              <button
                type="button"
                title="Copy"
                onClick={() => navigator.clipboard?.writeText(m.content)}
                className="rounded p-1 hover:bg-neutral-100"
              >
                <Copy className="size-3" />
              </button>
              {m.role === 'user' && (
                <button
                  type="button"
                  title="Edit & resend"
                  onClick={() => {
                    setEditingMsgId(m.id)
                    setEditingText(m.content)
                  }}
                  className="rounded p-1 hover:bg-neutral-100"
                >
                  <Pencil className="size-3" />
                </button>
              )}
              {m.role === 'assistant' && (
                <>
                  <button
                    type="button"
                    title="Regenerate"
                    onClick={() => {
                      const prevUser = idx > 0 ? messages[idx - 1] : null
                      if (prevUser) runPrompt(prevUser.content, messages.slice(0, idx - 1))
                    }}
                    className="rounded p-1 hover:bg-neutral-100"
                  >
                    <RotateCcw className="size-3" />
                  </button>
                  <button
                    type="button"
                    title="Branch conversation here"
                    onClick={() => setMessages(messages.slice(0, idx + 1))}
                    className="rounded p-1 hover:bg-neutral-100"
                  >
                    <GitBranch className="size-3" />
                  </button>
                  <button
                    type="button"
                    title="Share snippet"
                    onClick={() =>
                      navigator.clipboard?.writeText(`RoKoPilot (${workspace.id}):\n${m.content}`)
                    }
                    className="rounded p-1 hover:bg-neutral-100"
                  >
                    <Share2 className="size-3" />
                  </button>
                  {['up', 'down'].map((rating) => {
                    const Icon = rating === 'up' ? ThumbsUp : ThumbsDown
                    return (
                      <button
                        key={rating}
                        type="button"
                        aria-label={rating === 'up' ? 'Helpful' : 'Not helpful'}
                        onClick={() => {
                          setFeedback((f) => ({ ...f, [m.id]: rating }))
                          const prevUser = idx > 0 ? messages[idx - 1] : null
                          submitFeedback({
                            module: m.module === 'rag' ? 'rag' : 'chat',
                            rating,
                            question: prevUser?.content || '(turn)',
                            answer: m.content || '(empty)',
                            domain: workspace.id,
                            citations: (m.citations ?? []).map((c) => c.source),
                          }).catch(() => {})
                        }}
                        className={`rounded p-1 hover:bg-neutral-100 ${
                          feedback[m.id] === rating
                            ? rating === 'up'
                              ? 'text-emerald-600'
                              : 'text-red-600'
                            : ''
                        }`}
                      >
                        <Icon className="size-3" />
                      </button>
                    )
                  })}
                </>
              )}
            </div>
          </div>
        ))}
      </main>

      {error && (
        <div className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          <span>{error}</span>
          {lastPrompt && (
            <button
              type="button"
              onClick={() => runPrompt(lastPrompt)}
              className="rounded border border-red-300 bg-white px-2 py-0.5 font-medium"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Composer */}
      <div className="relative border-t border-neutral-200 bg-white p-3">
        {showSlash && (
          <div className="absolute bottom-20 left-3 z-20 w-72 rounded-xl border border-neutral-200 bg-white p-1.5 shadow-lg">
            {SLASH_COMMANDS.filter((c) => c.cmd.startsWith(input)).map((c) => (
              <button
                key={c.cmd}
                type="button"
                onClick={() => setInput(c.cmd)}
                className="flex w-full justify-between rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-neutral-100"
              >
                <span className="font-mono font-semibold text-neutral-900">{c.cmd.trim()}</span>
                <span className="text-[11px] text-neutral-500">{c.desc}</span>
              </button>
            ))}
          </div>
        )}

        {mentionOptions.length > 0 && (
          <div className="absolute bottom-20 left-3 z-20 max-h-40 w-72 overflow-y-auto rounded-xl border border-neutral-200 bg-white p-1.5 shadow-lg">
            {mentionOptions.map((o) => (
              <button
                key={o}
                type="button"
                onClick={() => setInput((prev) => prev.replace(/@[\w.-]*$/, `${o} `))}
                className="block w-full truncate rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-neutral-100"
              >
                {o}
              </button>
            ))}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault()
            runPrompt(input)
          }}
          onPaste={(e) => {
            const img = Array.from(e.clipboardData?.files ?? []).find((f) =>
              f.type.startsWith('image/'),
            )
            if (img) handleFile(img)
          }}
          className="flex items-center gap-1.5 rounded-xl border border-neutral-300 bg-neutral-50 px-2 py-1.5 focus-within:border-neutral-900 focus-within:bg-white"
        >
          <label
            title="Attach file or image"
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/70"
          >
            <Paperclip className="size-4" />
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.md,.markdown,.txt,.csv,.json,.jsonl"
              disabled={busy}
              onChange={(e) => {
                handleFile(e.target.files?.[0])
                e.target.value = ''
              }}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={startVoice}
            title="Voice input"
            className={`inline-flex size-8 items-center justify-center rounded-lg ${
              listening ? 'bg-red-100 text-red-600' : 'text-neutral-500 hover:bg-neutral-200/70'
            }`}
          >
            <Mic className="size-4" />
          </button>
          <input
            aria-label="Message"
            className="flex-1 bg-transparent px-1 text-sm text-neutral-900 outline-none placeholder:text-neutral-400"
            value={input}
            maxLength={8000}
            placeholder={`Ask ${workspace.label}… (/rag, @document, paste screenshot)`}
            onChange={(e) => setInput(e.target.value)}
          />
          {busy ? (
            <button
              type="button"
              onClick={() => {
                abortRef.current = true
                controllerRef.current?.abort()
                setBusy(false)
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-red-600 px-3 text-xs font-medium text-white"
            >
              <Square className="size-3" />
              Stop
            </button>
          ) : (
            <button
              disabled={!input.trim()}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
            >
              <Send className="size-3.5" />
              Send
            </button>
          )}
        </form>
        <p className="mt-1 text-center text-[10px] text-neutral-400">
          Do not enter real personal or confidential data. Mode: {mode} · Workspace: {workspace.id}
        </p>
      </div>
    </div>
  )
}
