import { createClient } from '@supabase/supabase-js'
import { DEVFLOW_RPCS, DEVFLOW_STORAGE_BUCKETS, DEVFLOW_TABLES } from '../../../src/lib/supabase/permissions-matrix.ts'
import { runSupabaseCli } from './cli-runner.ts'
import type { EnvTargetConfig } from './env.ts'
import { stripSqlCommentsPreservingLiterals } from './sql-validator.ts'

export interface RestProbeCheck {
  name: string
  status: 'PASS' | 'FAIL' | 'WARNING'
  detail: string
}

export interface RestStorageProbeResult {
  reachable: boolean
  checks: RestProbeCheck[]
  presentTables: string[]
  missingTables: string[]
  extraTables: string[]
  exposedRpcs: string[]
  bucketIds: string[]
  projectMembersParity: {
    taskAssignmentPairs: number
    projectMembersRows: number
    missingFromProjectMembers: number
  } | null
}

export interface BackupApiSummary {
  reachable: boolean
  pitrEnabled: boolean | null
  walgEnabled: boolean | null
  backupCount: number
  latestBackupTimestamp: string | null
  backups: Array<{ status?: string; inserted_at?: string; is_physical_backup?: boolean }>
  error?: string
}

/**
 * Strict client-side read-only SQL guard so verification/reconciliation tools
 * can never submit DDL/DML mutations to Supabase Management API.
 */
export function assertReadOnlySql(sql: string): void {
  const cleaned = stripSqlCommentsPreservingLiterals(sql)
  const withoutStrings = cleaned.replace(/'(?:[^']|'')*'/g, "''").trim()
  if (!/^(with|select)\b/i.test(withoutStrings)) {
    throw new Error('Read-only guard rejected SQL: statement must begin with SELECT or WITH.')
  }
  const forbidden = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|merge|copy|call|execute)\b/i
  if (forbidden.test(withoutStrings)) {
    throw new Error('Read-only guard rejected SQL containing mutating keyword.')
  }
}

