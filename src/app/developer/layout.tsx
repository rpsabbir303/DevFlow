import { requireRole } from '@/lib/auth'
import { getShellHeaderMeta } from '@/lib/shell-context'
import { AppShell } from '@/components/app-shell'

export const dynamic = 'force-dynamic'

export default async function DeveloperLayout({ children }: { children: React.ReactNode }) {
  const user = await requireRole('DEVELOPER')
  const meta = await getShellHeaderMeta(user.id, user.avatarPath ?? null)
  return (
    <AppShell role="DEVELOPER" name={user.name} unreadCount={meta.unreadCount} avatarUrl={meta.avatarUrl}>
      {children}
    </AppShell>
  )
}
