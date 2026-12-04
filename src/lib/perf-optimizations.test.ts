import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { buildDashboardChartData } from '@/lib/dashboard-charts-data'
import { getCachedJwks } from '@/lib/supabase/jwks-cache'

const vaultMocks = vi.hoisted(() => ({
  authorizeProjectVault: vi.fn(),
  loadProjectVaultBundle: vi.fn(),
}))

const teamMocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  supabaseServer: vi.fn(),
  loadProjectMembersData: vi.fn(),
}))

vi.mock('@/lib/vault/server', () => ({
  authorizeProjectVault: vaultMocks.authorizeProjectVault,
  loadProjectVaultBundle: vaultMocks.loadProjectVaultBundle,
}))

vi.mock('@/lib/auth', () => ({
  currentUser: teamMocks.currentUser,
}))

vi.mock('@/lib/supabase/server', () => ({
  supabaseServer: teamMocks.supabaseServer,
}))

vi.mock('@/lib/project-team-server', () => ({
  loadProjectMembersData: teamMocks.loadProjectMembersData,
}))

import { GET as getVaultBundle } from '@/app/api/projects/[id]/vault/route'
import { GET as getProjectMembers } from '@/app/api/projects/[id]/members/route'

const UUID_PROJECT = '11111111-1111-4111-8111-111111111111'
const UUID_USER = '22222222-2222-4222-8222-222222222222'

describe('Full-app performance helpers & route contracts', () => {
  beforeEach(() => {
    vaultMocks.authorizeProjectVault.mockReset()
    vaultMocks.loadProjectVaultBundle.mockReset()
    teamMocks.currentUser.mockReset()
    teamMocks.supabaseServer.mockReset()
    teamMocks.loadProjectMembersData.mockReset()
    vi.restoreAllMocks()
  })

  it('caches and deduplicates JWKS fetches per Supabase URL', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ keys: [{ kty: 'EC', kid: 'kid-1', key_ops: ['verify'] }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const url = 'https://cache-test-1.supabase.co'
    const [a, b] = await Promise.all([getCachedJwks(url, 'anon-key'), getCachedJwks(url, 'anon-key')])
    const c = await getCachedJwks(url, 'anon-key')

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(a?.keys[0]?.kid).toBe('kid-1')
    expect(b?.keys[0]?.kid).toBe('kid-1')
    expect(c?.keys[0]?.kid).toBe('kid-1')
  })

  it('returns undefined when JWKS endpoint fails or returns empty keys without poisoning cache', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ keys: [{ kty: 'EC', kid: 'kid-2', key_ops: ['verify'] }] }), {
          status: 200,
        }),
      )

    const url = 'https://cache-test-2.supabase.co'
    expect(await getCachedJwks(url)).toBeUndefined()
    const recovered = await getCachedJwks(url)
    expect(recovered?.keys[0]?.kid).toBe('kid-2')
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('pre-aggregates dashboard chart series accurately', () => {
    const data = buildDashboardChartData(
      [
        { status: 'IN_PROGRESS', project_name: 'DevFlow Production Platform' },
        { status: 'IN_PROGRESS', project_name: 'DevFlow Production Platform' },
        { status: 'APPROVED', project_name: 'Alpha' },
      ],
      [
        { work_date: '2026-08-01', duration_minutes: 90 },
        { work_date: '2026-08-14', duration_minutes: 30 },
        { work_date: '2026-07-02', duration_minutes: 45 },
      ],
    )

    expect(data.statusData).toEqual([
      { name: 'IN PROGRESS', value: 2 },
      { name: 'APPROVED', value: 1 },
    ])
    expect(data.projectData).toEqual([
      { name: 'DevFlow Product…', fullName: 'DevFlow Production Platform', tasks: 2 },
      { name: 'Alpha', fullName: 'Alpha', tasks: 1 },
    ])
    expect(data.hoursData).toEqual([
      { name: '2026-07', hours: 0.8 },
      { name: '2026-08', hours: 2 },
    ])
  })

  it('enforces vault authorization and section filtering on consolidated GET /api/projects/[id]/vault', async () => {
    vaultMocks.authorizeProjectVault.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: 'You do not have access to this project vault.',
    })
    const denied = await getVaultBundle(
      { nextUrl: new URL(`http://localhost/api/projects/${UUID_PROJECT}/vault`) } as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_PROJECT }) },
    )
    expect(denied.status).toBe(403)
    expect(vaultMocks.loadProjectVaultBundle).not.toHaveBeenCalled()

    vaultMocks.authorizeProjectVault.mockResolvedValueOnce({
      ok: true,
      ctx: { db: {}, user: { id: UUID_USER, role: 'DEVELOPER' } },
    })
    vaultMocks.loadProjectVaultBundle.mockResolvedValueOnce({
      credentials: [],
      activity: [],
    })

    const res = await getVaultBundle(
      {
        nextUrl: new URL(
          `http://localhost/api/projects/${UUID_PROJECT}/vault?include=credentials,activity,invalid&activityLimit=50`,
        ),
      } as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_PROJECT }) },
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(vaultMocks.loadProjectVaultBundle).toHaveBeenCalledWith(
      expect.anything(),
      UUID_PROJECT,
      ['credentials', 'activity'],
      50,
    )
  })

  it('serves lightweight ?scope=candidates on GET /api/projects/[id]/members without reloading team members', async () => {
    teamMocks.currentUser.mockResolvedValue({
      id: UUID_USER,
      email: 'admin@example.com',
      name: 'Admin',
      role: 'ADMIN',
    })
    const limit = vi.fn().mockResolvedValue({
      data: [{ id: UUID_USER, full_name: 'Dev One', email: 'dev@example.com', job_title: 'Engineer' }],
      error: null,
    })
    const order = vi.fn().mockReturnValue({ limit })
    const eqStatus = vi.fn().mockReturnValue({ order })
    const eqRole = vi.fn().mockReturnValue({ eq: eqStatus })
    const select = vi.fn().mockReturnValue({ eq: eqRole })
    const from = vi.fn().mockReturnValue({ select })
    teamMocks.supabaseServer.mockResolvedValue({ from })

    const candidatesRes = await getProjectMembers(
      {
        nextUrl: new URL(`http://localhost/api/projects/${UUID_PROJECT}/members?scope=candidates`),
      } as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_PROJECT }) },
    )
    expect(candidatesRes.status).toBe(200)
    expect(from).toHaveBeenCalledWith('profiles')
    expect(select).toHaveBeenCalledWith('id,full_name,email,job_title')
    expect(teamMocks.loadProjectMembersData).not.toHaveBeenCalled()

    teamMocks.loadProjectMembersData.mockResolvedValue({
      project_status: 'ACTIVE',
      member_ids: [],
      members: [],
      developers: [],
    })
    const fullRes = await getProjectMembers(
      { nextUrl: new URL(`http://localhost/api/projects/${UUID_PROJECT}/members`) } as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_PROJECT }) },
    )
    expect(fullRes.status).toBe(200)
    expect(teamMocks.loadProjectMembersData).toHaveBeenCalledWith(expect.anything(), UUID_PROJECT, {
      includeDevelopers: true,
    })
  })
})
