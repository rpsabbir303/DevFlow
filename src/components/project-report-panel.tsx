'use client'
import { useEffect, useState } from 'react'
import { Download, FileBarChart, RefreshCw } from 'lucide-react'
import { titleCase } from '@/config/pages'
import { isDemoMode } from '@/lib/config'
import type { ProjectReportData } from '@/lib/project-report-server'

export function ProjectReportPanel({
  projectId,
  initialData = null,
}: {
  projectId: string
  initialData?: ProjectReportData | null
}) {
  const demo = isDemoMode()
  const [period, setPeriod] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [loading, setLoading] = useState(!demo && !initialData)
  const [error, setError] = useState('')
  const [data, setData] = useState<ProjectReportData | null>(initialData)

  useEffect(() => {
    if (demo) return
    if (initialData && period === '' && refreshTick === 0) return
    let active = true
    const qs = period ? `?period=${encodeURIComponent(period)}` : ''
    fetch(`/api/projects/${projectId}/report${qs}`)
      .then(async res => {
        const payload = (await res.json().catch(() => ({}))) as ProjectReportData & { error?: string }
        if (!res.ok) throw new Error(payload.error || 'Could not load project report')
        return payload
      })
      .then(payload => {
        if (active) {
          setData(payload)
          setError('')
        }
      })
      .catch(err => {
        if (active) setError(err instanceof Error ? err.message : 'Could not load project report')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [demo, initialData, period, projectId, refreshTick])

  if (demo) {
    return (
      <div className="card max-w-4xl p-6 text-sm text-muted-foreground">
        Project reports are generated live from project data and are unavailable in demo mode.
      </div>
    )
  }

  const pdfHref = `/api/projects/${projectId}/report?format=pdf${period ? `&period=${encodeURIComponent(period)}` : ''}`

  return (
    <div className="max-w-5xl space-y-5">
      <div className="card flex flex-wrap items-end justify-between gap-4 p-5">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="project-report-period" className="label">
              Reporting month (optional)
            </label>
            <input
              id="project-report-period"
              type="month"
              className="input !w-auto"
              value={period}
              onChange={e => setPeriod(e.target.value)}
            />
          </div>
          {period && (
            <button type="button" className="btn btn-secondary text-xs" onClick={() => setPeriod('')}>
              All time
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary text-xs"
            disabled={loading}
            onClick={() => {
              setLoading(true)
              setRefreshTick(n => n + 1)
            }}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        <a href={pdfHref} className="btn btn-primary text-xs">
          <Download size={14} />
          Download Project Report PDF
        </a>
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
          {error}
        </p>
      )}

      {loading && !data ? (
        <div className="card p-10 text-center text-sm text-muted-foreground">Generating project report...</div>
      ) : data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="card p-4">
              <p className="muted text-xs">Task completion</p>
              <p className="mt-1 text-2xl font-bold">{data.summary.completion_pct}%</p>
              <p className="muted text-xs">
                {data.summary.approved_tasks} / {data.summary.total_tasks} approved
              </p>
            </div>
            <div className="card p-4">
              <p className="muted text-xs">Verified hours</p>
              <p className="mt-1 text-2xl font-bold">{data.summary.approved_hours.toFixed(1)} h</p>
              <p className="muted text-xs">{data.summary.approved_work_items} approved item(s)</p>
            </div>
            <div className="card p-4">
              <p className="muted text-xs">Logged time</p>
              <p className="mt-1 text-2xl font-bold">{data.summary.logged_hours.toFixed(1)} h</p>
              <p className="muted text-xs">Est. {data.summary.estimated_hours.toFixed(1)} h total</p>
            </div>
            <div className="card p-4">
              <p className="muted text-xs">Pending review</p>
              <p className="mt-1 text-2xl font-bold">{data.summary.pending_work_items}</p>
              <p className="muted text-xs">{data.summary.revision_tasks} task(s) in revision</p>
            </div>
          </div>

          <section className="card p-6">
            <h2 className="mb-3 flex items-center gap-2 font-bold">
              <FileBarChart size={16} className="text-primary" />
              <span>Team contributions ({data.period})</span>
            </h2>
            {data.developer_breakdown.length === 0 ? (
              <p className="muted text-sm">No work submissions recorded for this period yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-2 pr-4 font-semibold">Developer</th>
                      <th className="py-2 pr-4 font-semibold">Approved items</th>
                      <th className="py-2 pr-4 font-semibold">Total items</th>
                      <th className="py-2 font-semibold">Verified hours</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.developer_breakdown.map(row => (
                      <tr key={row.developer}>
                        <td className="py-2.5 pr-4 font-medium">{row.developer}</td>
                        <td className="py-2.5 pr-4">{row.approved_items}</td>
                        <td className="py-2.5 pr-4">{row.total_items}</td>
                        <td className="py-2.5 font-semibold">{row.approved_hours.toFixed(2)} h</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card p-6">
            <h2 className="mb-4 font-bold">Project work items ({data.work_items.length})</h2>
            {data.work_items.length === 0 ? (
              <p className="muted text-sm">No work items recorded for this period.</p>
            ) : (
              <div className="space-y-3">
                {data.work_items.map(item => (
                  <article key={`${item.source}:${item.id}`} className="rounded-xl border border-border p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold text-sm">{item.title}</p>
                        <p className="muted text-xs">
                          {item.developer} · {item.work_date} · {item.hours.toFixed(2)} h
                        </p>
                      </div>
                      <span className="badge">{titleCase(item.status)}</span>
                    </div>
                    {item.description && <p className="mt-2 whitespace-pre-line text-xs text-muted-foreground">{item.description}</p>}
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  )
}
