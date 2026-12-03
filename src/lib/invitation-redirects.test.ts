import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

import { POST as postInvite } from '@/app/api/developers/invite/route'
import { POST as postResend } from '@/app/api/developers/[id]/resend-invitation/route'
import { GET as getAccept, POST as postAccept } from '@/app/api/auth/accept-invitation/route'
import type { DeveloperInvitation } from '@/lib/invitations'

const PROD = 'https://devflow-eight-umber.vercel.app'
const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const DEV_ID = '22222222-2222-4222-8222-222222222222'
const INV_ID = '33333333-3333-4333-8333-333333333333'
const OLD_INV_ID = '44444444-4444-4444-8444-444444444444'

function req(url: string, init?: RequestInit): NextRequest {
  const request = new Request(url, init) as NextRequest
  Object.defineProperty(request, 'nextUrl', { value: new URL(url) })
  return request
}

function makeInvitation(overrides: Partial<DeveloperInvitation> = {}): DeveloperInvitation {
  const now = new Date()
  return {
    id: INV_ID,
    developer_id: DEV_ID,
    email: 'dev@example.com',
    full_name: 'Jane Dev',
    status: 'PENDING',
    invited_by: ADMIN_ID,
    invited_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 3_600_000).toISOString(),
    accepted_at: null,
    cancelled_at: null,
    cancelled_by: null,
    superseded_at: null,
    superseded_by_invitation_id: null,
    created_at: now.toISOString(),
    ...overrides,
  }
}

function inviteAdminMock(inviteUserByEmail: ReturnType<typeof vi.fn>) {
  return {
    auth: { admin: { inviteUserByEmail, updateUserById: vi.fn().mockResolvedValue({ error: null }) } },
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({ ilike: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
          update: () => ({ eq: async () => ({ error: null }) }),
        }
      }
      if (table === 'developer_invitations') return { insert: async () => ({ error: null }) }
      if (table === 'activity_logs') return { insert: async () => ({ error: null }) }
      return {}
    },
  }
}

const inviteBody = JSON.stringify({ name: 'Jane Dev', email: 'jane@example.com' })

describe('invitation redirect URL (invite API)', () => {
  beforeEach(() => {
    mocks.currentUser.mockReset()
    mocks.supabaseAdmin.mockReset()
    mocks.supabaseServer.mockReset()
    mocks.currentUser.mockResolvedValue({ id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('production: redirectTo is the canonical /accept-invitation URL, never localhost', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', PROD)
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('VERCEL_ENV', 'production')
    const inviteUserByEmail = vi.fn().mockResolvedValue({ data: { user: { id: DEV_ID } }, error: null })
    mocks.supabaseAdmin.mockReturnValue(inviteAdminMock(inviteUserByEmail))

    // Even when the request itself claims to be localhost, production must use the canonical URL.
    const res = await postInvite(req('http://localhost:3000/api/developers/invite', { method: 'POST', body: inviteBody }))
    expect(res.status).toBe(200)
    const redirectTo = inviteUserByEmail.mock.calls[0][1].redirectTo as string
    expect(redirectTo.startsWith(`${PROD}/accept-invitation?invitation_id=`)).toBe(true)
    expect(redirectTo).not.toContain('localhost')
  })

  it('local development: redirectTo uses the localhost origin', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '')
    vi.stubEnv('VERCEL', '')
    vi.stubEnv('VERCEL_ENV', '')
    const inviteUserByEmail = vi.fn().mockResolvedValue({ data: { user: { id: DEV_ID } }, error: null })
    mocks.supabaseAdmin.mockReturnValue(inviteAdminMock(inviteUserByEmail))

    const res = await postInvite(req('http://localhost:3000/api/developers/invite', { method: 'POST', body: inviteBody }))
    expect(res.status).toBe(200)
    expect(inviteUserByEmail.mock.calls[0][1].redirectTo).toContain('http://localhost:3000/accept-invitation?invitation_id=')
  })

  it('fails closed (503) and sends no email when the production URL cannot be determined', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '')
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', '')
    const inviteUserByEmail = vi.fn()
    mocks.supabaseAdmin.mockReturnValue(inviteAdminMock(inviteUserByEmail))

    const res = await postInvite(req('https://devflow-eight-umber.vercel.app/api/developers/invite', { method: 'POST', body: inviteBody }))
    expect(res.status).toBe(503)
    expect(inviteUserByEmail).not.toHaveBeenCalled()
  })
})

