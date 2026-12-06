import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEVELOPER_STATUS_OPTIONS,
  developerStatusBadgeClass,
  developerStatusLabel,
} from '@/lib/developer-status'

const SRC_ROOT = path.resolve(__dirname, '..')

function listSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return listSourceFiles(full)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
  })
}

const USE_CLIENT = /^\s*(?:\/\/.*\n|\/\*[\s\S]*?\*\/\s*)*['"]use client['"]/

describe('developer status helpers', () => {
  it('maps every lifecycle status to a label and badge class', () => {
    for (const status of DEVELOPER_STATUS_OPTIONS) {
      expect(developerStatusLabel(status)).toMatch(/^[A-Z][a-z]+$/)
      expect(developerStatusBadgeClass(status)).toMatch(/^!bg-.+ !text-.+$/)
    }
    expect(developerStatusLabel('ACTIVE')).toBe('Active')
    expect(developerStatusBadgeClass('ACTIVE')).toBe('!bg-success !text-success-foreground')
  })

  it('is a server-safe module without a "use client" directive', () => {
    const text = fs.readFileSync(path.join(SRC_ROOT, 'lib', 'developer-status.ts'), 'utf8')
    expect(USE_CLIENT.test(text)).toBe(false)
  })
})

describe('server/client component boundary', () => {
  it('never lets a Server Module import runtime helpers from a "use client" module', () => {
    const files = listSourceFiles(SRC_ROOT)
    const texts = new Map(files.map(f => [f.split(path.sep).join('/'), fs.readFileSync(f, 'utf8')]))
    const clientFiles = new Set([...texts].filter(([, t]) => USE_CLIENT.test(t)).map(([f]) => f))

    const resolveModule = (from: string, spec: string): string | null => {
      const base = spec.startsWith('@/')
        ? `${SRC_ROOT.split(path.sep).join('/')}/${spec.slice(2)}`
        : spec.startsWith('.')
          ? path.posix.join(path.posix.dirname(from), spec)
          : null
      if (!base) return null
      for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
        if (texts.has(candidate)) return candidate
      }
      return null
    }

    const violations: string[] = []
    for (const [file, text] of texts) {
      if (clientFiles.has(file)) continue
      for (const match of text.matchAll(/import\s+(type\s+)?([^;]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
        if (match[1]) continue
        const target = resolveModule(file, match[3])
        if (!target || !clientFiles.has(target)) continue
        const named = /\{([^}]*)\}/.exec(match[2])?.[1] ?? ''
        const hasDefaultOrNamespace = /^\s*(\*|[A-Za-z_$])/.test(match[2])
        for (const raw of named.split(',').map(s => s.trim()).filter(Boolean)) {
          if (raw.startsWith('type ')) continue
          const name = raw.split(/\s+as\s+/)[0]
          // Only React components (PascalCase) may cross the boundary as references.
          if (!/^[A-Z]/.test(name)) violations.push(`${file}: ${name} from ${target}`)
        }
        if (hasDefaultOrNamespace && !/^\s*\{/.test(match[2])) violations.push(`${file}: default/namespace import from ${target}`)
      }
    }
    expect(violations).toEqual([])
  })
})
