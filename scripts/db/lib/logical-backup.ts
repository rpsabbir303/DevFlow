import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { redactSecrets } from './env.ts'
import { assertReadOnlySql } from './management-api.ts'

/**
 * Logical backup + isolated restore verification for the production release gate.
 *
 * Contract:
 *  - Production is only ever READ (read-only session, pg_dump). It is never restored into or modified.
 *  - The dump is restored ONLY into a loopback-bound, throw-away PostgreSQL 17 service container.
 *  - A receipt is written ONLY after the restore succeeded and every integrity check passed.
 *  - Any stale receipt is deleted before a run starts, so a failed run can never leave a usable receipt.
 *  - Secrets (password, host, user, project ref) are passed by environment only and scrubbed from all output.
 */

export const POSTGRES_IMAGE = 'postgres:17'
export const REQUIRED_POSTGRES_MAJOR = 17
export const RECEIPT_KIND = 'logical-restore-verified'
export const RECEIPT_VERSION = 1
export const RECEIPT_MAX_AGE_MS = 60 * 60 * 1000
export const BACKUP_SCHEMAS = ['public', 'auth'] as const
export const RESTORE_HOST = '127.0.0.1'
export const DEFAULT_RESTORE_PORT = 55432

const ZERO = BigInt(0)

const SCHEMA_LIST_SQL = `(${BACKUP_SCHEMAS.map(s => `'${s}'`).join(', ')})`

// ---------------------------------------------------------------------------
// Read-only SQL used against BOTH the source (production) and the restored copy
// ---------------------------------------------------------------------------

export const COUNTS_SQL = `select n.nspname as schema_name, c.relname as table_name,
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint as row_count
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname in ${SCHEMA_LIST_SQL}
order by 1, 2`

export const FINGERPRINT_SQL = `select category, count(*)::int as items, md5(string_agg(item, E'\\n' order by item)) as digest
from (
  select 'columns' as category, format('%s.%s.%s|%s|%s|%s|%s|%s', n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attidentity, a.attgenerated, coalesce(pg_get_expr(d.adbin, d.adrelid), '')) as item
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where n.nspname in ${SCHEMA_LIST_SQL} and c.relkind in ('r', 'p', 'v', 'm') and a.attnum > 0 and not a.attisdropped
  union all
  select 'constraints', format('%s.%s.%s|%s|%s', n.nspname, c.relname, co.conname, co.convalidated, pg_get_constraintdef(co.oid))
  from pg_constraint co
  join pg_class c on c.oid = co.conrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ${SCHEMA_LIST_SQL}
  union all
  select 'indexes', format('%s|%s', i.schemaname, i.indexdef)
  from pg_indexes i
  where i.schemaname in ${SCHEMA_LIST_SQL}
  union all
  select 'policies', format('%s.%s.%s|%s|%s|%s|%s|%s', p.schemaname, p.tablename, p.policyname, p.permissive, p.roles::text, p.cmd, coalesce(p.qual, ''), coalesce(p.with_check, ''))
  from pg_policies p
  where p.schemaname in ${SCHEMA_LIST_SQL}
  union all
  select 'rls', format('%s.%s|%s|%s', n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity)
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and n.nspname in ${SCHEMA_LIST_SQL}
  union all
  select 'triggers', format('%s.%s|%s', n.nspname, c.relname, pg_get_triggerdef(t.oid))
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  where not t.tgisinternal and n.nspname in ${SCHEMA_LIST_SQL}
  union all
  select 'views', format('%s.%s|%s|%s', n.nspname, c.relname, coalesce(c.reloptions::text, ''), pg_get_viewdef(c.oid))
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('v', 'm') and n.nspname in ${SCHEMA_LIST_SQL}
  union all
  select 'functions', format('%s.%s(%s)|%s|%s|%s', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), md5(pg_get_functiondef(p.oid)), p.prosecdef, coalesce(p.proconfig::text, ''))
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ${SCHEMA_LIST_SQL} and p.prokind in ('f', 'p')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  union all
  select 'enums', format('%s.%s|%s', n.nspname, t.typname, string_agg(e.enumlabel, ',' order by e.enumsortorder))
  from pg_type t
  join pg_enum e on e.enumtypid = t.oid
  join pg_namespace n on n.oid = t.typnamespace
  where n.nspname in ${SCHEMA_LIST_SQL}
  group by n.nspname, t.typname
  union all
  select 'table_privileges', format('%s.%s|%s|%s|%s|%s|%s', n.nspname, c.relname, r.rolname, has_table_privilege(r.oid, c.oid, 'select'), has_table_privilege(r.oid, c.oid, 'insert'), has_table_privilege(r.oid, c.oid, 'update'), has_table_privilege(r.oid, c.oid, 'delete'))
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join pg_roles r
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v') and r.rolname in ('anon', 'authenticated', 'service_role')
  union all
  select 'function_privileges', format('%s.%s(%s)|%s|%s', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), r.rolname, has_function_privilege(r.oid, p.oid, 'execute'))
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join pg_roles r
  where n.nspname = 'public' and p.prokind in ('f', 'p') and r.rolname in ('anon', 'authenticated', 'service_role')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
) items
group by category
order by category`

export const SOURCE_VERSION_SQL = `select current_setting('server_version_num')::int as server_version_num`

export const ROLES_SQL = `select r.rolname, r.rolinherit, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolconnlimit,
  coalesce((select json_agg(g.rolname order by g.rolname) from pg_auth_members m join pg_roles g on g.oid = m.roleid where m.member = r.oid), '[]'::json) as member_of
from pg_roles r
where r.rolname !~ '^pg_'
order by r.rolname`