describe('resend invitation (redirect + old link invalidation)', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('uses the canonical URL with a brand-new invitation id and supersedes the previous PENDING invitation', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', PROD)
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('VERCEL_ENV', 'production')
    mocks.currentUser.mockResolvedValue({ id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })

    const oldInvite = makeInvitation({
      id: OLD_INV_ID,
      invited_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    })
    const inviteUserByEmail = vi.fn().mockResolvedValue({ data: { user: { id: DEV_ID } }, error: null })
    const supersedeUpdate = vi.fn().mockReturnValue({ eq: () => ({ eq: async () => ({ error: null }) }) })
    const invInsert = vi.fn().mockResolvedValue({ error: null })
    const markExpired = { lte: () => ({ select: async () => ({ data: [], error: null }) }) }

    mocks.supabaseAdmin.mockReturnValue({
      auth: { admin: { inviteUserByEmail, updateUserById: vi.fn().mockResolvedValue({ error: null }) } },
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: DEV_ID, email: 'dev@example.com', full_name: 'Jane', role: 'DEVELOPER', status: 'PENDING' },
                    error: null,
                  }),
                }),
              }),
            }),
          }
        }
        if (table === 'developer_invitations') {
          return {
            select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: oldInvite, error: null }) }) }) }) }),
            update: (payload: Record<string, unknown>) => {
              if (payload.status === 'SUPERSEDED') return supersedeUpdate(payload)
              if (payload.status === 'EXPIRED') return { eq: () => ({ eq: () => markExpired }) }
              return { eq: async () => ({ error: null }) }
            },
            insert: invInsert,
          }
        }
        if (table === 'activity_logs') return { insert: async () => ({ error: null }) }
        return {}
      },
    })

    const res = await postResend(
      req(`http://localhost:3000/api/developers/${DEV_ID}/resend-invitation`, { method: 'POST' }),
      { params: Promise.resolve({ id: DEV_ID }) },
    )
    expect(res.status).toBe(200)
    const redirectTo = inviteUserByEmail.mock.calls[0][1].redirectTo as string
    expect(redirectTo.startsWith(`${PROD}/accept-invitation?invitation_id=`)).toBe(true)
    expect(redirectTo).not.toContain(OLD_INV_ID)
    expect(supersedeUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'SUPERSEDED' }))
    expect(invInsert).toHaveBeenCalledWith(expect.objectContaining({ status: 'PENDING', developer_id: DEV_ID }))
    expect(invInsert.mock.calls[0][0].id).not.toBe(OLD_INV_ID)
  })
})

