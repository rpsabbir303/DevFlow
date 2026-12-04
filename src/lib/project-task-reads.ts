export function needsProjectTasks(role: 'ADMIN' | 'DEVELOPER', tab: string): boolean {
  return role === 'ADMIN'
    ? tab === 'overview' || tab === 'tasks' || tab === 'board'
    : tab !== 'vault' && tab !== 'reports'
}

export function needsProjectMembers(tab: string): boolean {
  return tab === 'overview' || tab === 'team'
}
