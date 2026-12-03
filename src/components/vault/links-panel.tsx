'use client'
import { useMemo, useState } from 'react'
import { Copy, ExternalLink, Link2, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { LINK_CATEGORIES, type VaultLinkItem } from '@/lib/vault/constants'
import { formatDisplayDate } from '@/lib/dates'

interface Props {
  projectId: string
  userRole: 'ADMIN' | 'DEVELOPER'
  userId: string
  links: VaultLinkItem[]
  onChanged: () => void
}

export function LinksPanel({ projectId, userRole, userId, links, onChanged }: Props) {
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [category, setCategory] = useState<string>(LINK_CATEGORIES[0])
  const [description, setDescription] = useState('')
  const [tagsText, setTagsText] = useState('')

  function resetForm() {
    setEditingId(null)
    setName('')
    setUrl('')
    setCategory(LINK_CATEGORIES[0])
    setDescription('')
    setTagsText('')
    setShowForm(false)
  }

  function startEdit(item: VaultLinkItem) {
    setEditingId(item.id)
    setName(item.name)
    setUrl(item.url)
    setCategory(item.category)
    setDescription(item.description || '')
    setTagsText(item.tags.join(', '))
    setShowForm(true)
  }

  async function saveLink(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const tags = tagsText
        .split(',')
        .map(t => t.trim())
        .filter(Boolean)

      const endpoint = editingId
        ? `/api/projects/${projectId}/vault/links/${editingId}`
        : `/api/projects/${projectId}/vault/links`

      const res = await fetch(endpoint, {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          url: url.trim(),
          category,
          description: description.trim() || null,
          tags,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Could not save link')
      toast.success(editingId ? 'Link updated' : 'Link added')
      resetForm()
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save link')
    } finally {
      setBusy(false)
    }
  }

  async function deleteLink(item: VaultLinkItem) {
    if (!window.confirm(`Delete link "${item.name}"?`)) return
    try {
      const res = await fetch(`/api/projects/${projectId}/vault/links/${item.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Delete failed')
      toast.success('Link deleted')
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed')
    }
  }

  async function copyUrl(rawUrl: string) {
    await navigator.clipboard.writeText(rawUrl)
    toast.success('URL copied')
  }

  const filtered = links.filter(item => {
    if (categoryFilter && item.category !== categoryFilter) return false
    const q = search.trim().toLowerCase()
    if (!q) return true
    return (
      item.name.toLowerCase().includes(q) ||
      item.url.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      (item.description || '').toLowerCase().includes(q) ||
      item.tags.some(t => t.toLowerCase().includes(q))
    )
  })

  const grouped = useMemo(() => {
    const map = new Map<string, VaultLinkItem[]>()
    for (const item of filtered) {
      const arr = map.get(item.category) || []
      arr.push(item)
      map.set(item.category, arr)
    }
    return Array.from(map.entries())
  }, [filtered])

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <input
          className="input max-w-xs"
          placeholder="Search links, URLs, tags..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select className="input max-w-[220px]" value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}>
          <option value="">All categories</option>
          {LINK_CATEGORIES.map(c => (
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
          Add link
        </button>
      </div>

      {showForm && (
        <form onSubmit={saveLink} className="card space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h3 className="font-bold">{editingId ? 'Edit link' : 'Add important link'}</h3>
            <button type="button" onClick={resetForm} className="text-xs font-semibold text-slate-500">
              Cancel
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Link Name *</label>
              <input className="input" required value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Production Vercel Dashboard" />
            </div>
            <div>
              <label className="label">Category *</label>
              <select className="input" value={category} onChange={e => setCategory(e.target.value)}>
                {LINK_CATEGORIES.map(c => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="label">URL * (https:// or http://)</label>
              <input className="input" type="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="https://..." />
            </div>
            <div>
              <label className="label">Description</label>
              <input className="input" value={description} onChange={e => setDescription(e.target.value)} />
            </div>
            <div>
              <label className="label">Tags (comma-separated)</label>
              <input className="input" placeholder="frontend, prod" value={tagsText} onChange={e => setTagsText(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={resetForm} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">
              {busy ? 'Saving...' : editingId ? 'Update link' : 'Save link'}
            </button>
          </div>
        </form>
      )}

      {grouped.length === 0 ? (
        <div className="card p-10 text-center">
          <Link2 className="mx-auto mb-2 text-slate-400" size={24} />
          <p className="text-sm font-medium text-slate-700">No important links saved yet</p>
          <p className="muted mt-1 text-xs">Add GitHub repos, Figma files, staging/production URLs, Swagger docs, and cloud consoles.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {grouped.map(([cat, items]) => (
            <div key={cat} className="card overflow-hidden">
              <div className="border-b border-slate-100 bg-slate-50/80 px-4 py-2.5 flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">{cat}</h3>
                <span className="badge">{items.length}</span>
              </div>
              <ul className="divide-y divide-slate-100">
                {items.map(item => {
                  const canDelete = userRole === 'ADMIN' || item.created_by === userId
                  return (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50/70">
                      <div className="min-w-0">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 font-semibold text-indigo-600 hover:underline text-sm"
                        >
                          {item.name}
                          <ExternalLink size={13} />
                        </a>
                        <p className="muted truncate text-xs">{item.url}</p>
                        {item.description && <p className="mt-0.5 text-xs text-slate-600">{item.description}</p>}
                        <p className="muted mt-1 text-[11px]">
                          Updated {formatDisplayDate(item.updated_at) || new Date(item.updated_at).toLocaleDateString()}
                          {item.created_by_name ? ` · Added by ${item.created_by_name}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          title="Copy URL"
                          onClick={() => copyUrl(item.url)}
                          className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                        >
                          <Copy size={14} />
                        </button>
                        <button
                          type="button"
                          title="Edit link"
                          onClick={() => startEdit(item)}
                          className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                        >
                          <Pencil size={14} />
                        </button>
                        {canDelete && (
                          <button
                            type="button"
                            title="Delete link"
                            onClick={() => deleteLink(item)}
                            className="rounded p-1.5 text-rose-600 hover:bg-rose-50"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
