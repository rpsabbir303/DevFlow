import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const rawName = process.argv.slice(2).join('_').trim()
if (!rawName) {
  console.error('Usage: npm run db:new-migration -- <migration_name>')
  process.exit(1)
}

const slug = rawName
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '_')
  .replace(/^_+|_+$/g, '')

if (!slug) {
  console.error('Provide an alphanumeric migration name (e.g. add_attachment_uploads).')
  process.exit(1)
}

const pad = (value: number) => String(value).padStart(2, '0')
const formatUtcTimestamp = (d: Date) =>
  [
    d.getUTCFullYear(),
    pad(d.getUTCMonth() + 1),
    pad(d.getUTCDate()),
    pad(d.getUTCHours()),
    pad(d.getUTCMinutes()),
    pad(d.getUTCSeconds()),
  ].join('')

const parseTimestampUtc = (ver: string): Date | null => {
  if (!/^\d{14}$/.test(ver)) return null
  const y = Number(ver.slice(0, 4))
  const m = Number(ver.slice(4, 6)) - 1
  const day = Number(ver.slice(6, 8))
  const h = Number(ver.slice(8, 10))
  const min = Number(ver.slice(10, 12))
  const s = Number(ver.slice(12, 14))
  return new Date(Date.UTC(y, m, day, h, min, s))
}

const dir = join(process.cwd(), 'supabase', 'migrations')
mkdirSync(dir, { recursive: true })

let candidateDate = new Date()
for (const file of readdirSync(dir)) {
  const m = file.match(/^(\d{14})_.*\.sql$/)
  if (!m) continue
  const existingDate = parseTimestampUtc(m[1])
  if (existingDate && existingDate.getTime() >= candidateDate.getTime()) {
    candidateDate = new Date(existingDate.getTime() + 60_000)
  }
}

const timestamp = formatUtcTimestamp(candidateDate)
const target = join(dir, `${timestamp}_${slug}.sql`)
if (existsSync(target)) {
  console.error(`Migration already exists: ${target}`)
  process.exit(1)
}

const template = readFileSync(join(process.cwd(), 'supabase', 'templates', 'migration_template.sql'), 'utf8')
writeFileSync(target, `-- Migration: ${timestamp}_${slug}\n${template}`, 'utf8')
console.log(`Created ${target}`)
