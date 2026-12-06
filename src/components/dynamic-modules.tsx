'use client'
import dynamic from 'next/dynamic'

function ChartsSkeleton() {
  return (
    <div className="mb-7 grid gap-5 xl:grid-cols-3" aria-hidden="true">
      <div className="card h-[310px] animate-pulse bg-muted/70 p-5" />
      <div className="card h-[310px] animate-pulse bg-muted/70 p-5" />
      <div className="card h-[310px] animate-pulse bg-muted/70 p-5" />
    </div>
  )
}

export const LazyDashboardCharts = dynamic(
  () => import('./dashboard-charts').then(m => m.DashboardCharts),
  { ssr: false, loading: () => <ChartsSkeleton /> },
)

export const LazyDataTable = dynamic(() => import('./data-table').then(m => m.DataTable))
export const LazyTaskBoard = dynamic(() => import('./task-board').then(m => m.TaskBoard))
export const LazyTaskListTable = dynamic(() => import('./task-list-table').then(m => m.TaskListTable))
export const LazyRecordForm = dynamic(() => import('./record-form').then(m => m.RecordForm))
export const LazyWorkTimer = dynamic(() => import('./work-timer').then(m => m.WorkTimer))
export const LazyReportForm = dynamic(() => import('./report-form').then(m => m.ReportForm))
export const LazyProjectReportPanel = dynamic(
  () => import('./project-report-panel').then(m => m.ProjectReportPanel),
)
export const LazyProjectVault = dynamic(() => import('./vault/project-vault').then(m => m.ProjectVault))
export const ProjectTeamManager = dynamic(
  () => import('./project-team-manager').then(m => m.ProjectTeamManager),
)
export const LazyProjectTeamManager = ProjectTeamManager
export const LazyDevelopersTable = dynamic(() => import('./developers-table').then(m => m.DevelopersTable))
export const LazyDeveloperInvite = dynamic(() => import('./developer-invite').then(m => m.DeveloperInvite))
export const LazyDeveloperProfileEditor = dynamic(
  () => import('./developer-profile-editor').then(m => m.DeveloperProfileEditor),
)
export const DeveloperProjectAssignments = dynamic(
  () => import('./developer-project-assignments').then(m => m.DeveloperProjectAssignments),
)
export const LazyDeveloperProjectAssignments = DeveloperProjectAssignments
export const LazyCompanySettingsForm = dynamic(
  () => import('./company-settings-form').then(m => m.CompanySettingsForm),
)
export const LazyProfileSettingsForm = dynamic(
  () => import('./profile-settings-form').then(m => m.ProfileSettingsForm),
)
export const LazyNotificationList = dynamic(() => import('./notification-list').then(m => m.NotificationList))
export const TaskAssigneesManager = dynamic(
  () => import('./task-assignees-manager').then(m => m.TaskAssigneesManager),
)
export const LazyTaskAssigneesManager = TaskAssigneesManager
export const LazyEvidenceAttachments = dynamic(
  () => import('./evidence-attachments').then(m => m.EvidenceAttachments),
)
export const LazyDeveloperInvitationActions = dynamic(
  () => import('./developer-invitation-actions').then(m => m.DeveloperInvitationActions),
)
export const LazyVerificationActions = dynamic(
  () => import('./verification-actions').then(m => m.VerificationActions),
)
export const LazyTaskStatusControl = dynamic(
  () => import('./task-status-control').then(m => m.TaskStatusControl),
)
export const LazyArchiveClient = dynamic(
  () => import('./archive-client').then(m => m.ArchiveClient),
)
export const LazyArchiveProject = dynamic(
  () => import('./archive-project').then(m => m.ArchiveProject),
)
export const LazyDeleteRecordAction = dynamic(
  () => import('./delete-record-action').then(m => m.DeleteRecordAction),
)
