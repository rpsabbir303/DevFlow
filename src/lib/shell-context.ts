import { isDemoMode } from './config'
import { supabaseServer } from './supabase/server'
import { getCachedWorkspaceAssetUrl } from './supabase/storage'

export async function getShellHeaderMeta(
  userId: string,
  avatarPath?: string | null,
): Promise<{ unreadCount: number; avatarUrl: string | null }> {
  if (isDemoMode() || userId === 'demo') return { unreadCount: 2, avatarUrl: null }
  const db = await supabaseServer()
  if (!db) return { unreadCount: 0, avatarUrl: null }

  if (avatarPath !== undefined) {
    const [{ count }, avatarUrl] = await Promise.all([
      db
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('read_at', null),
      getCachedWorkspaceAssetUrl(db, avatarPath, 300),
    ])
    return { unreadCount: count ?? 0, avatarUrl }
  }

  const [{ count }, { data: profile }] = await Promise.all([
    db
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('read_at', null),
    db.from('profiles').select('avatar_path').eq('id', userId).maybeSingle(),
  ])

  const avatarUrl = await getCachedWorkspaceAssetUrl(db, profile?.avatar_path as string | null, 300)
  return { unreadCount: count ?? 0, avatarUrl }
}