describe('invitation acceptance', () => {
  beforeEach(() => {
    mocks.supabaseServer.mockReset()
    mocks.supabaseAdmin.mockReset()
  })

  function arrange(options: {
    session: boolean
    invitation: DeveloperInvitation | null
    profileStatus?: string
    calls?: string[]
  }) {
    const calls = options.calls ?? []
    mocks.supabaseServer.mockResolvedValue({
      auth: {
        getUser: async () =>
          options.session
            ? { data: { user: { id: DEV_ID, email: 'dev@example.com', app_metadata: { active_invitation_id: INV_ID } } }, error: null }
            : { data: { user: null }, error: { message: 'invalid JWT' } },
      },
    })
    const updateUserById = vi.fn(async () => {
      calls.push('password')
      return { error: null }
    })
    const profileUpdate = vi.fn((payload: Record<string, unknown>) => {
      calls.push(`profile:${String(payload.status)}`)
      return { eq: () => ({ eq: async () => ({ error: null }) }) }
    })
    const invitationUpdate = vi.fn((payload: Record<string, unknown>) => {
      calls.push(`invitation:${String(payload.status)}`)
      return {
        eq: () => ({
          eq: () => ({
            lte: () => ({ select: async () => ({ data: [], error: null }) }),
            then: (cb: (v: { error: null }) => void) => cb({ error: null }),
          }),
        }),
      }
    })
    mocks.supabaseAdmin.mockReturnValue({
      auth: { admin: { updateUserById } },
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: (col: string) =>
                col === 'id'
                  ? {
                      maybeSingle: async () => ({
                        data: {
                          id: DEV_ID,
                          email: 'dev@example.com',
                          full_name: 'Jane',
                          role: 'DEVELOPER',
                          status: options.profileStatus ?? 'PENDING',
                          joined_on: null,
                        },
                        error: null,
                      }),
                    }
                  : { eq: async () => ({ data: [], error: null }) },
            }),
            update: profileUpdate,
          }
        }
        if (table === 'developer_invitations') {
          return {
            select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: options.invitation, error: null }) }) }) }) }),
            update: invitationUpdate,
          }
        }
        if (table === 'activity_logs' || table === 'notifications') return { insert: async () => ({ error: null }) }
        return {}
      },
    })
    return { updateUserById, profileUpdate, calls }
  }

  const acceptBody = (invitationId: string | null = INV_ID) =>
    JSON.stringify({ password: 'NewPassword123!', confirmPassword: 'NewPassword123!', invitationId })

  it('sets the password and accepts the invitation BEFORE the profile becomes ACTIVE', async () => {
    const { updateUserById, profileUpdate, calls } = arrange({ session: true, invitation: makeInvitation() })
    const res = await postAccept(req('https://devflow-eight-umber.vercel.app/api/auth/accept-invitation', { method: 'POST', body: acceptBody() }))
    expect(res.status).toBe(200)
    expect(updateUserById).toHaveBeenCalledWith(DEV_ID, expect.objectContaining({ password: 'NewPassword123!', email_confirm: true }))
    expect(profileUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'ACTIVE' }))
    expect(calls.indexOf('password')).toBeGreaterThanOrEqual(0)
    expect(calls.indexOf('password')).toBeLessThan(calls.indexOf('invitation:ACCEPTED'))
    expect(calls.indexOf('invitation:ACCEPTED')).toBeLessThan(calls.indexOf('profile:ACTIVE'))
  })

  it('expired invitation: returns 410 with a friendly message and never sets a password or activates the profile', async () => {
    const expired = makeInvitation({ expires_at: new Date(Date.now() - 60_000).toISOString() })
    const { updateUserById, profileUpdate } = arrange({ session: true, invitation: expired })

    const get = await getAccept(req(`https://devflow-eight-umber.vercel.app/api/auth/accept-invitation?invitation_id=${INV_ID}`))
    expect(get.status).toBe(410)
    expect(await get.json()).toMatchObject({ valid: false, code: 'expired', error: expect.stringMatching(/expired/i) })

    const post = await postAccept(req('https://devflow-eight-umber.vercel.app/api/auth/accept-invitation', { method: 'POST', body: acceptBody() }))
    expect(post.status).toBe(410)
    expect(updateUserById).not.toHaveBeenCalled()
    expect(profileUpdate).not.toHaveBeenCalled()
  })

  it('old link after a resend: returns 410 superseded and does not activate anything', async () => {
    const latest = makeInvitation({ id: INV_ID })
    const { updateUserById, profileUpdate } = arrange({ session: true, invitation: latest })
    const post = await postAccept(
      req('https://devflow-eight-umber.vercel.app/api/auth/accept-invitation', { method: 'POST', body: acceptBody(OLD_INV_ID) }),
    )
    expect(post.status).toBe(410)
    expect(await post.json()).toMatchObject({ code: 'superseded' })
    expect(updateUserById).not.toHaveBeenCalled()
    expect(profileUpdate).not.toHaveBeenCalled()
  })

  it('invalid/missing token (no Supabase session): returns 401 and activates nothing', async () => {
    const { updateUserById, profileUpdate } = arrange({ session: false, invitation: makeInvitation() })
    const get = await getAccept(req('https://devflow-eight-umber.vercel.app/api/auth/accept-invitation'))
    expect(get.status).toBe(401)
    expect(await get.json()).toMatchObject({ valid: false, code: 'unauthenticated' })
    const post = await postAccept(req('https://devflow-eight-umber.vercel.app/api/auth/accept-invitation', { method: 'POST', body: acceptBody() }))
    expect(post.status).toBe(401)
    expect(updateUserById).not.toHaveBeenCalled()
    expect(profileUpdate).not.toHaveBeenCalled()
  })

  it('rejects weak or mismatched passwords before touching Auth or the profile', async () => {
    const { updateUserById, profileUpdate } = arrange({ session: true, invitation: makeInvitation() })
    const mismatch = await postAccept(
      req('https://devflow-eight-umber.vercel.app/api/auth/accept-invitation', {
        method: 'POST',
        body: JSON.stringify({ password: 'NewPassword123!', confirmPassword: 'Different123!', invitationId: INV_ID }),
      }),
    )
    expect(mismatch.status).toBe(400)
    const short = await postAccept(
      req('https://devflow-eight-umber.vercel.app/api/auth/accept-invitation', {
        method: 'POST',
        body: JSON.stringify({ password: 'short', confirmPassword: 'short', invitationId: INV_ID }),
      }),
    )
    expect(short.status).toBe(400)
    expect(updateUserById).not.toHaveBeenCalled()
    expect(profileUpdate).not.toHaveBeenCalled()
  })
})
