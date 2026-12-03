import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`REDIRECT:${path}`)
  }),
  server: vi.fn(),
}))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('./supabase/server', () => ({ supabaseServer: mocks.server }))
import { currentAuthState, currentUser, requireRole } from './auth'

describe('server role protection', () => {
  beforeEach(() => {
    mocks.redirect.mockClear()
    mocks.server.mockReset()
  })
  it('sends signed-out users to login', async () => {
    mocks.server.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: null } }) } })
    await expect(requireRole('ADMIN')).rejects.toThrow('REDIRECT:/login')
  })
  it('blocks a developer from admin pages', async () => {
    mocks.server.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: 'dev-1', email: 'dev@example.com' } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({ single: async () => ({ data: { id: 'dev-1', full_name: 'Dev', role: 'DEVELOPER', status: 'ACTIVE' } }) }),
        }),
      }),
    })
    await expect(requireRole('ADMIN')).rejects.toThrow('REDIRECT:/unauthorized')
  })
  it('blocks inactive accounts', async () => {
    mocks.server.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: 'dev-2', email: 'inactive@example.com' } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({ single: async () => ({ data: { id: 'dev-2', full_name: 'Inactive', role: 'DEVELOPER', status: 'INACTIVE' } }) }),
        }),
      }),
    })
    await expect(requireRole('DEVELOPER')).rejects.toThrow('REDIRECT:/login')
  })
  it('allows the matching role', async () => {
    mocks.server.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: 'admin-1', email: 'admin@example.com' } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({ single: async () => ({ data: { id: 'admin-1', full_name: 'Admin', role: 'ADMIN', status: 'ACTIVE' } }) }),
        }),
      }),
    })
    await expect(requireRole('ADMIN')).resolves.toMatchObject({ id: 'admin-1', role: 'ADMIN' })
  })
  it('surfaces profile permission errors while still denying access', async () => {
    mocks.server.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: 'admin-1', email: 'admin@example.com' } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: null,
              error: { code: '42501', message: 'permission denied for table profiles' },
            }),
          }),
        }),
      }),
    })
    await expect(currentAuthState()).resolves.toMatchObject({
      status: 'profile_error',
      code: '42501',
      message: 'permission denied for table profiles',
    })
    await expect(currentUser()).resolves.toBeNull()
    await expect(requireRole('ADMIN')).rejects.toThrow('REDIRECT:/login')
  })
  it('reports missing profiles separately from signed-out users', async () => {
    mocks.server.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: 'user-1', email: 'user@example.com' } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({ single: async () => ({ data: null, error: { code: 'PGRST116', message: '0 rows' } }) }),
        }),
      }),
    })
    await expect(currentAuthState()).resolves.toEqual({ status: 'profile_missing', user: null })
  })
})
