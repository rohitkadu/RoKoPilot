import { useState } from 'react'
import Chat from '@/components/chat'
import ResultsPanel from '@/components/results'

export default function ChatPage({ onOpenQueue }) {
  const [result, setResult] = useState(null)
  const [activeCitation, setActiveCitation] = useState(null)
  const [showResults, setShowResults] = useState(true)

  function handleResult(next) {
    setResult(next)
    setActiveCitation(null)
    setShowResults(true)
  }

  return (
    <div className="flex h-full w-full overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        <Chat
          onResult={handleResult}
          onSelectCitation={(idx) => {
            setActiveCitation(idx)
            setShowResults(true)
          }}
          onOpenQueue={onOpenQueue}
          onToggleResults={() => setShowResults((s) => !s)}
          showResults={showResults}
        />
      </div>
      {showResults && (
        <div className="hidden h-full w-[380px] shrink-0 xl:w-[440px] lg:block">
          <ResultsPanel
            result={result}
            activeCitation={activeCitation}
            onSelectCitation={setActiveCitation}
            onOpenQueue={onOpenQueue}
          />
        </div>
      )}
    </div>
  )
}
