'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  FileText,
  History,
  KeyRound,
  Link2,
  LoaderCircle,
  ShieldAlert,
  TerminalSquare,
} from 'lucide-react'
import type {
  VaultActivityItem,
  VaultCredentialSummary,
  VaultDocumentItem,
  VaultEnvVarItem,
  VaultLinkItem,
} from '@/lib/vault/constants'
import { formatDisplayDate } from '@/lib/dates'
import { CredentialsPanel } from './credentials-panel'
import { EnvVarsPanel } from './env-vars-panel'
import { DocumentsPanel } from './documents-panel'
import { LinksPanel } from './links-panel'

type VaultSection = 'overview' | 'credentials' | 'env-vars' | 'documents' | 'links' | 'activity'

interface Props {
  projectId: string
  projectName: string
  userRole: 'ADMIN' | 'DEVELOPER'
  userId: string
  encryptionConfigured: boolean
  initialData?: {
    credentials?: VaultCredentialSummary[]
    variables?: VaultEnvVarItem[]
    documents?: VaultDocumentItem[]
    links?: VaultLinkItem[]
    activity?: VaultActivityItem[]
  }
}

type ReloadableSection = 'credentials' | 'env-vars' | 'documents' | 'links'

export function ProjectVault({
  projectId,
  projectName,
  userRole,
  userId,
  encryptionConfigured,
  initialData,
}: Props) {
  const hasInitialData = Boolean(initialData)
  const [section, setSection] = useState<VaultSection>('overview')
  const [loading, setLoading] = useState(!hasInitialData)
  const [error, setError] = useState('')
  const [credentials, setCredentials] = useState<VaultCredentialSummary[]>(initialData?.credentials || [])
  const [variables, setVariables] = useState<VaultEnvVarItem[]>(initialData?.variables || [])
  const [documents, setDocuments] = useState<VaultDocumentItem[]>(initialData?.documents || [])
  const [links, setLinks] = useState<VaultLinkItem[]>(initialData?.links || [])
  const [activity, setActivity] = useState<VaultActivityItem[]>(initialData?.activity || [])
  const [activityFilter, setActivityFilter] = useState('')
  const [overviewSearch, setOverviewSearch] = useState('')

  const loadSections = useCallback(
    async (sectionsToLoad?: ReloadableSection[]) => {
      try {
        const includeParam =
          sectionsToLoad && sectionsToLoad.length > 0
            ? `?include=${encodeURIComponent([...sectionsToLoad, 'activity'].join(','))}&activityLimit=100`
            : '?activityLimit=100'
        const res = await fetch(`/api/projects/${projectId}/vault${includeParam}`, { cache: 'no-store' })
        const data = (await res.json().catch(() => ({}))) as {
          credentials?: VaultCredentialSummary[]
          variables?: VaultEnvVarItem[]
          documents?: VaultDocumentItem[]
          links?: VaultLinkItem[]
          activity?: VaultActivityItem[]
          error?: string
        }
        if (!res.ok) {
          throw new Error(data.error || 'Failed to load Project Vault.')
        }

        setError('')
        if (data.credentials !== undefined) setCredentials(data.credentials)
        if (data.variables !== undefined) setVariables(data.variables)
        if (data.documents !== undefined) setDocuments(data.documents)
        if (data.links !== undefined) setLinks(data.links)
        if (data.activity !== undefined) setActivity(data.activity)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load Project Vault.')
      } finally {
        setLoading(false)
      }
    },
    [projectId],
  )

  const refreshCredentials = useCallback(() => loadSections(['credentials']), [loadSections])
  const refreshEnvVars = useCallback(() => loadSections(['env-vars']), [loadSections])
  const refreshDocuments = useCallback(() => loadSections(['documents']), [loadSections])
  const refreshLinks = useCallback(() => loadSections(['links']), [loadSections])

  useEffect(() => {
    if (hasInitialData) return
    let active = true
    ;(async () => {
      await Promise.resolve()
      if (active) await loadSections()
    })()
    return () => {
      active = false
    }
  }, [hasInitialData, loadSections])

  const recentlyUpdated = useMemo(() => {
    const items: Array<{ id: string; type: VaultSection; typeLabel: string; name: string; category: string; updated_at: string }> = [
      ...credentials.map(c => ({ id: c.id, type: 'credentials' as const, typeLabel: 'Credential', name: c.name, category: c.category, updated_at: c.updated_at })),
      ...variables.map(v => ({ id: v.id, type: 'env-vars' as const, typeLabel: 'Env Var', name: v.env_key, category: v.environment, updated_at: v.updated_at })),
      ...documents.map(d => ({ id: d.id, type: 'documents' as const, typeLabel: 'Document', name: d.name, category: d.category, updated_at: d.updated_at })),
      ...links.map(l => ({ id: l.id, type: 'links' as const, typeLabel: 'Link', name: l.name, category: l.category, updated_at: l.updated_at })),
    ]
    const q = overviewSearch.trim().toLowerCase()
    return items
      .filter(i => !q || i.name.toLowerCase().includes(q) || i.category.toLowerCase().includes(q) || i.typeLabel.toLowerCase().includes(q))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .slice(0, 12)
  }, [credentials, variables, documents, links, overviewSearch])

  const filteredActivity = useMemo(
    () => (activityFilter ? activity.filter(a => a.resource_type === activityFilter) : activity),
    [activity, activityFilter],
  )

  return (
    <div className="space-y-6">
      {!encryptionConfigured && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-border bg-warning p-4 text-sm text-warning-foreground">
          <ShieldAlert className="mt-0.5 shrink-0" size={18} />
          <div>
            <p className="font-semibold">Vault encryption key not configured</p>
            <p className="mt-0.5 text-xs">
              Configure the server-only vault encryption key (32-byte hex or base64) in your deployment environment to store or reveal encrypted credentials and secret environment variables. Plaintext storage of secrets is blocked.
            </p>
          </div>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setSection('credentials')}
          className={`card p-5 text-left transition hover:border-primary/40 ${section === 'credentials' ? 'ring-2 ring-primary/20 border-primary' : ''}`}
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-medium">Total Credentials</span>
            <KeyRound size={16} />
          </div>
          <p className="mt-2 text-2xl font-bold text-foreground">{credentials.length}</p>
        </button>

        <button
          type="button"
          onClick={() => setSection('env-vars')}
          className={`card p-5 text-left transition hover:border-primary/40 ${section === 'env-vars' ? 'ring-2 ring-primary/20 border-primary' : ''}`}
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-medium">Environment Variables</span>
            <TerminalSquare size={16} />
          </div>
          <p className="mt-2 text-2xl font-bold text-foreground">{variables.length}</p>
        </button>

        <button
          type="button"
          onClick={() => setSection('documents')}
          className={`card p-5 text-left transition hover:border-primary/40 ${section === 'documents' ? 'ring-2 ring-primary/20 border-primary' : ''}`}
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-medium">Documents &amp; Files</span>
            <FileText size={16} />
          </div>
          <p className="mt-2 text-2xl font-bold text-foreground">{documents.length}</p>
        </button>

        <button
          type="button"
          onClick={() => setSection('links')}
          className={`card p-5 text-left transition hover:border-primary/40 ${section === 'links' ? 'ring-2 ring-primary/20 border-primary' : ''}`}
        >
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-medium">Important Links</span>
            <Link2 size={16} />
          </div>
          <p className="mt-2 text-2xl font-bold text-foreground">{links.length}</p>
        </button>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
        {(
          [
            ['overview', 'Vault Overview'],
            ['credentials', `Credentials (${credentials.length})`],
            ['env-vars', `Environment Variables (${variables.length})`],
            ['documents', `Documents & Files (${documents.length})`],
            ['links', `Important Links (${links.length})`],
            ['activity', `Activity History (${activity.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSection(key)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              section === key
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-secondary-foreground hover:bg-accent'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
          {error}
        </p>
      )}

      {loading ? (
        <div className="card flex items-center justify-center gap-2 p-12 text-sm text-muted-foreground">
          <LoaderCircle className="animate-spin" size={18} />
          Loading Project Vault for {projectName}...
        </div>
      ) : section === 'overview' ? (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="card p-6 lg:col-span-2 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold">Recently updated resources</h2>
              <input
                className="input max-w-[220px] py-1.5 text-xs"
                placeholder="Quick search vault..."
                value={overviewSearch}
                onChange={e => setOverviewSearch(e.target.value)}
              />
            </div>
            {recentlyUpdated.length === 0 ? (
              <p className="muted text-sm py-6 text-center">
                No resources added to this project vault yet. Choose a category above to add credentials, environment variables, files, or links.
              </p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {recentlyUpdated.map(item => (
                  <li key={`${item.type}-${item.id}`} className="flex items-center justify-between gap-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => setSection(item.type)}
                      className="text-left hover:text-primary"
                    >
                      <p className="font-semibold text-foreground">{item.name}</p>
                      <p className="muted text-xs">
                        {item.typeLabel} · {item.category}
                      </p>
                    </button>
                    <span className="muted text-xs">
                      {formatDisplayDate(item.updated_at) || new Date(item.updated_at).toLocaleDateString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-bold flex items-center gap-1.5">
                <History size={16} />
                Recent vault activity
              </h2>
              <button
                type="button"
                onClick={() => setSection('activity')}
                className="text-xs font-semibold text-primary hover:underline"
              >
                View all
              </button>
            </div>
            {activity.length === 0 ? (
              <p className="muted text-xs">No vault events recorded yet.</p>
            ) : (
              <ul className="space-y-3 text-xs">
                {activity.slice(0, 8).map(ev => (
                  <li key={ev.id} className="border-b border-border pb-2.5 last:border-b-0">
                    <p className="font-semibold text-foreground">{ev.action}</p>
                    <p className="muted mt-0.5">
                      {ev.actor_name || 'User'} · {formatDisplayDate(ev.created_at) || new Date(ev.created_at).toLocaleString()}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : section === 'credentials' ? (
        <CredentialsPanel
          projectId={projectId}
          userRole={userRole}
          userId={userId}
          credentials={credentials}
          onChanged={refreshCredentials}
        />
      ) : section === 'env-vars' ? (
        <EnvVarsPanel
          projectId={projectId}
          userRole={userRole}
          userId={userId}
          variables={variables}
          onChanged={refreshEnvVars}
        />
      ) : section === 'documents' ? (
        <DocumentsPanel
          projectId={projectId}
          userRole={userRole}
          userId={userId}
          documents={documents}
          onChanged={refreshDocuments}
        />
      ) : section === 'links' ? (
        <LinksPanel
          projectId={projectId}
          userRole={userRole}
          userId={userId}
          links={links}
          onChanged={refreshLinks}
        />
      ) : (
        <div className="card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
            <h2 className="font-bold">Resource Activity History</h2>
            <select
              className="input max-w-[200px] py-1.5 text-xs"
              value={activityFilter}
              onChange={e => setActivityFilter(e.target.value)}
            >
              <option value="">All resource types</option>
              <option value="CREDENTIAL">Credentials</option>
              <option value="ENV_VAR">Environment Variables</option>
              <option value="DOCUMENT">Documents</option>
              <option value="LINK">Links</option>
            </select>
          </div>
          {filteredActivity.length === 0 ? (
            <p className="muted p-10 text-center text-sm">No activity recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="px-4 py-3 font-semibold">Action</th>
                    <th className="px-4 py-3 font-semibold">Resource</th>
                    <th className="px-4 py-3 font-semibold">Actor</th>
                    <th className="px-4 py-3 font-semibold">Details</th>
                    <th className="px-4 py-3 font-semibold">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredActivity.map(ev => (
                    <tr key={ev.id} className="hover:bg-muted/70">
                      <td className="px-4 py-3 font-semibold text-foreground">{ev.action}</td>
                      <td className="px-4 py-3">
                        <span className="badge">{ev.resource_type}</span>
                      </td>
                      <td className="px-4 py-3 text-secondary-foreground">{ev.actor_name || 'User'}</td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {ev.metadata
                          ? Object.entries(ev.metadata)
                              .map(([k, v]) => `${k}: ${String(v)}`)
                              .join(' · ')
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {formatDisplayDate(ev.created_at) || new Date(ev.created_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
