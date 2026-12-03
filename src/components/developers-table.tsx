'use client'
import { useMemo, useState } from 'react'
import Link from 'next/link'
import type { DeveloperLifecycleStatus } from '@/lib/invitations'
import { formatDisplayDate } from '@/lib/dates'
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

const STATUS_OPTIONS: DeveloperLifecycleStatus[] = ['PENDING', 'ACTIVE', 'EXPIRED', 'CANCELLED', 'INACTIVE']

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

function formatDateCell(value: string | null): string {
  if (!value) return '—'
  return formatDisplayDate(value) || new Date(value).toLocaleDateString()
}

export function DevelopersTable({ rows }: { rows: DeveloperListItem[] }) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('')

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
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
  }, [rows, search, statusFilter])

  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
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
          {STATUS_OPTIONS.map(option => (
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
        <div className="p-10 text-center text-sm text-slate-500">
          {rows.length === 0 ? 'No developers invited yet.' : 'No developers match your current filter.'}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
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
            <tbody className="divide-y divide-slate-100">
              {filtered.map(dev => (
                <tr key={dev.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/developers/${dev.id}`}
                      className="font-semibold text-slate-900 hover:text-indigo-600"
                    >
                      {dev.full_name || 'Unnamed Developer'}
                    </Link>
                    <p className="muted text-xs">{dev.email}</p>
                  </td>
                  <td className="px-4 py-3 text-slate-600">{dev.job_title || '—'}</td>
                  <td className="px-4 py-3">
                    <span className={`badge ${developerStatusBadgeClass(dev.status)}`}>
                      {developerStatusLabel(dev.status)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-600">{formatDateCell(dev.invited_at)}</td>
                  <td className="px-4 py-3 text-slate-600">{formatDateCell(dev.expires_at)}</td>
                  <td className="px-4 py-3 text-slate-600">{formatDateCell(dev.accepted_at)}</td>
                  <td className="px-4 py-3 text-slate-600">{formatDateCell(dev.last_sign_in_at)}</td>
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
                        className="font-semibold text-indigo-600 hover:underline text-xs"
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
