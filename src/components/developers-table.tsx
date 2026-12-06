'use client'
import { useDeferredValue, useMemo, useState } from 'react'
import Link from 'next/link'
import type { DeveloperLifecycleStatus } from '@/lib/invitations'
import { formatDisplayDate } from '@/lib/dates'
import {
  DEVELOPER_STATUS_OPTIONS,
  developerStatusBadgeClass,
  developerStatusLabel,
} from '@/lib/developer-status'
import { DeveloperInvitationActions } from './developer-invitation-actions'

export interface DeveloperListItem {
  id: string
  full_name: string
  email: string
  job_title: string | null
  status: DeveloperLifecycleStatus
  invited_at: string | null
  expires_at: string | null
  accepted_at: string | null
  last_sign_in_at: string | null
}

function formatDateCell(value: string | null): string {
  if (!value) return '—'
  return formatDisplayDate(value) || new Date(value).toLocaleDateString()
}

export function DevelopersTable({ rows }: { rows: DeveloperListItem[] }) {
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  const [statusFilter, setStatusFilter] = useState<string>('')

  const filtered = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase()
    return rows.filter(row => {
      if (statusFilter && row.status !== statusFilter) return false
      if (!query) return true
      return (
        row.full_name.toLowerCase().includes(query) ||
        row.email.toLowerCase().includes(query) ||
        (row.job_title || '').toLowerCase().includes(query) ||
        developerStatusLabel(row.status).toLowerCase().includes(query)
      )
    })
  }, [rows, deferredSearch, statusFilter])

  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-3 border-b border-border p-4">
        <input
          aria-label="Search Developers"
          className="input max-w-xs"
          placeholder="Search name, email, or role..."
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
        <select
          aria-label="Filter by invitation status"
          className="input max-w-[180px]"
          value={statusFilter}
          onChange={event => setStatusFilter(event.target.value)}
        >
          <option value="">All statuses</option>
          {DEVELOPER_STATUS_OPTIONS.map(option => (
            <option key={option} value={option}>
              {developerStatusLabel(option)}
            </option>
          ))}
        </select>
        <span className="muted ml-auto text-xs">
          {filtered.length} {filtered.length === 1 ? 'developer' : 'developers'}
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="p-10 text-center text-sm text-muted-foreground">
          {rows.length === 0 ? 'No developers invited yet.' : 'No developers match your current filter.'}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-3 font-semibold">Developer</th>
                <th className="px-4 py-3 font-semibold">Job title</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Invited</th>
                <th className="px-4 py-3 font-semibold">Expires</th>
                <th className="px-4 py-3 font-semibold">Accepted</th>
                <th className="px-4 py-3 font-semibold">Last login</th>
                <th className="px-4 py-3 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map(dev => (
                <tr key={dev.id} className="hover:bg-muted/70">
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/developers/${dev.id}`}
                      className="font-semibold text-foreground hover:text-primary"
                    >
                      {dev.full_name || 'Unnamed Developer'}
                    </Link>
                    <p className="muted text-xs">{dev.email}</p>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{dev.job_title || '—'}</td>
                  <td className="px-4 py-3">
                    <span className={`badge ${developerStatusBadgeClass(dev.status)}`}>
                      {developerStatusLabel(dev.status)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{formatDateCell(dev.invited_at)}</td>
                  <td className="px-4 py-3 text-muted-foreground">{formatDateCell(dev.expires_at)}</td>
                  <td className="px-4 py-3 text-muted-foreground">{formatDateCell(dev.accepted_at)}</td>
                  <td className="px-4 py-3 text-muted-foreground">{formatDateCell(dev.last_sign_in_at)}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <DeveloperInvitationActions
                        id={dev.id}
                        email={dev.email}
                        fullName={dev.full_name}
                        status={dev.status}
                        compact
                      />
                      <Link
                        href={`/admin/developers/${dev.id}`}
                        className="font-semibold text-primary hover:underline text-xs"
                      >
                        View
                      </Link>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
