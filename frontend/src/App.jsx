import { useState } from 'react'
import Chat from '@/components/chat'
import ClaimExtractor from '@/components/results'

const TABS = [
  { id: 'chat', label: 'Chat' },
  { id: 'claims', label: 'Claim extraction' },
]

export default function App() {
  const [tab, setTab] = useState('chat')

  return (
    <div className="mx-auto flex h-dvh max-w-3xl flex-col gap-3 p-4 text-neutral-900">
      <nav className="flex items-center gap-2">
        <h1 className="mr-auto text-lg font-semibold">RoKoPilot</h1>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} aria-pressed={tab === t.id}
            className={`rounded-md px-3 py-1.5 text-sm ${tab === t.id ? 'bg-neutral-900 text-white' : 'bg-neutral-100'
              }`}>
            {t.label}
          </button>
        ))}
      </nav>
      {/* both stay mounted so switching tabs keeps the conversation and result */}
      <div className={tab === 'chat' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <Chat />
      </div>
      <div className={tab === 'claims' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'}>
        <ClaimExtractor />
      </div>
    </div>
  )
}