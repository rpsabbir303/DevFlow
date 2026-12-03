import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  supabaseServer: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ currentUser: mocks.currentUser }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))

import {
  decryptJson,
  decryptString,
  encryptJson,
  encryptString,
  VaultDecryptionError,
  VaultEncryptionConfigError,
} from './crypto'
import { parseEnvFile, serializeEnvFile } from './env-file'
import { validateVaultUrl } from './constants'
import { sanitizeVaultAuditMetadata, validateVaultDocumentUpload } from './server'
import { GET as getCredentials, POST as postCredential } from '@/app/api/projects/[id]/vault/credentials/route'
import { POST as revealCredential } from '@/app/api/projects/[id]/vault/credentials/[credentialId]/reveal/route'
import { GET as getEnvVars, POST as postEnvVar } from '@/app/api/projects/[id]/vault/env-vars/route'
import { POST as revealEnvVar } from '@/app/api/projects/[id]/vault/env-vars/[varId]/reveal/route'
import { GET as getDocument, DELETE as deleteDocument } from '@/app/api/projects/[id]/vault/documents/[documentId]/route'
import { POST as postLink } from '@/app/api/projects/[id]/vault/links/route'

const PROJECT_A = '11111111-1111-4111-8111-111111111111'
const PROJECT_B = '22222222-2222-4222-8222-222222222222'
const CRED_ID = '33333333-3333-4333-8333-333333333333'
const VAR_ID = '44444444-4444-4444-8444-444444444444'
const DOC_ID = '55555555-5555-4555-8555-555555555555'
const ADMIN_ID = '66666666-6666-4666-8666-666666666666'
const DEV_ID = '77777777-7777-4777-8777-777777777777'

const TEST_KEY_V1 = randomBytes(32).toString('hex')
const TEST_KEY_V2 = randomBytes(32).toString('base64')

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

describe('Project Vault Encryption (AES-256-GCM)', () => {
  const origKey = process.env.PROJECT_VAULT_ENCRYPTION_KEY
  const origKid = process.env.PROJECT_VAULT_ENCRYPTION_KEY_ID
  const origJson = process.env.PROJECT_VAULT_ENCRYPTION_KEYS_JSON

  beforeEach(() => {
    process.env.PROJECT_VAULT_ENCRYPTION_KEY = TEST_KEY_V1
    process.env.PROJECT_VAULT_ENCRYPTION_KEY_ID = 'v1'
    delete process.env.PROJECT_VAULT_ENCRYPTION_KEYS_JSON
  })

  afterEach(() => {
    if (origKey === undefined) delete process.env.PROJECT_VAULT_ENCRYPTION_KEY
    else process.env.PROJECT_VAULT_ENCRYPTION_KEY = origKey
    if (origKid === undefined) delete process.env.PROJECT_VAULT_ENCRYPTION_KEY_ID
    else process.env.PROJECT_VAULT_ENCRYPTION_KEY_ID = origKid
    if (origJson === undefined) delete process.env.PROJECT_VAULT_ENCRYPTION_KEYS_JSON
    else process.env.PROJECT_VAULT_ENCRYPTION_KEYS_JSON = origJson
  })

  it('encrypts and decrypts secrets with AAD project binding and rejects tampered payloads', () => {
    const secret = { password: 'super-secret-password', api_key: 'sk_live_12345' }
    const env = encryptJson(secret, PROJECT_A)
    expect(env.alg).toBe('aes-256-gcm')
    expect(env.v).toBe(1)
    expect(env.kid).toBe('v1')
    expect(JSON.stringify(env)).not.toContain('super-secret-password')

    expect(decryptJson(env, PROJECT_A)).toEqual(secret)
    // Cross-project AAD mismatch must fail
    expect(() => decryptJson(env, PROJECT_B)).toThrow(VaultDecryptionError)
    // Tampered ciphertext must fail
    expect(() => decryptJson({ ...env, ct: Buffer.from('tampered').toString('base64') }, PROJECT_A)).toThrow(
      VaultDecryptionError,
    )
    // Malformed envelope must fail
    expect(() => decryptString({ bad: true })).toThrow(VaultDecryptionError)
  })

  it('supports key rotation via PROJECT_VAULT_ENCRYPTION_KEYS_JSON', () => {
    const oldCipher = encryptString('legacy-secret', PROJECT_A)
    expect(oldCipher.kid).toBe('v1')

    process.env.PROJECT_VAULT_ENCRYPTION_KEY = TEST_KEY_V2
    process.env.PROJECT_VAULT_ENCRYPTION_KEY_ID = 'v2'
    process.env.PROJECT_VAULT_ENCRYPTION_KEYS_JSON = JSON.stringify({ v1: TEST_KEY_V1 })

    expect(decryptString(oldCipher, PROJECT_A)).toBe('legacy-secret')
    const newCipher = encryptString('rotated-secret', PROJECT_A)
    expect(newCipher.kid).toBe('v2')
    expect(decryptString(newCipher, PROJECT_A)).toBe('rotated-secret')
  })

  it('fails closed with VaultEncryptionConfigError when key is missing (never stores plaintext)', () => {
    delete process.env.PROJECT_VAULT_ENCRYPTION_KEY
    expect(() => encryptString('secret')).toThrow(VaultEncryptionConfigError)
  })
})

