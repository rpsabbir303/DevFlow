import { resolveTargetEnv } from './lib/env.ts'
import { ALLOWED_CONCURRENT_INDEX_FILE, runConcurrentIndexFile } from './lib/concurrent-indexes.ts'
import { scrubText } from './lib/logical-backup.ts'

async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  if (targetEnv !== 'staging' && targetEnv !== 'production') {
    console.error('Specify --env=staging or --env=production.')
    process.exit(1)
  }

  const dryRun = args.includes('--dry-run')
  console.log(`=== DevFlow Concurrent Index Builder (${targetEnv}) ===`)
  console.log(`Source file: ${ALLOWED_CONCURRENT_INDEX_FILE}`)

  const res = await runConcurrentIndexFile({ targetEnv, dryRun })
  if (dryRun) {
    console.log(`[DRY-RUN] Validated ${res.statements.length} autocommit CREATE INDEX CONCURRENTLY statement(s); nothing applied.`)
    return
  }
  console.log(`[PASS] Executed ${res.applied} concurrent index statement(s) in autocommit mode.`)
}

main().catch(err => {
  console.error(
    scrubText(err instanceof Error ? err.message : String(err), [
      process.env.SUPABASE_DB_PASSWORD,
      process.env.SUPABASE_STAGING_DB_PASSWORD,
      process.env.SUPABASE_ACCESS_TOKEN,
    ]),
  )
  process.exit(1)
})
