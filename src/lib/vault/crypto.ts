import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export const VAULT_ENCRYPTION_VERSION = 1
export const VAULT_ENCRYPTION_ALGORITHM = 'aes-256-gcm' as const
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

export interface EncryptedEnvelope {
  v: number
  kid: string
  alg: typeof VAULT_ENCRYPTION_ALGORITHM
  iv: string
  tag: string
  ct: string
}

export class VaultEncryptionConfigError extends Error {
  readonly code = 'VAULT_ENCRYPTION_NOT_CONFIGURED'
  constructor(message: string) {
    super(message)
    this.name = 'VaultEncryptionConfigError'
  }
}

export class VaultDecryptionError extends Error {
  readonly code = 'VAULT_DECRYPTION_FAILED'
  constructor(message: string) {
    super(message)
    this.name = 'VaultDecryptionError'
  }
}

function assertServerOnly() {
  if (typeof window !== 'undefined') {
    throw new Error('Vault encryption utilities must only run on the server.')
  }
}

function decodeKeyMaterial(raw: string): Buffer {
  const trimmed = raw.trim()
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex')
  }
  const b64 = Buffer.from(trimmed, 'base64')
  if (b64.length === KEY_BYTES) {
    return b64
  }
  throw new VaultEncryptionConfigError(
    'PROJECT_VAULT_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex characters or base64.',
  )
}

function loadKeyRing(): { activeKeyId: string; keys: Map<string, Buffer> } {
  assertServerOnly()
  const activeKeyId = (process.env.PROJECT_VAULT_ENCRYPTION_KEY_ID || 'v1').trim() || 'v1'
  const keys = new Map<string, Buffer>()

  const primaryRaw = process.env.PROJECT_VAULT_ENCRYPTION_KEY?.trim()
  if (primaryRaw) {
    keys.set(activeKeyId, decodeKeyMaterial(primaryRaw))
  }

  const rotationRaw = process.env.PROJECT_VAULT_ENCRYPTION_KEYS_JSON?.trim()
  if (rotationRaw) {
    let parsed: unknown
    try {
      parsed = JSON.parse(rotationRaw)
    } catch {
      throw new VaultEncryptionConfigError('PROJECT_VAULT_ENCRYPTION_KEYS_JSON is not valid JSON.')
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [kid, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof val === 'string' && kid.trim()) {
          keys.set(kid.trim(), decodeKeyMaterial(val))
        }
      }
    }
  }

  if (!keys.has(activeKeyId)) {
    throw new VaultEncryptionConfigError(
      'Project Vault encryption is not configured. Set server-only PROJECT_VAULT_ENCRYPTION_KEY (32-byte hex or base64) in your environment.',
    )
  }

  return { activeKeyId, keys }
}

export function isVaultEncryptionConfigured(): boolean {
  try {
    loadKeyRing()
    return true
  } catch {
    return false
  }
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.v === 'number' &&
    rec.v >= 1 &&
    typeof rec.kid === 'string' &&
    rec.kid.length > 0 &&
    rec.alg === VAULT_ENCRYPTION_ALGORITHM &&
    typeof rec.iv === 'string' &&
    typeof rec.tag === 'string' &&
    typeof rec.ct === 'string'
  )
}

export function encryptString(plaintext: string, aad?: string): EncryptedEnvelope {
  const { activeKeyId, keys } = loadKeyRing()
  const key = keys.get(activeKeyId)!
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(VAULT_ENCRYPTION_ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'))
  }
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    v: VAULT_ENCRYPTION_VERSION,
    kid: activeKeyId,
    alg: VAULT_ENCRYPTION_ALGORITHM,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: encrypted.toString('base64'),
  }
}

export function decryptString(envelope: unknown, aad?: string): string {
  if (!isEncryptedEnvelope(envelope)) {
    throw new VaultDecryptionError('Encrypted payload format is invalid or corrupted.')
  }
  const { keys } = loadKeyRing()
  const key = keys.get(envelope.kid)
  if (!key) {
    throw new VaultDecryptionError(`Encryption key "${envelope.kid}" is not available for decryption.`)
  }
  const iv = Buffer.from(envelope.iv, 'base64')
  const tag = Buffer.from(envelope.tag, 'base64')
  const ct = Buffer.from(envelope.ct, 'base64')
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new VaultDecryptionError('Encrypted payload IV or authentication tag length is invalid.')
  }
  try {
    const decipher = createDecipheriv(VAULT_ENCRYPTION_ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
    if (aad) {
      decipher.setAAD(Buffer.from(aad, 'utf8'))
    }
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(ct), decipher.final()])
    return decrypted.toString('utf8')
  } catch {
    throw new VaultDecryptionError('Unable to decrypt secret payload (authentication tag mismatch or wrong key).')
  }
}

export function encryptJson<T>(data: T, aad?: string): EncryptedEnvelope {
  return encryptString(JSON.stringify(data), aad)
}

export function decryptJson<T>(envelope: unknown, aad?: string): T {
  const raw = decryptString(envelope, aad)
  try {
    return JSON.parse(raw) as T
  } catch {
    throw new VaultDecryptionError('Decrypted payload is not valid JSON.')
  }
}
