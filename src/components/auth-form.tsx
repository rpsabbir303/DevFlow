'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Eye, EyeOff, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { describeAuthLinkError, EXPIRED_RECOVERY_MESSAGE, readAuthLinkError } from '@/lib/auth-link-errors'
import { isSupabaseConfigured } from '@/lib/config'
import { buildResetPasswordUrl, resolveBrowserOrigin } from '@/lib/site-url'
import { establishAuthCallbackSession } from '@/lib/supabase/auth-callback'
import { ThemeToggle } from '@/components/theme-toggle'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type Mode = 'login' | 'forgot' | 'reset'

export function AuthForm({ mode, initialError = '' }: { mode: Mode; initialError?: string }) {
  const configured = isSupabaseConfigured()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [verifying, setVerifying] = useState(mode === 'reset' && configured)
  const [sessionReady, setSessionReady] = useState(mode !== 'reset')
  const [done, setDone] = useState(false)
  const [error, setError] = useState(initialError)

  useEffect(() => {
    if (mode !== 'reset' || !configured) return
    let active = true
    const search = new URLSearchParams(window.location.search)
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    if (search.get('type') === 'invite' || hash.get('type') === 'invite') {
      window.location.replace(`/accept-invitation${window.location.search}${window.location.hash}`)
      return
    }
    const linkError = describeAuthLinkError(readAuthLinkError(search, hash), 'recovery')

    let subscription: { unsubscribe: () => void } | null = null

    async function initResetSession() {
      const { supabaseBrowser } = await import('@/lib/supabase/browser')
      if (!active) return
      const db = supabaseBrowser()
      subscription = db.auth.onAuthStateChange((_event, session) => {
        if (!active) return
        if (session) {
          setSessionReady(true)
          setVerifying(false)
        }
      }).data.subscription

      await Promise.resolve()
      if (!active) return
      if (linkError) {
        setError(linkError.message)
        setSessionReady(false)
        setVerifying(false)
        return
      }
      try {
        const tokenHash = search.get('token_hash')
        const authCode = search.get('code')
        const { session } = await establishAuthCallbackSession(db, search, hash)
        if (window.location.hash || tokenHash || authCode) {
          window.history.replaceState({}, '', '/reset-password')
        }
        if (!active) return
        if (session) {
          setSessionReady(true)
        } else {
          setSessionReady(false)
          setError(EXPIRED_RECOVERY_MESSAGE)
        }
      } catch (err) {
        if (!active) return
        setSessionReady(false)
        const raw = err instanceof Error ? err.message : ''
        setError(
          /expired|otp_expired|invalid|code verifier|flow state/i.test(raw)
            ? EXPIRED_RECOVERY_MESSAGE
            : raw || 'Unable to verify recovery link.',
        )
      } finally {
        if (active) setVerifying(false)
      }
    }

    void initResetSession()
    return () => {
      active = false
      subscription?.unsubscribe()
    }
  }, [mode, configured])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    const trimmedEmail = email.trim()
    if (mode !== 'reset' && !EMAIL_RE.test(trimmedEmail)) {
      setError('Enter a valid email address.')
      return
    }
    if (mode !== 'forgot' && password.length < 8) {
      setError('Password must have at least 8 characters.')
      return
    }
    if (mode === 'reset' && password !== confirm) {
      setError('Passwords do not match.')
      return
    }
    if (mode === 'reset' && !sessionReady) {
      setError('Your password reset link is missing or expired. Request a new reset link.')
      return
    }
    setBusy(true)
    try {
      const { supabaseBrowser } = await import('@/lib/supabase/browser')
      const db = supabaseBrowser()
      if (mode === 'forgot') {
        const { error: resetError } = await db.auth.resetPasswordForEmail(trimmedEmail, {
          redirectTo: buildResetPasswordUrl(resolveBrowserOrigin(location.origin)),
        })
        if (resetError) throw resetError
        setDone(true)
      } else if (mode === 'reset') {
        const {
          data: { user: currentSessionUser },
        } = await db.auth.getUser()
        if (currentSessionUser) {
          const { data: profile } = await db
            .from('profiles')
            .select('status')
            .eq('id', currentSessionUser.id)
            .maybeSingle()
          if (profile && (profile.status === 'PENDING' || profile.status === 'CANCELLED')) {
            throw new Error(
              profile.status === 'CANCELLED'
                ? 'This invitation was cancelled by an administrator and cannot be activated.'
                : 'Pending invitations cannot be activated via password reset. Please use your invitation email link.',
            )
          }
        }
        const { error: updateError } = await db.auth.updateUser({ password })
        if (updateError) throw updateError
        setDone(true)
        toast.success('Password updated')
      } else {
        const { data: signInData, error: signInError } = await db.auth.signInWithPassword({ email: trimmedEmail, password })
        if (signInError) throw signInError
        if (!signInData.user) throw new Error('Authentication did not return a user session.')
        const { data: profile, error: profileError } = await db
          .from('profiles')
          .select('id, role, status')
          .eq('id', signInData.user.id)
          .maybeSingle()
        if (profileError) {
          const detail = profileError.code ? `${profileError.code}: ${profileError.message}` : profileError.message
          throw new Error(
            `Signed in, but your profile could not be loaded (${detail}). Ensure the PostgreSQL authenticated role has SELECT access on public.profiles.`,
          )
        }
        if (!profile) {
          throw new Error('Signed in, but no DevFlow profile exists for this account. Contact an administrator.')
        }
        if (profile.status === 'PENDING') {
          throw new Error('Your invitation is still pending. Open the invitation link in your email to set your password and activate your account.')
        }
        if (profile.status === 'CANCELLED') {
          throw new Error('Your invitation was cancelled by an administrator. Contact an administrator for a new invitation.')
        }
        if (profile.status !== 'ACTIVE' || (profile.role !== 'ADMIN' && profile.role !== 'DEVELOPER')) {
          throw new Error('Your DevFlow account is inactive or has no assigned workspace role. Contact an administrator.')
        }
        window.location.assign(profile.role === 'ADMIN' ? '/admin/dashboard' : '/developer/dashboard')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="relative min-h-screen grid place-items-center p-5">
      <div className="absolute right-4 top-4">
        <ThemeToggle compact />
      </div>
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-primary text-xl font-bold text-primary-foreground">
            D
          </div>
          <h1 className="text-2xl font-bold">
            {mode === 'login' ? 'Welcome back' : mode === 'forgot' ? 'Reset your password' : 'Choose a new password'}
          </h1>
          <p className="muted mt-2">
            {mode === 'login'
              ? 'Sign in to your DevFlow workspace'
              : mode === 'forgot'
                ? 'We will email you a secure reset link'
                : 'Use at least 8 characters'}
          </p>
        </div>
        <form onSubmit={submit} className="card space-y-5 p-7" noValidate>
          {done ? (
            <div role="status" className="space-y-3 rounded-lg bg-success p-4 text-success-foreground">
              <p>{mode === 'forgot' ? 'If this account exists, a reset link has been sent.' : 'Password updated successfully.'}</p>
              {mode === 'reset' && (
                <Link className="btn btn-primary w-full" href="/">
                  Continue to workspace
                </Link>
              )}
            </div>
          ) : verifying ? (
            <div role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
              <LoaderCircle className="animate-spin" size={16} />
              Verifying reset link...
            </div>
          ) : (
            <>
              {mode !== 'reset' && (
                <div>
                  <label className="label" htmlFor="email">
                    Email
                  </label>
                  <input
                    id="email"
                    className="input"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    required
                  />
                </div>
              )}
              {mode !== 'forgot' && (
                <div>
                  <label className="label" htmlFor="password">
                    {mode === 'reset' ? 'New password' : 'Password'}
                  </label>
                  <div className="relative">
                    <input
                      id="password"
                      className="input pr-11"
                      type={show ? 'text' : 'password'}
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground hover:text-secondary-foreground"
                      onClick={() => setShow(!show)}
                      aria-label={show ? 'Hide password' : 'Show password'}
                    >
                      {show ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                </div>
              )}
              {mode === 'reset' && (
                <div>
                  <label className="label" htmlFor="confirm">
                    Confirm password
                  </label>
                  <input
                    id="confirm"
                    className="input"
                    type={show ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirm}
                    onChange={e => setConfirm(e.target.value)}
                    required
                  />
                </div>
              )}
              {error && (
                <p role="alert" className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
                  {error}
                </p>
              )}
              <button disabled={busy || !configured || (mode === 'reset' && !sessionReady)} className="btn btn-primary w-full disabled:opacity-50" type="submit">
                {busy && <LoaderCircle className="animate-spin" size={16} />}
                {mode === 'login' ? 'Sign in' : mode === 'forgot' ? 'Send reset link' : 'Update password'}
              </button>
            </>
          )}
          {mode === 'login' ? (
            <Link className="block text-center text-sm text-primary hover:underline" href="/forgot-password">
              Forgot password?
            </Link>
          ) : mode === 'reset' && !sessionReady && !verifying ? (
            <Link className="block text-center text-sm text-primary hover:underline" href="/forgot-password">
              Request a new reset link
            </Link>
          ) : (
            <Link className="block text-center text-sm text-primary hover:underline" href="/login">
              Back to sign in
            </Link>
          )}
        </form>
        {!configured && (
          <p role="alert" className="mt-4 text-center text-sm text-warning-foreground">
            Authentication is unavailable until Supabase environment variables are configured.
          </p>
        )}
      </div>
    </main>
  )
}
