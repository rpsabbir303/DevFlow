import { isSupabaseCliLoggedIn } from './lib/cli-runner.ts'
import { loadEnvTargetConfig, resolveTargetEnv } from './lib/env.ts'
import { defaultBackupPaths, validateBackupReceipt } from './lib/logical-backup.ts'
import { fetchBackupStatusWithFallback } from './lib/management-api.ts'

async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  const requireBackup = targetEnv === 'production' || args.includes('--require-backup')
  const cfg = loadEnvTargetConfig(targetEnv)
  const cliLoggedIn = isSupabaseCliLoggedIn()

  console.log(`=== DevFlow Database Backup Check (${targetEnv}) ===`)

  // Production gate: ONLY a freshly restored + verified logical backup satisfies it.
  // Managed backup / PITR status below is informational and never satisfies the production gate.
  if (targetEnv === 'production') {
    const verdict = validateBackupReceipt(defaultBackupPaths().receiptPath, { projectRef: cfg.projectRef })
    if (verdict.ok) {
      const r = verdict.receipt
      console.log(`[PASS] ${verdict.reason}`)
      console.log(`  Verified at: ${r?.verifiedAt}, tables=${r?.tables}, rows=${r?.totalRows}, postgres=${r?.postgres.restoreMajor}`)
    } else {
      console.error(`[FAIL] Verified logical backup required: ${verdict.reason}`)
      if (requireBackup) process.exitCode = 1
    }
  }

  if ((!cfg.accessToken && !cliLoggedIn) || !cfg.projectRef) {
    console.log('[INFO] Managed backup/PITR status not inspected (SUPABASE_ACCESS_TOKEN / CLI login or project ref missing).')
    if (targetEnv !== 'production' && requireBackup) process.exitCode = 1
    return
  }

  const summary = await fetchBackupStatusWithFallback(cfg.projectRef, cfg.accessToken)
  if (!summary.reachable) {
    console.log(`[INFO] Unable to read managed backup status via Supabase Management API: ${summary.error || 'unknown error'}`)
    if (targetEnv !== 'production' && requireBackup) process.exitCode = 1
    return
  }

  console.log(`  Managed PITR enabled:    ${summary.pitrEnabled === null ? 'unknown' : summary.pitrEnabled}`)
  console.log(`  Managed WAL-G enabled:   ${summary.walgEnabled === null ? 'unknown' : summary.walgEnabled}`)
  console.log(`  Physical backup count:   ${summary.backupCount}`)
  console.log(`  Latest backup timestamp: ${summary.latestBackupTimestamp || 'none'}`)

  if (targetEnv !== 'production') {
    const hasProtection = Boolean(summary.pitrEnabled || summary.backupCount > 0)
    if (!hasProtection) {
      console.log('[WARN] No physical backups or PITR verified on this project (common on Free tier; run `npm run db:backup:logical`).')
      if (requireBackup) {
        console.error('[FAIL] --require-backup specified and no physical backup or PITR is active.')
        process.exitCode = 1
      }
    } else {
      console.log('[PASS] Backup protection verified.')
    }
  } else {
    console.log('[INFO] Managed backup status is informational only; the production gate requires the verified logical backup receipt.')
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
