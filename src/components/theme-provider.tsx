'use client'

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { Toaster } from 'sonner'
import {
  THEME_STORAGE_KEY,
  isThemeMode,
  resolveTheme,
  type ThemeMode,
} from '@/lib/theme'

type ThemeContextValue = {
  theme: ThemeMode
  resolved: 'light' | 'dark'
  setTheme: (mode: ThemeMode) => void
}

type ThemeSnapshot = {
  theme: ThemeMode
  resolved: 'light' | 'dark'
}

const ThemeContext = createContext<ThemeContextValue | null>(null)
const LISTENERS = new Set<() => void>()
const SERVER_SNAPSHOT: ThemeSnapshot = { theme: 'system', resolved: 'light' }
let cachedSnapshot: ThemeSnapshot = SERVER_SNAPSHOT

function emit() {
  for (const listener of LISTENERS) listener()
}

function readStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'system'
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemeMode(raw) ? raw : 'system'
  } catch {
    return 'system'
  }
}

function prefersDark(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function applyDomTheme(mode: ThemeMode): 'light' | 'dark' {
  if (typeof document === 'undefined') return resolveTheme(mode, false)
  const resolved = resolveTheme(mode, prefersDark())
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
  root.dataset.theme = mode
  return resolved
}

function refreshSnapshot(): ThemeSnapshot {
  const theme = readStoredTheme()
  const resolved = resolveTheme(theme, prefersDark())
  if (cachedSnapshot.theme === theme && cachedSnapshot.resolved === resolved) return cachedSnapshot
  cachedSnapshot = { theme, resolved }
  return cachedSnapshot
}

function subscribe(listener: () => void) {
  LISTENERS.add(listener)
  if (typeof window === 'undefined') return () => LISTENERS.delete(listener)

  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const onChange = () => {
    applyDomTheme(readStoredTheme())
    refreshSnapshot()
    emit()
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY) onChange()
  }
  media.addEventListener('change', onChange)
  window.addEventListener('storage', onStorage)
  applyDomTheme(readStoredTheme())
  refreshSnapshot()

  return () => {
    LISTENERS.delete(listener)
    media.removeEventListener('change', onChange)
    window.removeEventListener('storage', onStorage)
  }
}

function getSnapshot(): ThemeSnapshot {
  return refreshSnapshot()
}

function getServerSnapshot(): ThemeSnapshot {
  return SERVER_SNAPSHOT
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)

  const setTheme = useCallback((mode: ThemeMode) => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode)
    } catch {
      // private mode / blocked storage — still apply for this session via DOM
    }
    applyDomTheme(mode)
    refreshSnapshot()
    emit()
  }, [])

  const value = useMemo(
    () => ({ theme: snapshot.theme, resolved: snapshot.resolved, setTheme }),
    [snapshot.theme, snapshot.resolved, setTheme],
  )

  return (
    <ThemeContext.Provider value={value}>
      {children}
      <Toaster richColors position="top-right" theme={snapshot.resolved} />
    </ThemeContext.Provider>
  )
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider')
  return ctx
}
