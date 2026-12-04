export type Status = 'BACKLOG'|'ASSIGNED'|'IN_PROGRESS'|'SUBMITTED_FOR_REVIEW'|'REVISION_REQUIRED'|'APPROVED'|'CANCELLED'|'PENDING_VERIFICATION'|'REJECTED'|'ACTIVE'|'ARCHIVED'|'PLANNING'|'ON_HOLD'|'COMPLETED'
export type EntityValue = string | number | boolean | null | string[] | Record<string, unknown> | undefined
export type Entity = Record<string, EntityValue> & { id: string }
export type Collection = 'clients'|'projects'|'profiles'|'tasks'|'submissions'|'completed_work'|'time_entries'|'reports'|'notifications'|'activity_logs'
export interface Query { search?: string; status?: string; page?: number; limit?: number; order?: string; ascending?: boolean; eq?: Record<string, string>; select?: string; includeCount?: boolean }
export interface Page<T> { rows: T[]; total: number; error?: string }
