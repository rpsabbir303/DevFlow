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
      return '!bg-success !text-success-foreground'
    case 'PENDING':
      return '!bg-warning !text-warning-foreground'
    case 'EXPIRED':
      return '!bg-warning !text-warning-foreground'
    case 'CANCELLED':
      return '!bg-muted !text-muted-foreground'
    case 'INACTIVE':
      return '!bg-destructive !text-destructive-foreground'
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
