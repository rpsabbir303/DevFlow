import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { redactSecrets } from './env.ts'

export interface CliResult {
  exitCode: number
  stdout: string
  stderr: string
}

function findNpxCliJs(): string | null {
  const nodeDir = dirname(process.execPath)
  const candidates = [
    join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
}

function hasDirectSupabaseBinary(): boolean {
  const res = spawnSync('supabase', ['--version'], {
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return res.status === 0
}

export function runSupabaseCli(
  args: string[],
  options: { env?: Record<string, string | undefined>; cwd?: string; streamOutput?: boolean } = {},
): CliResult {
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env, ...options.env }
  const useDirect = hasDirectSupabaseBinary()

  let cmd: string
  let finalArgs: string[]
  if (useDirect) {
    cmd = 'supabase'
    finalArgs = args
  } else {
    const npxCli = findNpxCliJs()
    if (!npxCli) {
      throw new Error('Supabase CLI not found on PATH and npx-cli.js could not be located.')
    }
    cmd = process.execPath
    finalArgs = [npxCli, '--yes', 'supabase', ...args]
  }

  const result = spawnSync(cmd, finalArgs, {
    cwd: options.cwd || process.cwd(),
    env: mergedEnv,
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const stdout = redactSecrets(result.stdout || '', mergedEnv)
  const stderr = redactSecrets(result.stderr || '', mergedEnv)
  const exitCode = result.status ?? 1

  if (options.streamOutput) {
    if (stdout.trim()) console.log(stdout.trimEnd())
    if (stderr.trim()) console.error(stderr.trimEnd())
  }

  return { exitCode, stdout, stderr }
}

export function isSupabaseCliLoggedIn(env: Record<string, string | undefined> = process.env): boolean {
  if (env.SUPABASE_ACCESS_TOKEN?.trim()) return true
  const res = runSupabaseCli(['projects', 'list', '--output', 'json'], { env })
  return res.exitCode === 0
}
