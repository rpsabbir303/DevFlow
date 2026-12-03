import { describe, expect, it } from 'vitest'
import { normalizeSupabaseUrl } from './project-url'

describe('Supabase project URL', () => {
  it('keeps a bare project origin', () => {
    expect(normalizeSupabaseUrl('https://example.supabase.co')).toBe('https://example.supabase.co')
  })

  it('removes the Data API path that makes auth requests invalid', () => {
    expect(normalizeSupabaseUrl('https://example.supabase.co/rest/v1/')).toBe('https://example.supabase.co')
  })

  it('rejects an unexpected path instead of sending it to Supabase', () => {
    expect(() => normalizeSupabaseUrl('https://example.supabase.co/dashboard/project')).toThrow(/Project URL only/)
  })
})
