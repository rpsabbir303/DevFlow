'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'

export function ArchiveClient({ id, archived }: { id: string; archived: boolean }) {
  const router = useRouter()
  const demo = isDemoMode()
  const [busy, setBusy] = useState(false)

  async function archive() {
    if (!window.confirm('Archive this client? Existing records will be retained.')) return
    setBusy(true)
    try {
      const response = await fetch(`/api/clients/${id}/archive`, { method: 'POST' })
      const result = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(result.error || 'Could not archive client')
      toast.success('Client archived')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not archive client')
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      disabled={archived || demo || busy}
      className="btn btn-danger disabled:opacity-50"
      onClick={archive}
    >
      {archived ? 'Archived' : busy ? 'Archiving...' : 'Archive client'}
    </button>
  )
}
