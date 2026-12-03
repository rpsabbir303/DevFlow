import type { Collection } from '@/types/models'

export type PageSpec = {
  title: string
  description: string
  collection?: Collection
  columns?: string[]
  create?: boolean
  statuses?: string[]
}

export const adminPages: Record<string, PageSpec> = {
  dashboard: { title: 'Overview', description: 'A clear view of your agency operations.' },
  clients: {
    title: 'Clients',
    description: 'Manage client relationships and accounts.',
    collection: 'clients',
    columns: ['name', 'company_name', 'email', 'status', 'created_at'],
    create: true,
    statuses: ['ACTIVE', 'ARCHIVED'],
  },
  projects: {
    title: 'Projects',
    description: 'Track delivery across every client engagement.',
    collection: 'projects',
    columns: ['name', 'code', 'client_name', 'type', 'status', 'progress'],
    create: true,
    statuses: ['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'],
  },
  developers: {
    title: 'Developers',
    description: 'Manage your team, invitations, and account lifecycle.',
    collection: 'profiles',
    columns: ['full_name', 'email', 'job_title', 'status'],
    create: true,
    statuses: ['PENDING', 'ACTIVE', 'EXPIRED', 'CANCELLED', 'INACTIVE'],
  },
  tasks: {
    title: 'Tasks',
    description: 'Plan, assign, and review delivery work.',
    collection: 'tasks',
    columns: ['id', 'title', 'project_name', 'assignee_name', 'priority', 'status', 'deadline'],
    create: true,
    statuses: ['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'CANCELLED'],
  },
  'task-board': {
    title: 'Task board',
    description: 'Follow work through its delivery lifecycle.',
    collection: 'tasks',
  },
  verifications: {
    title: 'Verification center',
    description: 'Review submitted and self-reported work.',
    collection: 'submissions',
    columns: ['id', 'title', 'developer_name', 'work_date', 'hours', 'status'],
    statuses: ['PENDING_VERIFICATION', 'APPROVED', 'REVISION_REQUIRED', 'REJECTED'],
  },
  'work-history': {
    title: 'Verified work history',
    description: 'Approved work eligible for reporting.',
    collection: 'submissions',
    columns: ['title', 'developer_name', 'work_date', 'hours', 'status'],
    statuses: ['APPROVED'],
  },
  reports: {
    title: 'Monthly reports',
    description: 'Generate and manage immutable client reports.',
    collection: 'reports',
    columns: ['title', 'client_name', 'period', 'version', 'status', 'created_at'],
    create: true,
  },
  analytics: {
    title: 'Analytics',
    description: 'Understand workload and delivery performance.',
  },
  notifications: {
    title: 'Notifications',
    description: 'Updates and activity requiring attention.',
    collection: 'notifications',
    columns: ['title', 'message', 'created_at', 'read_at'],
  },
  'activity-logs': {
    title: 'Activity logs',
    description: 'A read-only record of system actions.',
    collection: 'activity_logs',
    columns: ['actor_name', 'action', 'entity_type', 'entity_id', 'created_at'],
  },
  settings: {
    title: 'Settings',
    description: 'Manage company details and your account.',
  },
}

export const developerPages: Record<string, PageSpec> = {
  dashboard: { title: 'My overview', description: 'Your assigned projects, tasks, deadlines, and recent work.' },
  projects: {
    title: 'My projects',
    description: 'Open your assigned projects to manage tasks, team, files, vault, reports, and activity.',
    collection: 'projects',
    columns: ['name', 'code', 'client_name', 'type', 'status', 'progress'],
    statuses: ['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED'],
  },
  'my-tasks': {
    title: 'Project tasks',
    description: 'Create, edit, and track tasks across your assigned projects.',
    collection: 'tasks',
    columns: ['id', 'title', 'project_name', 'assignee_name', 'priority', 'status', 'deadline'],
    create: true,
    statuses: ['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED', 'APPROVED'],
  },
  'task-board': {
    title: 'Task board',
    description: 'Track and move tasks across your assigned projects.',
    collection: 'tasks',
  },
  'submit-work': { title: 'Submit work', description: 'Send assigned work for review.' },
  'add-completed-work': { title: 'Add completed work', description: 'Report work without a prior assignment.' },
  'my-submissions': {
    title: 'My submissions',
    description: 'Track review decisions and revisions.',
    collection: 'submissions',
    columns: ['title', 'work_date', 'hours', 'status', 'review_feedback'],
    statuses: ['PENDING_VERIFICATION', 'APPROVED', 'REVISION_REQUIRED', 'REJECTED'],
  },
  'time-tracking': {
    title: 'Time tracking',
    description: 'Record and review your work hours.',
    collection: 'time_entries',
    columns: ['task_title', 'project_name', 'work_date', 'duration_minutes', 'source', 'notes'],
  },
  revisions: {
    title: 'Revision requests',
    description: 'Work requiring changes before approval.',
    collection: 'submissions',
    columns: ['title', 'work_date', 'hours', 'status', 'review_feedback'],
    statuses: ['REVISION_REQUIRED'],
  },
  notifications: {
    title: 'Notifications',
    description: 'Updates about your assigned work.',
    collection: 'notifications',
    columns: ['title', 'message', 'created_at', 'read_at'],
  },
  profile: { title: 'My profile', description: 'Your account and personal details.' },
}

export const labels: Record<string, string> = {
  name: 'Name',
  company_name: 'Company',
  full_name: 'Full name',
  job_title: 'Job title',
  client_name: 'Client',
  project_name: 'Project',
  assignee_name: 'Assignee',
  task_title: 'Task',
  created_at: 'Created',
  read_at: 'Read',
  reviewed_at: 'Reviewed',
  work_date: 'Work date',
  start_date: 'Start date',
  joined_on: 'Joined on',
  duration_minutes: 'Minutes',
  estimated_hours: 'Estimated hours',
  actual_hours: 'Actual hours',
  due_date: 'Due date',
  entity_type: 'Entity',
  entity_id: 'Entity ID',
  review_feedback: 'Review feedback',
  github_url: 'GitHub URL',
  figma_url: 'Figma URL',
  live_url: 'Live URL',
  link_url: 'Relevant URL',
  report_title: 'Report title',
  report_footer: 'Report footer',
  default_report_notes: 'Default report notes',
}

export const titleCase = (s: string) =>
  labels[s] || s.replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase())
