'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { formatDisplayDate } from '@/lib/dates'
import type { Entity } from '@/types/models'
import { DeleteRecordAction } from '@/components/delete-record-action'

export function NotificationList({ initial }: { initial: Entity[] }) {
  const router = useRouter()
  const [items, setItems] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const demo = isDemoMode()
  const selectedItems = items.filter(item => selected.has(item.id))

  function onDeleted(ids: string[]) {
    setItems(current => current.filter(item => !ids.includes(item.id)))
    setSelected(current => new Set([...current].filter(id => !ids.includes(id))))
  }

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
      <div className="flex items-center justify-between border-b border-border p-4">
        <h2 className="font-semibold">Updates</h2>
        <div className="flex flex-wrap items-center gap-3">
          {items.length > 0 && <label className="flex items-center gap-1 text-xs text-muted-foreground"><input type="checkbox" disabled={demo || busy} checked={selected.size === Math.min(items.length, 100)} onChange={event => setSelected(new Set(event.target.checked ? items.slice(0, 100).map(item => item.id) : []))} />Select up to 100</label>}
          {selectedItems.length > 0 && <DeleteRecordAction kind="notifications" ids={selectedItems.map(item => item.id)} names={selectedItems.map(item => String(item.title || 'Notification'))} compact label={`Delete selected (${selectedItems.length})`} onDeleted={onDeleted} />}
          <button type="button" className="text-sm font-semibold text-primary disabled:text-muted-foreground" disabled={demo || busy || !items.some(item => !item.read_at)} onClick={() => mark(items.filter(item => !item.read_at).map(item => item.id))}>Mark all as read</button>
        </div>
      </div>
      {items.map(item => (
        <div
          key={item.id}
          className={`flex items-start justify-between gap-4 border-b border-border p-4 last:border-b-0 ${!item.read_at ? 'bg-secondary/40' : ''}`}
        >
          <div className="flex min-w-0 items-start gap-3">
            <input type="checkbox" className="mt-1" aria-label={`Select ${String(item.title || 'notification')}`} disabled={demo || busy || (!selected.has(item.id) && selected.size >= 100)} checked={selected.has(item.id)} onChange={event => setSelected(current => { const next = new Set(current); if (event.target.checked) next.add(item.id); else next.delete(item.id); return next })} />
            <div>
            <p className="text-sm font-semibold">{String(item.title || '')}</p>
            <p className="muted mt-1 text-sm">{String(item.message || '')}</p>
            <p className="muted mt-2 text-xs">{formatDisplayDate(item.created_at) || String(item.created_at || '')}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-3">
          {!item.read_at && (
            <button
              type="button"
              disabled={demo || busy}
              className="shrink-0 text-xs font-semibold text-primary disabled:text-muted-foreground"
              onClick={() => mark([item.id])}
            >
              Mark read
            </button>
          )}
          <DeleteRecordAction kind="notifications" ids={[item.id]} names={[String(item.title || 'Notification')]} compact onDeleted={onDeleted} />
          </div>
        </div>
      ))}
      {items.length === 0 && <p className="muted p-12 text-center text-sm">No notifications yet.</p>}
    </div>
  )
}
