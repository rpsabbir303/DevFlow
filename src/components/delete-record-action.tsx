'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { Modal } from '@/components/modal'

export type DeletableKind = 'clients' | 'projects' | 'tasks' | 'submissions' | 'completed_work' | 'notifications'

export function DeleteRecordAction({ kind, ids, names, onDeleted, returnTo, url, disabled = false, compact = false, label = 'Delete' }: {
  kind: DeletableKind | 'vault' | 'attachments'
  ids: string[]
  names: string[]
  onDeleted?: (ids: string[]) => void
  returnTo?: string
  url?: string
  disabled?: boolean
  compact?: boolean
  label?: string
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const critical = kind === 'clients' || kind === 'projects' || kind === 'vault' || ids.length > 1
  const phrase = ids.length > 1 ? 'DELETE' : names[0] || ''
  const itemName = names[0] || 'this record'
  const allowed = !critical || confirmation === phrase

  async function remove() {
    if (!allowed || busy) return
    setBusy(true)
    try {
      const response = await fetch(url || '/api/records', {
        method: 'DELETE',
        ...(url ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, ids }) }),
      })
      const payload = (await response.json().catch(() => ({}))) as { error?: string; warning?: string }
      if (!response.ok) throw new Error(payload.error || 'Could not delete record')
      setOpen(false)
      setConfirmation('')
      onDeleted?.(ids)
      if (payload.warning) toast.warning(payload.warning)
      else toast.success(ids.length > 1 ? `${ids.length} notifications deleted` : `${itemName} deleted`)
      if (returnTo) router.push(returnTo)
      else router.refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete record')
    } finally {
      setBusy(false)
    }
  }

  if (ids.length === 0) return null
  return (
    <>
      <button type="button" disabled={isDemoMode() || disabled} className={compact ? 'text-xs font-semibold text-destructive-foreground hover:underline disabled:opacity-50' : 'btn btn-danger disabled:opacity-50'} onClick={() => setOpen(true)}>
        {label}
      </button>
      <Modal open={open} busy={busy} onClose={() => { setOpen(false); setConfirmation('') }} title={ids.length > 1 ? `Delete ${ids.length} notifications?` : `Delete ${itemName}?`}>
        <p className="text-sm text-secondary-foreground">
          {ids.length > 1
            ? `This will permanently delete ${ids.length} selected notifications.`
            : `This will permanently delete “${itemName}”. Records with assignments, evidence, or history are protected.`}
        </p>
        {ids.length > 1 && <ul className="mt-3 max-h-28 overflow-y-auto text-xs text-muted-foreground">{names.map((name, index) => <li key={ids[index]}>{name}</li>)}</ul>}
        {critical && <div className="mt-4"><label className="label" htmlFor={`confirm-delete-${kind}`}>Type {phrase} to confirm</label><input id={`confirm-delete-${kind}`} className="input" value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" /></div>}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          <button type="button" className="btn btn-danger disabled:opacity-50" disabled={busy || !allowed} onClick={() => void remove()}>{busy ? 'Deleting...' : 'Delete permanently'}</button>
        </div>
      </Modal>
    </>
  )
}
