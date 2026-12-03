import type { DeveloperLifecycleStatus } from '@/lib/invitations'

/**
 * Pure, side-effect-free presentation helpers for developer lifecycle statuses.
 *
 * This module intentionally has no "use client" directive so it can be imported
 * from both Server Components and Client Components.
 */

export const DEVELOPER_STATUS_OPTIONS: DeveloperLifecycleStatus[] = [
  'PENDING',
  'ACTIVE',
  'EXPIRED',
  'CANCELLED',
  'INACTIVE',
]

export function developerStatusBadgeClass(status: DeveloperLifecycleStatus): string {
  switch (status) {
    case 'ACTIVE':
      return '!bg-emerald-50 !text-emerald-700'
    case 'PENDING':
      return '!bg-amber-50 !text-amber-800'
    case 'EXPIRED':
      return '!bg-orange-50 !text-orange-800'
    case 'CANCELLED':
      return '!bg-slate-100 !text-slate-600'
    case 'INACTIVE':
      return '!bg-rose-50 !text-rose-700'
  }
}

export function developerStatusLabel(status: DeveloperLifecycleStatus): string {
  switch (status) {
    case 'ACTIVE':
      return 'Active'
    case 'PENDING':
      return 'Pending'
    case 'EXPIRED':
      return 'Expired'
    case 'CANCELLED':
      return 'Cancelled'
    case 'INACTIVE':
      return 'Inactive'
  }
}
