import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEVFLOW_TABLES } from '../../src/lib/supabase/permissions-matrix.ts'
import { validateMigrationsDirectory } from './lib/sql-validator.ts'

const args = process.argv.slice(2)
const wantAllowDestructive = args.includes('--allow-destructive')
const confirmedDestructive = process.env.CONFIRM_DESTRUCTIVE_MIGRATION === 'YES'
const allowDestructive = wantAllowDestructive && confirmedDestructive
const requireVaultKey = args.includes('--require-vault-key')

if (wantAllowDestructive && !confirmedDestructive) {
  console.error(
    'Refusing --allow-destructive: set CONFIRM_DESTRUCTIVE_MIGRATION=YES explicitly to authorize destructive SQL.',
  )
  process.exit(1)
}

const migrationsDir = join(process.cwd(), 'supabase', 'migrations')
const result = validateMigrationsDirectory(migrationsDir, { allowDestructive })

// Verify every table created in migrations is tracked in src/lib/supabase/permissions-matrix.ts
const matrixTables = new Set(DEVFLOW_TABLES.map(t => t.table))
const missingFromMatrix: string[] = []

for (const file of result.files) {
  const sql = readFileSync(join(migrationsDir, file), 'utf8').toLowerCase()
  for (const match of sql.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z0-9_]+)/g)) {
    const tbl = match[1]
    if (!matrixTables.has(tbl) && !missingFromMatrix.includes(tbl)) {
      missingFromMatrix.push(tbl)
    }
  }
}

console.log(`Validated ${result.files.length} migration file(s) in supabase/migrations:`)
for (const file of result.files) console.log(`  - ${file}`)

for (const f of result.findings) {
  const prefix = f.severity === 'ERROR' ? 'ERROR' : 'WARN '
  console.log(`[${prefix}] (${f.file} / ${f.rule}${f.destructive ? ' / DESTRUCTIVE' : ''}): ${f.message}`)
}

if (missingFromMatrix.length > 0) {
  console.error(
    `[ERROR] Tables created in migrations missing from src/lib/supabase/permissions-matrix.ts: ${missingFromMatrix.join(', ')}`,
  )
}

const hasVaultKey = Boolean(process.env.PROJECT_VAULT_ENCRYPTION_KEY?.trim())
if (!hasVaultKey) {
  const level = requireVaultKey ? 'ERROR' : 'WARN '
  console.log(
    `[${level}] PROJECT_VAULT_ENCRYPTION_KEY is not set in the current environment (Project Vault encryption/decryption routes fail closed until configured).`,
  )
}

if (result.hasErrors || missingFromMatrix.length > 0 || (requireVaultKey && !hasVaultKey)) {
  process.exitCode = 1
} else {
  console.log('Migration safety and permission-matrix validation PASSED.')
}
