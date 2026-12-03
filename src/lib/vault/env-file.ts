export const MAX_ENV_IMPORT_BYTES = 256 * 1024
export const MAX_ENV_IMPORT_ENTRIES = 500
export const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

const SECRET_KEY_HINT = /(SECRET|KEY|TOKEN|PASSWORD|PASSWD|PRIVATE|DATABASE_URL|CONNECTION_STRING|SERVICE_ROLE|AUTH|CREDENTIAL|SIGNING|WEBHOOK|ENCRYPTION)/i

export interface ParsedEnvEntry {
  key: string
  value: string
  is_secret: boolean
}

export interface EnvParseResult {
  ok: boolean
  entries: ParsedEnvEntry[]
  errors: string[]
  warnings: string[]
}

export function inferIsSecretEnvKey(key: string): boolean {
  if (key.startsWith('NEXT_PUBLIC_')) return false
  return SECRET_KEY_HINT.test(key)
}

export function isUnsafePublicServiceKey(key: string): boolean {
  return /^NEXT_PUBLIC_/i.test(key) && /(SERVICE_ROLE|ENCRYPTION_KEY|PRIVATE_KEY|CLIENT_SECRET|API_SECRET)/i.test(key)
}

export function parseEnvFile(content: string): EnvParseResult {
  const bytes = new TextEncoder().encode(content).byteLength
  if (bytes > MAX_ENV_IMPORT_BYTES) {
    return {
      ok: false,
      entries: [],
      errors: [`File exceeds the ${Math.round(MAX_ENV_IMPORT_BYTES / 1024)} KiB limit.`],
      warnings: [],
    }
  }

  const lines = content.split(/\r?\n/)
  const entries: ParsedEnvEntry[] = []
  const errors: string[] = []
  const warnings: string[] = []
  const seen = new Set<string>()

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1
    const rawLine = lines[i].trim()
    if (!rawLine || rawLine.startsWith('#')) continue

    const cleaned = rawLine.startsWith('export ') ? rawLine.slice(7).trim() : rawLine
    const eqIndex = cleaned.indexOf('=')
    if (eqIndex <= 0) {
      errors.push(`Line ${lineNum}: Missing "=" separator.`)
      continue
    }

    const key = cleaned.slice(0, eqIndex).trim()
    if (!ENV_KEY_PATTERN.test(key)) {
      errors.push(`Line ${lineNum}: Invalid variable key "${key}". Use letters, numbers, and underscores only.`)
      continue
    }

    if (isUnsafePublicServiceKey(key)) {
      errors.push(`Line ${lineNum}: "${key}" cannot be exposed as a NEXT_PUBLIC_ variable.`)
      continue
    }

    if (seen.has(key)) {
      errors.push(`Line ${lineNum}: Duplicate key "${key}" found in import file.`)
      continue
    }

    let value = cleaned.slice(eqIndex + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quote = value[0]
      value = value.slice(1, -1)
      if (quote === '"') {
        value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      }
    } else if (value.startsWith('"') || value.startsWith("'")) {
      errors.push(`Line ${lineNum}: Unclosed quoted value for "${key}".`)
      continue
    }

    seen.add(key)
    entries.push({
      key,
      value,
      is_secret: inferIsSecretEnvKey(key),
    })

    if (entries.length > MAX_ENV_IMPORT_ENTRIES) {
      errors.push(`Import exceeds maximum of ${MAX_ENV_IMPORT_ENTRIES} variables.`)
      break
    }
  }

  if (entries.length === 0 && errors.length === 0) {
    warnings.push('No environment variables found in the provided input.')
  }

  return {
    ok: errors.length === 0 && entries.length > 0,
    entries,
    errors,
    warnings,
  }
}

export function serializeEnvFile(
  entries: Array<{ key: string; value: string; description?: string | null }>,
  header?: string,
): string {
  const lines: string[] = []
  if (header) {
    lines.push(`# ${header}`)
    lines.push('')
  }
  for (const item of entries) {
    if (item.description?.trim()) {
      lines.push(`# ${item.description.trim().replace(/\r?\n/g, ' ')}`)
    }
    const needsQuotes = /[\s#"'\\=\n\r]/.test(item.value)
    if (needsQuotes) {
      const escaped = item.value
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
      lines.push(`${item.key}="${escaped}"`)
    } else {
      lines.push(`${item.key}=${item.value}`)
    }
  }
  return `${lines.join('\n')}\n`
}
