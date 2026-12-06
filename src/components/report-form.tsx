'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { dhakaMonth } from '@/lib/dates'

type Option = { id: string; label: string }

export function ReportForm({
  initialClients,
  initialDefaultNotes = '',
}: {
  initialClients?: Option[]
  initialDefaultNotes?: string
} = {}) {
  const router = useRouter()
  const demo = isDemoMode()
  const hasInitialClients = initialClients !== undefined
  const [clients, setClients] = useState<Option[]>(initialClients ?? [])
  const [loadingClients, setLoadingClients] = useState(!demo && !hasInitialClients)
  const [clientId, setClientId] = useState('')
  const [period, setPeriod] = useState(() => dhakaMonth())
  const [notes, setNotes] = useState(initialDefaultNotes)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (demo || hasInitialClients) return
    let active = true
    Promise.all([
      fetch('/api/options?kind=reports').then(async response => {
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string }
          throw new Error(payload.error || 'Could not load clients')
        }
        return response.json() as Promise<{ client_id?: Option[] }>
      }),
      fetch('/api/settings/company')
        .then(r => (r.ok ? (r.json() as Promise<{ settings?: { default_report_notes?: string | null } }>) : null))
        .catch(() => null),
    ])
      .then(([optionsData, settingsData]) => {
        if (!active) return
        setClients(optionsData.client_id || [])
        if (settingsData?.settings?.default_report_notes) {
          setNotes(current => current || settingsData.settings?.default_report_notes || '')
        }
      })
      .catch(err => {
        if (active) setError(err instanceof Error ? err.message : 'Could not load clients')
      })
      .finally(() => {
        if (active) setLoadingClients(false)
      })
    return () => {
      active = false
    }
  }, [demo, hasInitialClients])

  async function generate(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: clientId, period, notes }),
      })
      const result = (await response.json().catch(() => ({}))) as { id?: string; error?: string }
      if (!response.ok || !result.id) throw new Error(result.error || 'Report could not be generated')
      toast.success('Report snapshot generated')
      router.push(`/admin/reports/${result.id}`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Report generation failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={generate} className="card max-w-xl space-y-5 p-6">
      <div>
        <label className="label" htmlFor="client">
          Client *
        </label>
        <select
          id="client"
          required
          disabled={loadingClients}
          className="input"
          value={clientId}
          onChange={event => setClientId(event.target.value)}
        >
          <option value="">
            {loadingClients ? 'Loading clients...' : clients.length === 0 ? 'No clients available' : 'Select client'}
          </option>
          {clients.map(client => (
            <option key={client.id} value={client.id}>
              {client.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="period">
          Reporting month *
        </label>
        <input
          id="period"
          required
          type="month"
          className="input"
          value={period}
          onChange={event => setPeriod(event.target.value)}
        />
      </div>
      <div>
        <label className="label" htmlFor="notes">
          Admin notes
        </label>
        <textarea id="notes" className="input min-h-24" value={notes} onChange={event => setNotes(event.target.value)} />
      </div>
      <p className="muted text-xs">
        Only work approved at generation time is included. Generate another version after late approvals.
      </p>
      {demo && <p className="muted text-sm">Report generation is unavailable in demo mode.</p>}
      {error && (
        <p role="alert" className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      <button disabled={busy || !clientId || demo} className="btn btn-primary disabled:opacity-50" type="submit">
        {busy ? 'Generating...' : 'Generate report'}
      </button>
    </form>
  )
}
