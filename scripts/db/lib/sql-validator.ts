import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export type SqlFindingSeverity = 'ERROR' | 'WARNING'

export interface SqlFinding {
  file: string
  rule: string
  severity: SqlFindingSeverity
  destructive: boolean
  message: string
}

export interface MigrationValidationResult {
  files: string[]
  findings: SqlFinding[]
  hasErrors: boolean
  hasDestructiveChanges: boolean
}

/**
 * Strips SQL line (`--`) and block (`/* ... *\/`) comments while preserving
 * single-quoted string literals and dollar-quoted (`$$` / `$tag$`) blocks.
 */
export function stripSqlCommentsPreservingLiterals(sql: string): string {
  let out = ''
  let i = 0
  const n = sql.length

  while (i < n) {
    const ch = sql[i]
    const next = sql[i + 1]

    // Line comment
    if (ch === '-' && next === '-') {
      while (i < n && sql[i] !== '\n') i += 1
      continue
    }

    // Block comment (PostgreSQL supports nested /* /* */ */)
    if (ch === '/' && next === '*') {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth += 1
          i += 2
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth -= 1
          i += 2
        } else {
          if (sql[i] === '\n') out += '\n'
          i += 1
        }
      }
      out += ' '
      continue
    }

    // Single-quoted string literal
    if (ch === "'") {
      out += ch
      i += 1
      while (i < n) {
        out += sql[i]
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += sql[i + 1]
          i += 2
        } else if (sql[i] === "'") {
          i += 1
          break
        } else {
          i += 1
        }
      }
      continue
    }

    // Dollar-quoted body ($tag$ ... $tag$)
    if (ch === '$') {
      const tagMatch = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/)
      if (tagMatch) {
        const tag = tagMatch[0]
        const endIdx = sql.indexOf(tag, i + tag.length)
        if (endIdx !== -1) {
          out += sql.slice(i, endIdx + tag.length)
          i = endIdx + tag.length
          continue
        }
      }
    }

    out += ch
    i += 1
  }

  return out
}

/**
 * Replaces dollar-quoted CREATE FUNCTION bodies ($tag$...$tag$) with placeholders
 * so top-level migration DML/DDL rules (like top-level DELETE FROM) do not
 * falsely match runtime cleanup inside PL/pgSQL functions, while still auditing
 * anonymous DO $$ ... $$ blocks.
 */
export function stripFunctionDollarBodies(sqlNoComments: string): string {
  // Identify each `create [or replace] function ... as $tag$...$tag$` body cleanly in O(n).
  const fnStartRegex = /\bcreate\s+(?:or\s+replace\s+)?function\b/gi
  const ranges: Array<{ start: number; end: number; tag: string }> = []

  for (const match of sqlNoComments.matchAll(fnStartRegex)) {
    const fnPos = match.index ?? 0
    // Scan forward for `\bas\s+\$(tag)?$` before the next semicolon at top level
    const slice = sqlNoComments.slice(fnPos)
    const asMatch = slice.match(/\bas\s+(\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$)/i)
    if (!asMatch || asMatch.index === undefined) continue
    const tag = asMatch[1]
    const bodyStart = fnPos + asMatch.index + asMatch[0].length
    const bodyEnd = sqlNoComments.indexOf(tag, bodyStart)
    if (bodyEnd !== -1) {
      ranges.push({ start: bodyStart, end: bodyEnd, tag })
    }
  }

  if (ranges.length === 0) return sqlNoComments
  let out = ''
  let cursor = 0
  for (const r of ranges) {
    if (r.start < cursor) continue
    out += sqlNoComments.slice(cursor, r.start)
    out += ' /* fn_body */ '
    cursor = r.end
  }
  out += sqlNoComments.slice(cursor)
  return out
}

