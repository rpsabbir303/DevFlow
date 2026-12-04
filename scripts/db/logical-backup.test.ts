import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assertReadOnlySql } from './lib/management-api'
import { redactSecrets } from './lib/env'
import {
  buildDbPushArgs,
  buildExtensionsSql,
  buildOrphanSql,
  buildPoolerDbUrl,
  buildRolesSql,
  compareCounts,
  compareFingerprints,
  COUNTS_SQL,
  countsToMap,
  defaultBackupPaths,
  EXTENSIONS_SQL,
  FINGERPRINT_SQL,
  FOREIGN_KEYS_SQL,
  INVALID_INDEXES_SQL,
  isAllowedSourceHost,
  jsonWrap,
  parsePsqlJsonOutput,
  parseRestorePort,
  POSTGRES_IMAGE,
  resolveMigrationRemoteTarget,
  resolveSourceConnection,
  ROLES_SQL,
  runLogicalBackupVerification,
  scrubText,
  secureDeleteDir,
  sha256Hex,
  stripPublicSchemaCreation,
  validateBackupReceipt,
  type BackupReceipt,
  type CountRow,
  type DockerRunner,
  type FingerprintRow,
  type RunResult,
  type RunSpec,
  type SourceConnection,
} from './lib/logical-backup'

const PASSWORD = 'S3cret-Db-Password-123'
const HOST = 'aws-0-ap-south-1.pooler.supabase.com'
const USER = 'postgres.abcdefghijklmnopqrst'
const REF = 'abcdefghijklmnopqrst'
const CONN: SourceConnection = { host: HOST, port: 5432, user: USER, database: 'postgres', password: PASSWORD }

const BASE_COUNTS: CountRow[] = [
  { schema_name: 'auth', table_name: 'users', row_count: 2 },
  { schema_name: 'public', table_name: 'profiles', row_count: 1 },
  { schema_name: 'public', table_name: 'tasks', row_count: 3 },
]
const FINGERPRINT: FingerprintRow[] = [
  { category: 'columns', items: 10, digest: 'aaa' },
  { category: 'policies', items: 4, digest: 'bbb' },
]

interface Scenario {
  sourceCounts: (call: number) => CountRow[]
  restoredCounts: () => CountRow[]
  sourceFingerprint: () => FingerprintRow[]
  restoredFingerprint: () => FingerprintRow[]
  orphans: () => Array<{ fk: string; orphans: number }>
  restoreMajor: number
  sourceMajor: number
  dockerOk: boolean
  failPhase?: string
  /** Simulates PostgreSQL json_agg(t) multi-line output (`", \n "` between array elements). */
  multilineJson?: boolean
  /** Overrides stdout/stderr returned for the first source counts query to test malformed output handling. */
  malformedCountsResponse?: { stdout: string; stderr?: string }
}

function scenario(overrides: Partial<Scenario> = {}): Scenario {
  return {
    sourceCounts: () => BASE_COUNTS,
    restoredCounts: () => BASE_COUNTS,
    sourceFingerprint: () => FINGERPRINT,
    restoredFingerprint: () => FINGERPRINT,
    orphans: () => [{ fk: 'public.profiles.profiles_id_fkey', orphans: 0 }],
    restoreMajor: 17,
    sourceMajor: 17,
    dockerOk: true,
    ...overrides,
  }
}

function formatPgJsonAgg(rows: unknown[]): string {
  if (rows.length === 0) return '[]\n'
  return `[${rows.map(r => JSON.stringify(r)).join(', \n ')}]\n`
}

