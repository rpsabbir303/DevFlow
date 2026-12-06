'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { LoaderCircle, MailPlus, RefreshCw, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import type { DeveloperLifecycleStatus } from '@/lib/invitations'
import { DeveloperStatus } from './developer-status'

interface Props {
  id: string
  email: string
  fullName: string
  status: DeveloperLifecycleStatus
  compact?: boolean
}

export function DeveloperInvitationActions({ id, email, fullName, status, compact = false }: Props) {
  const router = useRouter()
  const demo = isDemoMode()
  const [busyAction, setBusyAction] = useState<'resend' | 'cancel' | null>(null)

  async function resendInvitation() {
    setBusyAction('resend')
    try {
      const response = await fetch(`/api/developers/${id}/resend-invitation`, {
        method: 'POST',
      })
      const result = (await response.json().catch(() => ({}))) as { error?: string; email?: string }
      if (!response.ok) throw new Error(result.error || 'Could not resend invitation')
      toast.success(`New invitation sent to ${result.email || email}`)
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not resend invitation')
    } finally {
      setBusyAction(null)
    }
  }

  async function cancelInvitation() {
    const confirmed = window.confirm(
      `Cancel the invitation for ${fullName || email} (${email})?\n\nPreviously sent invitation links will immediately stop working.`,
    )
    if (!confirmed) return
    setBusyAction('cancel')
    try {
      const response = await fetch(`/api/developers/${id}/cancel-invitation`, {
        method: 'POST',
      })
      const result = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(result.error || 'Could not cancel invitation')
      toast.success('Invitation cancelled')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not cancel invitation')
    } finally {
      setBusyAction(null)
    }
  }

  if (status === 'PENDING' || status === 'EXPIRED') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={demo || busyAction !== null}
          onClick={resendInvitation}
          className={`btn btn-secondary disabled:opacity-50 ${compact ? 'px-2.5 py-1.5 text-xs' : ''}`}
        >
          {busyAction === 'resend' ? <LoaderCircle className="animate-spin" size={14} /> : <RefreshCw size={14} />}
          {busyAction === 'resend' ? 'Resending...' : 'Resend invitation'}
        </button>
        <button
          type="button"
          disabled={demo || busyAction !== null}
          onClick={cancelInvitation}
          className={`btn btn-secondary !border-border !text-destructive-foreground hover:!bg-destructive disabled:opacity-50 ${compact ? 'px-2.5 py-1.5 text-xs' : ''}`}
        >
          {busyAction === 'cancel' ? <LoaderCircle className="animate-spin" size={14} /> : <XCircle size={14} />}
          {busyAction === 'cancel' ? 'Cancelling...' : 'Cancel invitation'}
        </button>
      </div>
    )
  }

  if (status === 'CANCELLED') {
    const reinviteHref = `/admin/developers/new?email=${encodeURIComponent(email)}&name=${encodeURIComponent(fullName)}`
    return (
      <Link
        href={reinviteHref}
        className={`btn btn-secondary ${compact ? 'px-2.5 py-1.5 text-xs' : ''}`}
      >
        <MailPlus size={14} />
        Send new invitation
      </Link>
    )
  }

  if (status === 'ACTIVE' || status === 'INACTIVE') {
    if (compact) return null
    return <DeveloperStatus id={id} active={status === 'ACTIVE'} />
  }

  return null
}
