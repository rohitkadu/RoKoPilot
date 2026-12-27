import { useEffect, useState } from 'react'
import { MessageSquare, ClipboardCheck, Shield, LogIn } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { apiFetch } from '@/lib/api'
import ChatPage from '@/pages/Chat'
import ReviewQueuePage from '@/pages/ReviewQueue'
import AdminPage from '@/pages/Admin'
import LoginPage from '@/pages/Login'

const NAV_ITEMS = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'review', label: 'Review Queue', icon: ClipboardCheck },
  { id: 'admin', label: 'Admin', icon: Shield },
  { id: 'login', label: 'Login', icon: LogIn },
]

function App() {
  const [activePage, setActivePage] = useState('chat')
  const [apiStatus, setApiStatus] = useState('checking')

  useEffect(() => {
    let cancelled = false

    apiFetch('/api/health')
      .then((data) => {
        if (!cancelled) {
          setApiStatus(data?.status === 'ok' ? 'online' : 'offline')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setApiStatus('offline')
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  const renderPage = () => {
    switch (activePage) {
      case 'review':
        return <ReviewQueuePage />
      case 'admin':
        return <AdminPage />
      case 'login':
        return <LoginPage />
      case 'chat':
      default:
        return <ChatPage />
    }
  }

  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      <header className="flex h-14 items-center justify-between border-b bg-card px-4">
        <div className="flex items-center gap-6">
          <span className="text-base font-semibold tracking-tight">RoKoPilot</span>
          <nav className="flex items-center gap-1" aria-label="Primary">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
              <Button
                key={id}
                variant={activePage === id ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setActivePage(id)}
              >
                <Icon className="size-4" />
                {label}
              </Button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span
            className={`size-2 rounded-full ${
              apiStatus === 'online'
                ? 'bg-emerald-500'
                : apiStatus === 'offline'
                  ? 'bg-muted-foreground/40'
                  : 'bg-amber-400'
            }`}
          />
          <span>
            API:{' '}
            {apiStatus === 'online'
              ? 'Connected'
              : apiStatus === 'offline'
                ? 'Offline'
                : 'Checking...'}
          </span>
        </div>
      </header>

      <div className="flex-1">{renderPage()}</div>
    </div>
  )
}

export default App
