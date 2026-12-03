import { isDemoMode } from '@/lib/config'
import type { Entity } from '@/types/models'

type Item = {
  id: string
  source: string
  title: string
  description: string
  developer: string
  work_date: string
  hours: number
  project: string
}
type Snapshot = {
  client?: { name: string; company_name: string; email: string }
  period?: string
  version?: number
  notes?: string
  items?: Item[]
}
type CompanyBrand = {
  name?: string | null
  report_title?: string | null
  report_footer?: string | null
  signature?: string | null
  logoUrl?: string | null
}

function summarize(items: Item[], key: 'project' | 'developer') {
  const map = new Map<string, { name: string; count: number; hours: number }>()
  for (const item of items) {
    const name = String(item[key] || 'Unassigned')
    const prev = map.get(name) || { name, count: 0, hours: 0 }
    prev.count += 1
    prev.hours += Number(item.hours || 0)
    map.set(name, prev)
  }
  return [...map.values()].sort((a, b) => b.hours - a.hours)
}

export function ReportPreview({ record, branding }: { record: Entity; branding?: CompanyBrand }) {
  const snapshot = (record.snapshot || {}) as Snapshot
  const items = snapshot.items || []
  const total = items.reduce((sum, item) => sum + Number(item.hours || 0), 0)
  const projectSummary = summarize(items, 'project')
  const developerSummary = summarize(items, 'developer')
  const demo = isDemoMode()
  const companyName = branding?.name || 'DevFlow'

  return (
    <article className="card max-w-5xl overflow-hidden">
      <div className="border-b border-slate-200 bg-slate-50 p-7 sm:p-10">
        <div className="flex flex-wrap justify-between gap-5">
          <div>
            <div className="mb-7 flex items-center gap-3">
              {branding?.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={branding.logoUrl} alt={companyName} className="h-10 w-auto max-w-40 object-contain" />
              ) : (
                <div className="grid h-10 w-10 place-items-center rounded-lg bg-indigo-600 font-bold text-white">
                  {companyName.charAt(0).toUpperCase()}
                </div>
              )}
              <span className="text-xl font-bold">{companyName}</span>
            </div>
            <h2 className="text-2xl font-bold">{branding?.report_title || 'Monthly development report'}</h2>
            <p className="muted mt-2">
              {snapshot.period || String(record.period || '')} / Version {snapshot.version || String(record.version || 1)}
            </p>
          </div>
          {demo ? (
            <span className="btn btn-secondary self-start opacity-50">PDF unavailable in demo</span>
          ) : (
            <a href={`/api/reports/${record.id}/pdf`} className="btn btn-primary self-start">
              Download PDF
            </a>
          )}
        </div>
        <div className="mt-8 grid gap-5 text-sm sm:grid-cols-2">
          <div>
            <p className="label">Prepared for</p>
            <p className="font-semibold">{snapshot.client?.company_name || snapshot.client?.name || String(record.client_name || 'Client')}</p>
            <p className="muted">{snapshot.client?.email || '—'}</p>
          </div>
          <div>
            <p className="label">Report summary</p>
            <p>{items.length} approved work items</p>
            <p>{total.toFixed(2)} verified hours</p>
          </div>
        </div>
      </div>
      <div className="space-y-8 p-7 sm:p-10">
        {(projectSummary.length > 0 || developerSummary.length > 0) && (
          <div className="grid gap-6 md:grid-cols-2">
            <section className="rounded-xl border border-slate-200 p-5">
              <h3 className="mb-3 font-bold">Project work summary</h3>
              <ul className="space-y-2 text-sm">
                {projectSummary.map(row => (
                  <li key={row.name} className="flex items-center justify-between gap-2">
                    <span className="font-medium">{row.name}</span>
                    <span className="muted">
                      {row.count} item(s) · {row.hours.toFixed(2)} h
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            <section className="rounded-xl border border-slate-200 p-5">
              <h3 className="mb-3 font-bold">Developer work summary</h3>
              <ul className="space-y-2 text-sm">
                {developerSummary.map(row => (
                  <li key={row.name} className="flex items-center justify-between gap-2">
                    <span className="font-medium">{row.name}</span>
                    <span className="muted">
                      {row.count} item(s) · {row.hours.toFixed(2)} h
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}

        <div>
          <h3 className="mb-5 text-lg font-bold">Approved completed work</h3>
          {items.length ? (
            <div className="space-y-4">
              {items.map(item => (
                <section key={`${item.source}:${item.id}`} className="rounded-xl border border-slate-200 p-5">
                  <div className="flex flex-wrap justify-between gap-3">
                    <div>
                      <h4 className="font-semibold">{item.title}</h4>
                      <p className="muted mt-1 text-xs">
                        {item.project} / {item.developer} / {item.work_date}
                      </p>
                    </div>
                    <span className="badge">{Number(item.hours).toFixed(2)} h</span>
                  </div>
                  <p className="mt-3 whitespace-pre-line text-sm">{item.description}</p>
                </section>
              ))}
            </div>
          ) : (
            <p className="muted rounded-xl bg-slate-50 p-6 text-sm">No approved work for this reporting period.</p>
          )}
        </div>

        {snapshot.notes && (
          <div>
            <h3 className="font-bold">Admin notes</h3>
            <p className="mt-2 whitespace-pre-line text-sm">{snapshot.notes}</p>
          </div>
        )}

        {(branding?.signature || branding?.report_footer) && (
          <div className="border-t border-slate-200 pt-5 text-xs text-slate-600 space-y-1">
            {branding.signature && <p className="font-semibold text-slate-800">Authorized signature: {branding.signature}</p>}
            {branding.report_footer && <p>{branding.report_footer}</p>}
          </div>
        )}
      </div>
    </article>
  )
}
