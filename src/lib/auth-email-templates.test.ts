import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildResetPasswordUrl, resolveBrowserOrigin } from './site-url'

const read = (name: string) => readFileSync(join(process.cwd(), 'supabase', 'templates', name), 'utf8')

describe('Supabase Auth email templates', () => {
  it('uses the Auth invitation link and developer metadata in a branded activation email', () => {
    const template = read('invite.html')
    expect(template).toContain('Welcome to DevFlow!')
    expect(template).toContain('Activate My Account')
    expect(template).toContain('{{ .Data.full_name }}')
    expect(template).toContain('{{ .Email }}')
    expect(template).toContain('Developer</p>')
    expect(template).toContain('Workspace</p>')
    expect(template).toContain('expires automatically')
    expect(template.match(/href="{{ \.ConfirmationURL }}"/g)).toHaveLength(3)
    expect(template).toContain('<!--[if mso]>')
    expect(template).toContain('max-width:600px')
  })

  it('uses the recovery link and distinguishes a normal reset from an invitation resend', () => {
    const template = read('recovery.html')
    expect(template).toContain('We received a request to reset the password')
    expect(template).toContain('Reset Password')
    expect(template).toContain("Didn't request this?")
    expect(template).toContain('{{ if .Data.activation_email }}')
    expect(template).toContain('Your DevFlow invitation is ready')
    expect(template).toContain('expires automatically')
    expect(template.match(/href="{{ \.ConfirmationURL }}"/g)).toHaveLength(3)
    expect(template).toContain('<!--[if mso]>')
    expect(buildResetPasswordUrl(resolveBrowserOrigin('https://devflow.example.com'))).toBe('https://devflow.example.com/reset-password')
  })

  it('registers both templates for Supabase Auth and leaves token delivery to Auth', () => {
    const config = readFileSync(join(process.cwd(), 'supabase', 'config.toml'), 'utf8')
    expect(config).toContain('[auth.email.template.invite]')
    expect(config).toContain('content_path = "./supabase/templates/invite.html"')
    expect(config).toContain('[auth.email.template.recovery]')
    expect(config).toContain('content_path = "./supabase/templates/recovery.html"')
    expect(config).toContain('subject = "{{ if .Data.activation_email }}Activate your DevFlow account{{ else }}Reset your DevFlow password{{ end }}"')
    for (const template of [read('invite.html'), read('recovery.html')]) {
      expect(template).not.toContain('{{ .Token }}')
      expect(template).not.toContain('{{ .TokenHash }}')
      expect(template).not.toContain('SMTP_PASSWORD')
    }
  })
})
