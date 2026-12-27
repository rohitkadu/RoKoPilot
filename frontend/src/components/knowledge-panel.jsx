import {
  Archive,
  ChevronDown,
  ChevronRight,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  GitBranch,
  Image as ImageIcon,
  Layers,
  Link2,
  Lock,
  Mic,
  Pin,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  getDocumentChunks,
  ingestRagText,
  ingestRagUrl,
  previewChunks,
  searchRag,
  uploadRagDocument,
} from '@/lib/api'

const CHUNKING_STRATEGIES = [
  { id: 'heading', label: 'Heading-based' },
  { id: 'fixed', label: 'Fixed size' },
  { id: 'semantic', label: 'Semantic' },
  { id: 'parent_child', label: 'Parent-child' },
  { id: 'table_aware', label: 'Table-aware' },
]

function docIcon(name) {
  const lower = (name || '').toLowerCase()
  if (/^https?:\/\//.test(lower)) return Globe
  if (lower.endsWith('.csv') || lower.endsWith('.xlsx')) return FileSpreadsheet
  if (lower.endsWith('.json') || lower.endsWith('.jsonl') || lower.endsWith('.md')) return FileCode2
  if (/\.(png|jpe?g|webp)$/i.test(lower)) return ImageIcon
  if (/\.(mp3|wav|m4a)$/i.test(lower)) return Mic
  return FileText
}

function visIcon(vis) {
  if (vis === 'public') return Globe
  if (vis === 'shared') return Users
  return Lock
}

export default function KnowledgePanel({
  workspaces,
  activeWorkspace,
  onSelectWorkspace,
  onCreateWorkspace,
  docs,
  onRefreshDocs,
  onDeleteDoc,
  selectedDocIds,
  onSelectedDocIdsChange,
  ragHealth,
}) {
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('')
  const [collapsedFolders, setCollapsedFolders] = useState({})
  const [pinnedIds, setPinnedIds] = useState([])
  const [archivedIds, setArchivedIds] = useState([])
  const [showFilters, setShowFilters] = useState(false)
  const [strategy, setStrategy] = useState('heading')
  const [folderInput, setFolderInput] = useState('Root')
  const [visibility, setVisibility] = useState('private')
  const [tagsInput, setTagsInput] = useState('')
  const [queue, setQueue] = useState([])
  const [error, setError] = useState('')
  const [modal, setModal] = useState(null) // 'paste' | 'url' | 'repo' | 'new_ws' | 'test' | 'preview' | 'inspect'
  const [inspectDoc, setInspectDoc] = useState(null)
  const [inspectChunks, setInspectChunks] = useState([])
  const [pasteTitle, setPasteTitle] = useState('')
  const [pasteText, setPasteText] = useState('')
  const [urlValue, setUrlValue] = useState('')
  const [repoValue, setRepoValue] = useState('')
  const [newWsName, setNewWsName] = useState('')
  const [testQuery, setTestQuery] = useState('')
  const [testHits, setTestHits] = useState([])
  const [previewOut, setPreviewOut] = useState([])
  const [busy, setBusy] = useState(false)

  const domain = activeWorkspace.id
  const allTags = useMemo(() => {
    const s = new Set()
    for (const d of docs) for (const t of d.tags ?? []) s.add(t)
    return Array.from(s)
  }, [docs])

  const filteredDocs = useMemo(() => {
    return docs
      .filter((d) => !archivedIds.includes(d.doc_id))
      .filter((d) => {
        if (search && !d.source.toLowerCase().includes(search.toLowerCase())) return false
        if (typeFilter !== 'all' && !d.source.toLowerCase().endsWith(typeFilter)) return false
        if (tagFilter && !(d.tags ?? []).includes(tagFilter)) return false
        return true
      })
      .sort((a, b) => {
        const pa = pinnedIds.includes(a.doc_id) ? 1 : 0
        const pb = pinnedIds.includes(b.doc_id) ? 1 : 0
        return pb - pa
      })
  }, [docs, search, typeFilter, tagFilter, pinnedIds, archivedIds])

  const folderGroups = useMemo(() => {
    const map = {}
    for (const d of filteredDocs) {
      const folder = d.folder || 'Root'
      map[folder] = map[folder] ? [...map[folder], d] : [d]
    }
    return Object.entries(map).sort(([a], [b]) => a.localeCompare(b))
  }, [filteredDocs])

  const totalChunks = docs.reduce((sum, d) => sum + (d.chunk_count ?? 0), 0)
  const quotaPct = Math.min(100, Math.round((totalChunks / 500) * 100))

  function updateQueue(id, patch) {
    setQueue((q) => q.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }

  async function ingestFiles(fileList) {
    const files = Array.from(fileList ?? [])
    if (!files.length) return
    setError('')
    const tags = tagsInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    for (const file of files) {
      const jid = `${Date.now()}-${file.name}`
      setQueue((q) => [{ id: jid, name: file.name, stage: 'uploading' }, ...q].slice(0, 6))
      try {
        updateQueue(jid, { stage: 'parsing → chunking → embedding' })
        const res = await uploadRagDocument(domain, file, {
          folder: folderInput.trim() || 'Root',
          tags,
          visibility,
          chunking_strategy: strategy,
        })
        updateQueue(jid, {
          stage: res.deduplicated ? 'duplicate skipped' : `ready (${res.chunks_indexed} chunks)`,
          done: true,
        })
      } catch (err) {
        updateQueue(jid, { stage: 'failed', reason: err.message, failed: true })
        setError(err.message)
      }
    }
    await onRefreshDocs?.()
  }

  async function handlePasteSubmit(e) {
    e.preventDefault()
    if (!pasteText.trim()) return
    setBusy(true)
    setError('')
    try {
      await ingestRagText({
        domain,
        source: pasteTitle.trim() || `note-${Date.now()}.md`,
        title: pasteTitle.trim() || 'Pasted note',
        text: pasteText,
        content_type: 'text/markdown',
        chunking_strategy: strategy,
        folder: folderInput.trim() || 'Notes',
        tags: tagsInput
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        visibility,
      })
      setPasteTitle('')
      setPasteText('')
      setModal(null)
      await onRefreshDocs?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleUrlSubmit(e) {
    e.preventDefault()
    if (!urlValue.trim()) return
    setBusy(true)
    setError('')
    try {
      await ingestRagUrl({
        domain,
        url: urlValue.trim(),
        folder: 'Web',
        visibility,
        chunking_strategy: strategy,
      })
      setUrlValue('')
      setModal(null)
      await onRefreshDocs?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleInspect(doc) {
    setInspectDoc(doc)
    setInspectChunks([])
    setModal('inspect')
    try {
      setInspectChunks(await getDocumentChunks(doc.doc_id, domain))
    } catch (err) {
      setError(err.message)
    }
  }

  async function handleTestSearch(e) {
    e.preventDefault()
    if (!testQuery.trim()) return
    setBusy(true)
    setError('')
    try {
      const hits = await searchRag({
        domain,
        query: testQuery.trim(),
        doc_ids: selectedDocIds.length ? selectedDocIds : null,
        top_k_rerank: 5,
      })
      setTestHits(hits)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handlePreviewChunks() {
    setBusy(true)
    setError('')
    try {
      const sample =
        pasteText.trim() ||
        '# Policy Overview\n\nPre-existing diseases carry a 36-month waiting period.\n\n| Item | Limit |\n| --- | --- |\n| Meals | $75/day |\n| Stipend | $1,000 |'
      setPreviewOut(
        await previewChunks({
          text: sample,
          chunking_strategy: strategy,
          is_markdown: true,
        }),
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function toggleDoc(id) {
    const exists = selectedDocIds.includes(id)
    onSelectedDocIdsChange(
      exists ? selectedDocIds.filter((x) => x !== id) : [...selectedDocIds, id],
    )
  }

  function toggleFolder(folderDocs) {
    const ids = folderDocs.map((d) => d.doc_id)
    const allSelected = ids.every((id) => selectedDocIds.includes(id))
    if (allSelected) {
      onSelectedDocIdsChange(selectedDocIds.filter((id) => !ids.includes(id)))
    } else {
      onSelectedDocIdsChange(Array.from(new Set([...selectedDocIds, ...ids])))
    }
  }

  return (
    <aside className="flex h-full flex-col border-r border-neutral-200 bg-neutral-50/90 text-xs">
      {/* 1. Workspace Switcher */}
      <div className="shrink-0 border-b border-neutral-200 bg-white p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
            Workspace
          </span>
          <button
            type="button"
            onClick={() => setModal('new_ws')}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-neutral-600 hover:bg-neutral-100"
          >
            <Plus className="size-3" />
            New
          </button>
        </div>
        <div className="flex flex-wrap gap-1">
          {workspaces.map((ws) => (
            <button
              key={ws.id}
              type="button"
              onClick={() => onSelectWorkspace(ws.id)}
              className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                activeWorkspace.id === ws.id
                  ? 'bg-neutral-900 text-white'
                  : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200/80'
              }`}
            >
              {ws.label}
            </button>
          ))}
        </div>
      </div>

      {/* 2. Add Knowledge */}
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          ingestFiles(e.dataTransfer.files)
        }}
        className="shrink-0 space-y-2 border-b border-neutral-200 p-3"
      >
        <label className="flex cursor-pointer flex-col items-center rounded-lg border border-dashed border-neutral-300 bg-white px-3 py-3 text-center hover:border-neutral-400">
          <Upload className="size-4 text-neutral-400" />
          <span className="mt-1 font-medium text-neutral-800">Drop files or pick to index</span>
          <span className="text-[10px] text-neutral-400">PDF, MD, TXT, CSV, JSON, JSONL</span>
          <input
            type="file"
            multiple
            accept=".pdf,.md,.markdown,.txt,.csv,.json,.jsonl"
            className="hidden"
            onChange={(e) => {
              ingestFiles(e.target.files)
              e.target.value = ''
            }}
          />
        </label>

        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            onClick={() => setModal('paste')}
            className="inline-flex items-center justify-center gap-1 rounded-md border border-neutral-200 bg-white py-1 text-[10px] font-medium text-neutral-700 hover:bg-neutral-100"
          >
            <FileText className="size-3" />
            Paste
          </button>
          <button
            type="button"
            onClick={() => setModal('url')}
            className="inline-flex items-center justify-center gap-1 rounded-md border border-neutral-200 bg-white py-1 text-[10px] font-medium text-neutral-700 hover:bg-neutral-100"
          >
            <Link2 className="size-3" />
            Web URL
          </button>
          <button
            type="button"
            onClick={() => setModal('repo')}
            className="inline-flex items-center justify-center gap-1 rounded-md border border-neutral-200 bg-white py-1 text-[10px] font-medium text-neutral-700 hover:bg-neutral-100"
          >
            <GitBranch className="size-3" />
            Repo
          </button>
        </div>

        <div className="flex items-center gap-1">
          <select
            aria-label="Chunking strategy"
            value={strategy}
            onChange={(e) => setStrategy(e.target.value)}
            className="h-7 flex-1 rounded-md border border-neutral-200 bg-white px-2 text-[10px] text-neutral-700"
          >
            {CHUNKING_STRATEGIES.map((s) => (
              <option key={s.id} value={s.id}>
                Chunk: {s.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              setModal('preview')
              handlePreviewChunks()
            }}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 text-[10px] font-medium text-neutral-700 hover:bg-neutral-100"
            title="Preview chunking strategy"
          >
            <Layers className="size-3" />
            Preview
          </button>
          <button
            type="button"
            onClick={() => setModal('test')}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-neutral-900 px-2 text-[10px] font-medium text-white hover:bg-neutral-800"
            title="Test hybrid search before chatting"
          >
            <Search className="size-3" />
            Test
          </button>
        </div>
      </div>

      {/* 3. Search & Filters */}
      <div className="shrink-0 space-y-1.5 border-b border-neutral-200 bg-white/70 px-3 py-2">
        <div className="flex items-center gap-1">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1.5 size-3 text-neutral-400" />
            <input
              className="h-7 w-full rounded-md border border-neutral-200 bg-white pl-6 pr-2 text-[11px] outline-none focus:border-neutral-400"
              placeholder="Search knowledge…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button
            type="button"
            onClick={() => setShowFilters((s) => !s)}
            className={`inline-flex size-7 items-center justify-center rounded-md border ${
              showFilters ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-600'
            }`}
            aria-label="Toggle filters"
          >
            <SlidersHorizontal className="size-3" />
          </button>
          <button
            type="button"
            onClick={onRefreshDocs}
            className="inline-flex size-7 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-100"
            aria-label="Refresh documents"
          >
            <RefreshCw className="size-3" />
          </button>
        </div>

        {showFilters && (
          <div className="space-y-1.5 pt-1 text-[10px]">
            <div className="grid grid-cols-2 gap-1">
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="h-6 rounded border border-neutral-200 bg-white px-1.5"
              >
                <option value="all">All types</option>
                <option value=".pdf">PDF</option>
                <option value=".md">Markdown</option>
                <option value=".txt">TXT</option>
                <option value=".csv">CSV</option>
                <option value=".json">JSON</option>
              </select>
              <select
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                className="h-6 rounded border border-neutral-200 bg-white px-1.5"
              >
                <option value="">All tags</option>
                {allTags.map((t) => (
                  <option key={t} value={t}>
                    #{t}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-1">
              <input
                className="h-6 rounded border border-neutral-200 bg-white px-1.5"
                placeholder="Upload folder"
                value={folderInput}
                onChange={(e) => setFolderInput(e.target.value)}
              />
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value)}
                className="h-6 rounded border border-neutral-200 bg-white px-1.5"
              >
                <option value="private">Private</option>
                <option value="shared">Shared</option>
                <option value="public">Public</option>
              </select>
            </div>
            <input
              className="h-6 w-full rounded border border-neutral-200 bg-white px-1.5"
              placeholder="Tags for next upload (comma-separated)"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
            />
          </div>
        )}

        {selectedDocIds.length > 0 && (
          <div className="flex items-center justify-between rounded bg-blue-50 px-2 py-1 text-[10px] text-blue-800">
            <span>Scoped to {selectedDocIds.length} selected file(s)</span>
            <button
              type="button"
              onClick={() => onSelectedDocIdsChange([])}
              className="font-semibold hover:underline"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      {/* 4 & 5. Collections Tree + Document Rows */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {error && (
          <p className="rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[10px] text-red-700">
            {error}
          </p>
        )}

        {folderGroups.length === 0 ? (
          <p className="rounded-lg border border-dashed border-neutral-200 bg-white/60 p-4 text-center text-[11px] text-neutral-400">
            No documents in &ldquo;{domain}&rdquo; yet. Drop a file, paste text, or add a web link.
          </p>
        ) : (
          folderGroups.map(([folder, items]) => {
            const collapsed = Boolean(collapsedFolders[folder])
            const allChecked = items.every((d) => selectedDocIds.includes(d.doc_id))
            return (
              <div key={folder} className="space-y-1">
                <div className="flex items-center gap-1 px-1 py-0.5 text-[11px] font-semibold text-neutral-600">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedFolders((prev) => ({ ...prev, [folder]: !prev[folder] }))
                    }
                  >
                    {collapsed ? (
                      <ChevronRight className="size-3.5" />
                    ) : (
                      <ChevronDown className="size-3.5" />
                    )}
                  </button>
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={() => toggleFolder(items)}
                    className="size-3 rounded"
                    title="Include entire folder in answers"
                  />
                  <Folder className="size-3.5 text-neutral-400" />
                  <span className="truncate">{folder}</span>
                  <span className="ml-auto text-[10px] font-normal text-neutral-400">
                    {items.length}
                  </span>
                </div>

                {!collapsed &&
                  items.map((d) => {
                    const Icon = docIcon(d.source)
                    const VIcon = visIcon(d.visibility)
                    const checked = selectedDocIds.includes(d.doc_id)
                    const pinned = pinnedIds.includes(d.doc_id)
                    return (
                      <div
                        key={d.doc_id}
                        className={`group rounded-lg border px-2 py-1.5 transition-colors ${
                          checked
                            ? 'border-blue-300 bg-blue-50/50'
                            : 'border-neutral-200 bg-white hover:border-neutral-300'
                        }`}
                      >
                        <div className="flex items-start gap-1.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDoc(d.doc_id)}
                            className="mt-0.5 size-3 shrink-0 rounded"
                            title="Include this file in answers"
                          />
                          <Icon className="mt-0.5 size-3.5 shrink-0 text-neutral-400" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[11px] font-medium text-neutral-800">
                              {pinned ? '📌 ' : ''}
                              {d.source}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-neutral-400">
                              <span className="rounded bg-emerald-50 px-1 text-emerald-700">
                                ready
                              </span>
                              <span>{d.chunk_count} chunks</span>
                              <VIcon className="size-2.5" />
                            </div>
                          </div>
                        </div>

                        <div className="mt-1 hidden items-center justify-end gap-1 border-t border-neutral-100 pt-1 group-hover:flex">
                          <button
                            type="button"
                            onClick={() => handleInspect(d)}
                            className="rounded p-1 text-neutral-500 hover:bg-neutral-100"
                            title="Inspect chunks & metadata"
                          >
                            <Eye className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPinnedIds((p) =>
                                p.includes(d.doc_id)
                                  ? p.filter((x) => x !== d.doc_id)
                                  : [...p, d.doc_id],
                              )
                            }
                            className="rounded p-1 text-neutral-500 hover:bg-neutral-100"
                            title="Pin"
                          >
                            <Pin className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setArchivedIds((a) => [...a, d.doc_id])}
                            className="rounded p-1 text-neutral-500 hover:bg-neutral-100"
                            title="Archive from view"
                          >
                            <Archive className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteDoc(d.doc_id)}
                            className="rounded p-1 text-red-500 hover:bg-red-50"
                            title="Delete from Weaviate"
                          >
                            <Trash2 className="size-3" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
              </div>
            )
          })
        )}
      </div>

      {/* 6. Footer: Storage / Quota + Indexing Queue */}
      <footer className="shrink-0 space-y-1.5 border-t border-neutral-200 bg-white p-3 text-[10px] text-neutral-500">
        {queue.length > 0 && (
          <div className="max-h-16 space-y-0.5 overflow-y-auto rounded bg-neutral-50 p-1.5">
            {queue.map((item) => (
              <div key={item.id} className="flex justify-between gap-2 truncate">
                <span className="truncate font-medium text-neutral-700">{item.name}</span>
                <span className={item.failed ? 'text-red-600' : 'text-emerald-700'}>
                  {item.stage}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between">
          <span>
            {totalChunks} chunk(s) · {ragHealth?.embedding_dimensions ?? 768}d
          </span>
          <span>{quotaPct}% dev quota</span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-neutral-100">
          <div className="h-full rounded-full bg-neutral-900" style={{ width: `${quotaPct}%` }} />
        </div>
      </footer>

      {/* Modals */}
      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
          <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-neutral-900 capitalize">
                {modal === 'new_ws'
                  ? 'Create Workspace'
                  : modal === 'inspect'
                    ? `Inspect: ${inspectDoc?.source}`
                    : modal === 'test'
                      ? 'Test Hybrid Search'
                      : modal === 'preview'
                        ? `Chunk Preview (${strategy})`
                        : modal === 'paste'
                          ? 'Paste Knowledge Text'
                          : modal === 'url'
                            ? 'Ingest Web URL'
                            : 'Repository Connector'}
              </h3>
              <button
                type="button"
                onClick={() => setModal(null)}
                className="rounded p-1 text-neutral-400 hover:bg-neutral-100"
              >
                <X className="size-4" />
              </button>
            </div>

            {modal === 'new_ws' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const slug = newWsName
                    .trim()
                    .toLowerCase()
                    .replace(/[^a-z0-9_-]/g, '_')
                  if (!slug) return
                  onCreateWorkspace({ id: slug, label: newWsName.trim() })
                  setNewWsName('')
                  setModal(null)
                }}
                className="space-y-3"
              >
                <input
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                  placeholder="Workspace name (e.g. Legal, HR, Support)"
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                />
                <button className="w-full rounded-lg bg-neutral-900 py-2 text-xs font-medium text-white">
                  Create workspace
                </button>
              </form>
            )}

            {modal === 'paste' && (
              <form onSubmit={handlePasteSubmit} className="space-y-2.5">
                <input
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                  placeholder="Document name (e.g. leave-notes.md)"
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                />
                <textarea
                  rows={7}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs"
                  placeholder="Paste Markdown or plain text here…"
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                />
                <button
                  disabled={busy}
                  className="w-full rounded-lg bg-neutral-900 py-2 text-xs font-medium text-white disabled:opacity-50"
                >
                  {busy ? 'Indexing…' : 'Index text'}
                </button>
              </form>
            )}

            {modal === 'url' && (
              <form onSubmit={handleUrlSubmit} className="space-y-3">
                <input
                  type="url"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                  placeholder="https://example.com/policy-page"
                  value={urlValue}
                  onChange={(e) => setUrlValue(e.target.value)}
                />
                <button
                  disabled={busy}
                  className="w-full rounded-lg bg-neutral-900 py-2 text-xs font-medium text-white disabled:opacity-50"
                >
                  {busy ? 'Fetching & indexing…' : 'Ingest web page'}
                </button>
              </form>
            )}

            {modal === 'repo' && (
              <div className="space-y-3 text-xs text-neutral-600">
                <input
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                  placeholder="https://github.com/org/repo"
                  value={repoValue}
                  onChange={(e) => setRepoValue(e.target.value)}
                />
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-800">
                  Connector skeleton: GitHub, Google Drive, Notion, and DB sync jobs plug into the
                  background queue (`jobs.py`) in the connectors phase.
                </p>
              </div>
            )}

            {modal === 'test' && (
              <div className="space-y-3">
                <form onSubmit={handleTestSearch} className="flex gap-2">
                  <input
                    className="flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                    placeholder={`Test hybrid search in "${domain}"…`}
                    value={testQuery}
                    onChange={(e) => setTestQuery(e.target.value)}
                  />
                  <button
                    disabled={busy}
                    className="rounded-lg bg-neutral-900 px-3 text-xs font-medium text-white"
                  >
                    {busy ? '…' : 'Search'}
                  </button>
                </form>
                <div className="space-y-2">
                  {testHits.map((h) => (
                    <div
                      key={h.chunk_id}
                      className="rounded-lg border border-neutral-200 bg-neutral-50 p-2.5 text-[11px]"
                    >
                      <div className="flex justify-between font-medium text-neutral-800">
                        <span>{h.metadata?.source}</span>
                        <span className="font-mono text-neutral-500">
                          rerank {(h.rerank_score ?? h.score ?? 0).toFixed(2)}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-3 text-neutral-600">{h.text}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {modal === 'preview' && (
              <div className="space-y-2">
                {previewOut.map((c) => (
                  <div
                    key={c.chunk_index}
                    className="rounded-lg border border-neutral-200 bg-neutral-50 p-2.5 text-[11px]"
                  >
                    <div className="flex justify-between font-medium text-neutral-700">
                      <span>
                        Chunk #{c.chunk_index} {c.section ? `· ${c.section}` : ''}
                      </span>
                      <span className="font-mono text-neutral-400">
                        {c.char_count} chars
                        {c.parent_chars ? ` (parent ${c.parent_chars})` : ''}
                      </span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-neutral-600">{c.text}</p>
                  </div>
                ))}
              </div>
            )}

            {modal === 'inspect' && (
              <div className="space-y-2">
                {inspectChunks.length === 0 ? (
                  <p className="text-xs text-neutral-400">Loading chunks…</p>
                ) : (
                  inspectChunks.map((c) => (
                    <div
                      key={c.chunk_id}
                      className="rounded-lg border border-neutral-200 bg-neutral-50 p-2.5 text-[11px]"
                    >
                      <div className="flex justify-between font-medium text-neutral-700">
                        <span>
                          Chunk #{c.metadata.chunk_index}
                          {c.metadata.page ? ` · p.${c.metadata.page}` : ''}
                          {c.metadata.section ? ` · ${c.metadata.section}` : ''}
                        </span>
                        <span className="font-mono text-neutral-400">{c.text.length} chars</span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-neutral-600">{c.text}</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  )
}
