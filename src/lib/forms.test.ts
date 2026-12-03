import { describe, expect, it } from 'vitest'
import { schemas } from './forms'

describe('input validation', () => {
  it('rejects malformed client email', () => {
    expect(schemas.clients.safeParse({ name: 'Example', company_name: 'Example Ltd', email: 'bad', status: 'ACTIVE' }).success).toBe(false)
  })
  it('accepts nullable optional fields when editing records', () => {
    expect(
      schemas.clients.safeParse({
        name: 'Example',
        company_name: 'Example Ltd',
        email: 'ok@example.com',
        phone: null,
        address: null,
        website: null,
        notes: null,
        status: 'ACTIVE',
      }).success
    ).toBe(true)
    expect(
      schemas.tasks.safeParse({
        title: 'Build feature',
        description: 'Build the feature and test it',
        project_id: '22222222-2222-4222-8222-222222222222',
        priority: 'MEDIUM',
        status: 'ASSIGNED',
        deadline: null,
        estimated_hours: 4,
        requirements: null,
      }).success
    ).toBe(true)
  })
  it('rejects submission hours above a work day', () => {
    expect(
      schemas.submissions.safeParse({
        task_id: '22222222-2222-4222-8222-222222222222',
        title: 'Completed feature',
        description: 'Built and tested feature',
        work_date: '2026-12-02',
        hours: 25,
      }).success
    ).toBe(false)
  })
  it('rejects time entries ending before they start', () => {
    expect(
      schemas.time_entries.safeParse({
        task_id: '22222222-2222-4222-8222-222222222222',
        work_date: '2026-12-02',
        started_at: '2026-12-02T12:00',
        ended_at: '2026-12-02T11:00',
        notes: 'Implementation',
      }).success
    ).toBe(false)
  })
  it('rejects time entries exceeding 24 hours or under 1 minute', () => {
    expect(
      schemas.time_entries.safeParse({
        task_id: '22222222-2222-4222-8222-222222222222',
        work_date: '2026-12-02',
        started_at: '2026-12-02T09:00',
        ended_at: '2026-12-03T10:00',
        notes: 'Too long',
      }).success
    ).toBe(false)
    expect(
      schemas.time_entries.safeParse({
        task_id: '22222222-2222-4222-8222-222222222222',
        work_date: '2026-12-02',
        started_at: '2026-12-02T09:00:00',
        ended_at: '2026-12-02T09:00:20',
        notes: 'Too short',
      }).success
    ).toBe(false)
  })
  it('rejects invalid task assignees', () => {
    expect(
      schemas.tasks.safeParse({
        title: 'Build feature',
        description: 'Build the feature and test it',
        project_id: '22222222-2222-4222-8222-222222222222',
        assigned_developer_ids: ['not-a-user'],
        priority: 'MEDIUM',
        status: 'ASSIGNED',
        estimated_hours: 8,
      }).success
    ).toBe(false)
  })
  it('supports project notes, task start_date, and rejects invalid report months', () => {
    expect(
      schemas.projects.safeParse({
        name: 'Portal',
        code: 'PRJ-01',
        client_id: '22222222-2222-4222-8222-222222222222',
        type: 'Web App',
        status: 'ACTIVE',
        priority: 'HIGH',
        notes: 'Internal delivery notes',
      }).success
    ).toBe(true)

    expect(
      schemas.tasks.safeParse({
        title: 'Kickoff',
        description: 'Setup pipeline and baseline repo',
        project_id: '22222222-2222-4222-8222-222222222222',
        priority: 'MEDIUM',
        start_date: '2026-12-03',
        deadline: '2026-12-10',
        estimated_hours: 6,
      }).success
    ).toBe(true)

    expect(
      schemas.reports.safeParse({
        client_id: '22222222-2222-4222-8222-222222222222',
        period: '2026-13',
      }).success
    ).toBe(false)
  })
})
