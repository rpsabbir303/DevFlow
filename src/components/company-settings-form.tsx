'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Upload } from 'lucide-react'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'

export function CompanySettingsForm({
  initial,
  initialLogoUrl,
}: {
  initial: {
    name?: string | null
    email?: string | null
    phone?: string | null
    address?: string | null
    website?: string | null
    report_title?: string | null
    report_footer?: string | null
    signature?: string | null
    default_report_notes?: string | null
    timezone?: string | null
    date_format?: string | null
  } | null
  initialLogoUrl: string | null
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [name, setName] = useState(initial?.name || 'DevFlow')
  const [email, setEmail] = useState(initial?.email || '')
  const [phone, setPhone] = useState(initial?.phone || '')
  const [address, setAddress] = useState(initial?.address || '')
  const [website, setWebsite] = useState(initial?.website || '')
  const [reportTitle, setReportTitle] = useState(initial?.report_title || 'Monthly Development Report')
  const [reportFooter, setReportFooter] = useState(initial?.report_footer || '')
  const [signature, setSignature] = useState(initial?.signature || '')
  const [defaultNotes, setDefaultNotes] = useState(initial?.default_report_notes || '')
  const [timezone, setTimezone] = useState(initial?.timezone || 'Asia/Dhaka')
  const [dateFormat, setDateFormat] = useState(initial?.date_format || 'MMM d, yyyy')
  const [logoUrl, setLogoUrl] = useState<string | null>(initialLogoUrl)
  const [busy, setBusy] = useState(false)
  const [busyLogo, setBusyLogo] = useState(false)
  const [error, setError] = useState('')

  async function uploadLogo(file: File | undefined) {
    if (!file || demo) return
    setBusyLogo(true)
    setError('')
    try {
      const form = new FormData()
      form.append('kind', 'logo')
      form.append('file', file)
      const response = await fetch('/api/assets', { method: 'POST', body: form })
      const payload = (await response.json().catch(() => ({}))) as { signedUrl?: string; error?: string }
      if (!response.ok) throw new Error(payload.error || 'Logo upload failed')
      setLogoUrl(payload.signedUrl || null)
      toast.success('Company logo updated')
      router.refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Logo upload failed'
      setError(msg)
      toast.error(msg)
    } finally {
      setBusyLogo(false)
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/settings/company', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          phone: phone.trim(),
          address: address.trim(),
          website: website.trim(),
          report_title: reportTitle.trim(),
          report_footer: reportFooter.trim(),
          signature: signature.trim(),
          default_report_notes: defaultNotes.trim(),
          timezone: timezone.trim(),
          date_format: dateFormat.trim(),
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(payload.error || 'Could not save company settings')
      toast.success('Company settings saved')
      router.refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Save failed'
      setError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} className="card max-w-3xl space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-5">
        <div className="flex items-center gap-4">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt="Company logo" className="h-14 w-auto max-w-40 rounded-lg border border-border object-contain p-1" />
          ) : (
            <div className="grid h-14 w-14 place-items-center rounded-xl bg-primary text-lg font-bold text-primary-foreground">
              {name.charAt(0).toUpperCase() || 'D'}
            </div>
          )}
          <div>
            <p className="font-semibold">Company branding logo</p>
            <p className="muted text-xs">PNG, JPEG, or WebP up to 2 MiB. Embedded in private reports & PDFs (PNG/JPEG).</p>
          </div>
        </div>
        {!demo && (
          <label className="btn btn-secondary cursor-pointer">
            <Upload size={15} />
            <span>{busyLogo ? 'Uploading...' : 'Upload logo'}</span>
            <input
              type="file"
              disabled={busyLogo}
              accept=".png,.jpg,.jpeg,.webp"
              className="sr-only"
              onChange={e => {
                void uploadLogo(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="co-name">
            Agency name *
          </label>
          <input id="co-name" required minLength={2} className="input" value={name} onChange={e => setName(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-email">
            Contact email
          </label>
          <input id="co-email" type="email" className="input" value={email} onChange={e => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-phone">
            Phone
          </label>
          <input id="co-phone" className="input" value={phone} onChange={e => setPhone(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-website">
            Website
          </label>
          <input id="co-website" type="url" placeholder="https://..." className="input" value={website} onChange={e => setWebsite(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="co-address">
            Address
          </label>
          <input id="co-address" className="input" value={address} onChange={e => setAddress(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-report-title">
            Default report title
          </label>
          <input id="co-report-title" className="input" value={reportTitle} onChange={e => setReportTitle(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-signature">
            Authorized signature
          </label>
          <input id="co-signature" className="input" value={signature} onChange={e => setSignature(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-timezone">
            Business timezone *
          </label>
          <input id="co-timezone" required className="input" value={timezone} onChange={e => setTimezone(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="co-date-format">
            Date format *
          </label>
          <input id="co-date-format" required className="input" value={dateFormat} onChange={e => setDateFormat(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="co-report-footer">
            Report footer
          </label>
          <input id="co-report-footer" className="input" value={reportFooter} onChange={e => setReportFooter(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="co-default-notes">
            Default report notes
          </label>
          <textarea id="co-default-notes" className="input min-h-24" value={defaultNotes} onChange={e => setDefaultNotes(e.target.value)} />
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      {demo && <p className="muted text-sm">Settings editing is unavailable in demo mode.</p>}
      <button type="submit" disabled={busy || demo} className="btn btn-primary disabled:opacity-50">
        {busy ? 'Saving...' : 'Save settings'}
      </button>
    </form>
  )
}
