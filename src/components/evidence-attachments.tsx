'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Download, FileText, Paperclip, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'

export type AttachmentItem = {
  id: string
  file_name: string
  size_bytes: number
  content_type: string
  created_at?: string
  downloadUrl: string
  signedUrl?: string | null
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function EvidenceAttachments({
  parentKind,
  parentId,
  initial,
  canManage,
}: {
  parentKind: 'submissions' | 'completed_work'
  parentId: string
  initial: AttachmentItem[]
  canManage: boolean
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [items, setItems] = useState<AttachmentItem[]>(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function uploadFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    setBusy(true)
    setError('')
    try {
      for (const file of Array.from(files)) {
        const form = new FormData()
        form.append('parentKind', parentKind)
        form.append('parentId', parentId)
        form.append('file', file)
        const res = await fetch('/api/attachments', { method: 'POST', body: form })
        const payload = (await res.json().catch(() => ({}))) as {
          attachment?: { id: string; file_name: string; size_bytes: number; content_type: string; created_at?: string }
          error?: string
        }
        if (!res.ok || !payload.attachment) {
          throw new Error(payload.error || `Could not upload ${file.name}`)
        }
        const added: AttachmentItem = {
          ...payload.attachment,
          downloadUrl: `/api/attachments/${payload.attachment.id}`,
        }
        setItems(prev => [...prev, added])
      }
      toast.success('Evidence uploaded')
      router.refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed'
      setError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    if (!window.confirm('Delete this attachment?')) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/attachments/${id}`, { method: 'DELETE' })
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(payload.error || 'Could not delete attachment')
      setItems(prev => prev.filter(item => item.id !== id))
      toast.success('Attachment removed')
      router.refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Delete failed'
      setError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card mt-6 max-w-4xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Paperclip size={18} className="text-indigo-600" />
          <h2 className="font-bold">Submitted evidence ({items.length})</h2>
        </div>
        {canManage && !demo && (
          <label className="btn btn-secondary cursor-pointer">
            <Upload size={15} />
            <span>{busy ? 'Uploading...' : 'Attach file'}</span>
            <input
              type="file"
              multiple
              disabled={busy}
              accept=".png,.jpg,.jpeg,.webp,.pdf,.txt,.zip"
              className="sr-only"
              onChange={e => {
                uploadFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </label>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">
          {error}
        </p>
      )}

      {items.length === 0 ? (
        <p className="muted mt-4 text-sm">No files attached to this work item.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {items.map(item => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
              <div className="flex items-center gap-3 min-w-0">
                {item.signedUrl && item.content_type.startsWith('image/') ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.signedUrl}
                    alt={item.file_name}
                    className="h-12 w-12 shrink-0 rounded-lg object-cover border border-slate-200"
                  />
                ) : (
                  <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600">
                    <FileText size={20} />
                  </span>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{item.file_name}</p>
                  <p className="muted text-xs">
                    {formatBytes(item.size_bytes)} · {item.content_type}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!demo && (
                  <a
                    href={item.downloadUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary"
                  >
                    <Download size={15} />
                    <span>Download</span>
                  </a>
                )}
                {canManage && !demo && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => remove(item.id)}
                    className="btn btn-danger disabled:opacity-50"
                    aria-label={`Delete ${item.file_name}`}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
