import { NextRequest, NextResponse } from 'next/server'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { buildProjectReportPayload } from '@/lib/project-report-server'
import { authorizeProjectVault } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { WORKSPACE_ASSETS_BUCKET } from '@/lib/supabase/storage'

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
  const built = await buildProjectReportPayload(db, projectId, periodParam, {
    includeCompany: format === 'pdf',
  })
  if (built.error) {
    return NextResponse.json(
      { error: formatDatabaseError(built.error) },
      { status: databaseErrorStatus(built.error, 500) },
    )
  }
  if (built.notFound || !built.data) {
    return NextResponse.json({ error: 'Project not found.' }, { status: 404 })
  }

  const reportPayload = built.data
  if (format !== 'pdf') {
    return NextResponse.json(reportPayload, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  const company = built.company
  const workItems = reportPayload.work_items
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