describe('Project Vault .env, URL, File & Audit Validation', () => {
  it('parses valid .env files, flags secrets, rejects duplicates and unsafe NEXT_PUBLIC_ service keys', () => {
    const parsed = parseEnvFile(`
      # Comment
      NEXT_PUBLIC_API_URL=https://api.devflow.io
      DATABASE_URL="postgres://user:pass@host:5432/db"
      export STRIPE_SECRET_KEY='sk_test_123'
    `)
    expect(parsed.ok).toBe(true)
    expect(parsed.entries).toEqual([
      { key: 'NEXT_PUBLIC_API_URL', value: 'https://api.devflow.io', is_secret: false },
      { key: 'DATABASE_URL', value: 'postgres://user:pass@host:5432/db', is_secret: true },
      { key: 'STRIPE_SECRET_KEY', value: 'sk_test_123', is_secret: true },
    ])

    expect(parseEnvFile('A=1\nA=2').ok).toBe(false)
    expect(parseEnvFile('NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY=secret').ok).toBe(false)
    expect(parseEnvFile('INVALID KEY=123').ok).toBe(false)

    const exported = serializeEnvFile([{ key: 'API_URL', value: 'https://example.com' }], 'DevFlow')
    expect(exported).toContain('# DevFlow')
    expect(exported).toContain('API_URL=https://example.com')
  })

  it('validates URL schemes and blocks javascript:/data: payloads', () => {
    expect(validateVaultUrl('https://github.com/org/repo')).toEqual({ ok: true, url: 'https://github.com/org/repo' })
    expect(validateVaultUrl('javascript:alert(1)').ok).toBe(false)
    expect(validateVaultUrl('data:text/html,<script>alert(1)</script>').ok).toBe(false)
  })

  it('validates uploaded document magic bytes and blocks unsafe SVGs', () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
    expect(validateVaultDocumentUpload({ name: 'spec.pdf', type: 'application/pdf', size: pdfBytes.length }, pdfBytes).ok).toBe(true)

    const fakePdf = new Uint8Array([0x00, 0x01, 0x02, 0x03])
    expect(validateVaultDocumentUpload({ name: 'fake.pdf', type: 'application/pdf', size: fakePdf.length }, fakePdf).ok).toBe(false)

    const xssSvg = new TextEncoder().encode('<svg><script>alert(1)</script></svg>')
    expect(validateVaultDocumentUpload({ name: 'bad.svg', type: 'image/svg+xml', size: xssSvg.length }, xssSvg).ok).toBe(false)
  })

  it('strips sensitive fields from audit log metadata', () => {
    expect(
      sanitizeVaultAuditMetadata({
        name: 'Stripe',
        password: 'pw',
        api_key: 'ak',
        value: 'secret',
        token: 'tok',
      }),
    ).toEqual({ name: 'Stripe' })
  })
})

