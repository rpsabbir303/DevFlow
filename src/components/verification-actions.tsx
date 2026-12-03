'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'

export function VerificationActions({ id, kind }: { id: string; kind: 'submissions' | 'completed_work' }) {
  const router = useRouter()
  const demo = isDemoMode()
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)

  async function decide(decision: 'APPROVED' | 'REVISION_REQUIRED' | 'REJECTED') {
    if (decision === 'APPROVED' && !window.confirm('Approve this work? Approved work becomes eligible for reports.')) return
    if (decision !== 'APPROVED' && !feedback.trim()) {
      toast.error('Feedback is required for revisions and rejections')
      return
    }
    setBusy(true)
    try {
      const response = await fetch('/api/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, kind, decision, feedback }),
      })
      const result = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(result.error || 'Review failed')
      toast.success('Review saved')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Review failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card mt-6 max-w-4xl p-6">
      <h2 className="font-bold">Review decision</h2>
      <label className="label mt-4" htmlFor="feedback">
        Feedback
      </label>
      <textarea
        id="feedback"
        className="input min-h-24"
        value={feedback}
        onChange={event => setFeedback(event.target.value)}
        placeholder="Required when requesting revision or rejecting"
      />
      {demo && <p className="muted mt-3 text-sm">Review actions are unavailable in demo mode.</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || demo}
          className="btn btn-primary disabled:opacity-50"
          onClick={() => decide('APPROVED')}
        >
          Approve
        </button>
        <button
          type="button"
          disabled={busy || demo}
          className="btn btn-secondary disabled:opacity-50"
          onClick={() => decide('REVISION_REQUIRED')}
        >
          Request revision
        </button>
        <button
          type="button"
          disabled={busy || demo}
          className="btn btn-danger disabled:opacity-50"
          onClick={() => decide('REJECTED')}
        >
          Reject
        </button>
      </div>
    </div>
  )
}
