'use client'
import { useMemo, useState, type ReactNode } from 'react'
import { LoaderCircle, Search } from 'lucide-react'
import { matchesSearch } from '@/lib/project-assignments'

export type SelectableItem = {
  id: string
  title: string
  subtitle?: string | null
  meta?: string | null
  badge?: string | null
  /** Additional text matched by the search box. */
  searchText?: string
  disabled?: boolean
}

type Props = {
  items: SelectableItem[]
  selected: readonly string[]
  onChange: (next: string[]) => void
  loading?: boolean
  disabled?: boolean
  searchLabel: string
  searchPlaceholder: string
  emptyMessage: ReactNode
  noMatchMessage?: string
  maxHeightClass?: string
}

/** Searchable checkbox list with multi-select, shared by every assignment screen. */
export function SearchableMultiSelect({
  items,
  selected,
  onChange,
  loading = false,
  disabled = false,
  searchLabel,
  searchPlaceholder,
  emptyMessage,
  noMatchMessage = 'No results match your search.',
  maxHeightClass = 'max-h-72',
}: Props) {
  const [query, setQuery] = useState('')
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const visible = useMemo(
    () => items.filter(item => matchesSearch(query, item.title, item.subtitle, item.meta, item.searchText)),
    [items, query],
  )

  function toggle(id: string) {
    if (disabled) return
    onChange(selectedSet.has(id) ? selected.filter(value => value !== id) : [...selected, id])
  }

  if (loading) {
    return (
      <p className="muted flex items-center gap-2 text-sm" role="status">
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading...
      </p>
    )
  }

  if (items.length === 0) {
    return <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">{emptyMessage}</div>
  }

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          className="input !pl-9"
          aria-label={searchLabel}
          placeholder={searchPlaceholder}
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
      </div>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {selected.length} selected of {items.length}
        </span>
        {selected.length > 0 && !disabled && (
          <button type="button" className="font-semibold text-primary hover:underline" onClick={() => onChange([])}>
            Clear selection
          </button>
        )}
      </div>
      {visible.length === 0 ? (
        <p className="muted py-4 text-center text-sm">{noMatchMessage}</p>
      ) : (
        <ul className={`${maxHeightClass} divide-y divide-border overflow-y-auto rounded-lg border border-border`}>
          {visible.map(item => {
            const checked = selectedSet.has(item.id)
            const inputId = `select-${item.id}`
            return (
              <li key={item.id}>
                <label
                  htmlFor={inputId}
                  className={`flex cursor-pointer items-start gap-3 p-3 text-sm hover:bg-muted ${
                    checked ? 'bg-secondary/60' : ''
                  } ${item.disabled || disabled ? 'cursor-not-allowed opacity-60' : ''}`}
                >
                  <input
                    id={inputId}
                    type="checkbox"
                    className="mt-1 h-4 w-4 rounded border-border"
                    checked={checked}
                    disabled={item.disabled || disabled}
                    onChange={() => toggle(item.id)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-foreground">{item.title}</span>
                    {item.subtitle && <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>}
                    {item.meta && <span className="block truncate text-xs text-muted-foreground">{item.meta}</span>}
                  </span>
                  {item.badge && <span className="badge shrink-0">{item.badge}</span>}
                </label>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
