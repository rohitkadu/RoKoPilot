import { useState } from 'react'
import { Send } from 'lucide-react'
import { Button } from '@/components/ui/button'

const INITIAL_MESSAGES = [
  {
    id: 'welcome',
    role: 'assistant',
    content: 'Welcome to RoKoPilot. Ask a question to test the starter chat interface.',
  },
]

export function ChatPanel() {
  const [messages, setMessages] = useState(INITIAL_MESSAGES)
  const [input, setInput] = useState('')

  const handleSubmit = (event) => {
    event.preventDefault()
    const trimmed = input.trim()
    if (!trimmed) return

    setMessages((prev) => [
      ...prev,
      { id: `user-${Date.now()}`, role: 'user', content: trimmed },
      {
        id: `assistant-${Date.now() + 1}`,
        role: 'assistant',
        content: 'Backend chat endpoint is not connected yet. Wire this up to /api when ready.',
      },
    ])
    setInput('')
  }

  return (
    <section className="flex h-[calc(100svh-5.5rem)] flex-col rounded-lg border bg-card text-card-foreground">
      <div className="border-b px-4 py-3">
        <h1 className="text-sm font-medium">Copilot Chat</h1>
        <p className="text-xs text-muted-foreground">Starter conversation workspace</p>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.map((message) => (
          <div
            key={message.id}
            className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[80%] rounded-lg px-3.5 py-2 text-sm ${
                message.role === 'user'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-foreground'
              }`}
            >
              {message.content}
            </div>
          </div>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t p-3">
        <input
          type="text"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Ask RoKoPilot..."
          className="h-9 flex-1 rounded-lg border border-input bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <Button type="submit" size="lg" disabled={!input.trim()}>
          <Send className="size-4" />
          Send
        </Button>
      </form>
    </section>
  )
}
