import { initialsOf, type TaskAssignee } from '@/lib/project-assignments'

const palette = [
  'bg-secondary text-primary',
  'bg-success text-success-foreground',
  'bg-warning text-warning-foreground',
  'bg-accent text-accent-foreground',
  'bg-destructive text-destructive-foreground',
  'bg-muted text-muted-foreground',
]

function colorFor(id: string) {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return palette[hash % palette.length]
}

/** Stacked initials avatars (optionally with names) for task assignees. */
export function AssigneeAvatars({
  assignees,
  showNames = false,
  max = 4,
  emptyLabel = 'Unassigned',
}: {
  assignees: TaskAssignee[]
  showNames?: boolean
  max?: number
  emptyLabel?: string
}) {
  if (assignees.length === 0) return <span className="muted text-xs">{emptyLabel}</span>
  const shown = assignees.slice(0, max)
  const hidden = assignees.length - shown.length
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label={`Assignees: ${assignees.map(a => a.name).join(', ')}`}>
      <div className="flex -space-x-1.5">
        {shown.map(assignee => (
          <span
            key={assignee.id}
            title={assignee.name}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-card text-[10px] font-bold ${colorFor(assignee.id)}`}
          >
            {initialsOf(assignee.name)}
          </span>
        ))}
        {hidden > 0 && (
          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border-2 border-card bg-muted px-1 text-[10px] font-bold text-muted-foreground">
            +{hidden}
          </span>
        )}
      </div>
      {showNames && <span className="text-xs text-secondary-foreground">{assignees.map(a => a.name).join(', ')}</span>}
    </div>
  )
}
