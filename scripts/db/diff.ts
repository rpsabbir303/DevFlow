import { isSupabaseCliLoggedIn, runSupabaseCli } from './lib/cli-runner.ts'
import { loadEnvTargetConfig, resolveTargetEnv } from './lib/env.ts'

async function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  const cfg = loadEnvTargetConfig(targetEnv)
  const schemaArg = args.find(a => a.startsWith('--schema='))?.split('=')[1] || 'public'

  console.log(`=== DevFlow Schema Diff (${targetEnv}, schema=${schemaArg}) ===`)

  const cliArgs = ['db', 'diff', '--schema', schemaArg]
  const envOverrides: Record<string, string | undefined> = {}

  if (args.includes('--remote') || targetEnv !== 'local') {
    if ((!cfg.accessToken && !isSupabaseCliLoggedIn()) || !cfg.projectRef) {
      console.error(
        `Cannot diff remote "${targetEnv}": set SUPABASE_ACCESS_TOKEN and project ref (or run \`npx supabase login\` and \`npx supabase link\`).`,
      )
      process.exitCode = 1
      return
    }
    cliArgs.push(`--remote=${cfg.projectRef}`)
    if (cfg.accessToken) envOverrides.SUPABASE_ACCESS_TOKEN = cfg.accessToken
    if (cfg.dbPassword) envOverrides.SUPABASE_DB_PASSWORD = cfg.dbPassword
  }

  const res = runSupabaseCli(cliArgs, { env: envOverrides, streamOutput: true })
  if (res.exitCode !== 0) {
    console.error(
      '\nTip: `supabase db diff` uses a local Docker shadow database to replay supabase/migrations/. Install/start Docker Desktop for local diffing, or verify live state with `npm run db:reconcile`.',
    )
    process.exitCode = res.exitCode
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
