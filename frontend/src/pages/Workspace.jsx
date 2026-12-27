import { useState } from 'react'
import Chat from '@/components/chat'
import RunPanel from '@/components/run-panel'

const SIMPLE_WORKSPACE = { id: 'general', label: 'RoKoPilot' }

export default function WorkspacePage({ onOpenQueue }) {
  const [showRight, setShowRight] = useState(true)
  const [run, setRun] = useState(null)
  const [runTab, setRunTab] = useState('activity')
  const [activeCitation, setActiveCitation] = useState(null)

  return (
    <div className="flex h-full w-full overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        <Chat
          workspace={SIMPLE_WORKSPACE}
          onRun={(nextRun) => {
            setRun(nextRun)
            setActiveCitation(null)
            setRunTab(nextRun.type === 'extraction' ? 'artifacts' : 'activity')
          }}
          onSelectCitation={(idx) => {
            setActiveCitation(idx)
            setRunTab('sources')
            setShowRight(true)
          }}
          onOpenQueue={onOpenQueue}
          showRight={showRight}
          onToggleRight={() => setShowRight((v) => !v)}
        />
      </div>

      {showRight && (
        <div className="hidden h-full w-[360px] shrink-0 xl:w-[400px] lg:block">
          <RunPanel
            run={run}
            activeTab={runTab}
            onTabChange={setRunTab}
            activeCitation={activeCitation}
            onSelectCitation={setActiveCitation}
            onOpenQueue={onOpenQueue}
          />
        </div>
      )}
    </div>
  )
}
