'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { CheckCircle2, Eye, EyeOff, LoaderCircle, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { isSupabaseConfigured } from '@/lib/config'
import { supabaseBrowser } from '@/lib/supabase/browser'

interface VerifiedInvite {
  email: string
  full_name: string
  invitation_id: string
  expires_at: string
}

export function AcceptInvitationForm() {
  const configured = isSupabaseConfigured()
  const [verifying, setVerifying] = useState(configured)
  const [invite, setInvite] = useState<VerifiedInvite | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activated, setActivated] = useState(false)

  useEffect(() => {
    if (!configured) return
    let active = true

    const search = new URLSearchParams(window.location.search)
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const invitationId = search.get('invitation_id')
    const linkError =
      search.get('error_description') ||
      hash.get('error_description') ||
      search.get('error') ||
      hash.get('error')

    const db = supabaseBrowser()

    async function verifyInvitation() {
      if (linkError) {
        if (!active) return
        const friendly = /expired|invalid/i.test(linkError)
          ? 'This invitation link is invalid or has expired. Ask an administrator to resend your invitation.'
          : linkError
        setError(friendly)
        setErrorCode('expired')
        setVerifying(false)
        return
      }

      try {
        const tokenHash = search.get('token_hash')
        const otpType = search.get('type') as 'invite' | 'recovery' | 'email' | null
        const authCode = search.get('code')

        if (tokenHash && otpType) {
          const { error: otpError } = await db.auth.verifyOtp({ token_hash: tokenHash, type: otpType })
          if (otpError) throw otpError
        } else if (authCode) {
          const { error: codeError } = await db.auth.exchangeCodeForSession(authCode)
          if (codeError) throw codeError
        }

        // Wait briefly for implicit hash session detection if present
        let { data: sessionData } = await db.auth.getSession()
        if (!sessionData.session && window.location.hash.includes('access_token=')) {
          await new Promise(resolve => setTimeout(resolve, 250))
          const retry = await db.auth.getSession()
          sessionData = retry.data
        }

        // Remove sensitive auth tokens from browser URL/history after verification
        if (window.location.hash || tokenHash || authCode) {
          const cleanUrl = invitationId
            ? `/accept-invitation?invitation_id=${encodeURIComponent(invitationId)}`
            : '/accept-invitation'
          window.history.replaceState({}, '', cleanUrl)
        }

        if (!sessionData.session) {
          throw new Error('Your invitation link is missing, invalid, or expired. Ask an administrator to resend your invitation.')
        }

        const qs = invitationId ? `?invitation_id=${encodeURIComponent(invitationId)}` : ''
        const res = await fetch(`/api/auth/accept-invitation${qs}`, { cache: 'no-store' })
        const data = (await res.json().catch(() => ({}))) as {
          valid?: boolean
          code?: string
          error?: string
          email?: string
          full_name?: string
          invitation_id?: string
          expires_at?: string
        }

        if (!active) return
        if (!res.ok || !data.valid) {
          setErrorCode(data.code || 'invalid')
          setError(data.error || 'This invitation link is no longer valid.')
          return
        }

        setInvite({
          email: data.email || '',
          full_name: data.full_name || '',
          invitation_id: data.invitation_id || invitationId || '',
          expires_at: data.expires_at || '',
        })
      } catch (err) {
        if (!active) return
        setErrorCode('invalid')
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to verify your invitation link. Ask an administrator to resend it.',
        )
      } finally {
        if (active) setVerifying(false)
      }
    }

    verifyInvitation()
    return () => {
      active = false
    }
  }, [configured])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!invite) return
    setError('')

    if (password.length < 8) {
      setError('Password must have at least 8 characters.')
      return
    }
    if (password !== confirm) {
      setError('Passwords do not match.')
      return
    }

    setBusy(true)
    try {
      const response = await fetch('/api/auth/accept-invitation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password,
          confirmPassword: confirm,
          invitationId: invite.invitation_id || undefined,
        }),
      })
      const result = (await response.json().catch(() => ({}))) as {
        ok?: boolean
        email?: string
        redirectTo?: string
        error?: string
      }

      if (!response.ok || !result.ok) {
        throw new Error(result.error || 'Could not activate your account.')
      }

      // Establish a fresh authenticated session with the newly set password
      const db = supabaseBrowser()
      const { error: signInError } = await db.auth.signInWithPassword({
        email: result.email || invite.email,
        password,
      })

      setActivated(true)
      toast.success('Account activated! Welcome to DevFlow.')

      if (!signInError) {
        window.location.assign(result.redirectTo || '/developer/dashboard')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not activate your account.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="min-h-screen grid place-items-center p-5">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-indigo-600 text-xl font-bold text-white">
            D
          </div>
          <h1 className="text-2xl font-bold">Activate your DevFlow account</h1>
          <p className="muted mt-2">
            {invite
              ? `Set a secure password for ${invite.email}`
              : 'Verify your invitation and create your workspace password'}
          </p>
        </div>

        <div className="card space-y-5 p-7">
          {activated ? (
            <div role="status" className="space-y-3 rounded-lg bg-emerald-50 p-4 text-emerald-800">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 size={18} />
                Account activated
              </div>
              <p className="text-sm">Your password has been set and your developer account is now active.</p>
              <Link className="btn btn-primary w-full" href="/developer/dashboard">
                Continue to Developer Dashboard
              </Link>
            </div>
          ) : verifying ? (
            <div role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-slate-600">
              <LoaderCircle className="animate-spin" size={16} />
              Verifying invitation link...
            </div>
          ) : !invite ? (
            <div className="space-y-4">
              <div role="alert" className="flex items-start gap-2.5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
                <ShieldAlert className="mt-0.5 shrink-0" size={18} />
                <div>
                  <p className="font-semibold">
                    {errorCode === 'cancelled'
                      ? 'Invitation cancelled'
                      : errorCode === 'expired'
                        ? 'Invitation expired'
                        : errorCode === 'superseded'
                          ? 'Invitation link replaced'
                          : errorCode === 'already_active'
                            ? 'Account already active'
                            : 'Invitation unavailable'}
                  </p>
                  <p className="mt-1">{error || 'This invitation link is invalid or expired.'}</p>
                </div>
              </div>
              <Link className="btn btn-primary w-full" href="/login">
                Go to sign in
              </Link>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-5" noValidate>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm">
                <p className="font-semibold text-slate-900">{invite.full_name || 'Invited Developer'}</p>
                <p className="muted text-xs">{invite.email}</p>
              </div>

              <div>
                <label className="label" htmlFor="password">
                  Create password *
                </label>
                <div className="relative">
                  <input
                    id="password"
                    className="input pr-11"
                    type={show ? 'text' : 'password'}
                    autoComplete="new-password"
                    minLength={8}
                    value={password}
                    onChange={event => setPassword(event.target.value)}
                    required
                  />
                  <button
                    type="button"
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-500 hover:text-slate-700"
                    onClick={() => setShow(!show)}
                    aria-label={show ? 'Hide password' : 'Show password'}
                  >
                    {show ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
                <p className="muted mt-1 text-xs">Must be at least 8 characters.</p>
              </div>

              <div>
                <label className="label" htmlFor="confirm">
                  Confirm password *
                </label>
                <input
                  id="confirm"
                  className="input"
                  type={show ? 'text' : 'password'}
                  autoComplete="new-password"
                  minLength={8}
                  value={confirm}
                  onChange={event => setConfirm(event.target.value)}
                  required
                />
              </div>

              {error && (
                <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">
                  {error}
                </p>
              )}

              <button disabled={busy} className="btn btn-primary w-full disabled:opacity-50" type="submit">
                {busy && <LoaderCircle className="animate-spin" size={16} />}
                {busy ? 'Activating account...' : 'Set password & activate account'}
              </button>
            </form>
          )}
        </div>

        {!configured && (
          <p role="alert" className="mt-4 text-center text-sm text-amber-700">
            Authentication is unavailable until Supabase environment variables are configured.
          </p>
        )}
      </div>
    </main>
  )
}