export function validateMigrationSql(
  fileName: string,
  rawSql: string,
  options: { allowDestructive?: boolean } = {},
): SqlFinding[] {
  const findings: SqlFinding[] = []
  const versionMatch = fileName.match(/^(\d{14})_([a-z0-9_]+)\.sql$/)
  if (!versionMatch) {
    findings.push({
      file: fileName,
      rule: 'migration-filename',
      severity: 'ERROR',
      destructive: false,
      message: 'Migration filename must follow YYYYMMDDHHMMSS_snake_case.sql.',
    })
  }

  const version = versionMatch?.[1] ?? '00000000000000'
  const isStrictModernMigration = version >= '20261203080000'
  const stripped = stripSqlCommentsPreservingLiterals(rawSql)
  const lowerFull = stripped.toLowerCase()
  const topLevelLower = stripFunctionDollarBodies(stripped).toLowerCase()

  const destructivePatterns: Array<{ rule: string; regex: RegExp; target: 'full' | 'topLevel'; msg: string }> = [
    {
      rule: 'no-drop-table',
      regex: /\bdrop\s+table\b/i,
      target: 'full',
      msg: 'DROP TABLE is destructive and blocked unless explicitly authorized.',
    },
    {
      rule: 'no-drop-schema',
      regex: /\bdrop\s+schema\b/i,
      target: 'full',
      msg: 'DROP SCHEMA is destructive and blocked.',
    },
    {
      rule: 'no-drop-column',
      regex: /\balter\s+table\b[\s\S]{0,200}?\bdrop\s+column\b/i,
      target: 'full',
      msg: 'ALTER TABLE ... DROP COLUMN causes data loss and is blocked unless explicitly authorized.',
    },
    {
      rule: 'no-truncate',
      regex: /\btruncate\s+(table\s+)?[a-z_"]/i,
      target: 'full',
      msg: 'TRUNCATE removes production data and is blocked.',
    },
    {
      rule: 'no-top-level-delete',
      regex: /(?:^|;)\s*delete\s+from\b/i,
      target: 'topLevel',
      msg: 'Top-level DELETE FROM statements are blocked to prevent accidental data loss.',
    },
    {
      rule: 'no-disable-rls',
      regex: /\balter\s+table\b[\s\S]{0,160}?\bdisable\s+row\s+level\s+security\b/i,
      target: 'full',
      msg: 'Disabling Row Level Security is strictly prohibited.',
    },
    {
      rule: 'no-noforce-rls',
      regex: /\balter\s+table\b[\s\S]{0,160}?\bno\s+force\s+row\s+level\s+security\b/i,
      target: 'full',
      msg: 'Removing FORCE ROW LEVEL SECURITY is prohibited.',
    },
    {
      rule: 'no-drop-database',
      regex: /\bdrop\s+(database|owned|role)\b/i,
      target: 'full',
      msg: 'DROP DATABASE / ROLE / OWNED is prohibited.',
    },
  ]

  for (const pat of destructivePatterns) {
    const haystack = pat.target === 'full' ? lowerFull : topLevelLower
    if (pat.regex.test(haystack)) {
      findings.push({
        file: fileName,
        rule: pat.rule,
        severity: options.allowDestructive ? 'WARNING' : 'ERROR',
        destructive: true,
        message: pat.msg,
      })
    }
  }

  // Unpaired DROP POLICY check (allow idempotent DROP POLICY IF EXISTS X ON T followed by CREATE POLICY X ON T,
  // or dropping an INSERT policy when INSERT privilege itself is revoked on T in the same migration)
  const dropPolicyRegex = /\bdrop\s+policy\s+(?:if\s+exists\s+)?([a-z0-9_"]+)\s+on\s+([a-z0-9_."]+)/gi
  for (const match of topLevelLower.matchAll(dropPolicyRegex)) {
    const policyName = match[1].replace(/"/g, '')
    const tableName = match[2].replace(/"/g, '')
    const shortTable = tableName.split('.').pop() || tableName
    const createRegex = new RegExp(
      `\\bcreate\\s+policy\\s+"?${policyName}"?\\s+on\\s+"?${tableName.replace('.', '\\.')}"?\\b`,
      'i',
    )
    const revokesTableWrite = new RegExp(
      `\\brevoke\\s+[^;]*\\binsert\\b[^;]*\\bon\\s+table\\s+[^;]*\\b${shortTable}\\b[^;]*\\bfrom\\s+[^;]*\\bauthenticated\\b`,
      'i',
    )
    const isTighteningInsertRemoval = policyName.endsWith('_insert') && revokesTableWrite.test(topLevelLower)
    if (!createRegex.test(topLevelLower) && !isTighteningInsertRemoval) {
      findings.push({
        file: fileName,
        rule: 'no-unpaired-drop-policy',
        severity: options.allowDestructive ? 'WARNING' : 'ERROR',
        destructive: true,
        message: `DROP POLICY "${policyName}" on ${tableName} removes security without recreating a replacement policy.`,
      })
    }
  }

  // Unpaired DROP CONSTRAINT check
  const dropConstraintRegex = /\balter\s+table\s+(?:if\s+exists\s+)?([a-z0-9_."]+)[\s\S]{0,200}?\bdrop\s+constraint\b/gi
  for (const match of topLevelLower.matchAll(dropConstraintRegex)) {
    const tableName = match[1].replace(/"/g, '')
    const addRegex = new RegExp(`\\balter\\s+table\\s+[a-z0-9_."]*${tableName.split('.').pop()}[\\s\\S]{0,250}?\\badd\\s+constraint\\b`, 'i')
    if (!addRegex.test(topLevelLower)) {
      findings.push({
        file: fileName,
        rule: 'no-unpaired-drop-constraint',
        severity: options.allowDestructive ? 'WARNING' : 'ERROR',
        destructive: true,
        message: `DROP CONSTRAINT on ${tableName} has no paired ADD CONSTRAINT replacement.`,
      })
    }
  }

  // Security invariants (never overridden by allowDestructive)
  if (/\bgrant\s+all\b/i.test(lowerFull)) {
    findings.push({
      file: fileName,
      rule: 'no-grant-all',
      severity: 'ERROR',
      destructive: false,
      message: 'GRANT ALL is prohibited; declare exact least-privilege grants only.',
    })
  }

  if (/\bgrant\s+[^;]*\bto\s+(?:anon|public)\b/i.test(lowerFull)) {
    findings.push({
      file: fileName,
      rule: 'no-anon-or-public-grants',
      severity: 'ERROR',
      destructive: false,
      message: 'Granting privileges to anon or PUBLIC is prohibited in DevFlow.',
    })
  }

  // Every newly created public table must have RLS enabled and explicit grants
  const createTableRegex = /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z0-9_]+)/gi
  for (const match of topLevelLower.matchAll(createTableRegex)) {
    const tbl = match[1]
    const rlsRegex = new RegExp(`\\balter\\s+table\\s+public\\.${tbl}\\s+enable\\s+row\\s+level\\s+security\\b`, 'i')
    if (!rlsRegex.test(topLevelLower)) {
      findings.push({
        file: fileName,
        rule: 'table-requires-rls',
        severity: 'ERROR',
        destructive: false,
        message: `Table public.${tbl} is missing ENABLE ROW LEVEL SECURITY.`,
      })
    }
    if (isStrictModernMigration) {
      const forceRlsRegex = new RegExp(`\\balter\\s+table\\s+public\\.${tbl}\\s+force\\s+row\\s+level\\s+security\\b`, 'i')
      if (!forceRlsRegex.test(topLevelLower)) {
        findings.push({
          file: fileName,
          rule: 'table-requires-force-rls',
          severity: 'ERROR',
          destructive: false,
          message: `Table public.${tbl} must enable FORCE ROW LEVEL SECURITY.`,
        })
      }
    }
    const revokeRegex = new RegExp(
      `\\brevoke\\s+[^;]*\\bon\\s+table\\s+[^;]*\\bpublic\\.${tbl}\\b[^;]*\\bfrom\\b`,
      'i',
    )
    if (!revokeRegex.test(topLevelLower)) {
      findings.push({
        file: fileName,
        rule: 'table-requires-explicit-revoke',
        severity: 'ERROR',
        destructive: false,
        message: `Table public.${tbl} must explicitly REVOKE default privileges before granting least-privilege access.`,
      })
    }
  }

  // Function hardening: search_path + explicit REVOKE EXECUTE
  const createFnRegex = /\bcreate\s+(?:or\s+replace\s+)?function\s+public\.([a-z0-9_]+)\s*\(([^)]*)\)([\s\S]*?)\bas\s+(\$[a-z0-9_]*\$|')/gi
  for (const match of lowerFull.matchAll(createFnRegex)) {
    const fnName = match[1]
    const headerAttrs = match[3]
    if (!/\bset\s+search_path\s*=\s*/i.test(headerAttrs)) {
      findings.push({
        file: fileName,
        rule: 'function-requires-search-path',
        severity: 'ERROR',
        destructive: false,
        message: `Function public.${fnName}() must declare SET search_path = public.`,
      })
    }
    const fnRevokeRegex = new RegExp(`\\brevoke\\s+all\\s+on\\s+function\\s+public\\.${fnName}\\s*\\(`, 'i')
    if (!fnRevokeRegex.test(topLevelLower)) {
      findings.push({
        file: fileName,
        rule: 'function-requires-explicit-revoke',
        severity: 'ERROR',
        destructive: false,
        message: `Function public.${fnName}() must explicitly REVOKE EXECUTE from public, anon.`,
      })
    }
  }

  // Fail-loud Storage policy enforcement for modern migrations (>= 20261203080000)
  if (isStrictModernMigration && /\bstorage\.objects\b/i.test(lowerFull)) {
    if (/\binsufficient_privilege\b/i.test(lowerFull)) {
      findings.push({
        file: fileName,
        rule: 'no-silent-storage-policy-failure',
        severity: 'ERROR',
        destructive: false,
        message: 'Silent exception handling (insufficient_privilege) around storage.objects policies is prohibited.',
      })
    }
  }

  return findings
}

export function validateMigrationsDirectory(
  migrationsDir = join(process.cwd(), 'supabase', 'migrations'),
  options: { allowDestructive?: boolean } = {},
): MigrationValidationResult {
  const files = readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort()

  const findings: SqlFinding[] = []

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]
    if (i > 0) {
      const prevVer = files[i - 1].slice(0, 14)
      const currVer = file.slice(0, 14)
      if (/^\d{14}$/.test(prevVer) && /^\d{14}$/.test(currVer) && currVer <= prevVer) {
        findings.push({
          file,
          rule: 'monotonic-migration-timestamp',
          severity: 'ERROR',
          destructive: false,
          message: `Migration timestamp ${currVer} is not strictly greater than ${prevVer}.`,
        })
      }
    }
    const content = readFileSync(join(migrationsDir, file), 'utf8')
    findings.push(...validateMigrationSql(file, content, options))
  }

  return {
    files,
    findings,
    hasErrors: findings.some(f => f.severity === 'ERROR'),
    hasDestructiveChanges: findings.some(f => f.destructive),
  }
}
