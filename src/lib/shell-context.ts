import { isDemoMode } from './config'
import { supabaseServer } from './supabase/server'
import { createPrivateSignedUrl, WORKSPACE_ASSETS_BUCKET } from './supabase/storage'

export async function getShellHeaderMeta(userId: string): Promise<{ unreadCount: number; avatarUrl: string | null }> {
  if (isDemoMode() || userId === 'demo') return { unreadCount: 2, avatarUrl: null }
  const db = await supabaseServer()
  if (!db) return { unreadCount: 0, avatarUrl: null }

  const [{ count }, { data: profile }] = await Promise.all([
    db
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('read_at', null),
    db.from('profiles').select('avatar_path').eq('id', userId).maybeSingle(),
  ])

  const avatarUrl = await createPrivateSignedUrl(db, WORKSPACE_ASSETS_BUCKET, profile?.avatar_path as string | null, 300)
  return { unreadCount: count ?? 0, avatarUrl }
}
