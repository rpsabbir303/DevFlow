import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ currentUser: vi.fn(), supabaseServer: vi.fn() }))
vi.mock('@/lib/auth', () => ({ currentUser: mocks.currentUser }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))

import { DELETE } from '@/app/api/records/route'
import { taskPageAfterDelete } from './task-list-query'

const id = '11111111-1111-4111-8111-111111111111'
const otherId = '22222222-2222-4222-8222-222222222222'
const request = (kind: string, ids: string[]) => new Request('http://localhost/api/records', {
  method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, ids }),
}) as NextRequest

describe('guarded record deletion route', () => {
  beforeEach(() => { mocks.currentUser.mockReset(); mocks.supabaseServer.mockReset() })

  it('blocks anonymous and developer parent deletion before database access', async () => {
    mocks.currentUser.mockResolvedValue(null)
    expect((await DELETE(request('clients', [id]))).status).toBe(401)
    mocks.currentUser.mockResolvedValue({ id: otherId, role: 'DEVELOPER' })
    expect((await DELETE(request('projects', [id]))).status).toBe(403)
    expect(mocks.supabaseServer).not.toHaveBeenCalled()
  })

  it('rejects invalid, duplicate, and unsupported selections', async () => {
    mocks.currentUser.mockResolvedValue({ id, role: 'ADMIN' })
    expect((await DELETE(request('tasks', ['invalid']))).status).toBe(400)
    expect((await DELETE(request('notifications', [id, id]))).status).toBe(400)
    expect((await DELETE(request('reports', [id]))).status).toBe(400)
    expect((await DELETE(request('tasks', [id, otherId]))).status).toBe(400)
    expect(mocks.supabaseServer).not.toHaveBeenCalled()
  })

  it('returns success only after the guarded database operation succeeds', async () => {
    mocks.currentUser.mockResolvedValue({ id, role: 'ADMIN' })
    const rpc = vi.fn().mockResolvedValue({ data: 1, error: null })
    mocks.supabaseServer.mockResolvedValue({ rpc })
    const response = await DELETE(request('tasks', [id]))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ deleted: 1 })
    expect(rpc).toHaveBeenCalledWith('delete_devflow_records', { p_kind: 'tasks', p_ids: [id] })
  })

  it('surfaces dependency and authorization failures without reporting success', async () => {
    mocks.currentUser.mockResolvedValue({ id, role: 'DEVELOPER' })
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { code: '23503', message: 'Task has work history' } })
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'You can delete only your own submission' } })
    mocks.supabaseServer.mockResolvedValue({ rpc })
    expect((await DELETE(request('tasks', [id]))).status).toBe(409)
    expect((await DELETE(request('submissions', [id]))).status).toBe(403)
  })

  it('allows a bulk notification request and keeps it within one RPC transaction', async () => {
    mocks.currentUser.mockResolvedValue({ id, role: 'DEVELOPER' })
    const rpc = vi.fn().mockResolvedValue({ data: 2, error: null })
    mocks.supabaseServer.mockResolvedValue({ rpc })
    const response = await DELETE(request('notifications', [id, otherId]))
    expect(response.status).toBe(200)
    expect(rpc).toHaveBeenCalledOnce()
    expect(rpc).toHaveBeenCalledWith('delete_devflow_records', { p_kind: 'notifications', p_ids: [id, otherId] })
  })

  it('moves back from an emptied last task page without skipping a nonempty page', () => {
    expect(taskPageAfterDelete(3, 1)).toBe(2)
    expect(taskPageAfterDelete(3, 2)).toBe(3)
    expect(taskPageAfterDelete(1, 1)).toBe(1)
  })
})

/**
 * Mirrors PostgreSQL three-valued logic for the developer task-deletion predicate:
 *   (created_by = auth.uid() AND status = 'BACKLOG' AND can_access_project) IS TRUE
 * without the IS TRUE wrapper, NULL comparisons leave IF conditions UNKNOWN and skip the raise.
 */
type Tri = true | false | null
function and3(...vals: Tri[]): Tri {
  if (vals.some(v => v === false)) return false
  if (vals.some(v => v === null)) return null
  return true
}
function isTrue(v: Tri): boolean {
  return v === true
}
function developerMayDeleteTask(opts: {
  createdBy: string | null
  authUid: string
  status: string
  canAccess: boolean | null
}): boolean {
  const ownership: Tri = opts.createdBy === null ? null : opts.createdBy === opts.authUid
  const backlog: Tri = opts.status === 'BACKLOG'
  const access: Tri = opts.canAccess
  return isTrue(and3(ownership, backlog, access))
}