function makeRunner(sc: Scenario): { runner: DockerRunner; calls: RunSpec[] } {
  const calls: RunSpec[] = []
  let sourceCountCalls = 0
  const runner: DockerRunner = (spec): RunResult => {
    calls.push(spec)
    const ok = (stdout = ''): RunResult => ({ status: 0, stdout, stderr: '' })
    if (spec.args[0] === 'version') return sc.dockerOk ? ok('27.0.0') : { status: 1, stdout: '', stderr: 'docker missing' }
    const img = spec.args.indexOf(POSTGRES_IMAGE)
    const tool = spec.args[img + 1]
    const toolArgs = spec.args.slice(img + 2)
    const isSource = 'PGPASSWORD' in spec.env
    if (tool === 'pg_dump') {
      if (spec.stdoutFile) writeFileSync(spec.stdoutFile, '-- dump\nCREATE SCHEMA public;\nCREATE SCHEMA auth;\nSELECT 1;\n')
      return ok()
    }
    const lastC = toolArgs[toolArgs.lastIndexOf('-c') + 1] ?? ''
    if (toolArgs.includes('-f')) {
      const name = spec.stdinFile?.split(/[\\/]/).pop() ?? ''
      if (sc.failPhase && name.startsWith(sc.failPhase)) {
        return { status: 3, stdout: '', stderr: `psql:<stdin>:1: ERROR: boom host=${HOST} user=${USER} password=${PASSWORD}` }
      }
      return ok()
    }
    const json = (rows: unknown[]) => ok(sc.multilineJson ? formatPgJsonAgg(rows) : `${JSON.stringify(rows)}\n`)
    if (lastC.startsWith('create database') || lastC.startsWith('drop database')) return ok()
    if (lastC.includes('server_version_num')) return json([{ server_version_num: (isSource ? sc.sourceMajor : sc.restoreMajor) * 10000 + 4 }])
    if (lastC.includes("like 'devflow_restore_%'")) return json([])
    if (lastC.includes('query_to_xml')) {
      if (isSource && sc.malformedCountsResponse) {
        return { status: 0, stdout: sc.malformedCountsResponse.stdout, stderr: sc.malformedCountsResponse.stderr ?? '' }
      }
      return json(isSource ? sc.sourceCounts(++sourceCountCalls) : sc.restoredCounts())
    }
    if (lastC.includes("md5(string_agg(item")) return json(isSource ? sc.sourceFingerprint() : sc.restoredFingerprint())
    if (lastC.includes('pg_roles r')) return json([{ rolname: 'anon', rolinherit: true, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolconnlimit: -1, member_of: [] }])
    if (lastC.includes('pg_extension')) return json([{ extname: 'pgcrypto', nspname: 'extensions' }, { extname: 'pg_graphql', nspname: 'graphql' }])
    if (lastC.includes('pg_available_extensions')) return json([{ name: 'pgcrypto' }])
    if (lastC.includes('contype = \'f\'')) return json([{ name: 'profiles_id_fkey', child_schema: 'public', child_table: 'profiles', parent_schema: 'auth', parent_table: 'users', child_columns: ['id'], parent_columns: ['id'] }])
    if (lastC.includes('as orphans')) return json(sc.orphans())
    if (lastC.includes('indisvalid')) return json([{ invalid_indexes: 0 }])
    return { status: 2, stdout: '', stderr: `unhandled fake query: ${lastC.slice(0, 40)}` }
  }
  return { runner, calls }
}

let work: string
let tmpRoot: string
let receiptPath: string

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'devflow-bk-test-'))
  tmpRoot = join(work, 'root')
  receiptPath = join(work, 'receipt.json')
})
afterEach(() => rmSync(work, { recursive: true, force: true }))

function run(sc: Scenario, extra: Partial<Parameters<typeof runLogicalBackupVerification>[0]> = {}) {
  const { runner, calls } = makeRunner(sc)
  const logs: string[] = []
  const promise = runLogicalBackupVerification({
    cfg: { projectRef: REF, dbPassword: PASSWORD, accessToken: 'sbp_0123456789abcdef0123' },
    env: { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'abc123' } as unknown as NodeJS.ProcessEnv,
    receiptPath,
    tmpRoot,
    restorePort: 55432,
    runner,
    resolveConnection: async () => CONN,
    log: l => logs.push(l),
    now: () => new Date('2026-12-04T08:00:00.000Z'),
    ...extra,
  })
  return { promise, calls, logs }
}

