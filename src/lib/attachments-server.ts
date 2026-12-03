import { isDemoMode } from './config'
import { supabaseServer } from './supabase/server'
import { createPrivateSignedUrl, WORK_ATTACHMENTS_BUCKET } from './supabase/storage'
import type { AttachmentItem } from '@/components/evidence-attachments'

export async function getWorkAttachments(
  parentKind: 'submissions' | 'completed_work',
  parentId: string,
): Promise<{ items: AttachmentItem[]; error?: string }> {
  if (isDemoMode()) return { items: [] }
  const db = await supabaseServer()
  if (!db) return { items: [], error: 'Supabase unavailable' }

  const col = parentKind === 'submissions' ? 'submission_id' : 'completed_work_id'
  const { data, error } = await db
    .from('attachments')
    .select('id,file_name,size_bytes,content_type,storage_path,created_at')
    .eq(col, parentId)
    .order('created_at', { ascending: true })

  if (error) {
    return { items: [], error: error.code ? `${error.code}: ${error.message}` : error.message }
  }

  const items: AttachmentItem[] = await Promise.all(
    (data || []).map(async row => ({
      id: String(row.id),
      file_name: String(row.file_name),
      size_bytes: Number(row.size_bytes),
      content_type: String(row.content_type),
      created_at: row.created_at ? String(row.created_at) : undefined,
      downloadUrl: `/api/attachments/${row.id}`,
      signedUrl: String(row.content_type).startsWith('image/')
        ? await createPrivateSignedUrl(db, WORK_ATTACHMENTS_BUCKET, String(row.storage_path), 300)
        : null,
    })),
  )

  return { items }
}
