import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { evaluateCatalogSnapshot, type CatalogInspectionPayload } from './lib/catalog-evaluator.ts'
import { isSupabaseCliLoggedIn } from './lib/cli-runner.ts'
import { loadEnvTargetConfig, resolveTargetEnv } from './lib/env.ts'
import { probeLiveRestAndStorage, queryReadOnlyWithFallback } from './lib/management-api.ts'

async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  const cfg = loadEnvTargetConfig(targetEnv)
  const jsonOutput = args.includes('--json')

  const restProbe = await probeLiveRestAndStorage(cfg)

  let catalogEval: ReturnType<typeof evaluateCatalogSnapshot> | null = null
  let trackedVersions: string[] | null = null
  let catalogError: string | null = null

  const cliLoggedIn = isSupabaseCliLoggedIn()
  if ((cfg.accessToken || cliLoggedIn) && cfg.projectRef) {
    try {
      const reg = await queryReadOnlyWithFallback<{ exists: boolean }>(
        cfg.projectRef,
        cfg.accessToken,
        "SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS exists",
      )
      if (reg[0]?.exists) {
        const rows = await queryReadOnlyWithFallback<{ version: string }>(
          cfg.projectRef,
          cfg.accessToken,
          'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version ASC',
        )
        trackedVersions = rows.map(r => String(r.version))
      } else {
        trackedVersions = []
      }

      const sqlPath = join(process.cwd(), 'supabase', 'diagnostics', '004_full_migration_reconciliation.sql')
      const sql = readFileSync(sqlPath, 'utf8')
      const res = await queryReadOnlyWithFallback<{ reconciliation_report: CatalogInspectionPayload }>(
        cfg.projectRef,
        cfg.accessToken,
        sql,
        sqlPath,
      )
      if (res[0]?.reconciliation_report) {
        catalogEval = evaluateCatalogSnapshot(res[0].reconciliation_report, trackedVersions)
      } else {
        catalogError = 'Empty reconciliation_report returned from Management API.'
      }
    } catch (err) {
      catalogError = err instanceof Error ? err.message : String(err)
    }
  }

  if (jsonOutput) {
    console.log(JSON.stringify({ targetEnv, restProbe, trackedVersions, catalogEval, catalogError }, null, 2))
    return
  }

  console.log(`=== DevFlow Safe Database Reconciliation (${targetEnv}, READ-ONLY) ===`)
  console.log('Historical note: 001_authenticated_least_privilege_grants.sql is not a separate migration file in supabase/migrations/; its grants were consolidated into 20261203051500 & 20261203060000.\n')

  console.log('1. Live REST & Storage API Verification:')
  for (const c of restProbe.checks) {
    console.log(`   [${c.status}] ${c.name}: ${c.detail}`)
  }

  if (!catalogEval) {
    console.log('\n2. PostgreSQL Catalog Verification: NOT VERIFIED')
    console.log(`   Reason: ${catalogError || 'SUPABASE_ACCESS_TOKEN and project ref are not configured locally.'}`)
    console.log('\n3. Safe Reconciliation Plan (No automatic remote mutations performed):')
    console.log('   Step A: Authenticate CLI once: `npx supabase login` and `npx supabase link` (or run supabase/diagnostics/004_full_migration_reconciliation.sql read-only in SQL Editor).')
    console.log('   Step B: Re-run `npm.cmd run db:reconcile` once SUPABASE_ACCESS_TOKEN is available.')
    console.log('   Step C: ONLY mark a migration version applied (`npx supabase migration repair --status applied <version>`) after its catalog checks show 0 failures.')
    console.log('   Step D: If any section is PARTIAL or MISSING, create a new additive idempotent migration (`npm.cmd run db:new-migration -- reconcile_...`) rather than re-running historical files.')
    return
  }

  console.log('\n2. PostgreSQL Catalog Reconciliation Per Migration:')
  for (const m of catalogEval.migrations) {
    const trackedLabel = m.trackedInHistory === null ? 'unknown' : m.trackedInHistory ? 'TRACKED' : 'UNTRACKED'
    console.log(
      `   - ${m.file}: status=${m.status}, history=${trackedLabel}, pass=${m.passedChecks}, fail=${m.failedChecks}, warn=${m.warningChecks}`,
    )
  }

  const failures = catalogEval.checks.filter(c => c.status === 'FAIL')
  if (failures.length > 0) {
    console.log('\n3. Catalog Discrepancies Detected:')
    for (const f of failures) {
      console.log(`   [FAIL] (${f.migration}) ${f.object}: ${f.detail}`)
    }
    process.exitCode = 1
  } else {
    console.log('\n3. All catalog checks across 51500, 60000, 70000, and 80000 PASSED.')
  }

  const readyToMark = catalogEval.migrations.filter(m => m.status === 'APPLIED' && m.trackedInHistory === false)
  if (readyToMark.length > 0) {
    console.log('\n4. Safe Baseline Repair Commands (verified migrations not yet in schema_migrations):')
    for (const m of readyToMark) {
      console.log(`   npx supabase migration repair --status applied ${m.version} --remote`)
    }
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
