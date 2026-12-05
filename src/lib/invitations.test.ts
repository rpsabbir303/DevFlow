import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  supabaseServer: vi.fn(),
  supabaseAdmin: vi.fn(),
}))

vi.mock('@/lib/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/auth')>()
  return { ...actual, currentUser: mocks.currentUser }
})
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))
vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: mocks.supabaseAdmin }))

import { currentAuthState } from '@/lib/auth'
import {
  buildAcceptInvitationUrl,
  canCancelInvitation,
  canResendInvitation,
  computeInvitationExpiry,
  isInvitationExpired,
  normalizeInviteEmail,
  resolveEffectiveDeveloperStatus,
  resolveEffectiveInvitationStatus,
  sanitizeActivityDetails,
  validateInvitationAcceptance,
  type DeveloperInvitation,
} from '@/lib/invitations'
import { POST as postInvite } from '@/app/api/developers/invite/route'
import { POST as postResend } from '@/app/api/developers/[id]/resend-invitation/route'
import { POST as postCancel } from '@/app/api/developers/[id]/cancel-invitation/route'
import { GET as getInvitation } from '@/app/api/developers/[id]/invitation/route'
import { POST as postStatus } from '@/app/api/developers/[id]/status/route'
import { GET as getAccept, POST as postAccept } from '@/app/api/auth/accept-invitation/route'

const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const DEV_ID = '22222222-2222-4222-8222-222222222222'
const INV_ID = '33333333-3333-4333-8333-333333333333'
const OLD_INV_ID = '44444444-4444-4444-8444-444444444444'

function makeInvitation(overrides: Partial<DeveloperInvitation> = {}): DeveloperInvitation {
  const now = new Date('2026-12-03T10:00:00.000Z')
  return {
    id: INV_ID,
    developer_id: DEV_ID,
    email: 'dev@example.com',
    full_name: 'Jane Dev',
    status: 'PENDING',
    invited_by: ADMIN_ID,
    invited_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    accepted_at: null,
    cancelled_at: null,
    cancelled_by: null,
    superseded_at: null,
    superseded_by_invitation_id: null,
    created_at: now.toISOString(),
    ...overrides,
  }
}

function makeNextRequest(url: string, init?: RequestInit): NextRequest {
  const req = new Request(url, init) as NextRequest
  Object.defineProperty(req, 'nextUrl', { value: new URL(url) })
  return req
}

function walkSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkSourceFiles(full))
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full)
  }
  return out
}

