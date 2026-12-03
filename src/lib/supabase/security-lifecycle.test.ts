import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  supabaseServer: vi.fn(),
  currentUser: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))
vi.mock('@/lib/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/auth')>()
  return { ...actual, currentUser: mocks.currentUser }
})

import { currentAuthState } from '@/lib/auth'
import { encryptString } from '@/lib/vault/crypto'
import { GET as getVaultActivity } from '@/app/api/projects/[id]/vault/activity/route'
import { GET as getVaultDocuments } from '@/app/api/projects/[id]/vault/documents/route'
import { GET as getVaultLinks, POST as postVaultLink } from '@/app/api/projects/[id]/vault/links/route'
import { PATCH as patchEnvVar, DELETE as deleteEnvVar } from '@/app/api/projects/[id]/vault/env-vars/[varId]/route'
import { POST as importEnvVars } from '@/app/api/projects/[id]/vault/env-vars/import/route'
import { GET as exportEnvVars } from '@/app/api/projects/[id]/vault/env-vars/export/route'

const PROJECT_A = '11111111-1111-4111-8111-111111111111'
const VAR_ID = '44444444-4444-4444-8444-444444444444'
const DEV_ID = '77777777-7777-4777-8777-777777777777'
const TEST_KEY = randomBytes(32).toString('hex')

function makeReq(url: string, init?: RequestInit): NextRequest {
  const req = new Request(url, init) as NextRequest
  Object.defineProperty(req, 'nextUrl', { value: new URL(url) })
  return req
}

describe('Cross-Feature Security & Inactive Account Lifecycle (mocked)', () => {
  const origKey = process.env.PROJECT_VAULT_ENCRYPTION_KEY

  beforeEach(() => {
    process.env.PROJECT_VAULT_ENCRYPTION_KEY = TEST_KEY
    mocks.supabaseServer.mockReset()
    mocks.currentUser.mockReset()
  })

  afterEach(() => {
    if (origKey === undefined) delete process.env.PROJECT_VAULT_ENCRYPTION_KEY
    else process.env.PROJECT_VAULT_ENCRYPTION_KEY = origKey
  })

  it('denies INACTIVE, PENDING, and CANCELLED accounts for both ADMIN and DEVELOPER roles in currentAuthState()', async () => {
    for (const status of ['INACTIVE', 'PENDING', 'CANCELLED']) {
      for (const role of ['ADMIN', 'DEVELOPER']) {
        mocks.supabaseServer.mockResolvedValueOnce({
          auth: { getUser: async () => ({ data: { user: { id: 'u1', email: 'u1@example.com' } } }) },
          from: () => ({
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: 'u1', full_name: 'User', role, email: 'u1@example.com', status },
                  error: null,
                }),
              }),
            }),
          }),
        })
        const state = await currentAuthState()
        expect(state).toEqual({ status: 'inactive', user: null })
      }
    }
  })

  it('blocks unassigned developers from accessing documents, links, and vault activity (403)', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    mocks.supabaseServer.mockResolvedValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    })

    const docsRes = await getVaultDocuments(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/documents`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(docsRes.status).toBe(403)

    const linksRes = await getVaultLinks(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/links`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(linksRes.status).toBe(403)

    const actRes = await getVaultActivity(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/activity`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(actRes.status).toBe(403)

    const postLinkRes = await postVaultLink(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/links`, {
        method: 'POST',
        body: JSON.stringify({ name: 'Repo', url: 'https://github.com/org/repo', category: 'GitHub' }),
      }),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(postLinkRes.status).toBe(403)
  })

  it('allows assigned developers to edit, delete, import, and export Production secrets with audit logging (while unassigned remain blocked)', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const encryptedProd = encryptString('prod-secret', PROJECT_A)
    const auditInsert = vi.fn().mockResolvedValue({ error: null })

    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'projects') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', status: 'ACTIVE' }, error: null }) }) }) }
        }
        if (table === 'project_environment_variables') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: VAR_ID,
                      environment: 'Production',
                      env_key: 'STRIPE_SECRET',
                      plain_value: null,
                      encrypted_value: encryptedProd,
                      is_secret: true,
                      created_by: DEV_ID,
                    },
                    error: null,
                  }),
                  order: async () => ({
                    data: [
                      {
                        env_key: 'STRIPE_SECRET',
                        plain_value: null,
                        encrypted_value: encryptedProd,
                        is_secret: true,
                        description: null,
                      },
                    ],
                    error: null,
                  }),
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    single: async () => ({
                      data: {
                        id: VAR_ID,
                        project_id: PROJECT_A,
                        environment: 'Production',
                        env_key: 'STRIPE_SECRET',
                        plain_value: null,
                        is_secret: true,
                        description: null,
                        created_by: DEV_ID,
                        updated_by: DEV_ID,
                        created_at: '2026-12-03',
                        updated_at: '2026-12-03',
                      },
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
            delete: () => ({
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            }),
            insert: async () => ({ error: null }),
          }
        }
        if (table === 'project_resource_activity') return { insert: auditInsert }
        return {}
      },
    })

    const patchRes = await patchEnvVar(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/env-vars/${VAR_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ value: 'new-prod-secret' }),
      }),
      { params: Promise.resolve({ id: PROJECT_A, varId: VAR_ID }) },
    )
    expect(patchRes.status).toBe(200)

    const delRes = await deleteEnvVar(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/env-vars/${VAR_ID}`, {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id: PROJECT_A, varId: VAR_ID }) },
    )
    expect(delRes.status).toBe(200)

    const importRes = await importEnvVars(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/env-vars/import`, {
        method: 'POST',
        body: JSON.stringify({ environment: 'Production', content: 'DATABASE_URL=postgres://secret' }),
      }),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(importRes.status).toBe(200)

    const exportRes = await exportEnvVars(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/env-vars/export?environment=Production&includeSecrets=true`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(exportRes.status).toBe(200)
    expect(await exportRes.text()).toContain('STRIPE_SECRET=prod-secret')
    expect(auditInsert).toHaveBeenCalled()
  })

  it('verifies project_members backfill and task-assignment sync trigger contracts in SQL', () => {
    const sql80000 = readFileSync(
      join(process.cwd(), 'supabase', 'migrations', '20261203080000_project_vault_system.sql'),
      'utf8',
    ).toLowerCase()
    expect(sql80000).toContain('insert into public.project_members (project_id, developer_id)')
    expect(sql80000).toContain('from public.task_assignments ta')
    expect(sql80000).toContain('create or replace function public.sync_task_assignment_to_project_member()')
    expect(sql80000).toContain('create trigger trg_task_assignments_sync_project_member')
    expect(sql80000).toContain('after insert on public.task_assignments')
  })
})
