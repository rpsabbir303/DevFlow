import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { evaluateCatalogSnapshot, type CatalogInspectionPayload } from './lib/catalog-evaluator.ts'
import { isSupabaseCliLoggedIn, runSupabaseCli } from './lib/cli-runner.ts'
import { loadEnvTargetConfig, resolveTargetEnv } from './lib/env.ts'
import { probeLiveRestAndStorage, queryReadOnlyWithFallback } from './lib/management-api.ts'
import { validateMigrationsDirectory } from './lib/sql-validator.ts'

async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  const strictCatalog = args.includes('--strict-catalog')
  const cfg = loadEnvTargetConfig(targetEnv)

  console.log(`=== DevFlow Automated Security & Schema Verification (${targetEnv}) ===`)

  // 1. Static SQL migration validation
  const sqlResult = validateMigrationsDirectory()
  console.log(`\n[LOCAL STATIC] Migrations validated: ${sqlResult.files.length} files, errors=${sqlResult.hasErrors}`)
  for (const f of sqlResult.findings) {
    console.log(`  [${f.severity}] (${f.file}/${f.rule}): ${f.message}`)
  }

  // 2. Live REST & Storage API verification
  console.log(`\n[LIVE REST/STORAGE (${targetEnv})] Running read-only API & bucket security probes...`)
  const restProbe = await probeLiveRestAndStorage(cfg)
  for (const c of restProbe.checks) {
    console.log(`  [${c.status}] ${c.name}: ${c.detail}`)
  }
  const restFailed = !restProbe.reachable || restProbe.checks.some(c => c.status === 'FAIL')

  // 3. Live PostgreSQL catalog & security advisor checks (requires SUPABASE_ACCESS_TOKEN + projectRef)
  let catalogFailed = false
  let catalogVerified = false

  const cliLoggedIn = isSupabaseCliLoggedIn()
  if ((cfg.accessToken || cliLoggedIn) && cfg.projectRef) {
    console.log(`\n[LIVE PG CATALOG (${targetEnv})] Inspecting PostgreSQL pg_catalog & information_schema (read-only)...`)
    try {
      const reg = await queryReadOnlyWithFallback<{ exists: boolean }>(
        cfg.projectRef,
        cfg.accessToken,
        "SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS exists",
      )
      const tracked = reg[0]?.exists
        ? (
            await queryReadOnlyWithFallback<{ version: string }>(
              cfg.projectRef,
              cfg.accessToken,
              'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version ASC',
            )
          ).map(r => String(r.version))
        : []

      const sqlPath = join(process.cwd(), 'supabase', 'diagnostics', '004_full_migration_reconciliation.sql')
      const sql = readFileSync(sqlPath, 'utf8')
      const res = await queryReadOnlyWithFallback<{ reconciliation_report: CatalogInspectionPayload }>(
        cfg.projectRef,
        cfg.accessToken,
        sql,
        sqlPath,
      )

      const report = res[0]?.reconciliation_report
      if (!report) {
        catalogFailed = true
        console.error('  [FAIL] Empty reconciliation_report from Supabase Management API.')
      } else {
        catalogVerified = true
        const evaluation = evaluateCatalogSnapshot(report, tracked)
        const failures = evaluation.checks.filter(c => c.status === 'FAIL')
        const warnings = evaluation.checks.filter(c => c.status === 'WARNING')
        console.log(
          `  Catalog checks: total=${evaluation.checks.length}, pass=${evaluation.checks.length - failures.length - warnings.length}, fail=${failures.length}, warn=${warnings.length}`,
        )
        for (const f of failures) {
          console.log(`  [FAIL] (${f.migration}) ${f.object}: ${f.detail}`)
        }
        for (const w of warnings) {
          console.log(`  [WARN] (${w.migration}) ${w.object}: ${w.detail}`)
        }
        catalogFailed = evaluation.hasFailures
      }

      // Run official Supabase Security Advisor check (non-blocking if scope isn't enabled, prints findings)
      const advisorRes = runSupabaseCli(
        ['issues', `--remote=${cfg.projectRef}`, '--type', 'security', '--severity', 'warning'],
        { env: cfg.accessToken ? { SUPABASE_ACCESS_TOKEN: cfg.accessToken } : undefined },
      )
      if (advisorRes.exitCode === 0) {
        console.log('  [PASS] Supabase Security Advisor check completed.')
      } else {
        console.log(`  [WARN] Supabase Security Advisor returned status ${advisorRes.exitCode}: ${advisorRes.stderr.trim()}`)
      }
    } catch (err) {
      catalogFailed = true
      console.error(`  [FAIL] Live catalog verification errored: ${err instanceof Error ? err.message : String(err)}`)
    }
  } else {
    console.log(`\n[LIVE PG CATALOG (${targetEnv})] NOT VERIFIED (SUPABASE_ACCESS_TOKEN or project ref not configured).`)
    if (strictCatalog) {
      console.error('  [FAIL] --strict-catalog requires live PostgreSQL catalog access.')
      catalogFailed = true
    }
  }

  const vaultKeyOk = cfg.vaultEncryptionKeyPresent
  console.log(`\n[ENV CONFIG] PROJECT_VAULT_ENCRYPTION_KEY configured in current env: ${vaultKeyOk ? 'YES' : 'NO (Vault secret routes fail closed)'}`)

  if (sqlResult.hasErrors || restFailed || catalogFailed) {
    process.exitCode = 1
  } else {
    console.log(
      `\nVerification PASSED (REST/Storage=${restProbe.reachable ? 'LIVE_VERIFIED' : 'FAILED'}, Catalog=${catalogVerified ? 'LIVE_VERIFIED' : 'PENDING_CLI_AUTH'}).`,
    )
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