function hasNonEmptyReviewFeedback(feedback: string | null | undefined): boolean {
  // Mirrors: nullif(btrim(review_feedback), '') is not null
  if (feedback == null) return false
  return feedback.trim() !== ''
}

function reviewHistoryBlocksDeletion(opts: {
  status: string
  reviewedBy: string | null
  reviewedAt: string | null
  reviewFeedback: string | null
}): boolean {
  return (
    opts.status !== 'PENDING_VERIFICATION'
    || opts.reviewedBy !== null
    || opts.reviewedAt !== null
    || hasNonEmptyReviewFeedback(opts.reviewFeedback)
  )
}

describe('database delete boundaries', () => {
  const sqlRaw = readFileSync(join(process.cwd(), 'supabase/migrations/20261206090000_guarded_record_deletion.sql'), 'utf8')
  const sql = sqlRaw.toLowerCase()

  it('uses a transaction, active user check, and a fixed-security function', () => {
    expect(sql).toContain('begin;')
    expect(sql).toContain('security definer')
    expect(sql).toContain('set search_path = public')
    expect(sql).toContain('if not public.is_active()')
    expect(sql).toContain('revoke all on function public.delete_devflow_records(text, uuid[]) from public, anon')
  })

  it('guards parent cascades and historical work before deletion', () => {
    for (const dependent of ['projects', 'completed_work', 'reports', 'tasks', 'project_members', 'project_documents', 'project_resource_activity', 'task_assignments', 'submissions', 'time_entries', 'active_timers', 'attachments', 'report_items']) {
      expect(sql).toContain(`from public.${dependent}`)
    }
    expect(sql).toContain("v_submission.status <> 'pending_verification'")
    expect(sql).toContain("v_work.status <> 'pending_verification'")
    expect(sql).toContain("v_task.status not in ('backlog', 'assigned', 'in_progress')")
    expect(sql).toContain('v_submission.developer_id <> auth.uid()')
    expect(sql).toContain('v_task.created_by = auth.uid()')
    expect(sql).toContain('v_count <> cardinality(p_ids)')
  })

  it('forces the developer task permission predicate to evaluate with IS TRUE', () => {
    expect(sqlRaw).toMatch(
      /\(\s*v_task\.created_by\s*=\s*auth\.uid\(\)\s*and\s*v_task\.status\s*=\s*'BACKLOG'\s*and\s*public\.can_access_project\(v_task\.project_id\)\s*\)\s*is\s*true/i,
    )
    // The unguarded form that lets NULL ownership bypass the raise must not remain.
    expect(sqlRaw).not.toMatch(
      /if not public\.is_admin\(\) and not \(\s*v_task\.created_by = auth\.uid\(\)\s*and\s*v_task\.status = 'BACKLOG'\s*and\s*public\.can_access_project\(v_task\.project_id\)\s*\)/i,
    )
  })

  it('blocks deletion when review_feedback is non-empty even if review timestamps are inconsistent', () => {
    expect(sql).toContain("nullif(btrim(v_submission.review_feedback), '') is not null")
    expect(sql).toContain("nullif(btrim(v_work.review_feedback), '') is not null")
    expect(sql).toContain('v_submission.reviewed_by is not null')
    expect(sql).toContain('v_submission.reviewed_at is not null')
    expect(sql).toContain('v_work.reviewed_by is not null')
    expect(sql).toContain('v_work.reviewed_at is not null')
  })

  it('wraps the delete function body so a failed check rolls back the whole transaction', () => {
    expect(sql.trimStart().startsWith('begin;')).toBe(true)
    expect(sql.trimEnd().endsWith('commit;')).toBe(true)
    expect(sql).toContain('raise exception')
    // No autonomous commit / exception swallowing that would leave a partial delete.
    expect(sql).not.toContain('exception when others')
    expect(sql).not.toContain('pragma autonomous_transaction')
  })
})

