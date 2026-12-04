import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadEnvTargetConfig, type TargetEnv } from './env.ts'
import {
  defaultBackupPaths,
  defaultDockerRunner,
  POSTGRES_IMAGE,
  resolveSourceConnection,
  scrubText,
  validateBackupReceipt,
  type DockerRunner,
  type SourceConnection,
} from './logical-backup.ts'
import { stripSqlCommentsPreservingLiterals } from './sql-validator.ts'

export const ALLOWED_CONCURRENT_INDEX_FILE = join('supabase', 'manual', 'project_task_read_indexes_concurrent.sql')

export function parseConcurrentIndexStatements(rawSql: string): string[] {
  const stripped = stripSqlCommentsPreservingLiterals(rawSql)
  const statements = stripped
    .split(';')
    .map(s => s.trim())
    .filter(Boolean)

  if (statements.length === 0) {
    throw new Error('Concurrent index file contains no SQL statements.')
  }

  for (const stmt of statements) {
    if (!/^create\s+index\s+concurrently\s+if\s+not\s+exists\s+[a-z0-9_."]+\s+on\s+public\.[a-z0-9_."]+/i.test(stmt)) {
      throw new Error(
        `Refusing non-concurrent or out-of-scope SQL statement in concurrent index runner: "${stmt.slice(0, 80)}"`,
      )
    }
    if (/\b(begin|commit|rollback|drop|alter|delete|insert|update|truncate|grant|revoke)\b/i.test(stmt)) {
      throw new Error(`Refusing statement containing forbidden transaction/DDL/DML keyword: "${stmt.slice(0, 80)}"`)
    }
  }

  return statements
}

export async function runConcurrentIndexFile(opts: {
  targetEnv: Extract<TargetEnv, 'staging' | 'production'>
  dryRun?: boolean
  cwd?: string
  env?: Record<string, string | undefined>
  runner?: DockerRunner
  resolveConnection?: () => Promise<SourceConnection>
}): Promise<{ statements: string[]; applied: number }> {
  const cwd = opts.cwd ?? process.cwd()
  const env = opts.env ?? process.env
  const runner = opts.runner ?? defaultDockerRunner
  const cfg = loadEnvTargetConfig(opts.targetEnv, env as NodeJS.ProcessEnv, cwd)

  const filePath = join(cwd, ALLOWED_CONCURRENT_INDEX_FILE)
  const statements = parseConcurrentIndexStatements(readFileSync(filePath, 'utf8'))

  if (opts.targetEnv === 'production') {
    const verdict = validateBackupReceipt(defaultBackupPaths(env as NodeJS.ProcessEnv).receiptPath, {
      projectRef: cfg.projectRef,
      env: env as NodeJS.ProcessEnv,
    })
    if (!verdict.ok) {
      throw new Error(`Verified logical backup required before production concurrent index build: ${verdict.reason}`)
    }
  }

  if (opts.dryRun) {
    return { statements, applied: 0 }
  }

  if (!cfg.projectRef || !cfg.dbPassword) {
    throw new Error(`Missing project ref or database password for "${opts.targetEnv}" concurrent index build.`)
  }

  const conn = await (opts.resolveConnection ?? (() => resolveSourceConnection({
    projectRef: cfg.projectRef!,
    dbPassword: cfg.dbPassword!,
    accessToken: cfg.accessToken,
  }, env as NodeJS.ProcessEnv, fetch, cwd)))()

  const secrets = [conn.password, conn.host, conn.user, cfg.projectRef, cfg.accessToken]
  const dockerCheck = runner({ args: ['version', '--format', '{{.Server.Version}}'], env: {} })
  if (dockerCheck.status !== 0) {
    throw new Error('Docker is not available; cannot run psql in isolated postgres:17 container.')
  }

  const pgEnv: Record<string, string> = {
    PGHOST: conn.host,
    PGPORT: String(conn.port),
    PGUSER: conn.user,
    PGDATABASE: conn.database,
    PGPASSWORD: conn.password,
  }

  let applied = 0
  for (const stmt of statements) {
    const res = runner({
      args: [
        'run', '--rm', '--network', 'host', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '-e', 'PGHOST', '-e', 'PGPORT', '-e', 'PGUSER', '-e', 'PGDATABASE', '-e', 'PGPASSWORD',
        '-e', 'PGSSLMODE=require', '-e', 'PGCONNECT_TIMEOUT=20',
        POSTGRES_IMAGE,
        'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', '-c', `${stmt};`,
      ],
      env: pgEnv,
    })
    if (res.status !== 0) {
      const cleanErr = scrubText(res.stderr, secrets, env as NodeJS.ProcessEnv)
      throw new Error(`Concurrent index statement failed (exit ${res.status ?? 'null'}): ${cleanErr}`)
    }
    applied += 1
  }

  return { statements, applied }
}
