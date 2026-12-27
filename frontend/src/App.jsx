import { ClipboardCheck, Database, FileText, MessageSquare, Shield, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getHealth } from '@/lib/api'
import AdminPage from '@/pages/Admin'
import ClaimsPage from '@/pages/Claims'
import RagStudioPage from '@/pages/RagStudio'
import ReviewQueuePage from '@/pages/ReviewQueue'
import WorkspacePage from '@/pages/Workspace'

const RAIL_ITEMS = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'rag', label: 'RAG Studio (KB, Stages, Evals)', icon: Database },
  { id: 'claims', label: 'Claim Extraction', icon: FileText },
  { id: 'review', label: 'Review Queue', icon: ClipboardCheck },
  { id: 'admin', label: 'Admin & Quality', icon: Shield },
]

export default function App() {
  const [tab, setTab] = useState('chat')
  const [apiState, setApiState] = useState('waking')

  useEffect(() => {
    let cancelled = false
    getHealth()
      .then(() => !cancelled && setApiState('online'))
      .catch(() => !cancelled && setApiState('offline'))
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-white text-neutral-900">
      {/* Compact Icon Rail */}
      <aside className="flex h-full w-14 shrink-0 flex-col items-center justify-between border-r border-neutral-200 bg-neutral-950 py-3 text-neutral-400">
        <div className="flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={() => setTab('chat')}
            className="flex size-9 items-center justify-center rounded-xl bg-white text-neutral-950"
            title="RoKoPilot"
          >
            <Sparkles className="size-4" />
          </button>

          <nav className="mt-2 flex flex-col gap-1.5" aria-label="Primary">
            {RAIL_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = tab === id
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  title={label}
                  aria-label={label}
                  aria-current={active ? 'page' : undefined}
                  className={`flex size-9 items-center justify-center rounded-xl transition-colors ${
                    active
                      ? 'bg-neutral-800 text-white'
                      : 'text-neutral-400 hover:bg-neutral-900 hover:text-neutral-200'
                  }`}
                >
                  <Icon className="size-4" />
                </button>
              )
            })}
          </nav>
        </div>

        <div
          className="flex flex-col items-center gap-1"
          title={
            apiState === 'online'
              ? 'API Connected'
              : apiState === 'waking'
                ? 'Waking up API…'
                : 'API Offline'
          }
        >
          <span
            className={`size-2.5 rounded-full ${
              apiState === 'online'
                ? 'bg-emerald-500'
                : apiState === 'waking'
                  ? 'animate-pulse bg-amber-400'
                  : 'bg-red-500'
            }`}
          />
        </div>
      </aside>

      {/* Main Full-Screen Viewport */}
      <main className="h-full min-w-0 flex-1 overflow-hidden">
        <div className={tab === 'chat' ? 'h-full w-full' : 'hidden'}>
          <WorkspacePage onOpenQueue={() => setTab('review')} />
        </div>
        <div className={tab === 'rag' ? 'h-full w-full' : 'hidden'}>
          <RagStudioPage onOpenQueue={() => setTab('review')} />
        </div>
        <div className={tab === 'claims' ? 'h-full w-full' : 'hidden'}>
          <ClaimsPage />
        </div>
        {tab === 'review' && <ReviewQueuePage />}
        {tab === 'admin' && <AdminPage />}
      </main>
    </div>
  )
}