export async function queryReadOnlyViaManagementApi<T = unknown>(
  projectRef: string,
  accessToken: string,
  sql: string,
): Promise<T[]> {
  assertReadOnlySql(sql)
  const res = await fetch(`https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/database/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: sql }),
  })
  if (!res.ok) {
    const msg = await res.text().catch(() => '')
    throw new Error(`Supabase Management API database/query failed (HTTP ${res.status}): ${msg.slice(0, 200)}`)
  }
  const data = (await res.json()) as unknown
  return Array.isArray(data) ? (data as T[]) : []
}

export function parseCliJsonRows<T = unknown>(stdout: string): T[] {
  const trimmed = stdout.trim()
  if (!trimmed) return []

  const tryParse = (text: string): unknown => JSON.parse(text)
  let parsed: unknown
  try {
    parsed = tryParse(trimmed)
  } catch {
    const firstBracket = trimmed.search(/[\[{]/)
    if (firstBracket === -1) {
      throw new Error('Supabase CLI query did not return JSON output.')
    }
    parsed = tryParse(trimmed.slice(firstBracket))
  }

  if (Array.isArray(parsed)) return parsed as T[]
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as { rows?: unknown[]; result?: unknown[]; data?: unknown[]; _tag?: string; error?: { message?: string } }
    if (obj._tag === 'Error') {
      throw new Error(obj.error?.message || 'Supabase CLI query returned an error.')
    }
    if (Array.isArray(obj.rows)) return obj.rows as T[]
    if (Array.isArray(obj.result)) return obj.result as T[]
    if (Array.isArray(obj.data)) return obj.data as T[]
  }
  return []
}

export async function queryReadOnlyWithFallback<T = unknown>(
  projectRef: string,
  accessToken: string | null,
  sql: string,
  sqlFilePath?: string,
): Promise<T[]> {
  assertReadOnlySql(sql)
  if (accessToken) {
    return queryReadOnlyViaManagementApi<T>(projectRef, accessToken, sql)
  }
  const cliArgs = ['db', 'query', `--remote=${projectRef}`, '--read-only', '--output', 'json']
  if (sqlFilePath) {
    cliArgs.push('--file', sqlFilePath)
  } else {
    cliArgs.push(sql)
  }
  const res = runSupabaseCli(cliArgs)
  if (res.exitCode !== 0) {
    throw new Error(`Supabase CLI read-only query failed: ${res.stderr.trim() || res.stdout.trim()}`)
  }
  return parseCliJsonRows<T>(res.stdout)
}

export async function fetchBackupStatusWithFallback(
  projectRef: string,
  accessToken: string | null,
): Promise<BackupApiSummary> {
  if (accessToken) {
    return fetchBackupStatusViaManagementApi(projectRef, accessToken)
  }
  const res = runSupabaseCli(['backups', 'list', `--remote=${projectRef}`, '--output', 'json'])
  if (res.exitCode !== 0) {
    return {
      reachable: false,
      pitrEnabled: null,
      walgEnabled: null,
      backupCount: 0,
      latestBackupTimestamp: null,
      backups: [],
      error: res.stderr.trim() || 'CLI not authenticated',
    }
  }
  try {
    const payload = JSON.parse(res.stdout) as {
      pitr_enabled?: boolean
      walg_enabled?: boolean
      backups?: Array<{ status?: string; inserted_at?: string; is_physical_backup?: boolean }>
    }
    const backups = Array.isArray(payload.backups) ? payload.backups : []
    const sortedDates = backups
      .map(b => b.inserted_at)
      .filter((d): d is string => Boolean(d))
      .sort()
    return {
      reachable: true,
      pitrEnabled: typeof payload.pitr_enabled === 'boolean' ? payload.pitr_enabled : null,
      walgEnabled: typeof payload.walg_enabled === 'boolean' ? payload.walg_enabled : null,
      backupCount: backups.length,
      latestBackupTimestamp: sortedDates.length > 0 ? sortedDates[sortedDates.length - 1] : null,
      backups,
    }
  } catch (err) {
    return {
      reachable: false,
      pitrEnabled: null,
      walgEnabled: null,
      backupCount: 0,
      latestBackupTimestamp: null,
      backups: [],
      error: err instanceof Error ? err.message : 'Unable to parse backup JSON',
    }
  }
}

export async function fetchBackupStatusViaManagementApi(
  projectRef: string,
  accessToken: string,
): Promise<BackupApiSummary> {
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/database/backups`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    if (!res.ok) {
      return {
        reachable: false,
        pitrEnabled: null,
        walgEnabled: null,
        backupCount: 0,
        latestBackupTimestamp: null,
        backups: [],
        error: `HTTP ${res.status}`,
      }
    }
    const payload = (await res.json()) as {
      pitr_enabled?: boolean
      walg_enabled?: boolean
      backups?: Array<{ status?: string; inserted_at?: string; is_physical_backup?: boolean }>
    }
    const backups = Array.isArray(payload.backups) ? payload.backups : []
    const sortedDates = backups
      .map(b => b.inserted_at)
      .filter((d): d is string => Boolean(d))
      .sort()
    return {
      reachable: true,
      pitrEnabled: typeof payload.pitr_enabled === 'boolean' ? payload.pitr_enabled : null,
      walgEnabled: typeof payload.walg_enabled === 'boolean' ? payload.walg_enabled : null,
      backupCount: backups.length,
      latestBackupTimestamp: sortedDates.length > 0 ? sortedDates[sortedDates.length - 1] : null,
      backups,
    }
  } catch (err) {
    return {
      reachable: false,
      pitrEnabled: null,
      walgEnabled: null,
      backupCount: 0,
      latestBackupTimestamp: null,
      backups: [],
      error: err instanceof Error ? err.message : 'Unknown error',
    }
  }
}