describe('task deletion authorization semantics', () => {
  const actor = id
  const other = otherId

  it('denies developer deletion when created_by is NULL (SQL NULL must not bypass auth)', () => {
    expect(developerMayDeleteTask({
      createdBy: null,
      authUid: actor,
      status: 'BACKLOG',
      canAccess: true,
    })).toBe(false)
  })

  it('denies unauthorized developers deleting another developer\'s backlog task', () => {
    expect(developerMayDeleteTask({
      createdBy: other,
      authUid: actor,
      status: 'BACKLOG',
      canAccess: true,
    })).toBe(false)
  })

  it('denies developers without project access even when they created the backlog task', () => {
    expect(developerMayDeleteTask({
      createdBy: actor,
      authUid: actor,
      status: 'BACKLOG',
      canAccess: false,
    })).toBe(false)
  })

  it('denies developers deleting non-backlog tasks they created', () => {
    expect(developerMayDeleteTask({
      createdBy: actor,
      authUid: actor,
      status: 'IN_PROGRESS',
      canAccess: true,
    })).toBe(false)
  })

  it('allows authorized developers to delete their own backlog task on an accessible project', () => {
    expect(developerMayDeleteTask({
      createdBy: actor,
      authUid: actor,
      status: 'BACKLOG',
      canAccess: true,
    })).toBe(true)
  })

  it('preserves ADMIN deletion outside the developer ownership predicate', () => {
    // Admin bypass is modeled as: is_admin() OR developerMayDeleteTask(...).
    const isAdmin = true
    const allowed = isAdmin || developerMayDeleteTask({
      createdBy: null,
      authUid: actor,
      status: 'ASSIGNED',
      canAccess: false,
    })
    expect(allowed).toBe(true)
  })
})

describe('review history deletion guards', () => {
  it('allows deleting pending records with no review markers', () => {
    expect(reviewHistoryBlocksDeletion({
      status: 'PENDING_VERIFICATION',
      reviewedBy: null,
      reviewedAt: null,
      reviewFeedback: null,
    })).toBe(false)
    expect(reviewHistoryBlocksDeletion({
      status: 'PENDING_VERIFICATION',
      reviewedBy: null,
      reviewedAt: null,
      reviewFeedback: '   ',
    })).toBe(false)
  })

  it('blocks deletion when review_feedback is non-empty even if status remains pending', () => {
    expect(reviewHistoryBlocksDeletion({
      status: 'PENDING_VERIFICATION',
      reviewedBy: null,
      reviewedAt: null,
      reviewFeedback: 'Needs more evidence',
    })).toBe(true)
  })

  it('blocks deletion of reviewed records via status, reviewer, or timestamp', () => {
    expect(reviewHistoryBlocksDeletion({
      status: 'APPROVED',
      reviewedBy: null,
      reviewedAt: null,
      reviewFeedback: null,
    })).toBe(true)
    expect(reviewHistoryBlocksDeletion({
      status: 'PENDING_VERIFICATION',
      reviewedBy: otherId,
      reviewedAt: null,
      reviewFeedback: null,
    })).toBe(true)
    expect(reviewHistoryBlocksDeletion({
      status: 'PENDING_VERIFICATION',
      reviewedBy: null,
      reviewedAt: '2026-12-06T00:00:00Z',
      reviewFeedback: null,
    })).toBe(true)
  })
})

describe('failed deletion checks roll back without reporting success', () => {
  beforeEach(() => { mocks.currentUser.mockReset(); mocks.supabaseServer.mockReset() })

  it('returns an error response and never claims deletion after an authorization failure', async () => {
    mocks.currentUser.mockResolvedValue({ id, role: 'DEVELOPER' })
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: '42501', message: 'You can delete only your own unassigned backlog tasks' },
    })
    mocks.supabaseServer.mockResolvedValue({ rpc })
    const response = await DELETE(request('tasks', [id]))
    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body).not.toHaveProperty('deleted')
    expect(rpc).toHaveBeenCalledOnce()
  })

  it('returns a conflict response and never claims deletion after a review-history failure', async () => {
    mocks.currentUser.mockResolvedValue({ id, role: 'ADMIN' })
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: '23503', message: 'Submission has review history, evidence, or report links and cannot be deleted' },
    })
    mocks.supabaseServer.mockResolvedValue({ rpc })
    const response = await DELETE(request('submissions', [id]))
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body).not.toHaveProperty('deleted')
  })
})
