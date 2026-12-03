'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { formatDisplayDate } from '@/lib/dates'
import type { Entity } from '@/types/models'

export function NotificationList({ initial }: { initial: Entity[] }) {
  const router = useRouter()
  const [items, setItems] = useState(initial)
  const [busy, setBusy] = useState(false)
  const demo = isDemoMode()

  async function mark(ids: string[]) {
    if (!ids.length) return
    setBusy(true)
    try {
      const response = await fetch('/api/notifications/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      })
      const result = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(result.error || 'Could not update notifications')
      const now = new Date().toISOString()
      setItems(current => current.map(item => (ids.includes(item.id) ? { ...item, read_at: now } : item)))
      toast.success('Notifications updated')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update notifications')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card max-w-4xl">
      <div className="flex items-center justify-between border-b border-slate-100 p-4">
        <h2 className="font-semibold">Updates</h2>
        <button
          type="button"
          className="text-sm font-semibold text-indigo-600 disabled:text-slate-400"
          disabled={demo || busy || !items.some(item => !item.read_at)}
          onClick={() => mark(items.filter(item => !item.read_at).map(item => item.id))}
        >
          Mark all as read
        </button>
      </div>
      {items.map(item => (
        <div
          key={item.id}
          className={`flex items-start justify-between gap-4 border-b border-slate-100 p-4 last:border-b-0 ${!item.read_at ? 'bg-indigo-50/40' : ''}`}
        >
          <div>
            <p className="text-sm font-semibold">{String(item.title || '')}</p>
            <p className="muted mt-1 text-sm">{String(item.message || '')}</p>
            <p className="muted mt-2 text-xs">{formatDisplayDate(item.created_at) || String(item.created_at || '')}</p>
          </div>
          {!item.read_at && (
            <button
              type="button"
              disabled={demo || busy}
              className="shrink-0 text-xs font-semibold text-indigo-600 disabled:text-slate-400"
              onClick={() => mark([item.id])}
            >
              Mark read
            </button>
          )}
        </div>
      ))}
      {items.length === 0 && <p className="muted p-12 text-center text-sm">No notifications yet.</p>}
    </div>
  )
}
