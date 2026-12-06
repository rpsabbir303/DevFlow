export type ThemeMode = 'light' | 'dark' | 'system'
export const THEME_STORAGE_KEY = 'devflow-theme'
export const THEME_MODES: ThemeMode[] = ['light', 'dark', 'system']

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function resolveTheme(mode: ThemeMode, prefersDark: boolean): 'light' | 'dark' {
  if (mode === 'system') return prefersDark ? 'dark' : 'light'
  return mode
}

/** Inline boot script: applies .dark before paint to avoid FOUC / hydration flash. */
export const themeBootScript = `(()=>{try{var k=${JSON.stringify(THEME_STORAGE_KEY)};var m=localStorage.getItem(k);if(m!=='light'&&m!=='dark'&&m!=='system')m='system';var d=window.matchMedia('(prefers-color-scheme: dark)').matches;var r=m==='system'?(d?'dark':'light'):m;var e=document.documentElement;e.classList.toggle('dark',r==='dark');e.style.colorScheme=r;e.dataset.theme=m}catch(e){}})();`
