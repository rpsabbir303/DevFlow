import { ACTIVE_ASSIGNMENTS_CODE } from '@/lib/project-assignments'

export type AssignmentSaveResult =
  | { ok: true }
  | { ok: false; needsRelease: true; error: string }
  | { ok: false; needsRelease: false; error: string }

/** PUTs an assignment payload and normalizes success, "release required", and failure outcomes. */
export async function saveAssignment(url: string, body: Record<string, unknown>): Promise<AssignmentSaveResult> {
  try {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string }
    if (response.ok) return { ok: true }
    if (response.status === 409 && payload.code === ACTIVE_ASSIGNMENTS_CODE) {
      return { ok: false, needsRelease: true, error: payload.error || 'Active task assignments must be released first.' }
    }
    return { ok: false, needsRelease: false, error: payload.error || 'Could not save assignments' }
  } catch (err) {
    return { ok: false, needsRelease: false, error: err instanceof Error ? err.message : 'Could not save assignments' }
  }
}

export async function loadJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: 'no-store' })
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new Error(payload.error || 'Could not load assignment data')
  return payload
}
