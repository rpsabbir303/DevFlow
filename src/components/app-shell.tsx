'use client'
import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  LayoutDashboard,
  Users,
  FolderKanban,
  UserRound,
  CheckSquare,
  Columns3,
  ShieldCheck,
  History,
  FileBarChart,
  ChartNoAxesCombined,
  Bell,
  ScrollText,
  Settings,
  Menu,
  X,
  LogOut,
  Clock3,
  Send,
  PlusCircle,
  RotateCcw,
} from 'lucide-react'
import { isDemoMode } from '@/lib/config'
import { ThemeToggle } from '@/components/theme-toggle'

type NavItem = { href: string; label: string; icon: React.ComponentType<{ size?: number }> }

function HoverPrefetchNavLink({
  href,
  active,
  title,
  onClick,
  className,
  children,
}: {
  href: string
  active: boolean
  title: string
  onClick?: () => void
  className: string
  children: React.ReactNode
}) {
  const [shouldPrefetch, setShouldPrefetch] = useState(false)
  return (
    <Link
      href={href}
      prefetch={active ? false : shouldPrefetch ? null : false}
      onMouseEnter={() => {
        if (!active && !shouldPrefetch) setShouldPrefetch(true)
      }}
      onFocus={() => {
        if (!active && !shouldPrefetch) setShouldPrefetch(true)
      }}
      title={title}
      aria-label={title}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={className}
    >
      {children}
    </Link>
  )
}

const admin: NavItem[] = (
  [
    ['dashboard', 'Dashboard', LayoutDashboard],
    ['clients', 'Clients', Users],
    ['projects', 'Projects', FolderKanban],
    ['developers', 'Developers', UserRound],
    ['tasks', 'Tasks', CheckSquare],
    ['task-board', 'Task board', Columns3],
    ['verifications', 'Verifications', ShieldCheck],
    ['work-history', 'Work history', History],
    ['reports', 'Reports', FileBarChart],
    ['analytics', 'Analytics', ChartNoAxesCombined],
    ['notifications', 'Notifications', Bell],
    ['activity-logs', 'Activity logs', ScrollText],
    ['settings', 'Settings', Settings],
  ] as const
).map(([p, l, i]) => ({ href: `/admin/${p}`, label: l, icon: i }))

const developer: NavItem[] = (
  [
    ['dashboard', 'Dashboard', LayoutDashboard],
    ['projects', 'Projects', FolderKanban],
    ['my-tasks', 'Tasks', CheckSquare],
    ['task-board', 'Task board', Columns3],
    ['submit-work', 'Submit work', Send],
    ['add-completed-work', 'Add completed work', PlusCircle],
    ['my-submissions', 'My submissions', ShieldCheck],
    ['time-tracking', 'Time tracking', Clock3],
    ['revisions', 'Revisions', RotateCcw],
    ['notifications', 'Notifications', Bell],
    ['profile', 'Profile', UserRound],
  ] as const
).map(([p, l, i]) => ({ href: `/developer/${p}`, label: l, icon: i }))