describe('Project Vault API Security & Functional Flows (mocked)', () => {
  const origKey = process.env.PROJECT_VAULT_ENCRYPTION_KEY

  beforeEach(() => {
    process.env.PROJECT_VAULT_ENCRYPTION_KEY = TEST_KEY_V1
    mocks.currentUser.mockReset()
    mocks.supabaseServer.mockReset()
  })

  afterEach(() => {
    if (origKey === undefined) delete process.env.PROJECT_VAULT_ENCRYPTION_KEY
    else process.env.PROJECT_VAULT_ENCRYPTION_KEY = origKey
  })

  it('blocks unauthenticated users (401) and unassigned developers (403)', async () => {
    mocks.currentUser.mockResolvedValue(null)
    const unauthRes = await getCredentials(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/credentials`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(unauthRes.status).toBe(401)

    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    mocks.supabaseServer.mockResolvedValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    })
    const forbiddenRes = await getCredentials(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/credentials`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(forbiddenRes.status).toBe(403)
  })

  it('encrypts credentials on POST, never returns secrets on GET, and decrypts only on POST /reveal', async () => {
    mocks.currentUser.mockResolvedValue({ id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    let savedEnvelope: unknown = null
    const auditInsert = vi.fn().mockResolvedValue({ error: null })

    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'projects') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', status: 'ACTIVE' }, error: null }) }) }) }
        }
        if (table === 'project_credentials') {
          return {
            insert: (row: Record<string, unknown>) => {
              savedEnvelope = row.encrypted_payload
              expect(JSON.stringify(row)).not.toContain('my-secret-pw')
              return { select: () => ({ single: async () => ({ data: { id: CRED_ID, name: row.name, category: row.category }, error: null }) }) }
            },
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: CRED_ID, name: 'Firebase', category: 'Firebase', encrypted_payload: savedEnvelope }, error: null }),
                }),
                order: () => ({
                  limit: async () => ({
                    data: [{ id: CRED_ID, project_id: PROJECT_A, name: 'Firebase', category: 'Firebase', tags: [], secret_field_names: ['password'], created_at: '2026-12-03', updated_at: '2026-12-03' }],
                    error: null,
                  }),
                }),
              }),
            }),
          }
        }
        if (table === 'project_resource_activity') return { insert: auditInsert }
        return {}
      },
    })

    const createRes = await postCredential(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/credentials`, {
        method: 'POST',
        body: JSON.stringify({ name: 'Firebase', category: 'Firebase', password: 'my-secret-pw' }),
      }),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(createRes.status).toBe(201)
    expect(savedEnvelope).toBeTruthy()

    const listRes = await getCredentials(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/credentials`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    const listBody = await listRes.json()
    expect(listRes.status).toBe(200)
    expect(JSON.stringify(listBody)).not.toContain('my-secret-pw')
    expect(JSON.stringify(listBody)).not.toContain('encrypted_payload')

    const revealRes = await revealCredential(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/credentials/${CRED_ID}/reveal`, {
        method: 'POST',
        body: JSON.stringify({ action: 'reveal' }),
      }),
      { params: Promise.resolve({ id: PROJECT_A, credentialId: CRED_ID }) },
    )
    const revealBody = await revealRes.json()
    expect(revealRes.status).toBe(200)
    expect(revealBody.secrets.password).toBe('my-secret-pw')
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({ action: 'Credential revealed' }))
  })

  it('allows assigned developers to create, list (masked), and reveal Production secret env vars with audit logging', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const encryptedProd = encryptString('prod-secret-value', PROJECT_A)
    const auditInsert = vi.fn().mockResolvedValue({ error: null })

    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'projects') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', status: 'ACTIVE' }, error: null }) }) }) }
        }
        if (table === 'project_environment_variables') {
          return {
            insert: (row: Record<string, unknown>) => ({
              select: () => ({
                single: async () => ({
                  data: {
                    id: VAR_ID,
                    project_id: PROJECT_A,
                    environment: row.environment,
                    env_key: row.env_key,
                    plain_value: null,
                    is_secret: true,
                    created_at: '2026-12-03',
                    updated_at: '2026-12-03',
                  },
                  error: null,
                }),
              }),
            }),
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: VAR_ID, environment: 'Production', env_key: 'DATABASE_URL', plain_value: null, encrypted_value: encryptedProd, is_secret: true },
                    error: null,
                  }),
                }),
                order: () => ({
                  order: () => ({
                    limit: async () => ({
                      data: [{ id: VAR_ID, project_id: PROJECT_A, environment: 'Production', env_key: 'DATABASE_URL', plain_value: null, is_secret: true, created_at: '2026-12-03', updated_at: '2026-12-03' }],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }
        }
        if (table === 'project_resource_activity') return { insert: auditInsert }
        return {}
      },
    })

    const createProdRes = await postEnvVar(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/env-vars`, {
        method: 'POST',
        body: JSON.stringify({ env_key: 'DATABASE_URL', value: 'postgres://prod', environment: 'Production', is_secret: true }),
      }),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(createProdRes.status).toBe(201)

    const listRes = await getEnvVars(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/env-vars`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    const listBody = await listRes.json()
    expect(listBody.variables[0].value).toBe('••••••••••••')
    expect(listBody.variables[0].can_reveal).toBe(true)

    const revealProdRes = await revealEnvVar(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/env-vars/${VAR_ID}/reveal`, { method: 'POST' }),
      { params: Promise.resolve({ id: PROJECT_A, varId: VAR_ID }) },
    )
    const revealBody = await revealProdRes.json()
    expect(revealProdRes.status).toBe(200)
    expect(revealBody.value).toBe('prod-secret-value')
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({ action: 'Environment variable revealed' }))
  })

  it('prevents cross-project document downloads and rejects unsafe link URLs', async () => {
    mocks.currentUser.mockResolvedValue({ id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'projects') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', status: 'ACTIVE' }, error: null }) }) }) }
        }
        if (table === 'project_documents') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: DOC_ID, project_id: PROJECT_A, name: 'Secret', storage_path: `${PROJECT_B}/stolen.pdf`, file_name: 'stolen.pdf', content_type: 'application/pdf' },
                    error: null,
                  }),
                }),
              }),
            }),
          }
        }
        return {}
      },
    })

    const crossProjectRes = await getDocument(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/documents/${DOC_ID}`),
      { params: Promise.resolve({ id: PROJECT_A, documentId: DOC_ID }) },
    )
    expect(crossProjectRes.status).toBe(403)

    const badLinkRes = await postLink(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/links`, {
        method: 'POST',
        body: JSON.stringify({ name: 'XSS', url: 'javascript:alert(1)', category: 'Other' }),
      }),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(badLinkRes.status).toBe(400)
  })

  it('allows an active project team member without assigned tasks to access Project Vault', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'member@example.com', name: 'Team Member', role: 'DEVELOPER' })
    // Project lookup succeeds via project_members RLS even with 0 task_assignments
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'projects') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', status: 'ACTIVE' }, error: null }),
              }),
            }),
          }
        }
        if (table === 'project_credentials') {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({
                    data: [
                      {
                        id: CRED_ID,
                        project_id: PROJECT_A,
                        name: 'Staging Supabase',
                        category: 'Supabase',
                        tags: ['staging'],
                        secret_field_names: ['api_key'],
                        created_at: '2026-12-03',
                        updated_at: '2026-12-03',
                      },
                    ],
                    error: null,
                  }),
                }),
              }),
            }),
          }
        }
        return {}
      },
    })

    const res = await getCredentials(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/credentials`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.credentials).toHaveLength(1)
    expect(body.credentials[0].name).toBe('Staging Supabase')
  })

  it('blocks cross-project storage deletion and deletes storage object before DB row for assigned project members', async () => {
    const OTHER_DEV_ID = '88888888-8888-4888-8888-888888888888'
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev A', role: 'DEVELOPER' })

    const storageRemove = vi.fn().mockResolvedValue({ error: null })
    const callOrder: string[] = []

    mocks.supabaseServer.mockResolvedValue({
      storage: { from: () => ({ remove: storageRemove }) },
      from: (table: string) => {
        if (table === 'projects') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', status: 'ACTIVE' }, error: null }) }) }) }
        }
        if (table === 'project_documents') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: DOC_ID,
                      name: 'Cross-Project Tampered Path',
                      category: 'Requirements',
                      storage_path: `${PROJECT_B}/spec.pdf`,
                      file_name: 'spec.pdf',
                      uploaded_by: OTHER_DEV_ID,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }
        }
        return {}
      },
    })

    // Cross-project storage boundary mismatch must be rejected with 403 and must NOT touch storage
    const crossProjectDelRes = await deleteDocument(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/documents/${DOC_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: PROJECT_A, documentId: DOC_ID }) },
    )
    expect(crossProjectDelRes.status).toBe(403)
    expect(storageRemove).not.toHaveBeenCalled()

    // Assigned developer deleting a project document (even uploaded by teammate) must remove storage object BEFORE deleting project_documents row
    mocks.supabaseServer.mockResolvedValue({
      storage: {
        from: () => ({
          remove: async () => {
            callOrder.push('storage.remove')
            return { error: null }
          },
        }),
      },
      from: (table: string) => {
        if (table === 'projects') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', status: 'ACTIVE' }, error: null }) }) }) }
        }
        if (table === 'project_documents') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: DOC_ID,
                      name: 'Team Spec',
                      category: 'Requirements',
                      storage_path: `${PROJECT_A}/team-spec.pdf`,
                      file_name: 'team-spec.pdf',
                      uploaded_by: OTHER_DEV_ID,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
            delete: () => ({
              eq: () => ({
                eq: async () => {
                  callOrder.push('db.delete')
                  return { error: null }
                },
              }),
            }),
          }
        }
        if (table === 'project_resource_activity') return { insert: async () => ({ error: null }) }
        return {}
      },
    })

    const assignedDelRes = await deleteDocument(
      makeNextRequest(`http://localhost:3000/api/projects/${PROJECT_A}/vault/documents/${DOC_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: PROJECT_A, documentId: DOC_ID }) },
    )
    expect(assignedDelRes.status).toBe(200)
    expect(callOrder).toEqual(['storage.remove', 'db.delete'])
  })
})