describe('logical backup restore verification', () => {
  it('restores into the loopback container, verifies, writes a receipt, and erases temp files', async () => {
    const { promise, calls, logs } = run(scenario())
    const receipt = await promise
    expect(receipt.verified).toBe(true)
    expect(receipt.restoreTarget).toBe('loopback-container')
    expect(receipt.postgres).toMatchObject({ sourceMajor: 17, restoreMajor: 17, image: 'postgres:17' })
    expect(receipt.tables).toBe(3)
    expect(receipt.totalRows).toBe(6)
    expect(receipt.scope.schemas).toEqual(['public', 'auth'])
    expect(receipt.skippedExtensions).toEqual(['pg_graphql'])
    expect(existsSync(receiptPath)).toBe(true)
    expect(validateBackupReceipt(receiptPath, { projectRef: REF, env: { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'abc123' } as unknown as NodeJS.ProcessEnv, now: new Date('2026-12-04T08:10:00.000Z') }).ok).toBe(true)

    // temp directory (dumps contain auth data) is gone
    expect(existsSync(tmpRoot) ? readdirSync(tmpRoot) : []).toEqual([])

    // production is only ever touched read-only; restore tooling only ever talks to loopback
    const target = calls.filter(c => c.env.PGHOST === '127.0.0.1')
    const source = calls.filter(c => c.env.PGHOST === HOST)
    expect(target.length).toBeGreaterThan(5)
    expect(source.length).toBeGreaterThan(4)
    for (const c of source) {
      const tool = c.args[c.args.indexOf(POSTGRES_IMAGE) + 1]
      expect(['psql', 'pg_dump']).toContain(tool)
      expect(c.stdinFile).toBeUndefined() // nothing is ever replayed into production
      const sql = c.args.join(' ')
      expect(sql).not.toMatch(/create database|drop database|\s-f\s/i)
      if (tool === 'psql') expect(c.args).toContain('set default_transaction_read_only = on')
    }
    for (const c of target) expect(c.env.PGPASSWORD).toBeUndefined()

    // secrets travel via environment only: never in argv, never in logs
    for (const c of calls) {
      const argv = c.args.join(' ')
      for (const secret of [PASSWORD, HOST, USER, REF]) expect(argv).not.toContain(secret)
    }
    expect(logs.join('\n')).not.toContain(PASSWORD)
    expect(logs.join('\n')).not.toContain(HOST)
    // data restore bypasses user triggers, and surfaces only SQLSTATE on error
    const dataRestore = target.find(c => c.stdinFile?.endsWith('data.sql'))
    expect(dataRestore?.args).toContain('set session_replication_role = replica')
    expect(dataRestore?.args).toContain('VERBOSITY=sqlstate')
  })

  it('removes any stale receipt before starting so a failed run cannot be gated on old evidence', async () => {
    writeFileSync(receiptPath, '{"stale":true}')
    const { promise } = run(scenario({ dockerOk: false }))
    await expect(promise).rejects.toThrow(/Docker is not available/)
    expect(existsSync(receiptPath)).toBe(false)
  })

  it.each([
    ['row counts differ', scenario({ restoredCounts: () => BASE_COUNTS.map(r => (r.table_name === 'profiles' ? { ...r, row_count: 0 } : r)) }), /Restored row counts differ/],
    ['schema fingerprint differs', scenario({ restoredFingerprint: () => [FINGERPRINT[0], { category: 'policies', items: 3, digest: 'zzz' }] }), /fingerprint differs.*policies/],
    ['orphaned foreign keys', scenario({ orphans: () => [{ fk: 'public.profiles.profiles_id_fkey', orphans: 2 }] }), /orphaned foreign-key rows/],
    ['restore container is not PostgreSQL 17', scenario({ restoreMajor: 16 }), /must run PostgreSQL 17/],
    ['source is newer than the restore image', scenario({ sourceMajor: 18 }), /not supported/],
  ])('blocks the gate (no receipt, temp erased) when %s', async (_name, sc, message) => {
    const { promise } = run(sc)
    await expect(promise).rejects.toThrow(message)
    expect(existsSync(receiptPath)).toBe(false)
    expect(existsSync(tmpRoot) ? readdirSync(tmpRoot) : []).toEqual([])
  })

  it('fails closed when the source returns no tables', async () => {
    const { promise } = run(scenario({ sourceCounts: () => [] }))
    await expect(promise).rejects.toThrow(/no tables/)
    expect(existsSync(receiptPath)).toBe(false)
  })

  it.each(['roles', 'extensions', 'schema', 'data'])('fails and leaks no secrets when the %s restore step errors', async phase => {
    const { promise } = run(scenario({ failPhase: phase }))
    const err = await promise.then(() => null, e => e as Error)
    expect(err?.message).toContain('failed')
    for (const secret of [PASSWORD, HOST, USER, REF]) expect(err?.message).not.toContain(secret)
    expect(existsSync(receiptPath)).toBe(false)
    expect(existsSync(tmpRoot) ? readdirSync(tmpRoot) : []).toEqual([])
  })

  it('retries when the live source drifts during the dump, and accepts a stable second attempt', async () => {
    let restoredCalls = 0
    const sc = scenario({
      // attempt 1: source goes 3 -> 9 tasks while restored copy holds 1 (outside bracket); attempt 2 is stable.
      sourceCounts: call => (call <= 2 ? BASE_COUNTS.map(r => (r.table_name === 'tasks' ? { ...r, row_count: call === 1 ? 3 : 9 } : r)) : BASE_COUNTS),
      restoredCounts: () => {
        restoredCalls += 1
        return restoredCalls === 1 ? BASE_COUNTS.map(r => (r.table_name === 'tasks' ? { ...r, row_count: 1 } : r)) : BASE_COUNTS
      },
    })
    const { promise, logs } = run(sc)
    const receipt = await promise
    expect(receipt.verified).toBe(true)
    expect(logs.join('\n')).toContain('retrying')
  })

  it('does not accept a restore that is wrong while the source was stable (no retry)', async () => {
    const { promise, logs } = run(scenario({ restoredCounts: () => BASE_COUNTS.slice(0, 2) }))
    await expect(promise).rejects.toThrow(/missing in restore/)
    expect(logs.join('\n')).not.toContain('retrying')
  })

  it('refuses a non-Supabase source host', async () => {
    const { promise } = run(scenario(), { resolveConnection: async () => ({ ...CONN, host: 'evil.example.com' }) })
    await expect(promise).rejects.toThrow(/non-Supabase/)
  })

  it('requires the database password', async () => {
    const { promise } = run(scenario(), { cfg: { projectRef: REF, dbPassword: '', accessToken: null } })
    await expect(promise).rejects.toThrow(/SUPABASE_DB_PASSWORD/)
  })

  it('verifies end-to-end when psql returns multi-line PostgreSQL json_agg output across multiple rows', async () => {
    const { promise } = run(scenario({ multilineJson: true }))
    const receipt = await promise
    expect(receipt.verified).toBe(true)
    expect(receipt.tables).toBe(3)
    expect(receipt.totalRows).toBe(6)
  })

  it('fails closed on malformed source query output without leaking raw stdout or credentials', async () => {
    const { promise } = run(
      scenario({
        malformedCountsResponse: {
          stdout: `sensitive-row-data ${PASSWORD} ${HOST} ${USER}\nnot-json`,
          stderr: `psql: error: ERROR: permission denied host=${HOST} user=${USER} password=${PASSWORD}\n`,
        },
      }),
    )
    const err = await promise.then(() => null, e => e as Error)
    expect(err?.message).toMatch(/source query \(pre-dump row counts\) returned unparseable output/)
    expect(err?.message).toMatch(/bytes=\d+, lines=2/)
    expect(err?.message).toContain('ERROR: permission denied')
    for (const secret of [PASSWORD, HOST, USER, REF, 'sensitive-row-data']) {
      expect(err?.message).not.toContain(secret)
    }
    expect(existsSync(receiptPath)).toBe(false)
    expect(existsSync(tmpRoot) ? readdirSync(tmpRoot) : []).toEqual([])
  })
})

