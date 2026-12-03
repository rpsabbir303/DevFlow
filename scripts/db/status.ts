import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isSupabaseCliLoggedIn, runSupabaseCli } from './lib/cli-runner.ts'
import { loadEnvTargetConfig, resolveTargetEnv, summarizeCapabilities } from './lib/env.ts'
import { probeLiveRestAndStorage, queryReadOnlyWithFallback } from './lib/management-api.ts'
import { validateMigrationsDirectory } from './lib/sql-validator.ts'

async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  const cfg = loadEnvTargetConfig(targetEnv)
  const caps = summarizeCapabilities(cfg)

  const migrationsDir = join(process.cwd(), 'supabase', 'migrations')
  const localMigrations = readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort()
  const sqlCheck = validateMigrationsDirectory(migrationsDir)

  console.log(`=== DevFlow Database Status (${targetEnv}) ===`)
  console.log('Environment capability check (names only, values hidden):')
  console.log(JSON.stringify(caps, null, 2))

  console.log(`\nLocal migrations (${localMigrations.length}):`)
  for (const m of localMigrations) {
    console.log(`  - ${m}`)
  }
  console.log(`Static migration safety validation: ${sqlCheck.hasErrors ? 'FAILED' : 'PASSED'}`)

  const cliVersion = runSupabaseCli(['--version'])
  console.log(`Supabase CLI: ${cliVersion.exitCode === 0 ? cliVersion.stdout.trim() : 'unavailable'}`)

  if (cfg.supabaseUrl && cfg.anonKey && cfg.serviceRoleKey) {
    console.log('\nLive REST & Storage probe:')
    const restProbe = await probeLiveRestAndStorage(cfg)
    for (const c of restProbe.checks) {
      console.log(`  [${c.status}] ${c.name}: ${c.detail}`)
    }
  } else {
    console.log('\nLive REST & Storage probe: SKIPPED (Supabase URL/keys not set for this target).')
  }

  const cliLoggedIn = isSupabaseCliLoggedIn()
  if ((cfg.accessToken || cliLoggedIn) && cfg.projectRef) {
    console.log('\nRemote migration history (supabase_migrations.schema_migrations):')
    try {
      const reg = await queryReadOnlyWithFallback<{ exists: boolean }>(
        cfg.projectRef,
        cfg.accessToken,
        "SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS exists",
      )
      if (!reg[0]?.exists) {
        console.log('  [WARN] supabase_migrations.schema_migrations table does not exist yet on remote.')
      } else {
        const rows = await queryReadOnlyWithFallback<{ version: string; name?: string }>(
          cfg.projectRef,
          cfg.accessToken,
          'SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version ASC',
        )
        const trackedSet = new Set(rows.map(r => String(r.version)))
        for (const m of localMigrations) {
          const ver = m.slice(0, 14)
          console.log(`  - ${ver} (${m}): ${trackedSet.has(ver) ? 'TRACKED' : 'UNTRACKED'}`)
        }
      }
    } catch (err) {
      console.log(`  [WARN] Unable to query remote migration history: ${err instanceof Error ? err.message : String(err)}`)
    }
  } else {
    console.log('\nRemote migration history & catalog: NOT AVAILABLE (missing SUPABASE_ACCESS_TOKEN or project ref).')
    console.log('  One-time setup: run `npx supabase login` and `npx supabase link`, or set SUPABASE_ACCESS_TOKEN in CI.')
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
