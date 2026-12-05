import type { SupabaseClient } from '@supabase/supabase-js'
import { formatDisplayDate } from '@/lib/dates'
import { resolveAppOrigin } from '@/lib/site-url'
import { sendSmtpMail } from '@/lib/smtp-mailer'
import { taskDisplayId } from '@/lib/task-id'

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!)

function assignmentEmailContent(details: {
  developerName: string
  title: string
  shortId: string
  project: string
  priority: string
  deadline: string
  adminName: string
  url: string
}) {
  const { developerName, title, shortId, project, priority, deadline, adminName, url } = details
  const priorityColors: Record<string, { background: string; foreground: string }> = {
    LOW: { background: '#ecfdf5', foreground: '#047857' },
    MEDIUM: { background: '#eff6ff', foreground: '#1d4ed8' },
    HIGH: { background: '#fff7ed', foreground: '#c2410c' },
    URGENT: { background: '#fef2f2', foreground: '#b91c1c' },
  }
  const badge = priorityColors[priority.toUpperCase()] || { background: '#f1f5f9', foreground: '#334155' }
  const safeUrl = escapeHtml(url)
  const row = (label: string, value: string) => `<tr><td style="padding:0 0 16px 0;vertical-align:top"><p style="margin:0 0 5px 0;color:#64748b;font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:700;line-height:16px;letter-spacing:1px;text-transform:uppercase">${label}</p><p style="margin:0;color:#17253e;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:600;line-height:21px">${escapeHtml(value)}</p></td></tr>`
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>New task assignment | DevFlow</title></head>
<body style="margin:0;padding:0;background-color:#f4f7fb;color:#17253e;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
<div style="display:none;font-size:1px;line-height:1px;color:#f4f7fb;max-height:0;max-width:0;opacity:0;overflow:hidden">${escapeHtml(title)} is ready for you in DevFlow.</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;background-color:#f4f7fb"><tr><td align="center" style="padding:24px 12px 32px">
<!--[if mso]><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600"><tr><td><![endif]-->
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;max-width:600px;border-collapse:separate;background-color:#ffffff;border:1px solid #e5eaf2;border-radius:16px">
<tr><td style="padding:24px 24px 22px;background-color:#17233d;border-radius:16px 16px 0 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td style="color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:23px;font-weight:700;line-height:28px;letter-spacing:-0.5px">Dev<span style="color:#a5b4fc">Flow</span></td><td align="right" style="color:#cbd5e1;font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:700;line-height:18px;letter-spacing:1.4px;text-transform:uppercase">TASK UPDATE</td></tr></table></td></tr>
<tr><td style="height:4px;background-color:#6366f1;font-size:0;line-height:4px">&nbsp;</td></tr>
<tr><td style="padding:32px 24px 28px">
<p style="margin:0 0 12px;color:#475569;font-size:14px;line-height:22px">Hi ${escapeHtml(developerName)},</p>
<h1 style="margin:0 0 12px;color:#17233d;font-family:Arial,Helvetica,sans-serif;font-size:26px;font-weight:700;line-height:33px;letter-spacing:-0.5px">You've been assigned a new task!</h1>
<p style="margin:0 0 26px;color:#52627a;font-size:15px;line-height:24px">Here's what you need to know. Open the task to review the details and get started.</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:separate;background-color:#f8faff;border:1px solid #e5eaf2;border-radius:12px"><tr><td style="padding:22px 20px 6px">
<p style="margin:0 0 7px;color:#64748b;font-size:11px;font-weight:700;line-height:16px;letter-spacing:1px;text-transform:uppercase">Your task</p>
<p style="margin:0 0 20px;color:#17233d;font-size:20px;font-weight:700;line-height:27px;word-break:break-word">${escapeHtml(title)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;border-top:1px solid #e5eaf2"><tr><td style="padding-top:18px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse">
${row('Task ID', shortId)}${row('Project', project)}
<tr><td style="padding:0 0 16px"><p style="margin:0 0 5px;color:#64748b;font-size:11px;font-weight:700;line-height:16px;letter-spacing:1px;text-transform:uppercase">Priority</p><span style="display:inline-block;padding:5px 10px;background-color:${badge.background};color:${badge.foreground};border-radius:5px;font-size:12px;font-weight:700;line-height:16px">${escapeHtml(priority)}</span></td></tr>
${row('Due date', deadline || 'No due date set')}${row('Assigned by', adminName)}
</table></td></tr></table></td></tr></table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 0;border-collapse:collapse"><tr><td align="center" bgcolor="#4f46e5" style="border-radius:8px;background-color:#4f46e5">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${safeUrl}" style="height:48px;v-text-anchor:middle;width:210px" arcsize="16%" stroke="f" fillcolor="#4f46e5"><w:anchorlock xmlns:w="urn:schemas-microsoft-com:office:word"/><center style="color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold">View Task Details</center></v:roundrect><![endif]-->
<!--[if !mso]><!-- --><a href="${safeUrl}" style="display:inline-block;padding:15px 22px;border-radius:8px;background-color:#4f46e5;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;line-height:18px;text-align:center;text-decoration:none">View Task Details</a><!--<![endif]-->
</td></tr></table>
<p style="margin:22px 0 0;color:#64748b;font-size:12px;line-height:19px">If the button doesn't work, open this link:<br><a href="${safeUrl}" style="color:#4338ca;text-decoration:underline;word-break:break-all">${safeUrl}</a></p>
</td></tr>
<tr><td style="padding:21px 24px;background-color:#f8faff;border-top:1px solid #e5eaf2;border-radius:0 0 16px 16px"><p style="margin:0;color:#52627a;font-size:12px;line-height:19px">DevFlow &nbsp;·&nbsp; Keep work moving, together.</p><p style="margin:5px 0 0;color:#94a3b8;font-size:11px;line-height:17px">This notification was sent because a task was assigned to you.</p></td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`
  const text = `Hi ${developerName},\n\nYou've been assigned a new task!\n\nTask: ${title}\nTask ID: ${shortId}\nProject: ${project}\nPriority: ${priority}\nDue date: ${deadline || 'No due date set'}\nAssigned by: ${adminName}\n\nView Task Details: ${url}\n\nDevFlow - Keep work moving, together.`
  return { html, text }
}

export async function readTaskAssigneeIds(db: SupabaseClient, taskId: string): Promise<string[]> {
  const { data, error } = await db.from('task_assignments').select('developer_id').eq('task_id', taskId)
  if (error) throw new Error(`Could not read task assignees (${error.code || 'database error'})`)
  return (data || []).map(row => String(row.developer_id))
}

export function addedAssigneeIds(before: readonly string[], after: readonly string[]): string[] {
  const previous = new Set(before)
  return [...new Set(after)].filter(id => !previous.has(id))
}

export async function notifyTaskAssignees(db: SupabaseClient, taskId: string, developerIds: string[], adminName: string, requestOrigin: string) {
  if (developerIds.length === 0) return
  try {
    const { data: task, error: taskError } = await db.from('tasks')
      .select('id,title,project_id,priority,deadline').eq('id', taskId).single()
    if (taskError || !task) throw new Error(`Task lookup failed (${taskError?.code || 'missing'})`)
    const [projectResult, profilesResult] = await Promise.all([
      db.from('projects').select('name').eq('id', task.project_id).single(),
      db.from('profiles').select('id,email,full_name,role').in('id', developerIds),
    ])
    if (projectResult.error || profilesResult.error) throw new Error(`Assignment email lookup failed (${projectResult.error?.code || profilesResult.error?.code || 'database error'})`)
    const url = `${resolveAppOrigin(requestOrigin)}/developer/my-tasks/${taskId}`
    const shortId = taskDisplayId(taskId)
    const title = String(task.title)
    const project = String(projectResult.data?.name || 'Project')
    const priority = String(task.priority)
    const deadline = task.deadline ? formatDisplayDate(task.deadline) || String(task.deadline) : ''
    const profiles = (profilesResult.data || []).filter(profile => profile.role === 'DEVELOPER' && profile.email)
    for (const id of new Set(developerIds)) {
      const profile = profiles.find(row => row.id === id)
      if (!profile) {
        console.error('Task assignment email skipped: developer profile has no email', { taskId, developerId: id })
        continue
      }
      try {
        const { html, text } = assignmentEmailContent({
          developerName: String(profile.full_name || 'there'), title, shortId, project,
          priority, deadline, adminName, url,
        })
        await sendSmtpMail({ to: profile.email, subject: `${shortId}: ${title} assigned to you`, html, text })
      } catch (error) {
        console.error('Task assignment email delivery failed', { taskId, developerId: id, code: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'MAIL_ERROR' })
      }
    }
  } catch (error) {
    console.error('Task assignment email preparation failed', { taskId, reason: error instanceof Error ? error.message : 'Unknown error' })
  }
}