describe('backup receipt gate', () => {
  async function goodReceipt(): Promise<BackupReceipt> {
    return run(scenario()).promise
  }
  const ghEnv = { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'abc123' } as unknown as NodeJS.ProcessEnv
  const at = new Date('2026-12-04T08:05:00.000Z')

  it('rejects a missing receipt', () => {
    expect(validateBackupReceipt(receiptPath, { projectRef: REF }).ok).toBe(false)
    expect(validateBackupReceipt(undefined, { projectRef: REF }).ok).toBe(false)
  })

  it.each([
    ['stale', (r: BackupReceipt) => r, { now: new Date('2026-12-04T10:00:00.000Z') }, /stale/],
    ['wrong project', (r: BackupReceipt) => ({ ...r, projectRefSha256: sha256Hex('other') }), {}, /different project/],
    ['unverified', (r: BackupReceipt) => ({ ...r, verified: false as unknown as true }), {}, /not a verified/],
    ['failed integrity check', (r: BackupReceipt) => ({ ...r, checks: { ...r.checks, foreignKeysIntact: false as unknown as true } }), {}, /integrity check/],
    ['wrong restore target', (r: BackupReceipt) => ({ ...r, restoreTarget: 'production' as unknown as 'loopback-container' }), {}, /isolated container/],
    ['wrong postgres major', (r: BackupReceipt) => ({ ...r, postgres: { ...r.postgres, restoreMajor: 16 } }), {}, /PostgreSQL 17/],
    ['no table evidence', (r: BackupReceipt) => ({ ...r, tables: 0 }), {}, /evidence/],
    ['future timestamp', (r: BackupReceipt) => ({ ...r, verifiedAt: '2027-01-01T00:00:00.000Z' }), {}, /timestamp/],
  ])('rejects a %s receipt', async (_n, mutate, ctx, reason) => {
    const receipt = mutate(await goodReceipt())
    writeFileSync(receiptPath, JSON.stringify(receipt))
    const verdict = validateBackupReceipt(receiptPath, { projectRef: REF, env: ghEnv, now: at, ...ctx })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toMatch(reason)
  })

  it('binds the receipt to the workflow run (a receipt from another run is refused)', async () => {
    await goodReceipt()
    for (const env of [{ ...ghEnv, GITHUB_RUN_ID: '43' }, { ...ghEnv, GITHUB_RUN_ATTEMPT: '2' }, { ...ghEnv, GITHUB_SHA: 'def456' }]) {
      const verdict = validateBackupReceipt(receiptPath, { projectRef: REF, env: env as unknown as NodeJS.ProcessEnv, now: at })
      expect(verdict.ok).toBe(false)
      expect(verdict.reason).toMatch(/this workflow run/)
    }
    expect(validateBackupReceipt(receiptPath, { projectRef: REF, env: ghEnv, now: at }).ok).toBe(true)
  })

  it('rejects malformed JSON', () => {
    writeFileSync(receiptPath, 'not json')
    expect(validateBackupReceipt(receiptPath, { projectRef: REF }).ok).toBe(false)
  })

  it('contains no data or secrets', async () => {
    const receipt = await goodReceipt()
    const text = JSON.stringify(receipt)
    for (const secret of [PASSWORD, HOST, USER, REF]) expect(text).not.toContain(secret)
  })
})