export const EXTENSIONS_SQL = `select e.extname, n.nspname
from pg_extension e
join pg_namespace n on n.oid = e.extnamespace
where e.extname <> 'plpgsql'
order by e.extname`

export const AVAILABLE_EXTENSIONS_SQL = `select name from pg_available_extensions order by name`

export const FOREIGN_KEYS_SQL = `select co.conname as name, cn.nspname as child_schema, cc.relname as child_table, pn.nspname as parent_schema, pc.relname as parent_table,
  (select json_agg(a.attname order by k.ord) from unnest(co.conkey) with ordinality as k(attnum, ord) join pg_attribute a on a.attrelid = co.conrelid and a.attnum = k.attnum) as child_columns,
  (select json_agg(a.attname order by k.ord) from unnest(co.confkey) with ordinality as k(attnum, ord) join pg_attribute a on a.attrelid = co.confrelid and a.attnum = k.attnum) as parent_columns
from pg_constraint co
join pg_class cc on cc.oid = co.conrelid
join pg_namespace cn on cn.oid = cc.relnamespace
join pg_class pc on pc.oid = co.confrelid
join pg_namespace pn on pn.oid = pc.relnamespace
where co.contype = 'f' and cn.nspname in ${SCHEMA_LIST_SQL}
order by 1, 2, 3`

export const INVALID_INDEXES_SQL = `select count(*)::int as invalid_indexes
from pg_index i
join pg_class c on c.oid = i.indrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ${SCHEMA_LIST_SQL} and (not i.indisvalid or not i.indisready)`

export function jsonWrap(sql: string): string {
  // Use jsonb_agg (not json_agg) so PostgreSQL emits compact single-line JSON instead of
  // inserting literal ", \n " separators between array elements.
  return `select coalesce(jsonb_agg(t), '[]'::jsonb) from (${sql}) t`
}

/**
 * Parses JSON array output from `psql -X -q -A -t`.
 * Handles compact single-line JSON (`jsonb_agg`), PostgreSQL's multi-line `json_agg` format
 * (`", \n "` between elements), CRLF line endings, and optional leading `psql` command tags
 * such as `SET`. Fails closed on empty, non-array, or malformed output.
 */
