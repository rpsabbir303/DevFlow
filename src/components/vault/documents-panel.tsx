'use client'
import { useState } from 'react'
import { Download, Eye, FileText, Pencil, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import {
  DOCUMENT_CATEGORIES,
  formatFileSize,
  type VaultDocumentItem,
} from '@/lib/vault/constants'
import { formatDisplayDate } from '@/lib/dates'

interface Props {
  projectId: string
  userRole: 'ADMIN' | 'DEVELOPER'
  userId: string
  documents: VaultDocumentItem[]
  onChanged: () => void
}

export function DocumentsPanel({ projectId, userRole, userId, documents, onChanged }: Props) {
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [showUpload, setShowUpload] = useState(false)
  const [editing, setEditing] = useState<VaultDocumentItem | null>(null)
  const [busy, setBusy] = useState(false)

  // Upload state
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState('')
  const [category, setCategory] = useState<string>(DOCUMENT_CATEGORIES[0])
  const [description, setDescription] = useState('')
  const [tagsText, setTagsText] = useState('')

  function resetForm() {
    setFile(null)
    setName('')
    setCategory(DOCUMENT_CATEGORIES[0])
    setDescription('')
    setTagsText('')
    setEditing(null)
    setShowUpload(false)
  }

  function startEdit(doc: VaultDocumentItem) {
    setEditing(doc)
    setName(doc.name)
    setCategory(doc.category)
    setDescription(doc.description || '')
    setTagsText(doc.tags.join(', '))
    setShowUpload(false)
  }

  async function uploadDocument(e: React.FormEvent) {
    e.preventDefault()
    if (!file) {
      toast.error('Select a file to upload.')
      return
    }
    setBusy(true)
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('name', name.trim() || file.name)
      form.append('category', category)
      if (description.trim()) form.append('description', description.trim())
      if (tagsText.trim()) form.append('tags', tagsText.trim())

      const res = await fetch(`/api/projects/${projectId}/vault/documents`, {
        method: 'POST',
        body: form,
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Upload failed')
      toast.success('Document uploaded securely')
      resetForm()
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setBusy(false)
    }
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!editing) return
    setBusy(true)
    try {
      const tags = tagsText
        .split(',')
        .map(t => t.trim())
        .filter(Boolean)
      const res = await fetch(`/api/projects/${projectId}/vault/documents/${editing.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          category,
          description: description.trim() || null,
          tags,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Update failed')
      toast.success('Document updated')
      resetForm()
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setBusy(false)
    }
  }

  async function openSigned(doc: VaultDocumentItem, mode: 'preview' | 'download') {
    try {
      const res = await fetch(`/api/projects/${projectId}/vault/documents/${doc.id}?mode=${mode}`)
      const data = (await res.json().catch(() => ({}))) as { signedUrl?: string; fileName?: string; error?: string }
      if (!res.ok || !data.signedUrl) throw new Error(data.error || 'Unable to generate secure link')
      if (mode === 'preview') {
        window.open(data.signedUrl, '_blank', 'noopener,noreferrer')
      } else {
        const a = document.createElement('a')
        a.href = data.signedUrl
        a.download = data.fileName || doc.file_name
        a.rel = 'noopener noreferrer'
        a.target = '_blank'
        a.click()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to open file')
    }
  }

  async function deleteDoc(doc: VaultDocumentItem) {
    if (!window.confirm(`Delete "${doc.name}"? The stored file will be permanently removed.`)) return
    try {
      const res = await fetch(`/api/projects/${projectId}/vault/documents/${doc.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Delete failed')
      toast.success('Document deleted')
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed')
    }
  }

  const filtered = documents.filter(doc => {
    if (categoryFilter && doc.category !== categoryFilter) return false
    const q = search.trim().toLowerCase()
    if (!q) return true
    return (
      doc.name.toLowerCase().includes(q) ||
      doc.file_name.toLowerCase().includes(q) ||
      doc.category.toLowerCase().includes(q) ||
      (doc.description || '').toLowerCase().includes(q) ||
      doc.tags.some(t => t.toLowerCase().includes(q))
    )
  })

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <input
          className="input max-w-xs"
          placeholder="Search files, categories, tags..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select className="input max-w-[220px]" value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}>
          <option value="">All categories</option>
          {DOCUMENT_CATEGORIES.map(c => (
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
            setShowUpload(true)
          }}
        >
          <Upload size={15} />
          Upload file
        </button>
      </div>

      {showUpload && (
        <form onSubmit={uploadDocument} className="card space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h3 className="font-bold">Upload project document</h3>
            <button type="button" onClick={resetForm} className="text-xs font-semibold text-slate-500">
              Cancel
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">File * (max 25 MB)</label>
              <input
                type="file"
                required
                className="input py-1.5 text-xs"
                accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.md,.json,.zip,.png,.jpg,.jpeg,.svg"
                onChange={e => {
                  const f = e.target.files?.[0] || null
                  setFile(f)
                  if (f && !name) setName(f.name)
                }}
              />
            </div>
            <div>
              <label className="label">Display Name *</label>
              <input className="input" required value={name} onChange={e => setName(e.target.value)} />
            </div>
            <div>
              <label className="label">Category *</label>
              <select className="input" value={category} onChange={e => setCategory(e.target.value)}>
                {DOCUMENT_CATEGORIES.map(c => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Tags (comma-separated)</label>
              <input className="input" placeholder="architecture, v2, signed" value={tagsText} onChange={e => setTagsText(e.target.value)} />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Description</label>
              <input className="input" value={description} onChange={e => setDescription(e.target.value)} placeholder="Brief notes about this document" />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={resetForm} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">
              {busy ? 'Uploading...' : 'Upload document'}
            </button>
          </div>
        </form>
      )}

      {editing && (
        <form onSubmit={saveEdit} className="card space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h3 className="font-bold">Edit document metadata</h3>
            <button type="button" onClick={resetForm} className="text-xs font-semibold text-slate-500">
              Cancel
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Name *</label>
              <input className="input" required value={name} onChange={e => setName(e.target.value)} />
            </div>
            <div>
              <label className="label">Category *</label>
              <select className="input" value={category} onChange={e => setCategory(e.target.value)}>
                {DOCUMENT_CATEGORIES.map(c => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Tags (comma-separated)</label>
              <input className="input" value={tagsText} onChange={e => setTagsText(e.target.value)} />
            </div>
            <div>
              <label className="label">Description</label>
              <input className="input" value={description} onChange={e => setDescription(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={resetForm} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">
              {busy ? 'Saving...' : 'Save changes'}
            </button>
          </div>
        </form>
      )}

      {filtered.length === 0 ? (
        <div className="card p-10 text-center">
          <FileText className="mx-auto mb-2 text-slate-400" size={24} />
          <p className="text-sm font-medium text-slate-700">No documents uploaded yet</p>
          <p className="muted mt-1 text-xs">Upload private specifications, API docs, diagrams, agreements, or app assets.</p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-500">
                  <th className="px-4 py-3 font-semibold">Document</th>
                  <th className="px-4 py-3 font-semibold">Category</th>
                  <th className="px-4 py-3 font-semibold">Size</th>
                  <th className="px-4 py-3 font-semibold">Uploaded</th>
                  <th className="px-4 py-3 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map(doc => {
                  const canDelete = userRole === 'ADMIN' || doc.uploaded_by === userId
                  return (
                    <tr key={doc.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{doc.name}</p>
                        <p className="muted text-[11px]">
                          {doc.file_name}
                          {doc.description ? ` · ${doc.description}` : ''}
                        </p>
                        {doc.tags.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {doc.tags.map(t => (
                              <span key={t} className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600">
                                #{t}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className="badge">{doc.category}</span>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{formatFileSize(doc.size_bytes)}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {formatDisplayDate(doc.created_at) || new Date(doc.created_at).toLocaleDateString()}
                        {doc.uploaded_by_name ? <p className="muted text-[11px]">{doc.uploaded_by_name}</p> : null}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          {doc.can_preview && (
                            <button
                              type="button"
                              title="Preview"
                              onClick={() => openSigned(doc, 'preview')}
                              className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                            >
                              <Eye size={14} />
                            </button>
                          )}
                          <button
                            type="button"
                            title="Download"
                            onClick={() => openSigned(doc, 'download')}
                            className="rounded p-1.5 text-indigo-600 hover:bg-indigo-50"
                          >
                            <Download size={14} />
                          </button>
                          <button
                            type="button"
                            title="Rename / Move"
                            onClick={() => startEdit(doc)}
                            className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                          >
                            <Pencil size={14} />
                          </button>
                          {canDelete && (
                            <button
                              type="button"
                              title="Delete"
                              onClick={() => deleteDoc(doc)}
                              className="rounded p-1.5 text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 size={14} />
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
      )}
    </div>
  )
}
