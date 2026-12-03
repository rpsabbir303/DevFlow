'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'

export function DeveloperStatus({ id, active }: { id: string; active: boolean }) {
  const router = useRouter()
  const demo = isDemoMode()
  const [busy, setBusy] = useState(false)

  async function change() {
    const action = active ? 'Deactivate' : 'Activate'
    if (!window.confirm(`${action} this developer account?`)) return
    setBusy(true)
    try {
      const response = await fetch(`/api/developers/${id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: active ? 'INACTIVE' : 'ACTIVE' }),
      })
      const result = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(result.error || 'Could not change account status')
      toast.success('Account status updated')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not change account status')
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      disabled={demo || busy}
      onClick={change}
      className="btn btn-secondary disabled:opacity-50"
    >
      {busy ? 'Updating...' : `${active ? 'Deactivate' : 'Activate'} account`}
    </button>
  )
}
