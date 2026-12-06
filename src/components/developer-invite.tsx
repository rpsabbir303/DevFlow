'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { CheckCircle2, Mail } from 'lucide-react'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { formatDisplayDate } from '@/lib/dates'

interface InviteResult {
  email: string
  status: string
  expires_at?: string
  developer_id?: string
}

export function DeveloperInvite() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [name, setName] = useState(searchParams.get('name') || '')
  const [email, setEmail] = useState(searchParams.get('email') || '')
  const [jobTitle, setJobTitle] = useState('')
  const [skillsText, setSkillsText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState<InviteResult | null>(null)
  const demo = isDemoMode()

  async function invite(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const skills = skillsText
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)

    try {
      const response = await fetch('/api/developers/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          job_title: jobTitle.trim(),
          skills: skills.length ? skills : undefined,
        }),
      })
      const result = (await response.json().catch(() => ({}))) as {
        error?: string
        email?: string
        status?: string
        expires_at?: string
        developer_id?: string
      }
      if (!response.ok) throw new Error(result.error || 'Invitation failed')
      const invitedEmail = result.email || email.trim().toLowerCase()
      toast.success(`Invitation sent to ${invitedEmail}`)
      setSent({
        email: invitedEmail,
        status: result.status || 'PENDING',
        expires_at: result.expires_at,
        developer_id: result.developer_id,
      })
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invitation failed')
    } finally {
      setBusy(false)
    }
  }

  function resetForm() {
    setSent(null)
    setName('')
    setEmail('')
    setJobTitle('')
    setSkillsText('')
    setError('')
  }

  if (sent) {
    return (
      <div className="card max-w-xl space-y-5 p-6">
        <div role="status" className="rounded-xl border border-border bg-success p-4 text-success-foreground">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 size={18} />
            Developer invitation sent
          </div>
          <p className="mt-2 text-sm">
            An invitation email has been sent to <span className="font-semibold">{sent.email}</span>.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="badge !bg-warning !text-warning-foreground">Status: Pending</span>
            {sent.expires_at && (
              <span className="text-success-foreground">
                Expires {formatDisplayDate(sent.expires_at) || new Date(sent.expires_at).toLocaleString()}
              </span>
            )}
          </div>
          <p className="mt-2 text-xs text-success-foreground">
            The developer account will remain Pending until they open the email link and set their password.
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <Link href="/admin/developers" className="btn btn-primary">
            Back to Developers
          </Link>
          {sent.developer_id && (
            <Link href={`/admin/developers/${sent.developer_id}`} className="btn btn-secondary">
              View invitation details
            </Link>
          )}
          <button type="button" onClick={resetForm} className="btn btn-secondary">
            <Mail size={15} />
            Invite another developer
          </button>
        </div>
      </div>
    )
  }

  return (
    <form onSubmit={invite} className="card max-w-xl space-y-5 p-6">
      <div>
        <label className="label" htmlFor="name">
          Full name *
        </label>
        <input
          id="name"
          required
          minLength={2}
          className="input"
          value={name}
          onChange={event => setName(event.target.value)}
        />
      </div>
      <div>
        <label className="label" htmlFor="email">
          Email *
        </label>
        <input
          id="email"
          required
          type="email"
          className="input"
          value={email}
          onChange={event => setEmail(event.target.value)}
        />
      </div>
      <div>
        <label className="label" htmlFor="job">
          Job title
        </label>
        <input
          id="job"
          className="input"
          value={jobTitle}
          onChange={event => setJobTitle(event.target.value)}
        />
      </div>
      <div>
        <label className="label" htmlFor="skills">
          Skills (comma-separated)
        </label>
        <input
          id="skills"
          className="input"
          placeholder="TypeScript, Next.js, PostgreSQL"
          value={skillsText}
          onChange={event => setSkillsText(event.target.value)}
        />
      </div>
      <p className="muted text-xs">
        The developer will receive a time-limited email link to set their password. Their account stays Pending until activation completes.
      </p>
      {error && (
        <p role="alert" className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      {demo && <p className="muted text-sm">Invitations are unavailable in demo mode.</p>}
      <button disabled={busy || demo} type="submit" className="btn btn-primary disabled:opacity-50">
        {busy ? 'Sending...' : 'Send invitation'}
      </button>
    </form>
  )
}
