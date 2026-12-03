import { z } from 'zod'

const optText = z.string().nullish().transform(v => (v == null ? undefined : v))
const optUrl = z.union([z.url(), z.literal('')]).nullish().transform(v => (v == null ? '' : v))
const optDate = z.union([z.iso.date(), z.literal('')]).nullish().transform(v => (v == null ? '' : v))

export const schemas = {
  clients: z.object({
    name: z.string().min(2),
    company_name: z.string().min(2),
    email: z.email(),
    phone: optText,
    address: optText,
    website: optUrl,
    notes: optText,
    status: z.enum(['ACTIVE', 'ARCHIVED']),
  }),
  projects: z.object({
    name: z.string().min(2),
    code: z.string().min(2),
    client_id: z.string().uuid(),
    description: optText,
    type: z.string().min(2),
    start_date: optDate,
    due_date: optDate,
    status: z.enum(['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED']),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
    notes: optText,
  }),
  tasks: z.object({
    title: z.string().min(3),
    description: z.string().min(5),
    project_id: z.string().uuid(),
    assigned_developer_ids: z.array(z.uuid()).nullish().transform(v => v ?? []),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
    status: z.enum(['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'CANCELLED']).default('BACKLOG'),
    start_date: optDate,
    deadline: optDate,
    estimated_hours: z.coerce.number().min(0).max(10000),
    requirements: optText,
  }),
  submissions: z.object({
    task_id: z.string().uuid(),
    title: z.string().min(3),
    description: z.string().min(5),
    work_date: z.iso.date(),
    hours: z.coerce.number().positive().max(24),
    notes: optText,
    github_url: optUrl,
    figma_url: optUrl,
    live_url: optUrl,
  }),
  completed_work: z.object({
    client_id: z.string().uuid(),
    project_id: z.string().uuid(),
    title: z.string().min(3),
    description: z.string().min(5),
    work_date: z.iso.date(),
    hours: z.coerce.number().positive().max(24),
    category: z.string().min(2),
    notes: optText,
    link_url: optUrl,
  }),
  time_entries: z.object({
    task_id: z.string().uuid(),
    work_date: z.iso.date(),
    started_at: z.string().min(1),
    ended_at: z.string().min(1),
    notes: z.string().min(2),
  })
    .refine(v => !Number.isNaN(new Date(v.started_at).getTime()) && !Number.isNaN(new Date(v.ended_at).getTime()), {
      message: 'Enter valid start and end times',
      path: ['ended_at'],
    })
    .refine(v => new Date(v.ended_at) > new Date(v.started_at), {
      message: 'End time must be after start time',
      path: ['ended_at'],
    })
    .refine(v => {
      const minutes = Math.round((new Date(v.ended_at).getTime() - new Date(v.started_at).getTime()) / 60000)
      return minutes >= 1 && minutes <= 1440
    }, {
      message: 'Time entry must be between 1 minute and 24 hours',
      path: ['ended_at'],
    }),
  reports: z.object({
    client_id: z.string().uuid(),
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Select a valid YYYY-MM reporting period'),
    notes: optText,
  }),
} as const

export type FormKind = keyof typeof schemas

export type FieldSpec = {
  name: string
  label: string
  type?: string
  required?: boolean
  options?: string[]
  placeholder?: string
  min?: number
  max?: number
  editOnly?: boolean
}

export const fields: Record<FormKind, FieldSpec[]> = {
  clients: [
    { name: 'name', label: 'Client name', required: true },
    { name: 'company_name', label: 'Company name', required: true },
    { name: 'email', label: 'Email', type: 'email', required: true },
    { name: 'phone', label: 'Phone' },
    { name: 'address', label: 'Address' },
    { name: 'website', label: 'Website', type: 'url', placeholder: 'https://example.com' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
    { name: 'status', label: 'Status', options: ['ACTIVE', 'ARCHIVED'] },
  ],
  projects: [
    { name: 'name', label: 'Project name', required: true },
    { name: 'code', label: 'Project code', required: true },
    { name: 'client_id', label: 'Client', type: 'select', required: true },
    { name: 'description', label: 'Description', type: 'textarea' },
    { name: 'type', label: 'Project type', required: true },
    { name: 'start_date', label: 'Start date', type: 'date' },
    { name: 'due_date', label: 'Expected completion', type: 'date' },
    { name: 'status', label: 'Status', options: ['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] },
    { name: 'priority', label: 'Priority', options: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ],
  tasks: [
    { name: 'title', label: 'Task title', required: true },
    { name: 'description', label: 'Description', type: 'textarea', required: true },
    { name: 'project_id', label: 'Project', type: 'select', required: true },
    { name: 'assigned_developer_ids', label: 'Assigned developers', type: 'multi-select' },
    { name: 'priority', label: 'Priority', options: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
    { name: 'status', label: 'Status', options: ['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'CANCELLED'], editOnly: true },
    { name: 'start_date', label: 'Start date', type: 'date' },
    { name: 'deadline', label: 'Deadline', type: 'date' },
    { name: 'estimated_hours', label: 'Estimated hours', type: 'number', min: 0, max: 10000 },
    { name: 'requirements', label: 'Requirements', type: 'textarea' },
  ],
  submissions: [
    { name: 'task_id', label: 'Assigned task', type: 'select', required: true },
    { name: 'title', label: 'Work summary', required: true },
    { name: 'description', label: 'Detailed description', type: 'textarea', required: true },
    { name: 'work_date', label: 'Work date', type: 'date', required: true },
    { name: 'hours', label: 'Actual hours', type: 'number', required: true, min: 0.01, max: 24 },
    { name: 'notes', label: 'Completion notes', type: 'textarea' },
    { name: 'github_url', label: 'GitHub URL', type: 'url', placeholder: 'https://github.com/...' },
    { name: 'figma_url', label: 'Figma URL', type: 'url', placeholder: 'https://figma.com/...' },
    { name: 'live_url', label: 'Live website URL', type: 'url', placeholder: 'https://...' },
  ],
  completed_work: [
    { name: 'client_id', label: 'Client', type: 'select', required: true },
    { name: 'project_id', label: 'Project', type: 'select', required: true },
    { name: 'title', label: 'Work title', required: true },
    { name: 'description', label: 'Work description', type: 'textarea', required: true },
    { name: 'work_date', label: 'Work date', type: 'date', required: true },
    { name: 'hours', label: 'Actual hours', type: 'number', required: true, min: 0.01, max: 24 },
    { name: 'category', label: 'Work category', required: true },
    { name: 'notes', label: 'Completion notes', type: 'textarea' },
    { name: 'link_url', label: 'Relevant URL', type: 'url', placeholder: 'https://...' },
  ],
  time_entries: [
    { name: 'task_id', label: 'Task', type: 'select', required: true },
    { name: 'work_date', label: 'Work date', type: 'date', required: true },
    { name: 'started_at', label: 'Started at', type: 'datetime-local', required: true },
    { name: 'ended_at', label: 'Ended at', type: 'datetime-local', required: true },
    { name: 'notes', label: 'Description', type: 'textarea', required: true },
  ],
  reports: [
    { name: 'client_id', label: 'Client', type: 'select', required: true },
    { name: 'period', label: 'Reporting month', type: 'month', required: true },
    { name: 'notes', label: 'Admin notes', type: 'textarea' },
  ],
}
