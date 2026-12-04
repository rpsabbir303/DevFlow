import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { evaluateCatalogSnapshot, type CatalogInspectionPayload } from './lib/catalog-evaluator.ts'
import { isSupabaseCliLoggedIn, runSupabaseCli } from './lib/cli-runner.ts'
import { loadEnvTargetConfig, redactSecrets, resolveTargetEnv } from './lib/env.ts'
import {
  buildDbPushArgs,
  defaultBackupPaths,
  resolveMigrationRemoteTarget,
  validateBackupReceipt,
} from './lib/logical-backup.ts'
import { fetchBackupStatusWithFallback, queryReadOnlyWithFallback } from './lib/management-api.ts'
import { validateMigrationsDirectory } from './lib/sql-validator.ts'

async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  if (targetEnv !== 'staging' && targetEnv !== 'production') {
    console.error('Specify --env=staging or --env=production.')
    process.exit(1)
  }

  const dryRunOnly = args.includes('--dry-run')
  const requireBackup = targetEnv === 'production' || args.includes('--require-backup')
  const wantAllowDestructive = args.includes('--allow-destructive')
  const confirmedDestructive = process.env.CONFIRM_DESTRUCTIVE_MIGRATION === 'YES'
  if (wantAllowDestructive && !confirmedDestructive) {
    console.error('Refusing --allow-destructive without CONFIRM_DESTRUCTIVE_MIGRATION=YES.')
    process.exit(1)
  }
  const allowDestructive = wantAllowDestructive && confirmedDestructive

  const cfg = loadEnvTargetConfig(targetEnv)
  console.log(`=== DevFlow Safe Migration Pipeline (${targetEnv}) ===`)

  // 1. Validate local migration SQL (block destructive changes by default)
  const validation = validateMigrationsDirectory(undefined, { allowDestructive })
  for (const f of validation.findings) {
    console.log(`  [${f.severity}] (${f.file}/${f.rule}): ${f.message}`)
  }
  if (validation.hasErrors) {
    console.error('\nAborted: migration safety/security validation failed.')
    process.exit(1)
  }
  if (validation.hasDestructiveChanges && !allowDestructive) {
    console.error('\nAborted: destructive SQL detected. Manual explicit authorization required.')
    process.exit(1)
  }

  // 2. Verify remote credentials
  const cliLoggedIn = isSupabaseCliLoggedIn()
  if ((!cfg.accessToken && !cliLoggedIn) || !cfg.projectRef) {
    console.error(
      `\nAborted: missing SUPABASE_ACCESS_TOKEN / Supabase CLI login or project ref for "${targetEnv}". Complete one-time CLI/CI setup first.`,
    )
    process.exit(1)
  }

  // 3. Ensure existing remote migration history has been safely reconciled before pushing!
  console.log('\nChecking remote migration history reconciliation...')
  const reg = await queryReadOnlyWithFallback<{ exists: boolean }>(
    cfg.projectRef,
    cfg.accessToken,
    "SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS exists",
  )
  const trackedVersions = reg[0]?.exists
    ? (
        await queryReadOnlyWithFallback<{ version: string }>(
          cfg.projectRef,
          cfg.accessToken,
          'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version ASC',
        )
      ).map(r => String(r.version))
    : []

  const catalogSqlPath = join(process.cwd(), 'supabase', 'diagnostics', '004_full_migration_reconciliation.sql')
  const catalogSql = readFileSync(catalogSqlPath, 'utf8')
  const catalogRes = await queryReadOnlyWithFallback<{ reconciliation_report: CatalogInspectionPayload }>(
    cfg.projectRef,
    cfg.accessToken,
    catalogSql,
    catalogSqlPath,
  )
  if (!catalogRes[0]?.reconciliation_report) {
    console.error('Aborted: could not read remote catalog metadata before migrating.')
    process.exit(1)
  }
  const recon = evaluateCatalogSnapshot(catalogRes[0].reconciliation_report, trackedVersions)
  const unReconciledBaseline = recon.migrations.filter(
    m => m.status === 'APPLIED' && m.trackedInHistory === false,
  )
  if (unReconciledBaseline.length > 0) {
    console.error('\nAborted: existing applied migrations are not yet tracked in supabase_migrations.schema_migrations.')
    console.error('Running `db push` now would attempt to re-execute already-applied DDL!')
    console.error('Run `npm run db:reconcile` and record verified baseline versions with `supabase migration repair --status applied <version>`.')
    process.exit(1)
  }

  // 4. Backup verification prior to production migration.
  // Production requires a freshly restored + verified logical backup receipt (see db:backup:logical).
  // Managed backup/PITR status is informational only and can never satisfy this gate.
  if (targetEnv === 'production') {
    const verdict = validateBackupReceipt(defaultBackupPaths().receiptPath, { projectRef: cfg.projectRef })
    if (requireBackup && !verdict.ok) {
      console.error(`\nAborted: verified logical backup required before production migration. ${verdict.reason}`)
      process.exit(1)
    }
    console.log(`\nBackup gate: ${verdict.ok ? 'PASS' : 'NOT VERIFIED'} - ${verdict.reason}`)
    try {
      const backups = await fetchBackupStatusWithFallback(cfg.projectRef, cfg.accessToken)
      console.log(
        `Managed backup status (informational): reachable=${backups.reachable}, pitr=${backups.pitrEnabled}, backups=${backups.backupCount}`,
      )
    } catch {
      console.log('Managed backup status (informational): unavailable')
    }
  }

  // 5. Dry-run first (production uses the IPv4-compatible Supabase Session Pooler URL)
  const cliEnv: Record<string, string | undefined> = {
    ...(cfg.accessToken ? { SUPABASE_ACCESS_TOKEN: cfg.accessToken } : {}),
    ...(cfg.dbPassword ? { SUPABASE_DB_PASSWORD: cfg.dbPassword } : {}),
  }

  const remoteTarget = await resolveMigrationRemoteTarget(
    targetEnv,
    {
      projectRef: cfg.projectRef,
      dbPassword: cfg.dbPassword,
      dbUrl: cfg.dbUrl,
      accessToken: cfg.accessToken,
    },
    process.env,
  )

  console.log(`\nRunning \`supabase db push --dry-run\` for ${targetEnv} via ${remoteTarget.mode}...`)
  const dryRun = runSupabaseCli(buildDbPushArgs(remoteTarget.remoteArg, 'dry-run'), {
    env: cliEnv,
    streamOutput: true,
  })
  if (dryRun.exitCode !== 0) {
    console.error('\nAborted: dry-run failed.')
    process.exit(dryRun.exitCode)
  }

  if (dryRunOnly) {
    console.log('\nDry-run complete (--dry-run passed; no changes applied).')
    return
  }

  // 6. Apply approved non-destructive pending migrations
  console.log(`\nApplying pending migrations to ${targetEnv} via ${remoteTarget.mode}...`)
  const push = runSupabaseCli(buildDbPushArgs(remoteTarget.remoteArg, 'apply'), {
    env: cliEnv,
    streamOutput: true,
  })
  if (push.exitCode !== 0) {
    console.error('\nMigration apply failed.')
    process.exit(push.exitCode)
  }

  // 7. Post-migration verification
  console.log(`\nRunning post-migration verification on ${targetEnv}...`)
  const { spawnSync } = await import('node:child_process')
  const verifyRun = spawnSync(
    process.execPath,
    [
      '--env-file-if-exists=.env.local',
      '--disable-warning=ExperimentalWarning',
      '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
      'scripts/db/verify.ts',
      `--env=${targetEnv}`,
      '--strict-catalog',
    ],
    { env: { ...process.env, ...cliEnv }, stdio: 'inherit', shell: false },
  )
  if ((verifyRun.status ?? 1) !== 0) {
    console.error('\nPost-migration verification FAILED.')
    process.exit(verifyRun.status ?? 1)
  }

  console.log(`\n${targetEnv.toUpperCase()} migration and verification completed successfully.`)
}

main().catch(err => {
  console.error(redactSecrets(err instanceof Error ? err.message : String(err)))
  process.exitCode = 1
})
