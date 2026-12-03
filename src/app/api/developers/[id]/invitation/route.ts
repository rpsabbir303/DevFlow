import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import {
  markExpiredPendingInvitations,
  resolveEffectiveDeveloperStatus,
  resolveEffectiveInvitationStatus,
  type DeveloperInvitation,
} from '@/lib/invitations'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }
  if (user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }

  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid developer ID' }, { status: 400 })
  }

  const admin = supabaseAdmin()
  if (!admin) {
    return NextResponse.json(
      { error: 'Invitation lookup requires SUPABASE_SERVICE_ROLE_KEY on the server.' },
      { status: 503 },
    )
  }

  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('id, email, full_name, job_title, role, status, joined_on, created_at')
    .eq('id', id)
    .eq('role', 'DEVELOPER')
    .maybeSingle()

  if (profileError) {
    return NextResponse.json(
      { error: formatDatabaseError(profileError) },
      { status: databaseErrorStatus(profileError, 500) },
    )
  }
  if (!profile) {
    return NextResponse.json({ error: 'Developer not found' }, { status: 404 })
  }

  const now = new Date()
  await markExpiredPendingInvitations(admin, id, now)

  const [{ data: invitations, error: invError }, authLookup] = await Promise.all([
    admin
      .from('developer_invitations')
      .select('*')
      .eq('developer_id', id)
      .order('created_at', { ascending: false }),
    admin.auth.admin.getUserById(id).catch(() => ({ data: { user: null }, error: null })),
  ])

  if (invError) {
    return NextResponse.json(
      { error: formatDatabaseError(invError) },
      { status: databaseErrorStatus(invError, 500) },
    )
  }

  const history = ((invitations || []) as DeveloperInvitation[]).map(inv => ({
    ...inv,
    effective_status: resolveEffectiveInvitationStatus(inv, now),
  }))
  const latest = history[0] || null
  const effectiveStatus = resolveEffectiveDeveloperStatus(String(profile.status), latest, now)

  return NextResponse.json({
    developer_id: profile.id,
    email: profile.email,
    full_name: profile.full_name,
    job_title: profile.job_title,
    profile_status: profile.status,
    status: effectiveStatus,
    last_sign_in_at: authLookup.data?.user?.last_sign_in_at ?? null,
    latest_invitation: latest,
    history,
  })
}