export function parsePsqlJsonOutput<T = unknown>(stdout: string): T[] {
  const normalized = stdout.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    throw new Error('empty stdout')
  }

  const parseArray = (candidate: string): T[] => {
    const parsed: unknown = JSON.parse(candidate)
    if (!Array.isArray(parsed)) {
      throw new Error(`expected JSON array, got ${parsed === null ? 'null' : typeof parsed}`)
    }
    return parsed as T[]
  }

  try {
    return parseArray(normalized)
  } catch (directErr) {
    const lines = normalized.split('\n')
    const jsonStartLine = lines.findIndex(line => line.trimStart().startsWith('['))
    if (jsonStartLine > 0 && lines.slice(0, jsonStartLine).every(line => /^[A-Z][A-Z0-9_ ]*$/.test(line.trim()))) {
      return parseArray(lines.slice(jsonStartLine).join('\n'))
    }
    throw directErr
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CountRow {
  schema_name: string
  table_name: string
  row_count: number | string
}

export interface FingerprintRow {
  category: string
  items: number
  digest: string
}

export interface RoleRow {
  rolname: string
  rolinherit: boolean
  rolcreaterole: boolean
  rolcreatedb: boolean
  rolbypassrls: boolean
  rolconnlimit: number
  member_of: string[] | null
}

export interface ExtensionRow {
  extname: string
  nspname: string
}

export interface ForeignKeyRow {
  name: string
  child_schema: string
  child_table: string
  parent_schema: string
  parent_table: string
  child_columns: string[]
  parent_columns: string[]
}

export interface SourceConnection {
  host: string
  port: number
  user: string
  database: string
  password: string
}

export interface RunSpec {
  /** Arguments passed to the `docker` CLI (never contains secrets; secrets travel via `env` + `-e NAME`). */
  args: string[]
  env: Record<string, string>
  stdinFile?: string
  stdoutFile?: string
}

export interface RunResult {
  status: number | null
  stdout: string
  stderr: string
}

export type DockerRunner = (spec: RunSpec) => RunResult

export interface BackupReceipt {
  version: typeof RECEIPT_VERSION
  kind: typeof RECEIPT_KIND
  verified: true
  verifiedAt: string
  projectRefSha256: string
  github: { runId: string | null; runAttempt: string | null; sha: string | null }
  postgres: { sourceMajor: number; restoreMajor: number; image: string }
  scope: { schemas: string[]; files: Record<string, { bytes: number; sha256: string }> }
  tables: number
  totalRows: number
  countsSha256: string
  fingerprintSha256: string
  checks: {
    restoreCompleted: true
    rowCountsMatch: true
    schemaFingerprintMatch: true
    foreignKeysIntact: true
    indexesValid: true
  }
  skippedExtensions: string[]
  restoreTarget: 'loopback-container'
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex')
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

export function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export function defaultBackupPaths(env: NodeJS.ProcessEnv = process.env): { tmpRoot: string; receiptPath: string } {
  const base = env.RUNNER_TEMP?.trim() || tmpdir()
  return {
    tmpRoot: env.DEVFLOW_BACKUP_TMP_ROOT?.trim() || join(base, 'devflow-logical-backup'),
    receiptPath: env.DEVFLOW_BACKUP_RECEIPT_PATH?.trim() || join(base, 'devflow-backup-receipt.json'),
  }
}

export function scrubText(input: string, secrets: Array<string | null | undefined>, env: NodeJS.ProcessEnv = process.env): string {
  let out = input
  for (const s of secrets) {
    const v = s?.trim()
    if (v && v.length >= 4) out = out.split(v).join('[REDACTED]')
  }
  return redactSecrets(out, env)
}

export function parseRestorePort(raw: string | undefined): number {
  if (!raw?.trim()) return DEFAULT_RESTORE_PORT
  const n = Number(raw.trim())
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    throw new Error('DEVFLOW_RESTORE_PORT must be an integer between 1024 and 65535.')
  }
  return n
}

export function isAllowedSourceHost(host: string): boolean {
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.(supabase\.com|supabase\.co)$/i.test(host)
}

export function buildRolesSql(rows: RoleRow[]): string {
  const parts: string[] = ['-- Role definitions (attributes only; no passwords, no LOGIN, no SUPERUSER/REPLICATION).']
  for (const r of rows) {
    if (r.rolname === 'postgres') continue
    const limit = Number.isInteger(r.rolconnlimit) ? r.rolconnlimit : -1
    parts.push(
      `do $$ begin if not exists (select 1 from pg_roles where rolname = ${quoteLiteral(r.rolname)}) then create role ${quoteIdent(r.rolname)} nologin nosuperuser noreplication ${r.rolcreaterole ? 'createrole' : 'nocreaterole'} ${r.rolcreatedb ? 'createdb' : 'nocreatedb'} ${r.rolbypassrls ? 'bypassrls' : 'nobypassrls'} ${r.rolinherit ? 'inherit' : 'noinherit'} connection limit ${limit}; end if; end $$;`,
    )
  }
  for (const r of rows) {
    for (const parent of r.member_of ?? []) {
      if (r.rolname.startsWith('pg_') || parent.startsWith('pg_')) continue
      parts.push(`do $$ begin grant ${quoteIdent(parent)} to ${quoteIdent(r.rolname)}; exception when others then null; end $$;`)
    }
  }
  return `${parts.join('\n')}\n`
}

export function buildExtensionsSql(
  extensions: ExtensionRow[],
  available: ReadonlySet<string>,
): { sql: string; skipped: string[] } {
  const skipped: string[] = []
  const parts: string[] = ['-- Extensions present on the source and available in the restore image.']
  for (const e of extensions) {
    if (!available.has(e.extname) || e.nspname.startsWith('pg_') || e.nspname === 'information_schema') {
      skipped.push(e.extname)
      continue
    }
    parts.push(`create schema if not exists ${quoteIdent(e.nspname)};`)
    parts.push(
      `do $$ begin create extension if not exists ${quoteIdent(e.extname)} schema ${quoteIdent(e.nspname)} cascade; exception when others then raise notice 'DEVFLOW_EXT_SKIPPED ${e.extname.replace(/[^a-z0-9_]/gi, '_')}'; end $$;`,
    )
  }
  return { sql: `${parts.join('\n')}\n`, skipped }
}

export function buildOrphanSql(fks: ForeignKeyRow[]): string | null {
  if (fks.length === 0) return null
  const selects = fks.map(fk => {
    const child = `${quoteIdent(fk.child_schema)}.${quoteIdent(fk.child_table)}`
    const parent = `${quoteIdent(fk.parent_schema)}.${quoteIdent(fk.parent_table)}`
    const notNull = fk.child_columns.map(c => `c.${quoteIdent(c)} is not null`).join(' and ')
    const join = fk.child_columns.map((c, i) => `p.${quoteIdent(fk.parent_columns[i])} = c.${quoteIdent(c)}`).join(' and ')
    return `select ${quoteLiteral(`${fk.child_schema}.${fk.child_table}.${fk.name}`)} as fk, count(*)::bigint as orphans from ${child} c where ${notNull} and not exists (select 1 from ${parent} p where ${join})`
  })
  return selects.join('\nunion all\n')
}

export function countsToMap(rows: CountRow[]): Map<string, bigint> {
  const map = new Map<string, bigint>()
  for (const r of rows) map.set(`${r.schema_name}.${r.table_name}`, BigInt(r.row_count))
  return map
}

export interface CountComparison {
  ok: boolean
  /** Deterministic mismatch (source was stable but the restore differs). Never retried. */
  hard: string[]
  /** Mismatch while the source itself was changing during the dump. Retried. */
  drift: string[]
}

export function compareCounts(pre: Map<string, bigint>, post: Map<string, bigint>, restored: Map<string, bigint>): CountComparison {
  const keys = new Set([...pre.keys(), ...post.keys(), ...restored.keys()])
  const hard: string[] = []
  const drift: string[] = []
  for (const key of [...keys].sort()) {
    const p = pre.get(key)
    const q = post.get(key)
    const r = restored.get(key)
    if (p === undefined || q === undefined) {
      drift.push(`${key} (table set changed during backup)`)
      continue
    }
    if (r === undefined) {
      hard.push(`${key} (missing in restore)`)
      continue
    }
    if (p === q) {
      if (r !== p) hard.push(`${key} (source=${p}, restored=${r})`)
      continue
    }
    const lo = p < q ? p : q
    const hi = p < q ? q : p
    if (r < lo || r > hi) drift.push(`${key} (source ${lo}..${hi}, restored=${r})`)
  }
  return { ok: hard.length === 0 && drift.length === 0, hard, drift }
}

export function compareFingerprints(source: FingerprintRow[], restored: FingerprintRow[]): string[] {
  const a = new Map(source.map(r => [r.category, r]))
  const b = new Map(restored.map(r => [r.category, r]))
  const mismatches: string[] = []
  for (const category of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const x = a.get(category)
    const y = b.get(category)
    if (!x || !y || x.digest !== y.digest || x.items !== y.items) {
      mismatches.push(`${category} (source items=${x?.items ?? 0}, restored items=${y?.items ?? 0})`)
    }
  }
  return mismatches
}

export function digestOf(value: unknown): string {
  return sha256Hex(JSON.stringify(value))
}

export function stripPublicSchemaCreation(sql: string): string {
  return sql
    .split('\n')
    .filter(line => !/^\s*CREATE SCHEMA (IF NOT EXISTS )?"?public"?;\s*$/i.test(line))
    .join('\n')
}

// ---------------------------------------------------------------------------
// Secure temporary-file handling
// ---------------------------------------------------------------------------

function overwriteAndUnlink(path: string): void {
  try {
    const size = statSync(path).size
    const fd = openSync(path, 'r+')
    try {
      const chunk = Buffer.alloc(1024 * 1024)
      let written = 0
      while (written < size) {
        written += writeSync(fd, chunk, 0, Math.min(chunk.length, size - written), written)
      }
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch {
    // Best effort; still remove the file below.
  }
  try {
    unlinkSync(path)
  } catch {
    rmSync(path, { force: true })
  }
}

/** Overwrites every file with zeros, fsyncs, unlinks, then removes the directory tree. */
export function secureDeleteDir(dir: string): void {
  if (!existsSync(dir)) return
  if (statSync(dir).isFile()) {
    overwriteAndUnlink(dir)
    return
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) secureDeleteDir(p)
    else if (entry.isFile()) overwriteAndUnlink(p)
    else rmSync(p, { force: true })
  }
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// Receipt validation (used by backup-check.ts and migrate.ts)
// ---------------------------------------------------------------------------

export interface ReceiptValidation {
  ok: boolean
  reason: string
  receipt?: BackupReceipt
}

export function validateBackupReceipt(
  receiptPath: string | null | undefined,
  ctx: { projectRef: string | null; env?: NodeJS.ProcessEnv; now?: Date; maxAgeMs?: number },
): ReceiptValidation {
  const env = ctx.env ?? process.env
  if (!receiptPath || !existsSync(receiptPath)) {
    return { ok: false, reason: 'No verified logical backup receipt found. Run `npm run db:backup:logical` first.' }
  }
  let r: BackupReceipt
  try {
    r = JSON.parse(readFileSync(receiptPath, 'utf8')) as BackupReceipt
  } catch {
    return { ok: false, reason: 'Backup receipt is not valid JSON.' }
  }
  if (r?.version !== RECEIPT_VERSION || r.kind !== RECEIPT_KIND || r.verified !== true) {
    return { ok: false, reason: 'Backup receipt is not a verified logical-restore receipt.' }
  }
  const c = r.checks
  if (
    !c ||
    c.restoreCompleted !== true ||
    c.rowCountsMatch !== true ||
    c.schemaFingerprintMatch !== true ||
    c.foreignKeysIntact !== true ||
    c.indexesValid !== true
  ) {
    return { ok: false, reason: 'Backup receipt is missing a passed integrity check.' }
  }
  if (r.restoreTarget !== 'loopback-container') return { ok: false, reason: 'Backup receipt restore target is not the isolated container.' }
  if (r.postgres?.restoreMajor !== REQUIRED_POSTGRES_MAJOR) return { ok: false, reason: 'Backup was not restored on PostgreSQL 17.' }
  if (!(r.tables > 0) || typeof r.countsSha256 !== 'string' || typeof r.fingerprintSha256 !== 'string') {
    return { ok: false, reason: 'Backup receipt has no table/fingerprint evidence.' }
  }
  if (!ctx.projectRef || r.projectRefSha256 !== sha256Hex(ctx.projectRef)) {
    return { ok: false, reason: 'Backup receipt belongs to a different project.' }
  }
  const now = (ctx.now ?? new Date()).getTime()
  const at = Date.parse(r.verifiedAt)
  const maxAge = ctx.maxAgeMs ?? RECEIPT_MAX_AGE_MS
  if (!Number.isFinite(at) || at > now + 2 * 60 * 1000) return { ok: false, reason: 'Backup receipt timestamp is invalid.' }
  if (now - at > maxAge) return { ok: false, reason: 'Backup receipt is stale; re-run the logical backup verification.' }
  if (env.GITHUB_ACTIONS === 'true') {
    if (
      !r.github ||
      r.github.runId !== (env.GITHUB_RUN_ID ?? null) ||
      r.github.runAttempt !== (env.GITHUB_RUN_ATTEMPT ?? null) ||
      r.github.sha !== (env.GITHUB_SHA ?? null)
    ) {
      return { ok: false, reason: 'Backup receipt was not produced by this workflow run.' }
    }
  }
  return { ok: true, reason: 'Verified logical backup restored and checked in an isolated PostgreSQL 17 container.', receipt: r }
}

// ---------------------------------------------------------------------------
// Source connection discovery (no secrets are ever printed)
// ---------------------------------------------------------------------------

export async function resolveSourceConnection(
  cfg: { projectRef: string; dbPassword: string; accessToken: string | null },
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  cwd: string = process.cwd(),
): Promise<SourceConnection> {
  const database = 'postgres'
  const fallbackUser = `postgres.${cfg.projectRef}`
  const validated = (host: string, port: number, user: string): SourceConnection => {
    if (!isAllowedSourceHost(host)) throw new Error('Resolved database host is not a Supabase host; refusing to connect.')
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Resolved database port is invalid.')
    return { host, port, user, database, password: cfg.dbPassword }
  }

  const overrideHost = env.DEVFLOW_BACKUP_DB_HOST?.trim()
  if (overrideHost) {
    return validated(overrideHost, Number(env.DEVFLOW_BACKUP_DB_PORT?.trim() || 5432), env.DEVFLOW_BACKUP_DB_USER?.trim() || fallbackUser)
  }

  const poolerFile = join(cwd, 'supabase', '.temp', 'pooler-url')
  if (existsSync(poolerFile)) {
    try {
      const u = new URL(readFileSync(poolerFile, 'utf8').trim())
      if (u.hostname) {
        return validated(u.hostname, Number(u.port || 5432), decodeURIComponent(u.username) || fallbackUser)
      }
    } catch {
      // fall through to the Management API
    }
  }

  if (cfg.accessToken) {
    const res = await fetchImpl(`https://api.supabase.com/v1/projects/${encodeURIComponent(cfg.projectRef)}/config/database/pooler`, {
      headers: { Authorization: `Bearer ${cfg.accessToken}` },
    })
    if (res.ok) {
      const data = (await res.json()) as unknown
      const list = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : []
      const session = list.find(p => String(p.pool_mode ?? '').toLowerCase() === 'session') ?? list[0]
      let host = typeof session?.db_host === 'string' ? session.db_host : ''
      let user = typeof session?.db_user === 'string' && session.db_user ? session.db_user : fallbackUser
      if (!host && typeof session?.connection_string === 'string') {
        // Newer API payloads only expose a connection string; only host and user are ever read from it.
        try {
          const u = new URL(session.connection_string)
          host = u.hostname
          if (u.username) user = decodeURIComponent(u.username)
        } catch {
          // ignore; falls through to the explicit configuration error below
        }
      }
      if (host) {
        // Session mode listens on 5432 regardless of the transaction-mode port in the payload.
        return validated(host, 5432, user)
      }
    }
  }

  throw new Error(
    'Unable to determine the Supabase session-pooler host (IPv4-compatible). Set DEVFLOW_BACKUP_DB_HOST (a *.pooler.supabase.com host) or link the project so supabase/.temp/pooler-url exists.',
  )
}

export function buildPoolerDbUrl(conn: SourceConnection): string {
  if (!isAllowedSourceHost(conn.host)) {
    throw new Error('Refusing to build a migration URL for a non-Supabase host.')
  }
  if (!Number.isInteger(conn.port) || conn.port < 1 || conn.port > 65535) {
    throw new Error('Resolved database port is invalid.')
  }
  if (!conn.password) {
    throw new Error('SUPABASE_DB_PASSWORD is required to build the session-pooler connection URL.')
  }
  return `postgresql://${encodeURIComponent(conn.user)}:${encodeURIComponent(conn.password)}@${conn.host}:${conn.port}/${encodeURIComponent(conn.database)}?sslmode=require`
}

export function buildDbPushArgs(remoteTarget: string, mode: 'dry-run' | 'apply'): string[] {
  return ['db', 'push', `--remote=${remoteTarget}`, mode === 'dry-run' ? '--dry-run' : '--yes']
}

export async function resolveMigrationRemoteTarget(
  targetEnv: 'staging' | 'production',
  cfg: { projectRef: string; dbPassword: string | null; dbUrl?: string | null; accessToken: string | null },
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  cwd: string = process.cwd(),
): Promise<{ remoteArg: string; mode: 'session-pooler' | 'db-url' | 'project-ref' }> {
  if (targetEnv === 'production') {
    if (!cfg.dbPassword) {
      throw new Error('SUPABASE_DB_PASSWORD is required for production migrations over the IPv4 session pooler.')
    }
    const conn = await resolveSourceConnection(
      { projectRef: cfg.projectRef, dbPassword: cfg.dbPassword, accessToken: cfg.accessToken },
      env,
      fetchImpl,
      cwd,
    )
    return { remoteArg: buildPoolerDbUrl(conn), mode: 'session-pooler' }
  }

  if (cfg.dbUrl?.trim()) {
    return { remoteArg: cfg.dbUrl.trim(), mode: 'db-url' }
  }
  if (cfg.dbPassword) {
    try {
      const conn = await resolveSourceConnection(
        { projectRef: cfg.projectRef, dbPassword: cfg.dbPassword, accessToken: cfg.accessToken },
        env,
        fetchImpl,
        cwd,
      )
      return { remoteArg: buildPoolerDbUrl(conn), mode: 'session-pooler' }
    } catch {
      // Staging may still use project-ref when no pooler host is configured.
    }
  }
  return { remoteArg: cfg.projectRef, mode: 'project-ref' }
}

// ---------------------------------------------------------------------------
// Docker runner
// ---------------------------------------------------------------------------

export const defaultDockerRunner: DockerRunner = spec => {
  let stdinFd: number | undefined
  let stdoutFd: number | undefined
  try {
    if (spec.stdinFile) stdinFd = openSync(spec.stdinFile, 'r')
    if (spec.stdoutFile) stdoutFd = openSync(spec.stdoutFile, 'w', 0o600)
    const res = spawnSync('docker', spec.args, {
      env: { PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}), ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...spec.env } as unknown as NodeJS.ProcessEnv,
      encoding: 'utf8',
      shell: false,
      maxBuffer: 256 * 1024 * 1024,
      stdio: [stdinFd ?? 'ignore', stdoutFd ?? 'pipe', 'pipe'],
    })
    return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? (res.error ? String(res.error.message) : '') }
  } finally {
    if (stdinFd !== undefined) closeSync(stdinFd)
    if (stdoutFd !== undefined) closeSync(stdoutFd)
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

export interface LogicalBackupOptions {
  cfg: { projectRef: string; dbPassword: string; accessToken: string | null }
  env?: NodeJS.ProcessEnv
  receiptPath: string
  tmpRoot: string
  restorePort?: number
  maxAttempts?: number
  runner?: DockerRunner
  resolveConnection?: () => Promise<SourceConnection>
  log?: (line: string) => void
  now?: () => Date
}

class DriftError extends Error {}

export async function runLogicalBackupVerification(opts: LogicalBackupOptions): Promise<BackupReceipt> {
  const env = opts.env ?? process.env
  const log = opts.log ?? ((line: string) => console.log(line))
  const runner = opts.runner ?? defaultDockerRunner
  const now = opts.now ?? (() => new Date())
  const restorePort = opts.restorePort ?? DEFAULT_RESTORE_PORT
  const maxAttempts = opts.maxAttempts ?? 3

  // A failed run must never leave a usable receipt behind.
  rmSync(opts.receiptPath, { force: true })

  if (!opts.cfg.projectRef) throw new Error('Production project ref is missing.')
  if (!opts.cfg.dbPassword) throw new Error('SUPABASE_DB_PASSWORD is not configured; cannot take a logical backup.')

  const conn = await (opts.resolveConnection ?? (() => resolveSourceConnection(opts.cfg, env)))()
  if (!isAllowedSourceHost(conn.host)) throw new Error('Refusing to connect to a non-Supabase source host.')

  const secrets = [conn.password, conn.host, conn.user, opts.cfg.projectRef, opts.cfg.accessToken]
  const scrub = (text: string) => scrubText(text, secrets, env)

  // --- docker command builders: secrets only travel through the child environment ---
  const sourceEnv: Record<string, string> = {
    PGHOST: conn.host,
    PGPORT: String(conn.port),
    PGUSER: conn.user,
    PGDATABASE: conn.database,
    PGPASSWORD: conn.password,
    PGSSLMODE: 'require',
    PGCONNECT_TIMEOUT: '20',
  }
  const sourceEnvNames = Object.keys(sourceEnv).filter(n => n !== 'PGSSLMODE' && n !== 'PGCONNECT_TIMEOUT')
  const targetEnvFor = (database: string): Record<string, string> => ({
    PGHOST: RESTORE_HOST,
    PGPORT: String(restorePort),
    PGUSER: 'postgres',
    PGDATABASE: database,
    PGCONNECT_TIMEOUT: '10',
  })

  const dockerArgs = (kind: 'source' | 'target', tool: string, toolArgs: string[], interactive: boolean): string[] => {
    const names = kind === 'source' ? sourceEnvNames : ['PGHOST', 'PGPORT', 'PGUSER', 'PGDATABASE']
    return [
      'run', '--rm', '--network', 'host', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      ...(interactive ? ['-i'] : []),
      ...names.flatMap(n => ['-e', n]),
      ...(kind === 'source' ? ['-e', 'PGSSLMODE=require', '-e', 'PGCONNECT_TIMEOUT=20'] : ['-e', 'PGCONNECT_TIMEOUT=10']),
      '-e', 'PGCLIENTENCODING=UTF8',
      POSTGRES_IMAGE, tool, ...toolArgs,
    ]
  }

  const execTool = (
    kind: 'source' | 'target',
    tool: string,
    toolArgs: string[],
    o: { database?: string; stdinFile?: string; stdoutFile?: string } = {},
  ): RunResult => {
    const res = runner({
      args: dockerArgs(kind, tool, toolArgs, Boolean(o.stdinFile)),
      env: kind === 'source' ? sourceEnv : targetEnvFor(o.database ?? 'postgres'),
      stdinFile: o.stdinFile,
      stdoutFile: o.stdoutFile,
    })
    return { status: res.status, stdout: res.stdout, stderr: scrub(res.stderr) }
  }

  // Only short, non-data diagnostic lines are ever shown (data phase uses VERBOSITY=sqlstate).
  const safeErrorLines = (stderr: string): string =>
    stderr
      .split('\n')
      .filter(l => /(ERROR|FATAL|psql: error|pg_dump: error|could not|connection)/i.test(l))
      .slice(0, 3)
      .map(l => l.slice(0, 160))
      .join(' | ') || 'no diagnostic output'

  const fail = (step: string, res: RunResult): never => {
    throw new Error(`${step} failed (exit ${res.status ?? 'null'}): ${safeErrorLines(res.stderr)}`)
  }

  const queryJson = <T>(kind: 'source' | 'target', sql: string, database?: string, label?: string): T[] => {
    if (kind === 'source') assertReadOnlySql(sql)
    const args = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse']
    if (kind === 'source') args.push('-c', 'set default_transaction_read_only = on')
    args.push('-c', jsonWrap(sql))
    const res = execTool(kind, 'psql', args, { database })
    const step = label ? `${kind} query (${label})` : `${kind} query`
    if (res.status !== 0) return fail(step, res)
    try {
      return parsePsqlJsonOutput<T>(res.stdout)
    } catch {
      const bytes = Buffer.byteLength(res.stdout, 'utf8')
      const trimmed = res.stdout.replace(/\r\n/g, '\n').trim()
      const lines = trimmed ? trimmed.split('\n').length : 0
      const diag = safeErrorLines(res.stderr)
      const diagSuffix = diag !== 'no diagnostic output' ? `; stderr: ${diag}` : ''
      throw new Error(`${step} returned unparseable output (bytes=${bytes}, lines=${lines}${diagSuffix}).`)
    }
  }

  const psqlFile = (
    step: string,
    file: string,
    database: string,
    extra: { sqlstateOnly?: boolean; preCommands?: string[] } = {},
  ): void => {
    const args = ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', `VERBOSITY=${extra.sqlstateOnly ? 'sqlstate' : 'terse'}`]
    for (const c of extra.preCommands ?? []) args.push('-c', c)
    args.push('-f', '-')
    const res = execTool('target', 'psql', args, { database, stdinFile: file })
    if (res.status !== 0) fail(step, res)
  }

  const sha256File = (file: string): { bytes: number; sha256: string } => {
    const buf = readFileSync(file)
    return { bytes: buf.length, sha256: sha256Hex(buf) }
  }

  const tmpDir = (() => {
    mkdirSync(opts.tmpRoot, { recursive: true, mode: 0o700 })
    return mkdtempSync(join(opts.tmpRoot, 'run-'))
  })()
  let restoreDb: string | null = null

  const dropRestoreDb = () => {
    if (!restoreDb) return
    const name = restoreDb
    restoreDb = null
    try {
      execTool('target', 'psql', ['-X', '-q', '-c', `drop database if exists ${quoteIdent(name)} with (force)`])
    } catch {
      // The service container is discarded with the job; best effort only.
    }
  }

  const cleanup = () => {
    dropRestoreDb()
    try {
      secureDeleteDir(tmpDir)
    } finally {
      // Whatever happened above, make sure the directory tree is gone.
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  try {
    log('[1/8] Preflight: Docker and isolated restore target')
    const dockerCheck = runner({ args: ['version', '--format', '{{.Server.Version}}'], env: {} })
    if (dockerCheck.status !== 0) throw new Error('Docker is not available; cannot run the isolated PostgreSQL 17 restore.')

    const targetVersion = queryJson<{ server_version_num: number }>('target', SOURCE_VERSION_SQL, undefined, 'server version')[0]
    const restoreMajor = Math.floor(Number(targetVersion?.server_version_num ?? 0) / 10000)
    if (restoreMajor !== REQUIRED_POSTGRES_MAJOR) {
      throw new Error(`Restore container must run PostgreSQL ${REQUIRED_POSTGRES_MAJOR} (found major ${restoreMajor || 'unknown'}).`)
    }
    const leftovers = queryJson<{ datname: string }>('target', `select datname from pg_database where datname like 'devflow_restore_%'`, undefined, 'leftover restore databases')
    if (leftovers.length > 0) throw new Error('Restore container already contains a devflow_restore_* database; refusing to reuse it.')

    log('[2/8] Source: read-only session, version check')
    const sourceVersion = queryJson<{ server_version_num: number }>('source', SOURCE_VERSION_SQL, undefined, 'server version')[0]
    const sourceMajor = Math.floor(Number(sourceVersion?.server_version_num ?? 0) / 10000)
    if (!sourceMajor || sourceMajor > REQUIRED_POSTGRES_MAJOR) {
      throw new Error(`Source PostgreSQL major ${sourceMajor || 'unknown'} is not supported by the PostgreSQL ${REQUIRED_POSTGRES_MAJOR} dump/restore image.`)
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const receipt = await runAttempt(attempt, sourceMajor, restoreMajor)
        writeFileSync(opts.receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 })
        return receipt
      } catch (err) {
        dropRestoreDb()
        for (const f of readdirSync(tmpDir)) secureDeleteDir(join(tmpDir, f))
        if (err instanceof DriftError && attempt < maxAttempts) {
          log(`  Source changed while the backup ran (${scrub(err.message)}); retrying (${attempt}/${maxAttempts - 1}).`)
          continue
        }
        throw err
      }
    }
    throw new Error('Logical backup verification did not complete.')
  } finally {
    cleanup()
  }

  async function runAttempt(attempt: number, sourceMajor: number, restoreMajor: number): Promise<BackupReceipt> {
    log(`[3/8] Reading source catalog (attempt ${attempt}): counts, fingerprint, roles, extensions`)
    const preCounts = countsToMap(queryJson<CountRow>('source', COUNTS_SQL, undefined, 'pre-dump row counts'))
    if (preCounts.size === 0) throw new Error('Source has no tables in public/auth; refusing to treat an empty result as a backup.')
    const preFingerprint = queryJson<FingerprintRow>('source', FINGERPRINT_SQL, undefined, 'pre-dump schema fingerprint')
    const roles = queryJson<RoleRow>('source', ROLES_SQL, undefined, 'roles')
    const extensions = queryJson<ExtensionRow>('source', EXTENSIONS_SQL, undefined, 'extensions')
    const available = new Set(queryJson<{ name: string }>('target', AVAILABLE_EXTENSIONS_SQL, undefined, 'available extensions').map(r => r.name))
    const extSql = buildExtensionsSql(extensions, available)
    const skippedExtensions = [...extSql.skipped]

    const rolesFile = join(tmpDir, 'roles.sql')
    const extensionsFile = join(tmpDir, 'extensions.sql')
    const schemaFile = join(tmpDir, 'schema.sql')
    const schemaRestoreFile = join(tmpDir, 'schema.restore.sql')
    const dataFile = join(tmpDir, 'data.sql')
    writeFileSync(rolesFile, buildRolesSql(roles), { mode: 0o600 })
    writeFileSync(extensionsFile, extSql.sql, { mode: 0o600 })

    log('[4/8] Dumping production (read-only): schema (public+auth), data (public+auth)')
    const schemaFlags = BACKUP_SCHEMAS.flatMap(s => ['--schema', s])
    const common = ['--no-owner', '--no-publications', '--no-subscriptions', '--lock-wait-timeout=60000', ...schemaFlags]
    const schemaDump = execTool('source', 'pg_dump', ['--schema-only', ...common], { stdoutFile: schemaFile })
    if (schemaDump.status !== 0) fail('schema dump', schemaDump)
    const dataDump = execTool('source', 'pg_dump', ['--data-only', '--disable-triggers', ...common], { stdoutFile: dataFile })
    if (dataDump.status !== 0) fail('data dump', dataDump)
    if (statSync(schemaFile).size === 0 || statSync(dataFile).size === 0) throw new Error('A dump file is empty; refusing to continue.')

    const postCounts = countsToMap(queryJson<CountRow>('source', COUNTS_SQL, undefined, 'post-dump row counts'))
    const postFingerprint = queryJson<FingerprintRow>('source', FINGERPRINT_SQL, undefined, 'post-dump schema fingerprint')
    if (digestOf(preFingerprint) !== digestOf(postFingerprint)) throw new DriftError('schema changed during backup')

    log('[5/8] Restoring into the isolated PostgreSQL 17 container (never production)')
    restoreDb = `devflow_restore_${sha256Hex(`${Date.now()}-${attempt}-${Math.random()}`).slice(0, 12)}`
    const created = execTool('target', 'psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', `create database ${quoteIdent(restoreDb)}`])
    if (created.status !== 0) fail('create restore database', created)

    psqlFile('restore roles', rolesFile, restoreDb)
    const extRes = (() => {
      const args = ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', '-f', '-']
      return execTool('target', 'psql', args, { database: restoreDb, stdinFile: extensionsFile })
    })()
    if (extRes.status !== 0) fail('restore extensions', extRes)
    for (const m of extRes.stderr.matchAll(/DEVFLOW_EXT_SKIPPED (\S+)/g)) skippedExtensions.push(m[1])

    writeFileSync(schemaRestoreFile, stripPublicSchemaCreation(readFileSync(schemaFile, 'utf8')), { mode: 0o600 })
    psqlFile('restore schema', schemaRestoreFile, restoreDb)
    try {
      psqlFile('restore data', dataFile, restoreDb, { sqlstateOnly: true, preCommands: ['set session_replication_role = replica'] })
    } catch (err) {
      const partial = countsToMap(queryJson<CountRow>('target', COUNTS_SQL, restoreDb, 'partial restore row counts'))
      const behind = [...preCounts.entries()].filter(([k, v]) => (partial.get(k) ?? ZERO) < v).map(([k]) => k).slice(0, 5)
      const hint = behind.length ? ` Tables not fully loaded: ${behind.join(', ')}.` : ''
      throw new Error(`${err instanceof Error ? err.message : 'restore data failed'}.${hint}`)
    }

    log('[6/8] Verifying the restored copy: row counts, schema fingerprint, FK integrity, indexes')
    const restoredCounts = countsToMap(queryJson<CountRow>('target', COUNTS_SQL, restoreDb, 'restored row counts'))
    const comparison = compareCounts(preCounts, postCounts, restoredCounts)
    if (comparison.hard.length > 0) {
      throw new Error(`Restored row counts differ from production: ${comparison.hard.slice(0, 5).join('; ')}`)
    }
    if (comparison.drift.length > 0) throw new DriftError(comparison.drift.slice(0, 3).join('; '))

    const restoredFingerprint = queryJson<FingerprintRow>('target', FINGERPRINT_SQL, restoreDb, 'restored schema fingerprint')
    const fingerprintMismatch = compareFingerprints(postFingerprint, restoredFingerprint)
    if (fingerprintMismatch.length > 0) {
      throw new Error(`Restored schema fingerprint differs from production in: ${fingerprintMismatch.join('; ')}`)
    }

    const fks = queryJson<ForeignKeyRow>('target', FOREIGN_KEYS_SQL, restoreDb, 'foreign keys')
    const orphanSql = buildOrphanSql(fks)
    if (orphanSql) {
      const orphans = queryJson<{ fk: string; orphans: number | string }>('target', orphanSql, restoreDb, 'orphan foreign-key check').filter(r => BigInt(r.orphans) > ZERO)
      if (orphans.length > 0) {
        throw new Error(`Restored data has orphaned foreign-key rows in: ${orphans.slice(0, 5).map(o => o.fk).join(', ')}`)
      }
    }
    const invalid = queryJson<{ invalid_indexes: number }>('target', INVALID_INDEXES_SQL, restoreDb, 'invalid indexes')[0]
    if (!invalid || Number(invalid.invalid_indexes) !== 0) throw new Error('Restored database has invalid or not-ready indexes.')

    log('[7/8] Recording evidence (no data, no secrets)')
    const files: Record<string, { bytes: number; sha256: string }> = {}
    for (const [name, path] of [['roles.sql', rolesFile], ['extensions.sql', extensionsFile], ['schema.sql', schemaFile], ['data.sql', dataFile]] as const) {
      files[name] = sha256File(path)
    }
    const totalRows = [...restoredCounts.values()].reduce((a, b) => a + b, ZERO)
    const countsSorted = [...restoredCounts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, v.toString()])

    log('[8/8] Verified. Temporary dump files will be securely erased.')
    return {
      version: RECEIPT_VERSION,
      kind: RECEIPT_KIND,
      verified: true,
      verifiedAt: now().toISOString(),
      projectRefSha256: sha256Hex(opts.cfg.projectRef),
      github: {
        runId: env.GITHUB_RUN_ID ?? null,
        runAttempt: env.GITHUB_RUN_ATTEMPT ?? null,
        sha: env.GITHUB_SHA ?? null,
      },
      postgres: { sourceMajor, restoreMajor, image: POSTGRES_IMAGE },
      scope: { schemas: [...BACKUP_SCHEMAS], files },
      tables: restoredCounts.size,
      totalRows: Number(totalRows),
      countsSha256: digestOf(countsSorted),
      fingerprintSha256: digestOf(restoredFingerprint),
      checks: {
        restoreCompleted: true,
        rowCountsMatch: true,
        schemaFingerprintMatch: true,
        foreignKeysIntact: true,
        indexesValid: true,
      },
      skippedExtensions: [...new Set(skippedExtensions)].sort(),
      restoreTarget: 'loopback-container',
    }
  }
}
