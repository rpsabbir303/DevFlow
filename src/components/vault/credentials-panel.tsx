'use client'
import { useState } from 'react'
import { Copy, Eye, EyeOff, ExternalLink, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  CREDENTIAL_CATEGORIES,
  MASKED_SECRET_VALUE,
  type CredentialCustomField,
  type CredentialSecretPayload,
  type VaultCredentialSummary,
} from '@/lib/vault/constants'
import { formatDisplayDate } from '@/lib/dates'

interface Props {
  projectId: string
  userRole: 'ADMIN' | 'DEVELOPER'
  userId: string
  credentials: VaultCredentialSummary[]
  onChanged: () => void
}

const SECRET_LABELS: Array<{ key: keyof Omit<CredentialSecretPayload, 'custom_fields'>; label: string; sensitive: boolean }> = [
  { key: 'username', label: 'Username / Email', sensitive: false },
  { key: 'password', label: 'Password', sensitive: true },
  { key: 'client_id', label: 'Client ID', sensitive: false },
  { key: 'client_secret', label: 'Client Secret', sensitive: true },
  { key: 'api_key', label: 'API Key', sensitive: true },
  { key: 'api_secret', label: 'API Secret', sensitive: true },
]

export function CredentialsPanel({ projectId, userRole, userId, credentials, onChanged }: Props) {
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [revealingId, setRevealingId] = useState<string | null>(null)
  const [revealedMap, setRevealedMap] = useState<Record<string, CredentialSecretPayload>>({})

  // Form state
  const [name, setName] = useState('')
  const [category, setCategory] = useState<string>(CREDENTIAL_CATEGORIES[0])
  const [accountUrl, setAccountUrl] = useState('')
  const [notes, setNotes] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [apiSecret, setApiSecret] = useState('')
  const [customFields, setCustomFields] = useState<CredentialCustomField[]>([])

  function resetForm() {
    setEditingId(null)
    setName('')
    setCategory(CREDENTIAL_CATEGORIES[0])
    setAccountUrl('')
    setNotes('')
    setTagsText('')
    setUsername('')
    setPassword('')
    setClientId('')
    setClientSecret('')
    setApiKey('')
    setApiSecret('')
    setCustomFields([])
    setShowForm(false)
  }

  function startEdit(item: VaultCredentialSummary) {
    setEditingId(item.id)
    setName(item.name)
    setCategory(item.category)
    setAccountUrl(item.account_url || '')
    setNotes(item.notes || '')
    setTagsText(item.tags.join(', '))
    const revealed = revealedMap[item.id]
    setUsername(revealed?.username || '')
    setPassword(revealed?.password || '')
    setClientId(revealed?.client_id || '')
    setClientSecret(revealed?.client_secret || '')
    setApiKey(revealed?.api_key || '')
    setApiSecret(revealed?.api_secret || '')
    setCustomFields(revealed?.custom_fields || [])
    setShowForm(true)
  }

  async function saveCredential(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const tags = tagsText
        .split(',')
        .map(t => t.trim())
        .filter(Boolean)

      const payload: Record<string, unknown> = {
        name: name.trim(),
        category,
        account_url: accountUrl.trim() || null,
        notes: notes.trim() || null,
        tags,
      }

      // On create send all populated fields; on edit only send non-empty secret fields so existing secrets aren't wiped
      if (!editingId || username) payload.username = username
      if (!editingId || password) payload.password = password
      if (!editingId || clientId) payload.client_id = clientId
      if (!editingId || clientSecret) payload.client_secret = clientSecret
      if (!editingId || apiKey) payload.api_key = apiKey
      if (!editingId || apiSecret) payload.api_secret = apiSecret
      if (!editingId || customFields.length > 0) {
        payload.custom_fields = customFields.filter(f => f.label.trim())
      }

      const endpoint = editingId
        ? `/api/projects/${projectId}/vault/credentials/${editingId}`
        : `/api/projects/${projectId}/vault/credentials`

      const res = await fetch(endpoint, {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Could not save credential')

      toast.success(editingId ? 'Credential updated' : 'Credential saved & encrypted')
      resetForm()
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save credential')
    } finally {
      setBusy(false)
    }
  }

  async function toggleReveal(id: string) {
    if (revealedMap[id]) {
      setRevealedMap(prev => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      return
    }
    setRevealingId(id)
    try {
      const res = await fetch(`/api/projects/${projectId}/vault/credentials/${id}/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reveal' }),
      })
      const data = (await res.json().catch(() => ({}))) as { secrets?: CredentialSecretPayload; error?: string }
      if (!res.ok || !data.secrets) throw new Error(data.error || 'Unable to reveal secrets')
      setRevealedMap(prev => ({ ...prev, [id]: data.secrets! }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to reveal secrets')
    } finally {
      setRevealingId(null)
    }
  }

  async function copyField(id: string, field: string, value?: string) {
    try {
      let toCopy = value
      if (toCopy === undefined) {
        const res = await fetch(`/api/projects/${projectId}/vault/credentials/${id}/reveal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'copy', field }),
        })
        const data = (await res.json().catch(() => ({}))) as { secrets?: CredentialSecretPayload; error?: string }
        if (!res.ok || !data.secrets) throw new Error(data.error || 'Unable to copy secret')
        toCopy = (data.secrets as Record<string, unknown>)[field] as string | undefined
      } else {
        // Record copy audit event server-side without logging the value
        await fetch(`/api/projects/${projectId}/vault/credentials/${id}/reveal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'copy', field }),
        }).catch(() => undefined)
      }
      if (!toCopy) throw new Error('No value available to copy')
      await navigator.clipboard.writeText(toCopy)
      toast.success(`Copied ${field.replace(/_/g, ' ')}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Copy failed')
    }
  }

  async function deleteCredential(item: VaultCredentialSummary) {
    if (!window.confirm(`Delete credential "${item.name}"? This action cannot be undone.`)) return
    try {
      const res = await fetch(`/api/projects/${projectId}/vault/credentials/${item.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Could not delete credential')
      toast.success('Credential deleted')
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete credential')
    }
  }

  const filtered = credentials.filter(item => {
    if (categoryFilter && item.category !== categoryFilter) return false
    const q = search.trim().toLowerCase()
    if (!q) return true
    return (
      item.name.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      (item.notes || '').toLowerCase().includes(q) ||
      item.tags.some(t => t.toLowerCase().includes(q))
    )
  })

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <input
          className="input max-w-xs"
          placeholder="Search credentials, tags, notes..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select
          className="input max-w-[210px]"
          value={categoryFilter}
          onChange={e => setCategoryFilter(e.target.value)}
        >
          <option value="">All categories</option>
          {CREDENTIAL_CATEGORIES.map(c => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-primary ml-auto"
          onClick={() => {
            resetForm()
            setShowForm(true)
          }}
        >
          <Plus size={15} />
          Add credential
        </button>
      </div>

      {showForm && (
        <form onSubmit={saveCredential} className="card space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h3 className="font-bold">{editingId ? 'Edit credential' : 'Add new credential'}</h3>
            <button type="button" onClick={resetForm} className="text-xs font-semibold text-slate-500 hover:text-slate-700">
              Cancel
            </button>
          </div>
          {editingId && (
            <p className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800">
              Leave secret fields blank to keep existing encrypted values unchanged.
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Credential Name *</label>
              <input className="input" required value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Production Firebase Admin" />
            </div>
            <div>
              <label className="label">Category *</label>
              <select className="input" value={category} onChange={e => setCategory(e.target.value)}>
                {CREDENTIAL_CATEGORIES.map(c => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Username / Email</label>
              <input className="input" value={username} onChange={e => setUsername(e.target.value)} />
            </div>
            <div>
              <label className="label">Password</label>
              <input className="input" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />
            </div>
            <div>
              <label className="label">Client ID</label>
              <input className="input" value={clientId} onChange={e => setClientId(e.target.value)} />
            </div>
            <div>
              <label className="label">Client Secret</label>
              <input className="input" type="password" autoComplete="new-password" value={clientSecret} onChange={e => setClientSecret(e.target.value)} />
            </div>
            <div>
              <label className="label">API Key</label>
              <input className="input" type="password" autoComplete="new-password" value={apiKey} onChange={e => setApiKey(e.target.value)} />
            </div>
            <div>
              <label className="label">API Secret</label>
              <input className="input" type="password" autoComplete="new-password" value={apiSecret} onChange={e => setApiSecret(e.target.value)} />
            </div>
            <div>
              <label className="label">Account URL</label>
              <input className="input" type="url" placeholder="https://console.firebase.google.com/..." value={accountUrl} onChange={e => setAccountUrl(e.target.value)} />
            </div>
            <div>
              <label className="label">Tags (comma-separated)</label>
              <input className="input" placeholder="ios, oauth, production" value={tagsText} onChange={e => setTagsText(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label">Notes</label>
            <textarea className="input min-h-[70px]" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Setup instructions, 2FA recovery owner, team ID..." />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="label mb-0">Custom Fields</span>
              <button
                type="button"
                className="text-xs font-semibold text-indigo-600 hover:underline"
                onClick={() => setCustomFields(prev => [...prev, { label: '', value: '', is_secret: true }])}
              >
                + Add custom field
              </button>
            </div>
            {customFields.map((field, idx) => (
              <div key={idx} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto] items-center">
                <input
                  className="input"
                  placeholder="Field label (e.g. Team ID)"
                  value={field.label}
                  onChange={e =>
                    setCustomFields(prev => prev.map((f, i) => (i === idx ? { ...f, label: e.target.value } : f)))
                  }
                />
                <input
                  className="input"
                  type={field.is_secret ? 'password' : 'text'}
                  placeholder="Value"
                  value={field.value}
                  onChange={e =>
                    setCustomFields(prev => prev.map((f, i) => (i === idx ? { ...f, value: e.target.value } : f)))
                  }
                />
                <label className="flex items-center gap-1.5 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={Boolean(field.is_secret)}
                    onChange={e =>
                      setCustomFields(prev => prev.map((f, i) => (i === idx ? { ...f, is_secret: e.target.checked } : f)))
                    }
                  />
                  Secret
                </label>
                <button
                  type="button"
                  className="text-xs text-rose-600 hover:underline"
                  onClick={() => setCustomFields(prev => prev.filter((_, i) => i !== idx))}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={resetForm} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">
              {busy ? 'Encrypting & saving...' : editingId ? 'Update credential' : 'Save credential'}
            </button>
          </div>
        </form>
      )}

      {filtered.length === 0 ? (
        <div className="card p-10 text-center">
          <KeyRound className="mx-auto mb-2 text-slate-400" size={24} />
          <p className="text-sm font-medium text-slate-700">No credentials found</p>
          <p className="muted mt-1 text-xs">Store encrypted project credentials like Apple Developer, Firebase, Supabase, or API keys.</p>
        </div>
      ) : (
        <div className="grid gap-4">
          {filtered.map(item => {
            const revealed = revealedMap[item.id]
            const canDelete = userRole === 'ADMIN' || item.created_by === userId
            return (
              <div key={item.id} className="card p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-bold text-slate-900">{item.name}</h3>
                      <span className="badge">{item.category}</span>
                      {item.tags.map(tag => (
                        <span key={tag} className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                          #{tag}
                        </span>
                      ))}
                    </div>
                    <p className="muted mt-1 text-xs">
                      Updated {formatDisplayDate(item.updated_at) || new Date(item.updated_at).toLocaleDateString()}
                      {item.updated_by_name ? ` by ${item.updated_by_name}` : ''}
                      {item.created_by_name ? ` · Created by ${item.created_by_name}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {item.account_url && (
                      <a
                        href={item.account_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secondary px-2.5 py-1.5 text-xs"
                      >
                        <ExternalLink size={13} />
                        Open
                      </a>
                    )}
                    <button
                      type="button"
                      disabled={revealingId === item.id}
                      onClick={() => toggleReveal(item.id)}
                      className="btn btn-secondary px-2.5 py-1.5 text-xs"
                    >
                      {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                      {revealingId === item.id ? 'Decrypting...' : revealed ? 'Hide' : 'Reveal'}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(item)}
                      className="btn btn-secondary px-2.5 py-1.5 text-xs"
                    >
                      <Pencil size={13} />
                      Edit
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => deleteCredential(item)}
                        className="btn btn-secondary !border-rose-200 !text-rose-700 hover:!bg-rose-50 px-2.5 py-1.5 text-xs"
                      >
                        <Trash2 size={13} />
                        Delete
                      </button>
                    )}
                  </div>
                </div>

                {item.notes && <p className="text-xs text-slate-600 whitespace-pre-line">{item.notes}</p>}

                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 pt-1">
                  {SECRET_LABELS.filter(f => item.secret_field_names.includes(f.key)).map(field => {
                    const val = revealed ? revealed[field.key] : undefined
                    return (
                      <div key={field.key} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs">
                        <div className="min-w-0">
                          <p className="muted text-[11px]">{field.label}</p>
                          <p className="truncate font-mono text-slate-800">{val ?? MASKED_SECRET_VALUE}</p>
                        </div>
                        <button
                          type="button"
                          title={`Copy ${field.label}`}
                          onClick={() => copyField(item.id, field.key, val)}
                          className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-800"
                        >
                          <Copy size={13} />
                        </button>
                      </div>
                    )
                  })}
                  {revealed?.custom_fields?.map((cf, idx) => (
                    <div key={`${cf.label}-${idx}`} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="muted text-[11px]">{cf.label}</p>
                        <p className="truncate font-mono text-slate-800">{cf.value || '—'}</p>
                      </div>
                      <button
                        type="button"
                        title={`Copy ${cf.label}`}
                        onClick={() => copyField(item.id, `custom:${cf.label}`, cf.value)}
                        className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-800"
                      >
                        <Copy size={13} />
                      </button>
                    </div>
                  ))}
                  {!revealed &&
                    item.secret_field_names
                      .filter(f => f.startsWith('custom:'))
                      .map(f => (
                        <div key={f} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs">
                          <div className="min-w-0">
                            <p className="muted text-[11px]">{f.slice(7)}</p>
                            <p className="truncate font-mono text-slate-800">{MASKED_SECRET_VALUE}</p>
                          </div>
                        </div>
                      ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
