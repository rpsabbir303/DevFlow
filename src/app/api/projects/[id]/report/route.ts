import { NextRequest, NextResponse } from 'next/server'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { authorizeProjectVault } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { WORKSPACE_ASSETS_BUCKET } from '@/lib/supabase/storage'

interface WorkRow {
  id: string
  source: 'submission' | 'completed_work'
  title: string
  description: string
  developer: string
  work_date: string
  hours: number
  status: string
}

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const periodParam = request.nextUrl.searchParams.get('period')?.trim() || ''
  if (periodParam && !PERIOD_RE.test(periodParam)) {
    return NextResponse.json({ error: 'Invalid period format. Expected YYYY-MM.' }, { status: 400 })
  }
  const format = request.nextUrl.searchParams.get('format')?.trim().toLowerCase() || 'json'

  const { db } = auth.ctx

  // Load strictly project-scoped data through the authenticated user's RLS session
  const [projectRes, tasksRes, completedRes, companyRes] = await Promise.all([
    db
      .from('projects')
      .select('id,name,code,type,status,priority,start_date,due_date,clients(name,company_name)')
      .eq('id', projectId)
      .maybeSingle(),
    db
      .from('tasks')
      .select('id,title,status,priority,deadline,estimated_hours')
      .eq('project_id', projectId)
      .limit(500),
    db
      .from('completed_work')
      .select('id,title,description,work_date,hours,status,profiles!completed_work_developer_id_fkey(full_name)')
      .eq('project_id', projectId)
      .order('work_date', { ascending: false })
      .limit(500),
    db
      .from('company_settings')
      .select('name,email,phone,address,website,logo_path,report_title,report_footer,signature')
      .limit(1)
      .maybeSingle(),
  ])

  const firstErr = projectRes.error || tasksRes.error || completedRes.error || companyRes.error
  if (firstErr) {
    return NextResponse.json(
      { error: formatDatabaseError(firstErr) },
      { status: databaseErrorStatus(firstErr, 500) },
    )
  }
  if (!projectRes.data) {
    return NextResponse.json({ error: 'Project not found.' }, { status: 404 })
  }

  const taskIds = (tasksRes.data || []).map(t => String(t.id))
  const [submissionsRes, timeRes] = await Promise.all([
    taskIds.length > 0
      ? db
          .from('submissions')
          .select('id,task_id,title,description,work_date,hours,status,profiles!submissions_developer_id_fkey(full_name)')
          .in('task_id', taskIds)
          .order('work_date', { ascending: false })
          .limit(500)
      : Promise.resolve({ data: [], error: null }),
    taskIds.length > 0
      ? db
          .from('time_entries')
          .select('id,task_id,work_date,duration_minutes,source,developer_id')
          .in('task_id', taskIds)
          .limit(1000)
      : Promise.resolve({ data: [], error: null }),
  ])

  const secondErr = submissionsRes.error || timeRes.error
  if (secondErr) {
    return NextResponse.json(
      { error: formatDatabaseError(secondErr) },
      { status: databaseErrorStatus(secondErr, 500) },
    )
  }

  const inPeriod = (dateStr: unknown) => !periodParam || String(dateStr || '').startsWith(periodParam)

  const workItems: WorkRow[] = [
    ...(submissionsRes.data || [])
      .filter(s => inPeriod(s.work_date))
      .map(s => {
        const rec = s as Record<string, unknown>
        const dev = rec.profiles as { full_name?: string } | null
        return {
          id: String(rec.id),
          source: 'submission' as const,
          title: String(rec.title || ''),
          description: String(rec.description || ''),
          developer: dev?.full_name || 'Developer',
          work_date: String(rec.work_date || ''),
          hours: Number(rec.hours || 0),
          status: String(rec.status || ''),
        }
      }),
    ...(completedRes.data || [])
      .filter(w => inPeriod(w.work_date))
      .map(w => {
        const rec = w as Record<string, unknown>
        const dev = rec.profiles as { full_name?: string } | null
        return {
          id: String(rec.id),
          source: 'completed_work' as const,
          title: String(rec.title || ''),
          description: String(rec.description || ''),
          developer: dev?.full_name || 'Developer',
          work_date: String(rec.work_date || ''),
          hours: Number(rec.hours || 0),
          status: String(rec.status || ''),
        }
      }),
  ].sort((a, b) => b.work_date.localeCompare(a.work_date))

  const filteredTime = (timeRes.data || []).filter(t => inPeriod(t.work_date))
  const loggedHours = filteredTime.reduce((sum, t) => sum + Number(t.duration_minutes || 0) / 60, 0)

  const tasks = tasksRes.data || []
  const activeTasks = tasks.filter(t => t.status !== 'CANCELLED')
  const approvedTasks = activeTasks.filter(t => t.status === 'APPROVED')
  const inProgressTasks = activeTasks.filter(t => t.status === 'IN_PROGRESS')
  const revisionTasks = activeTasks.filter(t => t.status === 'REVISION_REQUIRED')
  const estimatedHours = activeTasks.reduce((sum, t) => sum + Number(t.estimated_hours || 0), 0)
  const completionPct = activeTasks.length ? Math.round((approvedTasks.length / activeTasks.length) * 100) : 0

  const approvedWork = workItems.filter(w => w.status === 'APPROVED')
  const pendingWork = workItems.filter(w => w.status === 'PENDING_VERIFICATION')
  const approvedHours = approvedWork.reduce((sum, w) => sum + w.hours, 0)

  const devMap = new Map<string, { developer: string; approved_items: number; approved_hours: number; total_items: number }>()
  for (const w of workItems) {
    const prev = devMap.get(w.developer) || {
      developer: w.developer,
      approved_items: 0,
      approved_hours: 0,
      total_items: 0,
    }
    prev.total_items += 1
    if (w.status === 'APPROVED') {
      prev.approved_items += 1
      prev.approved_hours += w.hours
    }
    devMap.set(w.developer, prev)
  }

  const clientRec = projectRes.data.clients as { name?: string; company_name?: string } | null
  const reportPayload = {
    project: {
      id: String(projectRes.data.id),
      name: String(projectRes.data.name),
      code: String(projectRes.data.code),
      type: String(projectRes.data.type || ''),
      status: String(projectRes.data.status || ''),
      priority: String(projectRes.data.priority || ''),
      start_date: projectRes.data.start_date,
      due_date: projectRes.data.due_date,
      client_name: clientRec?.company_name || clientRec?.name || '',
    },
    period: periodParam || 'All time',
    summary: {
      total_tasks: activeTasks.length,
      approved_tasks: approvedTasks.length,
      in_progress_tasks: inProgressTasks.length,
      revision_tasks: revisionTasks.length,
      completion_pct: completionPct,
      estimated_hours: Number(estimatedHours.toFixed(2)),
      logged_hours: Number(loggedHours.toFixed(2)),
      approved_work_items: approvedWork.length,
      pending_work_items: pendingWork.length,
      approved_hours: Number(approvedHours.toFixed(2)),
    },
    developer_breakdown: [...devMap.values()].sort((a, b) => b.approved_hours - a.approved_hours),
    work_items: workItems,
  }

  if (format !== 'pdf') {
    return NextResponse.json(reportPayload, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  const company = companyRes.data
  const doc = await PDFDocument.create()
  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  let page = doc.addPage([595, 842])
  let y = 790

  const safe = (value: unknown) =>
    String(value ?? '')
      .replaceAll('\u2014', '-')
      .replaceAll('\u2013', '-')
      .replaceAll('\u00b7', '|')
      .replace(/[^\x20-\x7e]/g, '?')

  const logoPath = company?.logo_path
  if (typeof logoPath === 'string' && logoPath) {
    try {
      const { data: blob } = await db.storage.from(WORKSPACE_ASSETS_BUCKET).download(logoPath)
      if (blob) {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50
        const isJpg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8
        const embedded = isPng ? await doc.embedPng(bytes) : isJpg ? await doc.embedJpg(bytes) : null
        if (embedded) {
          const scale = Math.min(110 / embedded.width, 38 / embedded.height, 1)
          const w = embedded.width * scale
          const h = embedded.height * scale
          page.drawImage(embedded, { x: 545 - w, y: y - h + 14, width: w, height: h })
        }
      }
    } catch {
      // Ignore optional logo errors
    }
  }

  function line(text: string, size = 10, weight: 'regular' | 'bold' = 'regular', color = rgb(0.14, 0.19, 0.29)) {
    const font = weight === 'bold' ? bold : regular
    const maxWidth = 495
    for (const paragraph of String(text ?? '').split(/\r?\n/)) {
      const cleaned = safe(paragraph).trim()
      if (!cleaned) {
        y -= size + 4
        continue
      }
      let current = ''
      const lines: string[] = []
      for (const word of cleaned.split(/\s+/)) {
        const candidate = current ? `${current} ${word}` : word
        if (font.widthOfTextAtSize(candidate, size) > maxWidth && current) {
          lines.push(current)
          current = word
        } else {
          current = candidate
        }
      }
      if (current) lines.push(current)
      for (const part of lines) {
        if (y < 75) {
          page = doc.addPage([595, 842])
          y = 790
        }
        page.drawText(part, { x: 50, y, size, font, color })
        y -= size + 7
      }
    }
  }

  line(company?.name || 'DevFlow', 18, 'bold', rgb(0.31, 0.27, 0.9))
  y -= 6
  line('PROJECT PROGRESS & WORK REPORT', 18, 'bold')
  line(`${reportPayload.project.name} (${reportPayload.project.code})  |  Period: ${reportPayload.period}`, 11, 'bold')
  if (reportPayload.project.client_name) {
    line(`Client: ${reportPayload.project.client_name}  |  Status: ${reportPayload.project.status}`, 9)
  }
  y -= 8

  line('EXECUTIVE SUMMARY', 12, 'bold', rgb(0.31, 0.27, 0.9))
  line(
    `Tasks: ${reportPayload.summary.approved_tasks}/${reportPayload.summary.total_tasks} approved (${reportPayload.summary.completion_pct}%), ${reportPayload.summary.in_progress_tasks} in progress, ${reportPayload.summary.revision_tasks} revision required`,
    9,
  )
  line(
    `Hours: ${reportPayload.summary.approved_hours.toFixed(2)} verified h  |  ${reportPayload.summary.logged_hours.toFixed(2)} logged h  |  ${reportPayload.summary.estimated_hours.toFixed(2)} estimated h`,
    9,
  )
  y -= 8

  if (reportPayload.developer_breakdown.length > 0) {
    line('TEAM CONTRIBUTIONS', 12, 'bold', rgb(0.31, 0.27, 0.9))
    for (const dev of reportPayload.developer_breakdown) {
      line(`${dev.developer}: ${dev.approved_items} approved (${dev.approved_hours.toFixed(2)} h) / ${dev.total_items} total item(s)`, 9)
    }
    y -= 8
  }

  line('PROJECT WORK ITEMS', 12, 'bold', rgb(0.31, 0.27, 0.9))
  if (workItems.length === 0) {
    line('No work items recorded for this period.', 9)
  } else {
    for (const item of workItems) {
      line(`${item.title} [${item.status}]`, 10, 'bold')
      line(`${item.developer}  |  ${item.work_date}  |  ${item.hours.toFixed(2)} h`, 9)
      line(item.description, 9)
      y -= 6
    }
  }

  if (company?.report_footer) {
    y -= 6
    line(company.report_footer, 8)
  }

  const bytes = await doc.save()
  const safeCode = reportPayload.project.code.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'project'
  const safePeriod = (periodParam || 'all').replace(/[^a-zA-Z0-9_-]/g, '')
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="devflow-project-${safeCode}-${safePeriod}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
