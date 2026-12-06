'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'

export function DeveloperProfileEditor({
  id,
  initial,
}: {
  id: string
  initial: {
    full_name: string
    job_title: string | null
    phone: string | null
    skills: string[] | null
    joined_on: string | null
  }
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [fullName, setFullName] = useState(initial.full_name || '')
  const [jobTitle, setJobTitle] = useState(initial.job_title || '')
  const [phone, setPhone] = useState(initial.phone || '')
  const [skillsText, setSkillsText] = useState((initial.skills || []).join(', '))
  const [joinedOn, setJoinedOn] = useState(initial.joined_on || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const skills = skillsText
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)

    try {
      const response = await fetch(`/api/developers/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: fullName.trim(),
          job_title: jobTitle.trim() || null,
          phone: phone.trim() || null,
          skills,
          joined_on: joinedOn || null,
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(payload.error || 'Could not update developer profile')
      toast.success('Developer profile updated')
      router.refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Update failed'
      setError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} className="card mt-6 max-w-4xl p-6">
      <h2 className="font-bold">Edit developer profile & skills</h2>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="dev-full-name">
            Full name *
          </label>
          <input
            id="dev-full-name"
            className="input"
            required
            minLength={2}
            value={fullName}
            onChange={e => setFullName(e.target.value)}
          />
        </div>
        <div>
          <label className="label" htmlFor="dev-job-title">
            Job title
          </label>
          <input
            id="dev-job-title"
            className="input"
            value={jobTitle}
            onChange={e => setJobTitle(e.target.value)}
            placeholder="e.g. Full-Stack Engineer"
          />
        </div>
        <div>
          <label className="label" htmlFor="dev-phone">
            Phone
          </label>
          <input
            id="dev-phone"
            className="input"
            value={phone}
            onChange={e => setPhone(e.target.value)}
          />
        </div>
        <div>
          <label className="label" htmlFor="dev-joined-on">
            Joined date
          </label>
          <input
            id="dev-joined-on"
            className="input"
            type="date"
            value={joinedOn}
            onChange={e => setJoinedOn(e.target.value)}
          />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="dev-skills">
            Skills (comma-separated)
          </label>
          <input
            id="dev-skills"
            className="input"
            value={skillsText}
            onChange={e => setSkillsText(e.target.value)}
            placeholder="Next.js, TypeScript, PostgreSQL, Tailwind CSS"
          />
        </div>
      </div>
      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      <div className="mt-5">
        <button type="submit" disabled={busy || demo} className="btn btn-primary disabled:opacity-50">
          {busy ? 'Saving...' : 'Save profile'}
        </button>
      </div>
    </form>
  )
}
