export interface SupabaseErrorLike {
  code?: string | null
  message?: string | null
  hint?: string | null
}

export function formatDatabaseError(
  error: SupabaseErrorLike | null | undefined,
  fallback = 'Database query failed',
): string | undefined {
  if (!error) return undefined
  const raw = error.message?.trim() || fallback
  if (error.code === '23P01' || /no_overlapping_time/i.test(raw)) {
    return `${error.code ? `${error.code}: ` : ''}Time entry overlaps an existing recorded time entry.`
  }
  if (error.code === '23505') {
    if (/duplicate key/i.test(raw)) {
      return `${error.code}: A record with a matching unique value already exists.`
    }
    return `${error.code}: ${raw}`
  }
  return error.code ? `${error.code}: ${raw}` : raw
}

export function databaseErrorStatus(error: SupabaseErrorLike | null | undefined, fallback = 400): number {
  if (!error?.code) return fallback
  if (error.code === '42501') return 403
  if (error.code === 'PGRST116') return 404
  if (error.code === '23505' || error.code === '23P01') return 409
  if (error.code === '23503' || error.code === '23514' || error.code === '22P02' || error.code === 'P0001') return 400
  if (error.code.startsWith('PGRST') || error.code.startsWith('42')) return 500
  return fallback
}