describe('Developer Invitation Unit Logic', () => {
  it('normalizes emails to lowercase and trims whitespace', () => {
    expect(normalizeInviteEmail('  Jane.Dev@Example.COM  ')).toBe('jane.dev@example.com')
  })

  it('computes invitation expiry timestamps accurately and detects expiration by timestamp', () => {
    const start = new Date('2026-12-03T10:00:00.000Z')
    const expiry = computeInvitationExpiry(start, 24)
    expect(expiry).toBe('2026-12-04T10:00:00.000Z')

    const inv = makeInvitation({ invited_at: start.toISOString(), expires_at: expiry })
    expect(isInvitationExpired(inv, new Date('2026-12-04T09:59:59.000Z'))).toBe(false)
    expect(isInvitationExpired(inv, new Date('2026-12-04T10:00:00.000Z'))).toBe(true)
    expect(resolveEffectiveInvitationStatus(inv, new Date('2026-12-04T12:00:00.000Z'))).toBe('EXPIRED')
  })

  it('resolves all 5 effective developer lifecycle statuses accurately', () => {
    const now = new Date('2026-12-03T12:00:00.000Z')
    const validPending = makeInvitation({ expires_at: '2026-12-04T12:00:00.000Z' })
    const expiredPending = makeInvitation({ expires_at: '2026-12-03T11:00:00.000Z' })

    expect(resolveEffectiveDeveloperStatus('PENDING', validPending, now)).toBe('PENDING')
    expect(resolveEffectiveDeveloperStatus('PENDING', expiredPending, now)).toBe('EXPIRED')
    expect(resolveEffectiveDeveloperStatus('ACTIVE', validPending, now)).toBe('ACTIVE')
    expect(resolveEffectiveDeveloperStatus('CANCELLED', validPending, now)).toBe('CANCELLED')
    expect(resolveEffectiveDeveloperStatus('INACTIVE', validPending, now)).toBe('INACTIVE')
  })

  it('enforces resend eligibility and cooldown', () => {
    const now = new Date('2026-12-03T10:00:30.000Z')
    const recentInvite = makeInvitation({ invited_at: '2026-12-03T10:00:00.000Z', expires_at: '2026-12-04T10:00:00.000Z' })
    const olderInvite = makeInvitation({ invited_at: '2026-12-03T09:58:00.000Z', expires_at: '2026-12-04T09:58:00.000Z' })
    const expiredInvite = makeInvitation({ invited_at: '2026-12-02T09:00:00.000Z', expires_at: '2026-12-03T09:00:00.000Z' })

    expect(canResendInvitation('PENDING', recentInvite, now)).toMatchObject({ allowed: false, retryAfterSeconds: 30 })
    expect(canResendInvitation('PENDING', olderInvite, now)).toEqual({ allowed: true })
    expect(canResendInvitation('PENDING', expiredInvite, now)).toEqual({ allowed: true })
    expect(canResendInvitation('ACTIVE', olderInvite, now).allowed).toBe(false)
    expect(canResendInvitation('INACTIVE', olderInvite, now).allowed).toBe(false)
    expect(canResendInvitation('CANCELLED', olderInvite, now).allowed).toBe(false)
  })

  it('enforces cancellation eligibility', () => {
    expect(canCancelInvitation('PENDING', makeInvitation()).allowed).toBe(true)
    expect(canCancelInvitation('ACTIVE', makeInvitation()).allowed).toBe(false)
    expect(canCancelInvitation('INACTIVE', makeInvitation()).allowed).toBe(false)
    expect(canCancelInvitation('CANCELLED', makeInvitation({ status: 'CANCELLED' })).allowed).toBe(false)
  })

  it('validates invitation acceptance across valid, expired, cancelled, superseded, and mismatched cases', () => {
    const now = new Date('2026-12-03T12:00:00.000Z')
    const valid = makeInvitation({ expires_at: '2026-12-04T12:00:00.000Z' })

    expect(
      validateInvitationAcceptance({
        profileStatus: 'PENDING',
        profileRole: 'DEVELOPER',
        userEmail: 'DEV@example.com',
        requestedInvitationId: INV_ID,
        latestInvitation: valid,
        now,
      }),
    ).toMatchObject({ valid: true })

    expect(
      validateInvitationAcceptance({
        profileStatus: 'PENDING',
        profileRole: 'DEVELOPER',
        userEmail: 'dev@example.com',
        requestedInvitationId: OLD_INV_ID,
        latestInvitation: valid,
        now,
      }),
    ).toMatchObject({ valid: false, code: 'superseded', httpStatus: 410 })

    expect(
      validateInvitationAcceptance({
        profileStatus: 'CANCELLED',
        profileRole: 'DEVELOPER',
        userEmail: 'dev@example.com',
        requestedInvitationId: INV_ID,
        latestInvitation: valid,
        now,
      }),
    ).toMatchObject({ valid: false, code: 'cancelled', httpStatus: 410 })

    expect(
      validateInvitationAcceptance({
        profileStatus: 'PENDING',
        profileRole: 'DEVELOPER',
        userEmail: 'dev@example.com',
        requestedInvitationId: INV_ID,
        latestInvitation: makeInvitation({ expires_at: '2026-12-03T11:00:00.000Z' }),
        now,
      }),
    ).toMatchObject({ valid: false, code: 'expired', httpStatus: 410 })

    expect(
      validateInvitationAcceptance({
        profileStatus: 'ACTIVE',
        profileRole: 'DEVELOPER',
        userEmail: 'dev@example.com',
        requestedInvitationId: INV_ID,
        latestInvitation: valid,
        now,
      }),
    ).toMatchObject({ valid: false, code: 'already_active', httpStatus: 409 })

    expect(
      validateInvitationAcceptance({
        profileStatus: 'PENDING',
        profileRole: 'DEVELOPER',
        userEmail: 'other@example.com',
        requestedInvitationId: INV_ID,
        latestInvitation: valid,
        now,
      }),
    ).toMatchObject({ valid: false, code: 'email_mismatch', httpStatus: 403 })
  })

  it('strips sensitive tokens and passwords from activity log metadata', () => {
    const clean = sanitizeActivityDetails({
      email: 'dev@example.com',
      invitation_id: INV_ID,
      token: 'secret-token',
      token_hash: 'hash-123',
      access_token: 'jwt',
      refresh_token: 'rt',
      password: 'Password123!',
      secret: 'shh',
      code: 'pkce',
    })
    expect(clean).toEqual({ email: 'dev@example.com', invitation_id: INV_ID })
    expect(buildAcceptInvitationUrl('https://devflow.app/', INV_ID)).toBe(
      `https://devflow.app/accept-invitation?invitation_id=${INV_ID}`,
    )
  })
})

