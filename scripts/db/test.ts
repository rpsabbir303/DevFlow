import { spawnSync } from 'node:child_process'
import { resolveTargetEnv } from './lib/env.ts'

function runStep(label: string, cmd: string, args: string[]): number {
  console.log(`\n============================================================`)
  console.log(label)
  console.log(`============================================================`)
  const res = spawnSync(cmd, args, { stdio: 'inherit', shell: false })
  return res.status ?? 1
}

function main() {
  const args = process.argv.slice(2)
  const targetEnv = resolveTargetEnv(args)
  const strictCatalog = args.includes('--strict-catalog')

  // 1. Local Static & Mocked Tests (NEVER claimed as live DB verification)
  const valCode = runStep(
    'PHASE A (LOCAL/STATIC): Migration SQL Safety & Permission Matrix Validation',
    process.execPath,
    [
      '--env-file-if-exists=.env.local',
      '--disable-warning=ExperimentalWarning',
      '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
      'scripts/db/validate.ts',
    ],
  )
  if (valCode !== 0) process.exit(valCode)

  const vitestEntry = 'node_modules/vitest/vitest.mjs'
  const unitCode = runStep(
    'PHASE B (LOCAL/MOCKED): Vitest Database Contracts, RBAC, Vault Encryption, Invitations & Automation Tests',
    process.execPath,
    [vitestEntry, 'run'],
  )
  if (unitCode !== 0) process.exit(unitCode)

  // 2. Live Remote Database Verification (REST/Storage + Catalog when configured)
  const verifyArgs = [
    '--env-file-if-exists=.env.local',
    '--disable-warning=ExperimentalWarning',
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    'scripts/db/verify.ts',
    `--env=${targetEnv}`,
  ]
  if (strictCatalog) verifyArgs.push('--strict-catalog')

  const liveCode = runStep(
    `PHASE C (LIVE REMOTE TARGET=${targetEnv}): Live REST/Storage Security Probes & Catalog Audit`,
    process.execPath,
    verifyArgs,
  )
  if (liveCode !== 0) process.exit(liveCode)
}

main()
