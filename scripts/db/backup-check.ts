import { isSupabaseCliLoggedIn } from './lib/cli-runner.ts'
import { loadEnvTargetConfig, resolveTargetEnv } from './lib/env.ts'
import { fetchBackupStatusWithFallback } from './lib/management-api.ts'

async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  const requireBackup = targetEnv === 'production' || args.includes('--require-backup')
  const cfg = loadEnvTargetConfig(targetEnv)
  const cliLoggedIn = isSupabaseCliLoggedIn()

  console.log(`=== DevFlow Database Backup Check (${targetEnv}) ===`)
  if ((!cfg.accessToken && !cliLoggedIn) || !cfg.projectRef) {
    console.log('[NOT VERIFIED] SUPABASE_ACCESS_TOKEN / Supabase CLI login or project ref is missing; cannot inspect live Supabase physical backups/PITR.')
    console.log('Never assume a backup exists without checking. Authenticate with `npx supabase login` or set SUPABASE_ACCESS_TOKEN.')
    if (requireBackup) process.exitCode = 1
    return
  }

  const summary = await fetchBackupStatusWithFallback(cfg.projectRef, cfg.accessToken)
  if (!summary.reachable) {
    console.error(`[FAIL] Unable to verify backup status via Supabase Management API: ${summary.error || 'unknown error'}`)
    if (requireBackup) process.exitCode = 1
    return
  }

  console.log(`  PITR enabled:           ${summary.pitrEnabled === null ? 'unknown' : summary.pitrEnabled}`)
  console.log(`  WAL-G enabled:          ${summary.walgEnabled === null ? 'unknown' : summary.walgEnabled}`)
  console.log(`  Physical backup count:  ${summary.backupCount}`)
  console.log(`  Latest backup timestamp: ${summary.latestBackupTimestamp || 'none'}`)

  const hasProtection = Boolean(summary.pitrEnabled || summary.backupCount > 0)
  if (!hasProtection) {
    console.log('[WARN] No physical backups or PITR verified on this project (common on Free tier; use `supabase db dump` logical backups before migrations).')
    if (requireBackup) {
      console.error('[FAIL] --require-backup specified and no physical backup or PITR is active.')
      process.exitCode = 1
    }
  } else {
    console.log('[PASS] Backup protection verified.')
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
