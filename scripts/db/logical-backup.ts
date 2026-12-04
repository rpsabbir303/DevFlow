import { defaultBackupPaths, parseRestorePort, runLogicalBackupVerification, scrubText } from './lib/logical-backup.ts'
import { loadEnvTargetConfig, resolveTargetEnv } from './lib/env.ts'

/**
 * Takes a read-only logical backup of the target database, restores it into an isolated
 * loopback PostgreSQL 17 container, verifies it, and only then writes a receipt that the
 * production migration gate (`db:backup:check`, `db:migrate:production`) will accept.
 *
 * Production is never written to. See docs/DATABASE_RECOVERY.md.
 */
async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  if (targetEnv !== 'production' && targetEnv !== 'staging') {
    console.error('Specify --env=production or --env=staging.')
    process.exitCode = 1
    return
  }

  const cfg = loadEnvTargetConfig(targetEnv)
  const { tmpRoot, receiptPath } = defaultBackupPaths()
  console.log(`=== DevFlow Logical Backup & Isolated Restore Verification (${targetEnv}) ===`)

  if (!cfg.projectRef || !cfg.dbPassword) {
    console.error('[FAIL] Project ref and database password (SUPABASE_DB_PASSWORD) are required. Nothing was backed up.')
    process.exitCode = 1
    return
  }

  try {
    const receipt = await runLogicalBackupVerification({
      cfg: { projectRef: cfg.projectRef, dbPassword: cfg.dbPassword, accessToken: cfg.accessToken },
      receiptPath,
      tmpRoot,
      restorePort: parseRestorePort(process.env.DEVFLOW_RESTORE_PORT),
    })
    console.log(
      `\n[PASS] Logical backup restored and verified in an isolated PostgreSQL 17 container: tables=${receipt.tables}, rows=${receipt.totalRows}, skippedExtensions=${receipt.skippedExtensions.length}.`,
    )
    console.log('Receipt written (no data, no secrets). Temporary dump files were securely erased.')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`\n[FAIL] Logical backup verification failed; production migration is blocked.\n${scrubText(message, [cfg.dbPassword, cfg.projectRef, cfg.accessToken])}`)
    process.exitCode = 1
  }
}

main().catch(err => {
  console.error(scrubText(err instanceof Error ? err.message : String(err), [process.env.SUPABASE_DB_PASSWORD]))
  process.exitCode = 1
})