export function AppShell({
  role,
  name,
  unreadCount = 0,
  avatarUrl = null,
  children,
}: {
  role: 'ADMIN' | 'DEVELOPER'
  name: string
  unreadCount?: number
  avatarUrl?: string | null
  children: React.ReactNode
}) {
  const path = usePathname()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const links = role === 'ADMIN' ? admin : developer
  const breadcrumbs = path.split('/').filter(Boolean)
  const displayName = name.trim() || (role === 'ADMIN' ? 'Admin' : 'Developer')
  const demo = isDemoMode()

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  async function logout() {
    try {
      const { supabaseBrowser } = await import('@/lib/supabase/browser')
      await supabaseBrowser().auth.signOut()
    } finally {
      router.push('/login')
      router.refresh()
    }
  }

  return (
    <div className="min-h-screen lg:flex">
      <aside
        className={`${open ? 'block' : 'hidden'} ${collapsed ? 'lg:w-20' : 'lg:w-60'} lg:block fixed lg:sticky top-0 z-30 h-screen w-60 shrink-0 overflow-y-auto border-r border-sidebar-border bg-sidebar p-4 text-sidebar-foreground transition-all`}
      >
        <div className="mb-7 flex items-center justify-between px-2">
          <Link href="/" className="flex items-center gap-2 font-bold text-lg" aria-label="DevFlow home">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">D</span>
            {!collapsed && 'DevFlow'}
          </Link>
          <button
            type="button"
            className="rounded-lg p-2 text-muted-foreground hover:bg-muted lg:hidden"
            onClick={() => setOpen(false)}
            aria-label="Close menu"
          >
            <X size={20} />
          </button>
        </div>
        <nav aria-label="Main navigation" className="space-y-1">
          {links.map(({ href, label, icon: Icon }) => {
            const active = path === href || path.startsWith(`${href}/`)
            const isNotifications = label === 'Notifications' && unreadCount > 0
            return (
              <HoverPrefetchNavLink
                key={href}
                href={href}
                active={active}
                title={label}
                onClick={() => setOpen(false)}
                className={`nav-link ${active ? 'active' : ''} ${collapsed ? 'lg:justify-center' : ''}`}
              >
                <Icon size={18} />
                {!collapsed && <span className="flex-1 truncate">{label}</span>}
                {!collapsed && isNotifications && (
                  <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-primary-foreground">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </HoverPrefetchNavLink>
            )
          })}
        </nav>
        <button
          type="button"
          aria-label="Sign out"
          title="Sign out"
          className={`nav-link mt-5 w-full text-left ${collapsed ? 'lg:justify-center' : ''}`}
          onClick={logout}
        >
          <LogOut size={18} />
          {!collapsed && 'Sign out'}
        </button>
        <button
          type="button"
          aria-expanded={!collapsed}
          className="mt-5 hidden w-full rounded px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted lg:block"
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? 'Expand' : 'Collapse sidebar'}
        </button>
      </aside>
      {open && (
        <button
          type="button"
          aria-label="Close navigation"
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-20 bg-black/40 lg:hidden"
        />
      )}
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-10 flex h-16 items-center justify-between gap-3 border-b border-border bg-background/95 backdrop-blur px-4 lg:px-8">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className="rounded-lg p-2 text-secondary-foreground hover:bg-muted lg:hidden"
              onClick={() => setOpen(true)}
              aria-label="Open menu"
              aria-expanded={open}
            >
              <Menu size={21} />
            </button>
            <nav aria-label="Breadcrumb" className="min-w-0 truncate text-sm text-muted-foreground">
              {breadcrumbs.map((part, i) => (
                <span key={`${part}-${i}`}>
                  {i > 0 && <span className="mx-2 text-border">/</span>}
                  <span className={i === breadcrumbs.length - 1 ? 'font-medium text-foreground' : ''}>
                    {part.replaceAll('-', ' ')}
                  </span>
                </span>
              ))}
            </nav>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <ThemeToggle compact />
            <Link
              aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'}
              className="relative rounded-lg p-2 text-muted-foreground hover:bg-muted"
              href={role === 'ADMIN' ? '/admin/notifications' : '/developer/notifications'}
            >
              <Bell size={19} />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 grid min-w-4 h-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </Link>
            <Link
              href={role === 'ADMIN' ? '/admin/settings/profile' : '/developer/profile'}
              className="flex items-center gap-2 text-sm hover:opacity-80"
            >
              {avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={avatarUrl}
                  alt={displayName}
                  className="h-8 w-8 rounded-full object-cover border border-border"
                />
              ) : (
                <span className="grid h-8 w-8 place-items-center rounded-full bg-secondary font-bold text-primary">
                  {displayName.charAt(0).toUpperCase()}
                </span>
              )}
              <span className="hidden sm:inline">{displayName}</span>
            </Link>
          </div>
        </header>
        {demo && (
          <div className="bg-warning px-5 py-2 text-center text-xs font-bold text-warning-foreground">
            DEMO DATA · Visual preview only · Sign in and data changes are unavailable
          </div>
        )}
        <main className="mx-auto max-w-[1500px] p-5 lg:p-8">{children}</main>
      </div>
    </div>
  )
}
