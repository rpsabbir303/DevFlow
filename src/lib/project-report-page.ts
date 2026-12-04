import type { SupabaseClient } from '@supabase/supabase-js'
import { buildProjectReportPayload, type ProjectReportData } from './project-report-server'

export async function loadProjectReportDataForPage(
  db: SupabaseClient,
  projectId: string,
): Promise<ProjectReportData | null> {
  const result = await buildProjectReportPayload(db, projectId, '', { includeCompany: false })
  if (result.error || result.notFound || !result.data) return null
  return result.data
}
