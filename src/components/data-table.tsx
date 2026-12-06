'use client'
import { useDeferredValue, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type FilterFn,
  type SortingState,
} from '@tanstack/react-table'
import type { Entity } from '@/types/models'
import { titleCase } from '@/config/pages'
import { formatDisplayDate } from '@/lib/dates'
import { taskDisplayId } from '@/lib/task-id'
import { DeleteRecordAction, type DeletableKind } from '@/components/delete-record-action'

type Props = { rows: Entity[]; columns: string[]; hrefBase?: string; statuses?: string[]; title?: string }

function buildRowSearchText(row: Entity): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(row)) {
    if (value == null) continue
    const str = String(value)
    parts.push(str.toLowerCase())
    if (key === 'status' || key === 'priority') {
      parts.push(titleCase(str).toLowerCase())
    }
  }
  return parts.join('\u0000')
}

export function DataTable({ rows, columns, hrefBase, statuses = [], title }: Props) {
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  const [status, setStatus] = useState('')
  const [sorting, setSorting] = useState<SortingState>([])
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set())
  const deleteKind: DeletableKind | null = hrefBase === '/admin/clients' ? 'clients' : hrefBase === '/admin/projects' ? 'projects' : null

  const searchIndex = useMemo(() => {
    const map = new WeakMap<Entity, string>()
    for (const row of rows) {
      map.set(row, buildRowSearchText(row))
    }
    return map
  }, [rows])

  const matchRow = useMemo<FilterFn<Entity>>(
    () => (row, _columnId, filterValue) => {
      const query = String(filterValue || '').trim().toLowerCase()
      if (!query) return true
      const indexed = searchIndex.get(row.original)
      if (indexed !== undefined) return indexed.includes(query)
      return buildRowSearchText(row.original).includes(query)
    },
    [searchIndex],
  )

  const definitions = useMemo<ColumnDef<Entity>[]>(
    () => [
      ...columns.map(
        column =>
          ({
            id: column,
            accessorFn: (row: Entity) => row[column],
            header: () => titleCase(column),
            cell: ({ getValue }: { getValue: () => unknown }) => {
              const value = getValue()
              if (column === 'id' && (hrefBase === '/admin/tasks' || hrefBase === '/developer/my-tasks')) {
                return <span title={String(value)}>{taskDisplayId(String(value))}</span>
              }
              if (column === 'status' || column === 'priority') {
                return (
                  <span
                    className={`badge ${
                      value === 'URGENT' || value === 'REJECTED' || value === 'INACTIVE'
                        ? '!bg-destructive !text-destructive-foreground'
                        : value === 'APPROVED' || value === 'ACTIVE' || value === 'COMPLETED'
                          ? '!bg-success !text-success-foreground'
                          : value === 'REVISION_REQUIRED' || value === 'ON_HOLD' || value === 'PENDING'
                            ? '!bg-warning !text-warning-foreground'
                            : value === 'EXPIRED'
                              ? '!bg-warning !text-warning-foreground'
                              : value === 'CANCELLED'
                                ? '!bg-muted !text-muted-foreground'
                                : ''
                    }`}
                  >
                    {value ? titleCase(String(value)) : '—'}
                  </span>
                )
              }
              if (column === 'progress') {
                return value == null ? '—' : `${value}%`
              }
              const formattedDate = formatDisplayDate(value)
              if (formattedDate) return formattedDate
              return value == null || value === '' ? '—' : String(value)
            },
          }) as ColumnDef<Entity>
      ),
      ...(hrefBase
        ? [
            {
              id: 'open',
              enableSorting: false,
              header: () => <span className="sr-only">Open</span>,
              cell: ({ row }: { row: { original: Entity } }) => (
                <Link className="font-semibold text-primary hover:underline" href={`${hrefBase}/${row.original.id}`}>
                  View
                </Link>
              ),
            } as ColumnDef<Entity>,
          ]
        : []),
      ...(deleteKind ? [{
        id: 'delete', enableSorting: false,
        header: () => <span className="sr-only">Delete</span>,
        cell: ({ row }: { row: { original: Entity } }) => (
          <DeleteRecordAction kind={deleteKind} ids={[row.original.id]} names={[String(row.original.name || row.original.title || row.original.id)]} compact onDeleted={ids => setDeletedIds(current => new Set([...current, ...ids]))} />
        ),
      } as ColumnDef<Entity>] : []),
    ],
    [columns, hrefBase, deleteKind]
  )

  const filtered = useMemo(() => rows.filter(row => !deletedIds.has(row.id) && (!status || row.status === status)), [rows, status, deletedIds])

  // TanStack Table manages its own memoization; React Compiler skips this hook.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: filtered,
    columns: definitions,
    state: { globalFilter: deferredSearch, sorting },
    globalFilterFn: matchRow,
    onGlobalFilterChange: setSearch,
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 10 } },
  })

  const count = table.getFilteredRowModel().rows.length
  const page = table.getState().pagination.pageIndex

  return (
    <div className="card">
      <div className="flex flex-wrap gap-3 border-b border-border p-4">
        <input
          aria-label={`Search ${title || 'records'}`}
          className="input max-w-xs"
          placeholder="Search records…"
          value={search}
          onChange={event => {
            setSearch(event.target.value)
            table.setPageIndex(0)
          }}
        />
        {statuses.length > 1 && (
          <select
            aria-label="Filter by status"
            className="input max-w-56"
            value={status}
            onChange={event => {
              setStatus(event.target.value)
              table.setPageIndex(0)
            }}
          >
            <option value="">All statuses</option>
            {statuses.map(item => (
              <option key={item} value={item}>
                {titleCase(item)}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            {table.getHeaderGroups().map(group => (
              <tr key={group.id}>
                {group.headers.map(header => {
                  const sorted = header.column.getIsSorted()
                  return (
                    <th
                      key={header.id}
                      aria-sort={
                        header.column.getCanSort()
                          ? sorted === 'asc'
                            ? 'ascending'
                            : sorted === 'desc'
                              ? 'descending'
                              : 'none'
                          : undefined
                      }
                    >
                      {header.column.getCanSort() ? (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-left"
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sorted === 'asc' ? ' ↑' : sorted === 'desc' ? ' ↓' : ''}
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </th>
                  )
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map(row => (
              <tr key={row.id}>
                {row.getVisibleCells().map(cell => (
                  <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {count === 0 && (
          <div className="p-12 text-center text-sm text-muted-foreground">
            {rows.length === 0 ? 'No records yet.' : 'No matching records found. Try another search or filter.'}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between border-t border-border p-4 text-sm text-muted-foreground">
        <span>
          {count === 0 ? 0 : page * 10 + 1}–{Math.min((page + 1) * 10, count)} of {count}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn btn-secondary disabled:opacity-40"
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
          >
            Previous
          </button>
          <button
            type="button"
            className="btn btn-secondary disabled:opacity-40"
            disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}
          >
            Next
          </button>
        </div>
      </div>
    </div>
  )
}
