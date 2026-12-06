import { describe, expect, it } from 'vitest'
import { isThemeMode, resolveTheme, THEME_MODES, themeBootScript } from './theme'

describe('theme helpers', () => {
  it('recognizes the three supported modes', () => {
    expect(THEME_MODES).toEqual(['light', 'dark', 'system'])
    expect(isThemeMode('light')).toBe(true)
    expect(isThemeMode('dark')).toBe(true)
    expect(isThemeMode('system')).toBe(true)
    expect(isThemeMode('auto')).toBe(false)
  })

  it('resolves system mode from OS preference', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })

  it('ships a boot script that toggles .dark without leaking secrets', () => {
    expect(themeBootScript).toContain('localStorage.getItem')
    expect(themeBootScript).toContain("classList.toggle('dark'")
    expect(themeBootScript).toContain('prefers-color-scheme')
    expect(themeBootScript).not.toContain('password')
  })
})
