'use client'
import { useMemo, useState } from 'react'
import { Copy, Download, Eye, EyeOff, Lock, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import {
  ENV_PRESETS,
  isProductionEnvironment,
  MASKED_SECRET_VALUE,
  type VaultEnvVarItem,
} from '@/lib/vault/constants'
import { formatDisplayDate } from '@/lib/dates'

interface Props {
  projectId: string
  userRole: 'ADMIN' | 'DEVELOPER'
  userId: string
  variables: VaultEnvVarItem[]
  onChanged: () => void
}

export function EnvVarsPanel({ projectId, userRole, userId, variables, onChanged }: Props) {
  const [search, setSearch] = useState('')
  const [envFilter, setEnvFilter] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [revealedValues, setRevealedValues] = useState<Record<string, string>>({})

  // Add/edit form
  const [envPreset, setEnvPreset] = useState<string>('Development')
  const [customEnv, setCustomEnv] = useState('')
  const [envKey, setEnvKey] = useState('')
  const [envValue, setEnvValue] = useState('')
  const [description, setDescription] = useState('')
  const [isSecret, setIsSecret] = useState(true)

  // Import form
  const [importEnv, setImportEnv] = useState('Development')
  const [importContent, setImportContent] = useState('')
  const [importOverwrite, setImportOverwrite] = useState(false)

  const environments = useMemo(() => {
    const set = new Set<string>(['Development', 'Staging', 'Production'])
    for (const v of variables) set.add(v.environment)
    return Array.from(set)
  }, [variables])

  function resetForm() {
    setEditingId(null)
    setEnvPreset('Development')
    setCustomEnv('')
    setEnvKey('')
    setEnvValue('')
    setDescription('')
    setIsSecret(true)
    setShowAdd(false)
  }

  function startEdit(item: VaultEnvVarItem) {
    setEditingId(item.id)
    if (ENV_PRESETS.includes(item.environment as (typeof ENV_PRESETS)[number])) {
      setEnvPreset(item.environment)
      setCustomEnv('')
    } else {
      setEnvPreset('Custom')
      setCustomEnv(item.environment)
    }
    setEnvKey(item.env_key)
    setEnvValue(item.is_secret ? revealedValues[item.id] || '' : item.value)
    setDescription(item.description || '')
    setIsSecret(item.is_secret)
    setShowAdd(true)
    setShowImport(false)
  }

  async function saveVariable(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const environment = envPreset === 'Custom' ? customEnv.trim() : envPreset
      if (!environment) throw new Error('Specify a custom environment name.')
      const payload: Record<string, unknown> = {
        env_key: envKey.trim(),
        environment,
        description: description.trim() || null,
        is_secret: isSecret,
      }
      if (!editingId || envValue !== '') payload.value = envValue

      const url = editingId
        ? `/api/projects/${projectId}/vault/env-vars/${editingId}`
        : `/api/projects/${projectId}/vault/env-vars`
      const res = await fetch(url, {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Could not save environment variable')
      toast.success(editingId ? 'Variable updated' : 'Variable added')
      resetForm()
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save environment variable')
    } finally {
      setBusy(false)
    }
  }

  async function submitImport(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const res = await fetch(`/api/projects/${projectId}/vault/env-vars/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environment: importEnv,
          content: importContent,
          overwrite: importOverwrite,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { imported?: number; error?: string }
      if (!res.ok) throw new Error(data.error || 'Import failed')
      toast.success(`Imported ${data.imported ?? 0} variable(s) into ${importEnv}`)
      setImportContent('')
      setShowImport(false)
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setBusy(false)
    }
  }

  async function revealVar(item: VaultEnvVarItem) {
    if (revealedValues[item.id] !== undefined) {
      setRevealedValues(prev => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
      return
    }
    try {
      const res = await fetch(`/api/projects/${projectId}/vault/env-vars/${item.id}/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reveal' }),
      })
      const data = (await res.json().catch(() => ({}))) as { value?: string; error?: string }
      if (!res.ok || data.value === undefined) throw new Error(data.error || 'Unable to reveal value')
      setRevealedValues(prev => ({ ...prev, [item.id]: data.value! }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to reveal value')
    }
  }

  async function copyVar(item: VaultEnvVarItem) {
    try {
      let val = item.is_secret ? revealedValues[item.id] : item.value
      if (val === undefined) {
        const res = await fetch(`/api/projects/${projectId}/vault/env-vars/${item.id}/reveal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'copy' }),
        })
        const data = (await res.json().catch(() => ({}))) as { value?: string; error?: string }
        if (!res.ok || data.value === undefined) throw new Error(data.error || 'Unable to copy value')
        val = data.value
      }
      await navigator.clipboard.writeText(val)
      toast.success(`Copied ${item.env_key}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Copy failed')
    }
  }

  async function exportEnv(environment: string, copyOnly = false) {
    try {
      const res = await fetch(
        `/api/projects/${projectId}/vault/env-vars/export?environment=${encodeURIComponent(environment)}`,
      )
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error || 'Export failed')
      }
      const text = await res.text()
      if (copyOnly) {
        await navigator.clipboard.writeText(text)
        toast.success(`Copied ${environment} .env configuration`)
        return
      }
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${environment.toLowerCase()}.env`
      a.click()
      URL.revokeObjectURL(url)
      toast.success(`Exported ${environment}.env`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Export failed')
    }
  }

  async function deleteVar(item: VaultEnvVarItem) {
    if (!window.confirm(`Delete ${item.env_key} (${item.environment})?`)) return
    try {
      const res = await fetch(`/api/projects/${projectId}/vault/env-vars/${item.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Delete failed')
      toast.success('Variable deleted')
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed')
    }
  }

  const filtered = variables.filter(v => {
    if (envFilter && v.environment !== envFilter) return false
    const q = search.trim().toLowerCase()
    if (!q) return true
    return (
      v.env_key.toLowerCase().includes(q) ||
      v.environment.toLowerCase().includes(q) ||
      (v.description || '').toLowerCase().includes(q)
    )
  })

  const grouped = useMemo(() => {
    const map = new Map<string, VaultEnvVarItem[]>()
    for (const item of filtered) {
      const arr = map.get(item.environment) || []
      arr.push(item)
      map.set(item.environment, arr)
    }
    return Array.from(map.entries())
  }, [filtered])

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <input
          className="input max-w-xs"
          placeholder="Search variable key or description..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select className="input max-w-[180px]" value={envFilter} onChange={e => setEnvFilter(e.target.value)}>
          <option value="">All environments</option>
          {environments.map(env => (
            <option key={env} value={env}>
              {env}
            </option>
          ))}
        </select>
        <div className="ml-auto flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setShowImport(!showImport)
              setShowAdd(false)
            }}
          >
            <Upload size={15} />
            Import .env
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              resetForm()
              setShowAdd(true)
              setShowImport(false)
            }}
          >
            <Plus size={15} />
            Add variable
          </button>
        </div>
      </div>

      {showAdd && (
        <form onSubmit={saveVariable} className="card space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h3 className="font-bold">{editingId ? 'Edit environment variable' : 'Add environment variable'}</h3>
            <button type="button" onClick={resetForm} className="text-xs font-semibold text-slate-500">
              Cancel
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Key *</label>
              <input
                className="input font-mono"
                required
                placeholder="DATABASE_URL"
                value={envKey}
                onChange={e => setEnvKey(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Environment *</label>
              <select className="input" value={envPreset} onChange={e => setEnvPreset(e.target.value)}>
                {ENV_PRESETS.map(p => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            {envPreset === 'Custom' && (
              <div>
                <label className="label">Custom Environment Name *</label>
                <input
                  className="input"
                  required
                  placeholder="e.g. QA or Preview"
                  value={customEnv}
                  onChange={e => setCustomEnv(e.target.value)}
                />
              </div>
            )}
            <div className={envPreset === 'Custom' ? '' : 'sm:col-span-2'}>
              <label className="label">Value {editingId && isSecret ? '(leave blank to keep current)' : '*'}</label>
              <input
                className="input font-mono"
                type={isSecret ? 'password' : 'text'}
                required={!editingId || !isSecret}
                value={envValue}
                onChange={e => setEnvValue(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Description</label>
              <input className="input" value={description} onChange={e => setDescription(e.target.value)} placeholder="Purpose of this variable" />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={isSecret} onChange={e => setIsSecret(e.target.checked)} />
            Encrypt as secret (masked by default; Production secrets require Admin access)
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={resetForm} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">
              {busy ? 'Saving...' : editingId ? 'Update variable' : 'Save variable'}
            </button>
          </div>
        </form>
      )}

      {showImport && (
        <form onSubmit={submitImport} className="card space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h3 className="font-bold">Import .env file</h3>
            <button type="button" onClick={() => setShowImport(false)} className="text-xs font-semibold text-slate-500">
              Cancel
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Target Environment</label>
              <select className="input" value={importEnv} onChange={e => setImportEnv(e.target.value)}>
                {environments.map(env => (
                  <option key={env} value={env}>
                    {env}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Upload .env File (optional)</label>
              <input
                type="file"
                accept=".env,.txt,text/plain"
                className="input py-1.5 text-xs"
                onChange={async e => {
                  const f = e.target.files?.[0]
                  if (!f) return
                  const text = await f.text()
                  setImportContent(text)
                }}
              />
            </div>
          </div>
          <div>
            <label className="label">.env Content *</label>
            <textarea
              className="input min-h-[140px] font-mono text-xs"
              required
              placeholder={'NEXT_PUBLIC_API_URL=https://api.example.com\nDATABASE_URL=postgres://...'}
              value={importContent}
              onChange={e => setImportContent(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" checked={importOverwrite} onChange={e => setImportOverwrite(e.target.checked)} />
            Overwrite existing keys in {importEnv}
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowImport(false)} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">
              {busy ? 'Importing...' : 'Import variables'}
            </button>
          </div>
        </form>
      )}

      {grouped.length === 0 ? (
        <div className="card p-10 text-center text-sm text-slate-500">
          No environment variables stored for this project yet.
        </div>
      ) : (
        <div className="space-y-4">
          {grouped.map(([envName, items]) => {
            const canExportEnv = userRole === 'ADMIN' || !isProductionEnvironment(envName)
            return (
              <div key={envName} className="card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-4 py-3">
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-slate-900">{envName}</h3>
                    <span className="badge">{items.length}</span>
                    {isProductionEnvironment(envName) && (
                      <span className="badge !bg-rose-50 !text-rose-700">Protected</span>
                    )}
                  </div>
                  {canExportEnv && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => exportEnv(envName, true)}
                        className="btn btn-secondary px-2.5 py-1 text-xs"
                      >
                        <Copy size={13} />
                        Copy .env
                      </button>
                      <button
                        type="button"
                        onClick={() => exportEnv(envName, false)}
                        className="btn btn-secondary px-2.5 py-1 text-xs"
                      >
                        <Download size={13} />
                        Export .env
                      </button>
                    </div>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-slate-500">
                        <th className="px-4 py-2.5 font-semibold">Key</th>
                        <th className="px-4 py-2.5 font-semibold">Value</th>
                        <th className="px-4 py-2.5 font-semibold">Updated</th>
                        <th className="px-4 py-2.5 font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {items.map(item => {
                        const revealed = revealedValues[item.id]
                        const displayVal = item.is_secret ? revealed ?? MASKED_SECRET_VALUE : item.value
                        const canDelete =
                          (userRole === 'ADMIN' || item.created_by === userId) &&
                          (!item.is_secret || userRole === 'ADMIN' || !isProductionEnvironment(item.environment))
                        const canEdit =
                          !item.is_secret || userRole === 'ADMIN' || !isProductionEnvironment(item.environment)

                        return (
                          <tr key={item.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5">
                              <p className="font-mono font-semibold text-slate-900">{item.env_key}</p>
                              {item.description && <p className="muted text-[11px]">{item.description}</p>}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-2">
                                <span className="max-w-xs truncate font-mono text-slate-700">{displayVal}</span>
                                {item.is_secret && !item.can_reveal && (
                                  <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                                    <Lock size={10} /> Admin only
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-slate-500">
                              {formatDisplayDate(item.updated_at) || new Date(item.updated_at).toLocaleDateString()}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-1.5">
                                {item.is_secret && item.can_reveal && (
                                  <button
                                    type="button"
                                    title={revealed !== undefined ? 'Hide' : 'Reveal'}
                                    onClick={() => revealVar(item)}
                                    className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                                  >
                                    {revealed !== undefined ? <EyeOff size={13} /> : <Eye size={13} />}
                                  </button>
                                )}
                                {item.can_reveal && (
                                  <button
                                    type="button"
                                    title="Copy value"
                                    onClick={() => copyVar(item)}
                                    className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                                  >
                                    <Copy size={13} />
                                  </button>
                                )}
                                {canEdit && (
                                  <button
                                    type="button"
                                    title="Edit"
                                    onClick={() => startEdit(item)}
                                    className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                                  >
                                    <Pencil size={13} />
                                  </button>
                                )}
                                {canDelete && (
                                  <button
                                    type="button"
                                    title="Delete"
                                    onClick={() => deleteVar(item)}
                                    className="rounded p-1.5 text-rose-600 hover:bg-rose-50"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
