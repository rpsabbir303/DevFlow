'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'

export function ArchiveProject({ id, cancelled }: { id: string; cancelled: boolean }) {
  const router = useRouter()
  const demo = isDemoMode()
  const [busy, setBusy] = useState(false)

  async function archive() {
    if (!window.confirm('Archive (cancel) this project? Existing tasks and work history remain preserved.')) return
    setBusy(true)
    try {
      const response = await fetch(`/api/projects/${id}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'CANCELLED' }),
      })
      const result = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(result.error || 'Could not archive project')
      toast.success('Project archived')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not archive project')
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      disabled={cancelled || demo || busy}
      className="btn btn-danger disabled:opacity-50"
      onClick={archive}
    >
      {cancelled ? 'Archived' : busy ? 'Archiving...' : 'Archive project'}
    </button>
  )
}