describe('helpers', () => {
  it('every source-side query is accepted by the read-only guard', () => {
    for (const sql of [COUNTS_SQL, FINGERPRINT_SQL, ROLES_SQL, EXTENSIONS_SQL, FOREIGN_KEYS_SQL, INVALID_INDEXES_SQL]) {
      expect(() => assertReadOnlySql(sql)).not.toThrow()
    }
  })

  it('securely overwrites file contents before removing them', () => {
    const dir = join(work, 'secure')
    mkdirSync(join(dir, 'nested'), { recursive: true })
    const secret = 'auth-password-hash-material'.repeat(1000)
    writeFileSync(join(dir, 'data.sql'), secret)
    writeFileSync(join(dir, 'nested', 'schema.sql'), secret)
    linkSync(join(dir, 'data.sql'), join(work, 'inode-alias'))
    secureDeleteDir(dir)
    expect(existsSync(dir)).toBe(false)
    const remaining = readFileSync(join(work, 'inode-alias'))
    expect(remaining.length).toBe(secret.length)
    expect(remaining.every(b => b === 0)).toBe(true)
  })

  it('compares counts with a drift bracket but fails deterministic mismatches', () => {
    const m = (n: number | bigint) => new Map([['public.t', BigInt(n)]])
    expect(compareCounts(m(5), m(5), m(5)).ok).toBe(true)
    expect(compareCounts(m(5), m(5), m(4)).hard).toHaveLength(1)
    expect(compareCounts(m(5), m(9), m(7)).ok).toBe(true)
    expect(compareCounts(m(5), m(9), m(12)).drift).toHaveLength(1)
    expect(compareCounts(m(5), m(5), new Map()).hard[0]).toContain('missing in restore')
    expect(countsToMap([{ schema_name: 'public', table_name: 't', row_count: '7' }]).get('public.t')).toBe(BigInt(7))
  })

  it('compares fingerprints by category, items and digest', () => {
    expect(compareFingerprints(FINGERPRINT, FINGERPRINT)).toEqual([])
    expect(compareFingerprints(FINGERPRINT, [FINGERPRINT[0]])[0]).toContain('policies')
    expect(compareFingerprints(FINGERPRINT, [FINGERPRINT[0], { ...FINGERPRINT[1], digest: 'x' }])).toHaveLength(1)
  })

  it('generates role SQL without passwords, login, superuser or replication', () => {
    const sql = buildRolesSql([
      { rolname: 'postgres', rolinherit: true, rolcreaterole: true, rolcreatedb: true, rolbypassrls: true, rolconnlimit: -1, member_of: [] },
      { rolname: 'service_role', rolinherit: true, rolcreaterole: false, rolcreatedb: false, rolbypassrls: true, rolconnlimit: -1, member_of: ['pg_monitor', 'authenticator'] },
      { rolname: "we'ird", rolinherit: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolconnlimit: 5, member_of: [] },
    ])
    expect(sql).toContain('nologin nosuperuser noreplication')
    expect(sql).not.toMatch(/\bpassword\b.*['"]/i)
    expect(sql).not.toMatch(/\bcreate role "postgres"/)
    expect(sql).toContain(`'we''ird'`)
    expect(sql).not.toContain('pg_monitor')
    expect(sql).toContain('grant "authenticator" to "service_role"')
  })

  it('creates only available extensions and reports the rest', () => {
    const { sql, skipped } = buildExtensionsSql(
      [{ extname: 'pgcrypto', nspname: 'extensions' }, { extname: 'pg_graphql', nspname: 'graphql' }],
      new Set(['pgcrypto']),
    )
    expect(skipped).toEqual(['pg_graphql'])
    expect(sql).toContain('create extension if not exists "pgcrypto" schema "extensions"')
  })

  it('builds foreign-key orphan checks with quoted identifiers', () => {
    expect(buildOrphanSql([])).toBeNull()
    const sql = buildOrphanSql([{ name: 'fk"x', child_schema: 'public', child_table: 'a', parent_schema: 'auth', parent_table: 'users', child_columns: ['uid'], parent_columns: ['id'] }])
    expect(sql).toContain('"public"."a" c')
    expect(sql).toContain('not exists (select 1 from "auth"."users" p where p."id" = c."uid")')
  })

  it('strips only the schema-creation line for public', () => {
    expect(stripPublicSchemaCreation('CREATE SCHEMA public;\nCREATE SCHEMA auth;')).toBe('CREATE SCHEMA auth;')
  })

  it('wraps catalog queries with compact jsonb_agg and parses single-line, multi-line, and SET-prefixed psql output', () => {
    const wrapped = jsonWrap('select 1 as n')
    expect(wrapped).toContain('jsonb_agg(t)')
    expect(wrapped).toContain("'[]'::jsonb")
    expect(() => assertReadOnlySql(wrapped)).not.toThrow()

    expect(parsePsqlJsonOutput('[]\n')).toEqual([])
    expect(parsePsqlJsonOutput('[{"a":1},{"a":2}]\n')).toEqual([{ a: 1 }, { a: 2 }])
    // Actual PostgreSQL json_agg(t) multi-row format: literal ", \n " between elements.
    expect(parsePsqlJsonOutput(formatPgJsonAgg(BASE_COUNTS))).toEqual(BASE_COUNTS)
    expect(parsePsqlJsonOutput(formatPgJsonAgg(BASE_COUNTS).replace(/\n/g, '\r\n'))).toEqual(BASE_COUNTS)
    // Leading psql command tag (e.g. SET before the JSON array).
    expect(parsePsqlJsonOutput(`SET\n${formatPgJsonAgg(BASE_COUNTS)}`)).toEqual(BASE_COUNTS)

    // Fails closed on empty, non-array, truncated, or error-prefixed output.
    for (const bad of [
      '',
      '   \n  ',
      '{"schema_name":"public","table_name":"tasks","row_count":3}]',
      '[{"a":1},',
      '{"a":1}',
      'null',
      '42',
      'SET\n',
      'ERROR: permission denied\n[{"a":1}]',
    ]) {
      expect(() => parsePsqlJsonOutput(bad)).toThrow()
    }
  })

  it('validates restore port, source host and default paths', () => {
    expect(parseRestorePort(undefined)).toBe(55432)
    expect(parseRestorePort('6000')).toBe(6000)
    expect(() => parseRestorePort('80')).toThrow()
    expect(() => parseRestorePort('abc')).toThrow()
    expect(isAllowedSourceHost('aws-0-ap-south-1.pooler.supabase.com')).toBe(true)
    expect(isAllowedSourceHost('db.abcdefghijklmnopqrst.supabase.co')).toBe(true)
    expect(isAllowedSourceHost('evil.com')).toBe(false)
    expect(isAllowedSourceHost('127.0.0.1')).toBe(false)
    expect(isAllowedSourceHost('x.supabase.com.evil.com')).toBe(false)
    const paths = defaultBackupPaths({ RUNNER_TEMP: '/runner/tmp' } as unknown as NodeJS.ProcessEnv)
    expect(paths.tmpRoot.replace(/\\/g, '/')).toBe('/runner/tmp/devflow-logical-backup')
    expect(paths.receiptPath.replace(/\\/g, '/')).toBe('/runner/tmp/devflow-backup-receipt.json')
  })

  it('scrubs the password, host, user, ref and URLs from text', () => {
    const out = scrubText(`fail ${HOST} ${USER} ${PASSWORD} postgresql://u:p@h:5432/db`, [PASSWORD, HOST, USER, REF], {} as NodeJS.ProcessEnv)
    for (const secret of [PASSWORD, HOST, USER, 'postgresql://']) expect(out).not.toContain(secret)
  })

  it('resolves the session pooler from the Management API without exposing it, and refuses non-Supabase hosts', async () => {
    const fetchOk = (async () => ({ ok: true, json: async () => [{ pool_mode: 'transaction', db_host: 'x.pooler.supabase.com', db_port: 6543 }, { pool_mode: 'session', db_host: HOST, db_port: 5432, db_user: USER }] })) as unknown as typeof fetch
    const conn = await resolveSourceConnection({ projectRef: REF, dbPassword: PASSWORD, accessToken: 'tok' }, {} as NodeJS.ProcessEnv, fetchOk, work)
    expect(conn).toMatchObject({ host: HOST, port: 5432, user: USER })
    const fetchBad = (async () => ({ ok: true, json: async () => [{ pool_mode: 'session', db_host: 'evil.example.com' }] })) as unknown as typeof fetch
    await expect(resolveSourceConnection({ projectRef: REF, dbPassword: PASSWORD, accessToken: 'tok' }, {} as NodeJS.ProcessEnv, fetchBad, work)).rejects.toThrow(/not a Supabase host/)
    await expect(resolveSourceConnection({ projectRef: REF, dbPassword: PASSWORD, accessToken: null }, {} as NodeJS.ProcessEnv, fetchOk, work)).rejects.toThrow(/session-pooler host/)
  })

  it('prefers DEVFLOW_BACKUP_DB_HOST without any network call, defaults user/port, and refuses non-Supabase hosts', async () => {
    const neverFetch = (async () => {
      throw new Error('network must not be used when DEVFLOW_BACKUP_DB_HOST is set')
    }) as unknown as typeof fetch
    const cfg = { projectRef: REF, dbPassword: PASSWORD, accessToken: 'tok' }
    const conn = await resolveSourceConnection(cfg, { DEVFLOW_BACKUP_DB_HOST: ` ${HOST} ` } as unknown as NodeJS.ProcessEnv, neverFetch, work)
    expect(conn).toMatchObject({ host: HOST, port: 5432, user: `postgres.${REF}`, database: 'postgres', password: PASSWORD })
    await expect(
      resolveSourceConnection(cfg, { DEVFLOW_BACKUP_DB_HOST: 'evil.example.com' } as unknown as NodeJS.ProcessEnv, neverFetch, work),
    ).rejects.toThrow(/not a Supabase host/)
    // An empty (unset) secret falls through instead of being treated as a host.
    await expect(
      resolveSourceConnection({ ...cfg, accessToken: null }, { DEVFLOW_BACKUP_DB_HOST: '   ' } as unknown as NodeJS.ProcessEnv, neverFetch, work),
    ).rejects.toThrow(/session-pooler host/)
  })

  it('reads only the host and user from a Management API connection_string payload', async () => {
    const fetchConn = (async () => ({
      ok: true,
      json: async () => [{ pool_mode: 'session', connection_string: `postgres://${USER}:ignored@${HOST}:5432/postgres` }],
    })) as unknown as typeof fetch
    const conn = await resolveSourceConnection({ projectRef: REF, dbPassword: PASSWORD, accessToken: 'tok' }, {} as NodeJS.ProcessEnv, fetchConn, work)
    expect(conn).toMatchObject({ host: HOST, port: 5432, user: USER, password: PASSWORD })
  })

  it('builds IPv4 session-pooler migration URLs, CLI args, and redacts credentials including encoded passwords', async () => {
    const specialPassword = 'P@ss:w/rd#100%?&=!'
    const neverFetch = (async () => {
      throw new Error('network must not be used when DEVFLOW_BACKUP_DB_HOST is set')
    }) as unknown as typeof fetch

    const prod = await resolveMigrationRemoteTarget(
      'production',
      { projectRef: REF, dbPassword: specialPassword, accessToken: 'tok' },
      { DEVFLOW_BACKUP_DB_HOST: HOST } as unknown as NodeJS.ProcessEnv,
      neverFetch,
      work,
    )
    expect(prod.mode).toBe('session-pooler')
    expect(prod.remoteArg).toBe(
      `postgresql://${encodeURIComponent(USER)}:${encodeURIComponent(specialPassword)}@${HOST}:5432/postgres?sslmode=require`,
    )
    expect(buildDbPushArgs(prod.remoteArg, 'dry-run')).toEqual(['db', 'push', `--remote=${prod.remoteArg}`, '--dry-run'])
    expect(buildDbPushArgs(prod.remoteArg, 'apply')).toEqual(['db', 'push', `--remote=${prod.remoteArg}`, '--yes'])

    // Fails closed if password is missing or host is not a Supabase host.
    await expect(
      resolveMigrationRemoteTarget(
        'production',
        { projectRef: REF, dbPassword: null, accessToken: 'tok' },
        { DEVFLOW_BACKUP_DB_HOST: HOST } as unknown as NodeJS.ProcessEnv,
        neverFetch,
        work,
      ),
    ).rejects.toThrow(/SUPABASE_DB_PASSWORD/)
    expect(() => buildPoolerDbUrl({ ...CONN, host: 'evil.example.com' })).toThrow(/non-Supabase/)

    // Staging falls back to projectRef when no pooler host or dbUrl is configured.
    const staging = await resolveMigrationRemoteTarget(
      'staging',
      { projectRef: REF, dbPassword: null, accessToken: null },
      {} as unknown as NodeJS.ProcessEnv,
      neverFetch,
      work,
    )
    expect(staging).toEqual({ remoteArg: REF, mode: 'project-ref' })

    // Secret redaction removes full URLs, raw passwords, URL-encoded passwords, and pooler host.
    const envWithSecrets = {
      SUPABASE_DB_PASSWORD: specialPassword,
      DEVFLOW_BACKUP_DB_HOST: HOST,
    }
    const scrubbed = redactSecrets(
      `failed ${prod.remoteArg} raw=${specialPassword} enc=${encodeURIComponent(specialPassword)} host=${HOST}`,
      envWithSecrets,
    )
    expect(scrubbed).not.toContain(specialPassword)
    expect(scrubbed).not.toContain(encodeURIComponent(specialPassword))
    expect(scrubbed).not.toContain(HOST)
    expect(scrubbed).not.toContain('postgresql://')
  })
})

describe('production workflow contract', () => {
  const workflow = readFileSync(join(process.cwd(), '.github/workflows/production-deploy.yml'), 'utf8').replace(/\r\n/g, '\n')
  const idx = (needle: string) => {
    const i = workflow.indexOf(needle)
    expect(i, `missing in workflow: ${needle}`).toBeGreaterThan(-1)
    return i
  }

  it('verifies the logical backup before the gate, migration, verification and deploy, in that order', () => {
    const backup = idx('npm run db:backup:logical -- --env=production')
    const gate = idx('npm run db:backup:check -- --env=production --require-backup')
    const migrate = idx('npm run db:migrate:production -- $FLAGS')
    const verify = idx('npm run db:verify -- --env=production --strict-catalog')
    const deploy = idx('vercel deploy --prebuilt --prod')
    expect(backup).toBeLessThan(gate)
    expect(gate).toBeLessThan(migrate)
    expect(migrate).toBeLessThan(verify)
    expect(verify).toBeLessThan(deploy)
  })

  it('wires the DEVFLOW_BACKUP_DB_HOST secret and validates it before the backup runs', () => {
    expect(workflow).toContain('DEVFLOW_BACKUP_DB_HOST: ${{ secrets.DEVFLOW_BACKUP_DB_HOST }}')
    const hostCheck = idx('Verify backup database host configuration')
    expect(hostCheck).toBeLessThan(idx('npm run db:backup:logical -- --env=production'))
    expect(workflow).toContain('\\.pooler\\.supabase\\.com$')
    // The host is only ever validated, never echoed.
    expect(workflow).not.toMatch(/echo[^\n]*\$DEVFLOW_BACKUP_DB_HOST/)
    expect(workflow).not.toMatch(/echo[^\n]*\$\{?DEVFLOW_BACKUP_DB_HOST/)
  })

  it('uses an isolated loopback-bound PostgreSQL 17 service and no manual bypass', () => {
    expect(workflow).toContain('image: postgres:17')
    expect(workflow).toContain('127.0.0.1:55432:5432')
    expect(workflow).not.toMatch(/continue-on-error/)
    expect(workflow).not.toMatch(/skip_backup|backup_verified|backup_confirmed|bypass/i)
    expect(workflow).not.toMatch(/upload-artifact/)
    // existing protections are preserved
    expect(workflow).toContain("if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'")
    expect(workflow).toContain('environment: production')
    expect(workflow).toContain('default: true')
    expect(workflow).toContain('FLAGS="--require-backup"')
    expect(workflow).toContain('if: inputs.dry_run_only != true')
  })

  it('always securely erases temporary backup material and never echoes the password', () => {
    expect(workflow).toMatch(/Securely erase temporary backup files\n\s+if: always\(\)/)
    expect(workflow).toContain('shred -n 1 -z -u')
    expect(workflow).not.toMatch(/echo[^\n]*SUPABASE_DB_PASSWORD/)
    expect(workflow).not.toMatch(/set -x/)
    expect(workflow.match(/SUPABASE_DB_PASSWORD/g)?.length).toBeLessThanOrEqual(3)
  })

  it('makes both the gate script and migrate.ts require the verified receipt (managed status is informational)', () => {
    const backupCheck = readFileSync(join(process.cwd(), 'scripts/db/backup-check.ts'), 'utf8')
    const migrate = readFileSync(join(process.cwd(), 'scripts/db/migrate.ts'), 'utf8')
    expect(backupCheck).toContain('validateBackupReceipt')
    expect(migrate).toContain('validateBackupReceipt')
    expect(migrate).toContain('if (requireBackup && !verdict.ok)')
    expect(migrate).not.toContain('protectedByBackup')
    expect(backupCheck).toContain("targetEnv === 'production' || args.includes('--require-backup')")
    expect(migrate).toContain("targetEnv === 'production' || args.includes('--require-backup')")
  })

  it('never restores into or writes to the source connection', () => {
    const lib = readFileSync(join(process.cwd(), 'scripts/db/lib/logical-backup.ts'), 'utf8')
    expect(lib).toContain("export const RESTORE_HOST = '127.0.0.1'")
    expect(lib).toContain('set default_transaction_read_only = on')
    expect(lib).toContain("if (kind === 'source') assertReadOnlySql(sql)")
    expect(lib).not.toMatch(/execTool\('source',\s*'psql',[^)]*stdinFile/)
  })
})
