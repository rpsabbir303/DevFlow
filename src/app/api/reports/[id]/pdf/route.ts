import { NextRequest, NextResponse } from 'next/server'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'
import { WORKSPACE_ASSETS_BUCKET } from '@/lib/supabase/storage'

type WorkItem = {
  id?: string
  source?: string
  title: string
  description: string
  developer: string
  work_date: string
  hours: number
  project: string
}
type Snapshot = {
  client?: { name?: string; company_name: string; email: string }
  period?: string
  version?: number
  notes?: string
  items?: WorkItem[]
}

function summarizeBy(items: WorkItem[], key: 'project' | 'developer') {
  const map = new Map<string, { label: string; count: number; hours: number }>()
  for (const item of items) {
    const label = String(item[key] || 'Unassigned')
    const prev = map.get(label) || { label, count: 0, hours: 0 }
    prev.count += 1
    prev.hours += Number(item.hours || 0)
    map.set(label, prev)
  }
  return [...map.values()].sort((a, b) => b.hours - a.hours)
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid report ID' }, { status: 400 })
  }
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const [{ data: report, error }, { data: company, error: companyError }] = await Promise.all([
    db.from('reports').select('id,snapshot').eq('id', id).single(),
    db
      .from('company_settings')
      .select('name,email,phone,address,website,logo_path,report_title,report_footer,signature')
      .limit(1)
      .maybeSingle(),
  ])
  if (error) {
    if (error.code === 'PGRST116') return NextResponse.json({ error: 'Report not found' }, { status: 404 })
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }
  if (!report) return NextResponse.json({ error: 'Report not found' }, { status: 404 })
  if (companyError) {
    return NextResponse.json({ error: formatDatabaseError(companyError) }, { status: databaseErrorStatus(companyError, 500) })
  }

  const snapshot = report.snapshot as Snapshot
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

  // Optional embedded private company logo (PNG / JPG from workspace-assets)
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
          const maxW = 110
          const maxH = 38
          const scale = Math.min(maxW / embedded.width, maxH / embedded.height, 1)
          const w = embedded.width * scale
          const h = embedded.height * scale
          page.drawImage(embedded, { x: 545 - w, y: y - h + 14, width: w, height: h })
        }
      }
    } catch {
      /* Skip logo embedding if image format is unsupported (e.g. WebP) or unavailable */
    }
  }

  function line(text: string, size = 10, weight: 'regular' | 'bold' = 'regular', color = rgb(0.14, 0.19, 0.29)) {
    const font = weight === 'bold' ? bold : regular
    const maxWidth = 495
    const paragraphs = String(text ?? '').split(/\r?\n/)
    for (const paragraph of paragraphs) {
      const cleaned = safe(paragraph).trim()
      if (!cleaned) {
        y -= size + 4
        continue
      }
      const words = cleaned.split(/\s+/)
      let current = ''
      const lines: string[] = []
      for (const word of words) {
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
  if (company?.address || company?.email || company?.website) {
    line([company.address, company.email, company.website].filter(Boolean).join('  |  '), 8, 'regular', rgb(0.35, 0.4, 0.49))
  }
  y -= 8
  line((company?.report_title || 'MONTHLY DEVELOPMENT REPORT').toUpperCase(), 20, 'bold')
  y -= 6
  line(`${snapshot.period || ''}  |  Version ${snapshot.version || 1}`, 11)
  line(`Prepared for: ${snapshot.client?.company_name || snapshot.client?.name || ''}`, 11, 'bold')
  line(`Client email: ${snapshot.client?.email || ''}`, 9)
  y -= 10
  const items = snapshot.items || []
  const hours = items.reduce((sum, item) => sum + Number(item.hours || 0), 0)
  line(`Executive summary: ${items.length} approved work items, ${hours.toFixed(2)} verified hours.`, 11, 'bold')
  y -= 10

  const projectSummary = summarizeBy(items, 'project')
  if (projectSummary.length > 0) {
    line('PROJECT WORK SUMMARY', 12, 'bold', rgb(0.31, 0.27, 0.9))
    for (const row of projectSummary) {
      line(`${row.label}: ${row.count} item(s), ${row.hours.toFixed(2)} hours`, 9)
    }
    y -= 8
  }

  const developerSummary = summarizeBy(items, 'developer')
  if (developerSummary.length > 0) {
    line('DEVELOPER WORK SUMMARY', 12, 'bold', rgb(0.31, 0.27, 0.9))
    for (const row of developerSummary) {
      line(`${row.label}: ${row.count} item(s), ${row.hours.toFixed(2)} hours`, 9)
    }
    y -= 8
  }

  line('APPROVED COMPLETED WORK', 12, 'bold', rgb(0.31, 0.27, 0.9))
  y -= 4
  if (items.length === 0) line('No approved work was recorded for this period.')
  for (const item of items) {
    line(item.title, 11, 'bold')
    line(`${item.project}  |  ${item.developer}  |  ${item.work_date}  |  ${Number(item.hours).toFixed(2)} hours`, 9)
    line(item.description, 9)
    y -= 10
  }
  if (snapshot.notes) {
    line('ADMIN NOTES', 12, 'bold', rgb(0.31, 0.27, 0.9))
    line(snapshot.notes, 9)
    y -= 8
  }
  if (company?.signature) {
    line(`Authorized signature: ${company.signature}`, 9, 'bold')
    y -= 6
  }
  line(company?.report_footer || `${company?.email || ''} ${company?.phone || ''} ${company?.website || ''}`.trim(), 8)
  const bytes = await doc.save()
  const safePeriod = String(snapshot.period || 'report').replace(/[^a-zA-Z0-9_-]/g, '')
  const safeVersion = Number(snapshot.version || 1) || 1
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="devflow-report-${safePeriod}-v${safeVersion}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
