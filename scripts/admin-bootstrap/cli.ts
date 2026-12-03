// One-time first-Admin bootstrap. Run with: npm run admin:bootstrap
//
// Server-side CLI only. It reads SUPABASE_SERVICE_ROLE_KEY from .env.local (loaded by Node's
// --env-file flag in package.json) and uses it solely to create the first Admin. The password is
// typed into a hidden prompt and is never written to disk, logs, or error output.
import { createClient } from '@supabase/supabase-js'
import { BootstrapError, bootstrapFirstAdmin, preflightBootstrap, readBootstrapEnvironment, validateBootstrapInput } from './core.ts'
import { createSupabaseGateway } from './gateway.ts'

const HELP = `DevFlow first-Admin bootstrap

Usage: npm run admin:bootstrap

Creates the initial Admin account from this terminal:
  - asks for full name, email and password (the password is hidden)
  - refuses to run if an active Admin already exists
  - refuses to touch an email that is already registered
  - creates an email-confirmed Auth user, verifies the profile trigger, then promotes only that user

Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local.
No public endpoint or registration route is involved.`

function readInput(question: string, hidden: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    let value = ''
    process.stdout.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')

    const finish = (action: () => void) => {
      stdin.removeListener('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stdout.write('\n')
      action()
    }
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return finish(() => resolve(value))
        if (char === '\u0003' || char === '\u0004') return finish(() => reject(new Error('Cancelled. Nothing was created.')))
        if (char === '\u007f' || char === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1)
            if (!hidden) process.stdout.write('\b \b')
          }
        } else if (char >= ' ') {
          value += char
          if (!hidden) process.stdout.write(char)
        }
      }
    }
    stdin.on('data', onData)
  })
}

function printFailure(error: unknown): void {
  if (error instanceof BootstrapError) {
    console.error(`\nBootstrap stopped [${error.code}]: ${error.message}`)
    if (error.recovery.length > 0) {
      console.error('\nSafe recovery:')
      for (const step of error.recovery) console.error(`  - ${step}`)
    }
  } else {
    console.error(`\nBootstrap stopped: ${error instanceof Error ? error.message : 'Unexpected error.'}`)
    console.error('\nSafe recovery:\n  - Check Dashboard -> Authentication -> Users before running again, in case an account was created.')
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(HELP)
    return
  }

  const { url, serviceRoleKey } = readBootstrapEnvironment(process.env)
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new BootstrapError('INVALID_INPUT', 'An interactive terminal is required so the password can be typed without echo.', {
      recovery: ['Run npm run admin:bootstrap directly in a terminal. Do not pipe the password in.'],
    })
  }

  const client = createClient(url, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const gateway = createSupabaseGateway(client)

  console.log('DevFlow first-Admin bootstrap\n')
  console.log('Checking the database before asking for credentials...')
  await preflightBootstrap(gateway)
  console.log('No active Admin exists. Continuing.\n')

  const fullName = await readInput('Admin full name: ', false)
  const email = await readInput('Admin email: ', false)
  const password = await readInput('Password (hidden, 12-72 characters): ', true)
  const confirmation = await readInput('Confirm password (hidden): ', true)
  if (password !== confirmation) throw new BootstrapError('INVALID_INPUT', 'The passwords do not match.', { recovery: ['Run the command again.'] })

  const input = validateBootstrapInput({ fullName, email, password })
  console.log(`\nAbout to create an ADMIN account:\n  Name:  ${input.fullName}\n  Email: ${input.email}`)
  const answer = await readInput('Type "create admin" to continue: ', false)
  if (answer.trim().toLowerCase() !== 'create admin') {
    console.log('Cancelled. Nothing was created.')
    return
  }

  console.log('')
  const result = await bootstrapFirstAdmin(gateway, input, { log: message => console.log(message) })

  console.log(`\nAdmin account created and verified.\n  User ID: ${result.userId}\n  Email:   ${result.email}\n  Role:    ADMIN (ACTIVE)`)
  console.log('\nNext steps:\n  1. Open /login and sign in with this email and password.\n  2. Invite developers from /admin/developers/new.\n  3. This command now refuses to run again while an active Admin exists.')
}

main().catch(error => {
  printFailure(error)
  process.exitCode = 1
})
