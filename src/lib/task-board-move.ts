const developerStates = new Set(['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED'])

export function beginTaskMove(
  pending: Set<string>,
  role: 'ADMIN' | 'DEVELOPER',
  taskId: string,
  currentStatus: string,
  nextStatus: string,
): 'started' | 'unchanged' | 'pending' | 'forbidden' {
  if (currentStatus === nextStatus) return 'unchanged'
  if (pending.has(taskId)) return 'pending'
  if (role === 'DEVELOPER' && (!developerStates.has(currentStatus) || !developerStates.has(nextStatus))) return 'forbidden'
  pending.add(taskId)
  return 'started'
}
