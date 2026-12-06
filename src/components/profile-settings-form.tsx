'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Upload } from 'lucide-react'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { formatDisplayDate } from '@/lib/dates'
import { titleCase } from '@/config/pages'
import { ThemeToggle } from '@/components/theme-toggle'

export function ProfileSettingsForm({
  role,
  profile,
  initialAvatarUrl,
}: {
  role: 'ADMIN' | 'DEVELOPER'
  profile: {
    email: string
    full_name: string
    phone: string | null
    job_title: string | null
    skills: string[] | null
    joined_on: string | null
  }
  initialAvatarUrl: string | null
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [fullName, setFullName] = useState(profile.full_name || '')
  const [phone, setPhone] = useState(profile.phone || '')
  const [jobTitle, setJobTitle] = useState(profile.job_title || '')
  const [skillsText, setSkillsText] = useState((profile.skills || []).join(', '))
  const [avatarUrl, setAvatarUrl] = useState<string | null>(initialAvatarUrl)
  const [busyProfile, setBusyProfile] = useState(false)
  const [busyAvatar, setBusyAvatar] = useState(false)
  const [profileError, setProfileError] = useState('')

  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busyPassword, setBusyPassword] = useState(false)
  const [passwordError, setPasswordError] = useState('')

  async function uploadAvatar(file: File | undefined) {
    if (!file || demo) return
    setBusyAvatar(true)
    setProfileError('')
    try {
      const form = new FormData()
      form.append('kind', 'avatar')
      form.append('file', file)
      const response = await fetch('/api/assets', { method: 'POST', body: form })
      const payload = (await response.json().catch(() => ({}))) as { signedUrl?: string; error?: string }
      if (!response.ok) throw new Error(payload.error || 'Avatar upload failed')
      setAvatarUrl(payload.signedUrl || null)
      toast.success('Profile photo updated')
      router.refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Avatar upload failed'
      setProfileError(msg)
      toast.error(msg)
    } finally {
      setBusyAvatar(false)
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault()
    setBusyProfile(true)
    setProfileError('')
    try {
      const skills = skillsText
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
      const response = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: fullName.trim(),
          phone: phone.trim() || null,
          job_title: jobTitle.trim() || null,
          ...(role === 'DEVELOPER' ? { skills } : {}),
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(payload.error || 'Could not update profile')
      toast.success('Profile updated')
      router.refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not update profile'
      setProfileError(msg)
      toast.error(msg)
    } finally {
      setBusyProfile(false)
    }
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault()
    setPasswordError('')
    if (newPassword.length < 8) {
      setPasswordError('Password must be at least 8 characters.')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Passwords do not match.')
      return
    }
    setBusyPassword(true)
    try {
      const { supabaseBrowser } = await import('@/lib/supabase/browser')
      const { error } = await supabaseBrowser().auth.updateUser({ password: newPassword })
      if (error) throw error
      setNewPassword('')
      setConfirmPassword('')
      toast.success('Password updated')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not update password'
      setPasswordError(msg)
      toast.error(msg)
    } finally {
      setBusyPassword(false)
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <section className="card space-y-3 p-6">
        <div>
          <h2 className="font-bold">Appearance</h2>
          <p className="muted mt-1 text-sm">Choose light, dark, or follow your system preference. Your choice is saved on this device.</p>
        </div>
        <ThemeToggle />
      </section>

      <form onSubmit={saveProfile} className="card space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-5">
          <div className="flex items-center gap-4">
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatarUrl} alt={fullName || 'Profile'} className="h-16 w-16 rounded-full object-cover border border-border" />
            ) : (
              <div className="grid h-16 w-16 place-items-center rounded-full bg-secondary text-xl font-bold text-primary">
                {(fullName || profile.email || role).charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <p className="font-semibold">{profile.email}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="badge">{titleCase(role)}</span>
                {profile.joined_on && (
                  <span className="muted text-xs">Joined {formatDisplayDate(profile.joined_on) || profile.joined_on}</span>
                )}
              </div>
            </div>
          </div>
          {!demo && (
            <label className="btn btn-secondary cursor-pointer">
              <Upload size={15} />
              <span>{busyAvatar ? 'Uploading...' : 'Upload photo'}</span>
              <input
                type="file"
                disabled={busyAvatar}
                accept=".png,.jpg,.jpeg,.webp"
                className="sr-only"
                onChange={e => {
                  void uploadAvatar(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </label>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="profile-name">
              Full name *
            </label>
            <input
              id="profile-name"
              required
              minLength={2}
              className="input"
              value={fullName}
              onChange={e => setFullName(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="profile-phone">
              Phone
            </label>
            <input
              id="profile-phone"
              className="input"
              value={phone}
              onChange={e => setPhone(e.target.value)}
            />
          </div>
          <div className={role === 'ADMIN' ? 'sm:col-span-2' : ''}>
            <label className="label" htmlFor="profile-job-title">
              Job title
            </label>
            <input
              id="profile-job-title"
              className="input"
              value={jobTitle}
              onChange={e => setJobTitle(e.target.value)}
            />
          </div>
          {role === 'DEVELOPER' && (
            <div>
              <label className="label" htmlFor="profile-skills">
                Skills (comma-separated)
              </label>
              <input
                id="profile-skills"
                className="input"
                value={skillsText}
                onChange={e => setSkillsText(e.target.value)}
                placeholder="React, TypeScript, SQL"
              />
            </div>
          )}
        </div>

        {profileError && (
          <p role="alert" className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
            {profileError}
          </p>
        )}
        {demo && <p className="muted text-sm">Profile editing is unavailable in demo mode.</p>}
        <button type="submit" disabled={busyProfile || demo} className="btn btn-primary disabled:opacity-50">
          {busyProfile ? 'Saving...' : 'Save profile'}
        </button>
      </form>

      <form onSubmit={changePassword} className="card space-y-4 p-6">
        <h2 className="font-bold">Change password</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="new-pw">
              New password
            </label>
            <input
              id="new-pw"
              type="password"
              autoComplete="new-password"
              className="input"
              value={newPassword}
              onChange={e => setNewPassword(e.target.value)}
              minLength={8}
            />
          </div>
          <div>
            <label className="label" htmlFor="confirm-pw">
              Confirm password
            </label>
            <input
              id="confirm-pw"
              type="password"
              autoComplete="new-password"
              className="input"
              value={confirmPassword}
              onChange={e => setConfirmPassword(e.target.value)}
              minLength={8}
            />
          </div>
        </div>
        {passwordError && (
          <p role="alert" className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
            {passwordError}
          </p>
        )}
        <button type="submit" disabled={busyPassword || demo} className="btn btn-secondary disabled:opacity-50">
          {busyPassword ? 'Updating...' : 'Update password'}
        </button>
      </form>
    </div>
  )
}
