import { describe, expect, it } from 'vitest'
import { flatten, selections } from './repository'
import { formatDisplayDate, safeExternalUrl } from './dates'

describe('repository flattening and safe formatting', () => {
  it('flattens task joins without leaking raw nested objects', () => {
    const flattened = flatten('tasks', {
      id: 'task-1',
      title: 'Build UI',
      projects: { name: 'Website redesign', clients: { name: 'Northstar Studio' } },
      task_assignments: [{ profiles: { full_name: 'Ayesha Rahman' } }],
    })
    expect(flattened.project_name).toBe('Website redesign')
    expect(flattened.client_name).toBe('Northstar Studio')
    expect(flattened.assignee_name).toBe('Ayesha Rahman')
    expect('projects' in flattened).toBe(false)
    expect('task_assignments' in flattened).toBe(false)
  })

  it('disambiguates multi-FK profiles embeds on submissions and completed_work', () => {
    expect(selections.submissions).toContain('profiles!submissions_developer_id_fkey(full_name)')
    expect(selections.completed_work).toContain('profiles!completed_work_developer_id_fkey(full_name)')

    const submission = flatten('submissions', {
      id: 'sub-1',
      title: 'Auth refactor',
      profiles: { full_name: 'Ayesha Rahman' },
      tasks: { title: 'Login flow' },
    })
    expect(submission.developer_name).toBe('Ayesha Rahman')
    expect(submission.task_title).toBe('Login flow')
    expect('profiles' in submission).toBe(false)

    const completed = flatten('completed_work', {
      id: 'cw-1',
      title: 'Hotfix',
      profiles: { full_name: 'Tariq Hasan' },
      projects: { name: 'Core API' },
      clients: { name: 'Northstar Studio' },
    })
    expect(completed.developer_name).toBe('Tariq Hasan')
    expect(completed.project_name).toBe('Core API')
    expect(completed.client_name).toBe('Northstar Studio')
    expect('profiles' in completed).toBe(false)
  })

  it('derives title and status on report rows', () => {
    const flattened = flatten('reports', {
      id: 'rep-1',
      period: '2026-11',
      version: 2,
      clients: { name: 'Meridian Health' },
    })
    expect(flattened.client_name).toBe('Meridian Health')
    expect(flattened.title).toBe('2026-11 · Meridian Health')
    expect(flattened.status).toBe('GENERATED')
    expect('clients' in flattened).toBe(false)
  })

  it('allows only http and https external URLs', () => {
    expect(safeExternalUrl('https://github.com/org/repo')).toBe('https://github.com/org/repo')
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull()
    expect(safeExternalUrl('not-a-url')).toBeNull()
  })

  it('formats ISO dates cleanly', () => {
    expect(formatDisplayDate('2026-12-03')).toBe('Dec 3, 2026')
    expect(formatDisplayDate('not-a-date')).toBeNull()
  })
})