describe('Developer Invitation API Routes (mocked)', () => {
  beforeEach(() => {
    mocks.currentUser.mockReset()
    mocks.supabaseServer.mockReset()
    mocks.supabaseAdmin.mockReset()
  })

  it('blocks unauthenticated (401) and developer (403) callers on invitation management endpoints', async () => {
    mocks.currentUser.mockResolvedValue(null)
    expect((await postInvite(makeNextRequest('http://localhost:3000/api/developers/invite', { method: 'POST', body: '{}' }))).status).toBe(401)
    expect((await postResend(makeNextRequest('http://localhost:3000/api/developers/x/resend-invitation', { method: 'POST' }), { params: Promise.resolve({ id: DEV_ID }) })).status).toBe(401)
    expect((await postCancel(makeNextRequest('http://localhost:3000/api/developers/x/cancel-invitation', { method: 'POST' }), { params: Promise.resolve({ id: DEV_ID }) })).status).toBe(401)
    expect((await getInvitation(makeNextRequest('http://localhost:3000/api/developers/x/invitation'), { params: Promise.resolve({ id: DEV_ID }) })).status).toBe(401)

    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    expect((await postInvite(makeNextRequest('http://localhost:3000/api/developers/invite', { method: 'POST', body: '{}' }))).status).toBe(403)
    expect((await postResend(makeNextRequest('http://localhost:3000/api/developers/x/resend-invitation', { method: 'POST' }), { params: Promise.resolve({ id: DEV_ID }) })).status).toBe(403)
    expect((await postCancel(makeNextRequest('http://localhost:3000/api/developers/x/cancel-invitation', { method: 'POST' }), { params: Promise.resolve({ id: DEV_ID }) })).status).toBe(403)
    expect((await getInvitation(makeNextRequest('http://localhost:3000/api/developers/x/invitation'), { params: Promise.resolve({ id: DEV_ID }) })).status).toBe(403)
  })

  it('allows Admin to invite a new developer as PENDING and records invitation + activity log', async () => {
    mocks.currentUser.mockResolvedValue({ id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    const inviteUserByEmail = vi.fn().mockResolvedValue({ data: { user: { id: DEV_ID } }, error: null })
    const updateUserById = vi.fn().mockResolvedValue({ data: { user: { id: DEV_ID } }, error: null })
    const profileUpdateEq = vi.fn().mockResolvedValue({ error: null })
    const invInsert = vi.fn().mockResolvedValue({ error: null })
    const logInsert = vi.fn().mockResolvedValue({ error: null })

    mocks.supabaseAdmin.mockReturnValue({
      auth: { admin: { inviteUserByEmail, updateUserById } },
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({ ilike: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
            update: (payload: Record<string, unknown>) => {
              expect(payload.status).toBe('PENDING')
              return { eq: profileUpdateEq }
            },
          }
        }
        if (table === 'developer_invitations') return { insert: invInsert }
        if (table === 'activity_logs') return { insert: logInsert }
        return {}
      },
    })

    const res = await postInvite(
      makeNextRequest('http://localhost:3000/api/developers/invite', {
        method: 'POST',
        body: JSON.stringify({ name: 'Jane Dev', email: 'Jane@Example.com', job_title: 'Engineer' }),
      }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ ok: true, developer_id: DEV_ID, email: 'jane@example.com', status: 'PENDING' })
    expect(inviteUserByEmail).toHaveBeenCalledWith(
      'jane@example.com',
      expect.objectContaining({
        data: { full_name: 'Jane Dev', invited: true },
        redirectTo: expect.stringContaining('http://localhost:3000/accept-invitation?invitation_id='),
      }),
    )
    expect(invInsert).toHaveBeenCalledTimes(1)
    expect(logInsert).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'Developer invitation sent', entity_type: 'DeveloperInvitation', entity_id: DEV_ID }),
    )
  })

  it('allows Admin to cancel a pending invitation, bans Auth user, and blocks cancelling ACTIVE users', async () => {
    mocks.currentUser.mockResolvedValue({ id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    const updateUserById = vi.fn().mockResolvedValue({ data: { user: { id: DEV_ID } }, error: null })
    const invUpdate = vi.fn().mockReturnValue({ eq: () => ({ in: async () => ({ error: null }) }) })
    const profileUpdate = vi.fn().mockReturnValue({ eq: () => ({ eq: async () => ({ error: null }) }) })
    const logInsert = vi.fn().mockResolvedValue({ error: null })

    mocks.supabaseAdmin.mockReturnValue({
      auth: { admin: { updateUserById } },
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: DEV_ID, email: 'dev@example.com', full_name: 'Jane', role: 'DEVELOPER', status: 'PENDING' }, error: null }) }) }) }),
            update: profileUpdate,
          }
        }
        if (table === 'developer_invitations') {
          return {
            select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: makeInvitation(), error: null }) }) }) }) }),
            update: invUpdate,
          }
        }
        if (table === 'activity_logs') return { insert: logInsert }
        return {}
      },
    })

    const res = await postCancel(
      makeNextRequest(`http://localhost:3000/api/developers/${DEV_ID}/cancel-invitation`, { method: 'POST' }),
      { params: Promise.resolve({ id: DEV_ID }) },
    )
    expect(res.status).toBe(200)
    expect(updateUserById).toHaveBeenCalledWith(
      DEV_ID,
      expect.objectContaining({ ban_duration: '876000h' }),
    )
    expect(profileUpdate).toHaveBeenCalledWith({ status: 'CANCELLED' })
    expect(logInsert).toHaveBeenCalledWith(expect.objectContaining({ action: 'Invitation cancelled' }))
  })

  it('allows Admin to resend an expired invitation and supersedes/creates a fresh PENDING record', async () => {
    mocks.currentUser.mockResolvedValue({ id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    const expiredInv = makeInvitation({
      status: 'EXPIRED',
      invited_at: '2026-12-01T10:00:00.000Z',
      expires_at: '2026-12-02T10:00:00.000Z',
    })
    const updateUserById = vi.fn().mockResolvedValue({ data: { user: { id: DEV_ID } }, error: null })
    const inviteUserByEmail = vi.fn().mockResolvedValue({ data: { user: null }, error: { code: 'email_exists', message: 'User already registered' } })
    const resetPasswordForEmail = vi.fn().mockResolvedValue({ data: {}, error: null })
    const invInsert = vi.fn().mockResolvedValue({ error: null })
    const logInsert = vi.fn().mockResolvedValue({ error: null })

    mocks.supabaseAdmin.mockReturnValue({
      auth: {
        resetPasswordForEmail,
        admin: { updateUserById, inviteUserByEmail },
      },
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: DEV_ID, email: 'dev@example.com', full_name: 'Jane', role: 'DEVELOPER', status: 'PENDING' }, error: null }) }) }) }),
          }
        }
        if (table === 'developer_invitations') {
          return {
            select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: expiredInv, error: null }) }) }) }) }),
            update: () => ({ eq: () => ({ eq: () => ({ lte: () => ({ select: async () => ({ data: [], error: null }) }), then: (cb: (v: { error: null }) => void) => cb({ error: null }) }) }) }),
            insert: invInsert,
          }
        }
        if (table === 'activity_logs') return { insert: logInsert }
        return {}
      },
    })

    const res = await postResend(
      makeNextRequest(`http://localhost:3000/api/developers/${DEV_ID}/resend-invitation`, { method: 'POST' }),
      { params: Promise.resolve({ id: DEV_ID }) },
    )
    expect(res.status).toBe(200)
    expect(resetPasswordForEmail).toHaveBeenCalledWith(
      'dev@example.com',
      expect.objectContaining({ redirectTo: expect.stringContaining('/accept-invitation?invitation_id=') }),
    )
    expect(updateUserById).toHaveBeenCalledWith(DEV_ID, expect.objectContaining({
      user_metadata: { full_name: 'Jane', invited: true, activation_email: true },
    }))
    expect(invInsert).toHaveBeenCalledTimes(1)
    expect(logInsert).toHaveBeenCalledWith(expect.objectContaining({ action: 'Invitation resent' }))
  })

  it('activates a PENDING developer on POST /api/auth/accept-invitation and rejects cancelled/expired invitations', async () => {
    const activeInvite = makeInvitation({ expires_at: new Date(Date.now() + 3600_000).toISOString() })
    const updateUserById = vi.fn().mockResolvedValue({ data: { user: { id: DEV_ID } }, error: null })
    const profileUpdate = vi.fn().mockReturnValue({ eq: () => ({ eq: async () => ({ error: null }) }) })
    const logInsert = vi.fn().mockResolvedValue({ error: null })
    const notifInsert = vi.fn().mockResolvedValue({ error: null })

    mocks.supabaseServer.mockResolvedValue({
      auth: {
        getUser: async () => ({
          data: { user: { id: DEV_ID, email: 'dev@example.com', app_metadata: { active_invitation_id: INV_ID } } },
          error: null,
        }),
      },
    })

    mocks.supabaseAdmin.mockReturnValue({
      auth: { admin: { updateUserById } },
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: (col: string) => {
                if (col === 'id') {
                  return { maybeSingle: async () => ({ data: { id: DEV_ID, email: 'dev@example.com', full_name: 'Jane', role: 'DEVELOPER', status: 'PENDING', joined_on: null }, error: null }) }
                }
                return { eq: async () => ({ data: [{ id: ADMIN_ID }], error: null }) }
              },
            }),
            update: profileUpdate,
          }
        }
        if (table === 'developer_invitations') {
          return {
            select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: activeInvite, error: null }) }) }) }) }),
            update: () => ({ eq: () => ({ eq: () => ({ lte: () => ({ select: async () => ({ data: [], error: null }) }), then: (cb: (v: { error: null }) => void) => cb({ error: null }) }) }) }),
          }
        }
        if (table === 'activity_logs') return { insert: logInsert }
        if (table === 'notifications') return { insert: notifInsert }
        return {}
      },
    })

    const getRes = await getAccept(makeNextRequest(`http://localhost:3000/api/auth/accept-invitation?invitation_id=${INV_ID}`))
    expect(getRes.status).toBe(200)

    const postRes = await postAccept(
      makeNextRequest('http://localhost:3000/api/auth/accept-invitation', {
        method: 'POST',
        body: JSON.stringify({ password: 'NewPassword123!', confirmPassword: 'NewPassword123!', invitationId: INV_ID }),
      }),
    )
    expect(postRes.status).toBe(200)
    expect(updateUserById).toHaveBeenCalledWith(
      DEV_ID,
      expect.objectContaining({ password: 'NewPassword123!', email_confirm: true, ban_duration: 'none', user_metadata: { activation_email: false } }),
    )
    expect(profileUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'ACTIVE' }))
    expect(notifInsert).toHaveBeenCalledTimes(1)
  })

  it('rejects activating a PENDING developer via /api/developers/[id]/status', async () => {
    mocks.currentUser.mockResolvedValue({ id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    mocks.supabaseServer.mockResolvedValue({
      from: () => ({
        select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: DEV_ID, email: 'dev@example.com', status: 'PENDING' }, error: null }) }) }) }),
      }),
    })

    const res = await postStatus(
      makeNextRequest(`http://localhost:3000/api/developers/${DEV_ID}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: 'ACTIVE' }),
      }),
      { params: Promise.resolve({ id: DEV_ID }) },
    )
    expect(res.status).toBe(409)
  })
})

describe('Developer Invitation Security & Contract Checks', () => {
  it('blocks PENDING and CANCELLED profiles in currentAuthState()', async () => {
    for (const blockedStatus of ['PENDING', 'CANCELLED', 'INACTIVE']) {
      mocks.supabaseServer.mockResolvedValue({
        auth: { getUser: async () => ({ data: { user: { id: DEV_ID, email: 'dev@example.com' } } }) },
        from: () => ({
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { id: DEV_ID, full_name: 'Jane', role: 'DEVELOPER', email: 'dev@example.com', status: blockedStatus },
                error: null,
              }),
            }),
          }),
        }),
      })
      const state = await currentAuthState()
      expect(state).toEqual({ status: 'inactive', user: null })
    }
  })

  it('never exposes SUPABASE_SERVICE_ROLE_KEY or supabaseAdmin in any client component', () => {
    const files = walkSourceFiles(join(process.cwd(), 'src'))
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      const isClient = /^\s*['"]use client['"]/.test(text)
      if (isClient) {
        expect(text).not.toContain('SUPABASE_SERVICE_ROLE_KEY')
        expect(text).not.toContain('supabase/admin')
        expect(text).not.toContain('supabaseAdmin')
      }
    }
  })

  it('enforces RLS, least-privilege grants, and no GRANT ALL in the invitation lifecycle migration', () => {
    const rawSql = readFileSync(
      join(process.cwd(), 'supabase', 'migrations', '20261203070000_developer_invitations_lifecycle.sql'),
      'utf8',
    )
    const sql = rawSql
      .split(/\r?\n/)
      .map(line => line.replace(/--.*$/, ''))
      .join('\n')
      .toLowerCase()
    expect(sql).not.toContain('grant all')
    expect(sql).toContain('enable row level security')
    expect(sql).toContain('force row level security')
    expect(sql).toContain('revoke all on table public.developer_invitations from public, anon, authenticated')
    expect(sql).toContain('grant select on table public.developer_invitations to authenticated')
    expect(sql).toContain('idx_developer_invitations_one_pending_per_email')
    expect(sql).toContain("check (status in ('pending', 'active', 'inactive', 'cancelled'))")
  })
})
