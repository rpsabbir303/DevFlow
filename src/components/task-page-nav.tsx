import Link from 'next/link'

export function TaskPageNav({ base, page, total, size }: { base: string; page: number; total: number; size: number }) {
  if (total <= size) return null
  const pages = Math.ceil(total / size)
  return (
    <nav aria-label="Task pages" className="mt-4 flex items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">Page {page} of {pages} · {total} tasks</span>
      <div className="flex gap-2">
        {page > 1 && <Link className="btn btn-secondary" href={`${base}${base.includes('?') ? '&' : '?'}page=${page - 1}`}>Previous</Link>}
        {page < pages && <Link className="btn btn-secondary" href={`${base}${base.includes('?') ? '&' : '?'}page=${page + 1}`}>Next</Link>}
      </div>
    </nav>
  )
}
