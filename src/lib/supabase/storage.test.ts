import { describe, expect, it } from 'vitest'
import {
  buildAssetPath,
  buildWorkAttachmentPath,
  sanitizeStorageFileName,
  validateUploadFile,
  WORK_ATTACHMENTS_BUCKET,
  WORKSPACE_ASSETS_BUCKET,
} from './storage'

describe('storage file validation and path safety (unit tests)', () => {
  it('sanitizes path traversal and unsafe filename characters', () => {
    expect(sanitizeStorageFileName('../../etc/passwd')).toBe('passwd')
    expect(sanitizeStorageFileName('my screenshot (1).png')).toBe('my-screenshot-1-.png')
  })

  it('validates real PNG magic bytes for workspace-assets and rejects spoofed HTML/EXE', () => {
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
    expect(
      validateUploadFile({ name: 'logo.png', type: 'image/png', size: validPng.length }, validPng, WORKSPACE_ASSETS_BUCKET),
    ).toMatchObject({ ok: true, mime: 'image/png', ext: 'png' })

    const htmlPayload = new TextEncoder().encode('<script>alert(1)</script>')
    expect(
      validateUploadFile({ name: 'evil.png', type: 'image/png', size: htmlPayload.length }, htmlPayload, WORKSPACE_ASSETS_BUCKET),
    ).toMatchObject({ ok: false })

    expect(
      validateUploadFile({ name: 'doc.pdf', type: 'application/pdf', size: 10 }, new Uint8Array([0x25, 0x50, 0x44, 0x46]), WORKSPACE_ASSETS_BUCKET),
    ).toMatchObject({ ok: false })
  })

  it('rejects oversized uploads and empty files', () => {
    const validPdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
    expect(
      validateUploadFile({ name: 'report.pdf', type: 'application/pdf', size: 11 * 1024 * 1024 }, validPdf, WORK_ATTACHMENTS_BUCKET),
    ).toMatchObject({ ok: false })

    expect(
      validateUploadFile({ name: 'empty.txt', type: 'text/plain', size: 0 }, new Uint8Array(0), WORK_ATTACHMENTS_BUCKET),
    ).toMatchObject({ ok: false })
  })

  it('scopes attachment and asset storage paths under authorized folders', () => {
    const workPath = buildWorkAttachmentPath('dev-1', 'submissions', 'sub-1', 'proof.pdf')
    expect(workPath).toMatch(/^dev-1\/submissions\/sub-1\/[0-9a-f-]+-proof\.pdf$/)

    const avatarPath = buildAssetPath('avatar', 'user-1', 'png')
    expect(avatarPath).toMatch(/^avatars\/user-1\/[0-9a-f-]+\.png$/)

    const logoPath = buildAssetPath('logo', 'admin-1', 'png')
    expect(logoPath).toMatch(/^branding\/[0-9a-f-]+\.png$/)
  })
})
