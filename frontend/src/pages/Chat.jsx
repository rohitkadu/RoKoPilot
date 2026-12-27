import { ChatPanel } from '@/components/chat'
import { ResultsPanel } from '@/components/results'

export default function ChatPage() {
  return (
    <main className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-3">
      <div className="lg:col-span-2">
        <ChatPanel />
      </div>
      <ResultsPanel />
    </main>
  )
}