export async function probeLiveRestAndStorage(cfg: EnvTargetConfig): Promise<RestStorageProbeResult> {
  const checks: RestProbeCheck[] = []
  if (!cfg.supabaseUrl || !cfg.anonKey || !cfg.serviceRoleKey) {
    return {
      reachable: false,
      checks: [
        {
          name: 'env_credentials',
          status: 'FAIL',
          detail: `Missing REST/Storage credentials for environment "${cfg.env}".`,
        },
      ],
      presentTables: [],
      missingTables: DEVFLOW_TABLES.map(t => t.table),
      extraTables: [],
      exposedRpcs: [],
      bucketIds: [],
      projectMembersParity: null,
    }
  }

  const baseUrl = cfg.supabaseUrl.replace(/\/+$/, '')
  const specRes = await fetch(`${baseUrl}/rest/v1/`, {
    headers: {
      apikey: cfg.serviceRoleKey,
      Authorization: `Bearer ${cfg.serviceRoleKey}`,
      Accept: 'application/openapi+json',
    },
  })

  if (!specRes.ok) {
    return {
      reachable: false,
      checks: [{ name: 'openapi_spec', status: 'FAIL', detail: `PostgREST OpenAPI returned HTTP ${specRes.status}` }],
      presentTables: [],
      missingTables: DEVFLOW_TABLES.map(t => t.table),
      extraTables: [],
      exposedRpcs: [],
      bucketIds: [],
      projectMembersParity: null,
    }
  }

  const spec = (await specRes.json()) as {
    definitions?: Record<string, unknown>
    paths?: Record<string, unknown>
  }
  const defs = spec.definitions || {}
  const paths = spec.paths || {}
  const expectedNames = DEVFLOW_TABLES.map(t => t.table)
  const presentTables = expectedNames.filter(t => Boolean(defs[t]))
  const missingTables = expectedNames.filter(t => !defs[t])
  const extraTables = Object.keys(defs).filter(t => !expectedNames.includes(t))
  const exposedRpcs = Object.keys(paths).filter(p => p.startsWith('/rpc/')).sort()

  checks.push({
    name: 'expected_tables_openapi',
    status: missingTables.length === 0 ? 'PASS' : 'FAIL',
    detail:
      missingTables.length === 0
        ? `All ${expectedNames.length} expected public tables present in live OpenAPI schema.`
        : `Missing tables: ${missingTables.join(', ')}`,
  })

  // Confirm all required RPCs exist & trigger functions are NOT exposed
  const missingRpcs = DEVFLOW_RPCS.map(r => `/rpc/${r.name}`).filter(p => !exposedRpcs.includes(p))
  const hasCanAccessProject = exposedRpcs.includes('/rpc/can_access_project')
  const internalRpcs = [
    '/rpc/create_profile',
    '/rpc/protect_profile_sensitive_fields',
    '/rpc/sync_task_assignment_to_project_member',
    '/rpc/apply_project_member_changes',
    '/rpc/enforce_task_assignment_membership',
    '/rpc/set_updated_at',
    '/rpc/protect_vault_resource_immutable_fields',
    '/rpc/is_valid_aes_gcm_envelope',
  ]
  // PostgREST may list a callable-signature helper in OpenAPI even when EXECUTE is revoked.
  // For helpers with a safe no-op probe body, verify real execution is denied for anon AND
  // service_role; everything else listed in OpenAPI is treated as leaked.
  const NIL_UUID = '00000000-0000-0000-0000-000000000000'
  const safeProbeBodies: Record<string, Record<string, unknown>> = {
    '/rpc/apply_project_member_changes': { p_project_id: NIL_UUID, p_add: [], p_remove: [], p_release: false },
  }
  const leakedTriggerRpcs: string[] = []
  for (const path of internalRpcs.filter(p => exposedRpcs.includes(p))) {
    const body = safeProbeBodies[path]
    if (!body) {
      leakedTriggerRpcs.push(path)
      continue
    }
    for (const key of [cfg.anonKey, cfg.serviceRoleKey]) {
      const probe = await fetch(`${baseUrl}/rest/v1${path}`, {
        method: 'POST',
        headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (probe.ok) {
        leakedTriggerRpcs.push(`${path}(executable)`)
        break
      }
    }
  }

  checks.push({
    name: 'rpc_surface',
    status: missingRpcs.length === 0 && hasCanAccessProject && leakedTriggerRpcs.length === 0 ? 'PASS' : 'FAIL',
    detail:
      missingRpcs.length === 0 && hasCanAccessProject && leakedTriggerRpcs.length === 0
        ? `All ${DEVFLOW_RPCS.length} app RPCs + can_access_project present; zero trigger/internal functions exposed.`
        : `missingRpcs=[${missingRpcs.join(',')}] hasCanAccessProject=${hasCanAccessProject} leaked=[${leakedTriggerRpcs.join(',')}]`,
  })

  // Confirm anon is denied on every single table
  const anonAllowed: string[] = []
  for (const tbl of expectedNames) {
    const r = await fetch(`${baseUrl}/rest/v1/${tbl}?select=*&limit=1`, {
      headers: { apikey: cfg.anonKey, Authorization: `Bearer ${cfg.anonKey}` },
    })
    if (r.status !== 401 && r.status !== 403) {
      anonAllowed.push(`${tbl}(HTTP ${r.status})`)
    }
  }
  checks.push({
    name: 'anon_table_isolation',
    status: anonAllowed.length === 0 ? 'PASS' : 'FAIL',
    detail:
      anonAllowed.length === 0
        ? `anon denied (401/403) across all ${expectedNames.length} tables.`
        : `anon was not denied on: ${anonAllowed.join(', ')}`,
  })

  // Confirm anon denied on sensitive RPCs
  const anonCapRes = await fetch(`${baseUrl}/rest/v1/rpc/can_access_project`, {
    method: 'POST',
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${cfg.anonKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ p_project_id: '00000000-0000-0000-0000-000000000000' }),
  })
  checks.push({
    name: 'anon_rpc_isolation',
    status: anonCapRes.status === 401 || anonCapRes.status === 403 ? 'PASS' : 'FAIL',
    detail: `anon POST /rpc/can_access_project returned HTTP ${anonCapRes.status}`,
  })

  // Confirm pg_catalog & information_schema are NOT exposed via PostgREST
  const pgCatRes = await fetch(`${baseUrl}/rest/v1/pg_policies?limit=1`, {
    headers: {
      apikey: cfg.serviceRoleKey,
      Authorization: `Bearer ${cfg.serviceRoleKey}`,
      'Accept-Profile': 'pg_catalog',
    },
  })
  checks.push({
    name: 'catalog_schema_isolation',
    status: pgCatRes.status === 406 ? 'PASS' : 'WARNING',
    detail: `PostgREST Accept-Profile: pg_catalog returned HTTP ${pgCatRes.status}`,
  })

  // Storage bucket checks
  const admin = createClient(baseUrl, cfg.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: buckets, error: bucketErr } = await admin.storage.listBuckets()
  const bucketIds = (buckets || []).map(b => b.id)

  if (bucketErr) {
    checks.push({ name: 'storage_buckets', status: 'FAIL', detail: `listBuckets failed: ${bucketErr.message}` })
  } else {
    const bucketFailures: string[] = []
    for (const expectedBucket of DEVFLOW_STORAGE_BUCKETS) {
      const live = (buckets || []).find(b => b.id === expectedBucket.id)
      if (!live) {
        bucketFailures.push(`missing:${expectedBucket.id}`)
        continue
      }
      if (live.public !== false) bucketFailures.push(`public:${expectedBucket.id}`)
      if (live.file_size_limit !== expectedBucket.maxBytes) {
        bucketFailures.push(`size:${expectedBucket.id}(${live.file_size_limit}!=${expectedBucket.maxBytes})`)
      }
      const liveMimes = [...(live.allowed_mime_types || [])].sort()
      const expectedMimes = [...expectedBucket.allowedMimeTypes].sort()
      if (JSON.stringify(liveMimes) !== JSON.stringify(expectedMimes)) {
        bucketFailures.push(`mimes:${expectedBucket.id}`)
      }
    }
    checks.push({
      name: 'storage_buckets_privacy_and_limits',
      status: bucketFailures.length === 0 ? 'PASS' : 'FAIL',
      detail:
        bucketFailures.length === 0
          ? `All ${DEVFLOW_STORAGE_BUCKETS.length} private Storage buckets match privacy, maxBytes, and MIME lists.`
          : `Storage mismatches: ${bucketFailures.join(', ')}`,
    })
  }

  // Public URL must fail for private vault bucket
  const publicUrlRes = await fetch(`${baseUrl}/storage/v1/object/public/project-vault-files/nonexistent.txt`)
  checks.push({
    name: 'storage_public_url_blocked',
    status: publicUrlRes.status === 400 || publicUrlRes.status === 404 ? 'PASS' : 'FAIL',
    detail: `Unauthenticated /storage/v1/object/public/project-vault-files/... returned HTTP ${publicUrlRes.status}`,
  })

  // Project members parity check
  let projectMembersParity: RestStorageProbeResult['projectMembersParity'] = null
  const { data: taRows, error: taErr } = await admin.from('task_assignments').select('developer_id, tasks(project_id)')
  const { data: pmRows, error: pmErr } = await admin.from('project_members').select('project_id, developer_id')
  if (!taErr && !pmErr && taRows && pmRows) {
    const taPairs = new Set<string>()
    for (const row of taRows as Array<{ developer_id?: string; tasks?: { project_id?: string } | Array<{ project_id?: string }> | null }>) {
      const taskObj = Array.isArray(row.tasks) ? row.tasks[0] : row.tasks
      if (taskObj?.project_id && row.developer_id) {
        taPairs.add(`${taskObj.project_id}:${row.developer_id}`)
      }
    }
    const pmPairs = new Set(pmRows.map(r => `${r.project_id}:${r.developer_id}`))
    let missing = 0
    for (const pair of taPairs) {
      if (!pmPairs.has(pair)) missing += 1
    }
    projectMembersParity = {
      taskAssignmentPairs: taPairs.size,
      projectMembersRows: pmPairs.size,
      missingFromProjectMembers: missing,
    }
    checks.push({
      name: 'project_members_backfill_parity',
      status: missing === 0 ? 'PASS' : 'FAIL',
      detail: `task_assignment pairs=${taPairs.size}, project_members=${pmPairs.size}, missing=${missing}`,
    })
  }

  return {
    reachable: true,
    checks,
    presentTables,
    missingTables,
    extraTables,
    exposedRpcs,
    bucketIds,
    projectMembersParity,
  }
}