describe('Project Vault Static Security & Migration Contracts', () => {
  const migrationSql = readFileSync(
    join(process.cwd(), 'supabase', 'migrations', '20261203080000_project_vault_system.sql'),
    'utf8',
  )
    .split(/\r?\n/)
    .map(line => line.replace(/--.*$/, ''))
    .join('\n')
    .toLowerCase()

  it('never imports vault/crypto or references PROJECT_VAULT_ENCRYPTION_KEY in client components', () => {
    for (const file of walkSourceFiles(join(process.cwd(), 'src'))) {
      const text = readFileSync(file, 'utf8')
      if (/^\s*['"]use client['"]/.test(text)) {
        expect(text).not.toContain('PROJECT_VAULT_ENCRYPTION_KEY')
        expect(text).not.toContain('vault/crypto')
      }
    }
  })

  it('enforces project_members access without task assignment, RLS, FORCE RLS, and no GRANT ALL', () => {
    expect(migrationSql).not.toContain('grant all')
    expect(migrationSql).toContain('create table if not exists public.project_members')
    expect(migrationSql).toContain('from public.project_members pm')
    expect(migrationSql).toContain('create policy projects_dev_read on public.projects')
    expect(migrationSql).toContain('project_env_vars_secret_storage_check')
    expect(migrationSql).toContain("values (\n  'project-vault-files',\n  'project-vault-files',\n  false")

    for (const table of [
      'project_members',
      'project_credentials',
      'project_environment_variables',
      'project_documents',
      'project_links',
      'project_resource_activity',
    ]) {
      expect(migrationSql).toContain(`alter table public.${table} enable row level security`)
      expect(migrationSql).toContain(`alter table public.${table} force row level security`)
    }
  })

  it('enforces uploader ownership verification and fail-loud behavior in Storage RLS policies', () => {
    expect(migrationSql).toContain('create policy project_vault_files_delete on storage.objects')
    expect(migrationSql).toContain('from public.project_documents d')
    expect(migrationSql).toContain('d.storage_path = name')
    expect(migrationSql).toContain('d.uploaded_by = auth.uid()')
    // Must never silently swallow Storage policy failures
    expect(migrationSql).not.toContain('insufficient_privilege')
    expect(migrationSql).not.toContain('raise notice')
  })

  it('denies inactive Admins and inactive Developers at the top level of can_access_project()', () => {
    const compact = migrationSql.replace(/\s+/g, ' ')
    expect(compact).toContain(
      'create or replace function public.can_access_project(p_project_id uuid) returns boolean language sql stable security definer set search_path = public as $$ select public.is_active() and ( public.is_admin() or exists',
    )
  })

  it('protects immutable ownership fields and inline AES-256-GCM envelope integrity via trigger and RLS', () => {
    expect(migrationSql).toContain('create or replace function public.protect_vault_resource_immutable_fields()')
    expect(migrationSql).toContain('revoke all on function public.protect_vault_resource_immutable_fields() from public, anon, authenticated')
    expect(migrationSql).toContain('new.project_id is distinct from old.project_id')
    expect(migrationSql).toContain('new.created_by is distinct from old.created_by')
    expect(migrationSql).toContain('new.uploaded_by is distinct from old.uploaded_by')
    expect(migrationSql).toContain('new.storage_path is distinct from old.storage_path')
    expect(migrationSql).toContain('new.encryption_version is distinct from old.encryption_version')
    expect(migrationSql).toContain('new.encryption_key_id is distinct from old.encryption_key_id')
    expect(migrationSql).toContain("v_payload->>'alg' <> 'aes-256-gcm'")
    expect(migrationSql).toContain('updated_by = auth.uid()')
  })

  it('attaches automatic set_updated_at() trigger to all four mutable vault resource tables', () => {
    expect(migrationSql).toContain('create or replace function public.set_updated_at()')
    expect(migrationSql).toContain('new.updated_at := now()')
    expect(migrationSql).toContain('revoke all on function public.set_updated_at() from public, anon, authenticated')

    for (const trg of [
      'trg_z_project_credentials_set_updated_at',
      'trg_z_project_env_vars_set_updated_at',
      'trg_z_project_documents_set_updated_at',
      'trg_z_project_links_set_updated_at',
    ]) {
      expect(migrationSql).toContain(`create trigger ${trg}`)
    }
  })
})
