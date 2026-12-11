import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { applyTheme } from './theme/apply'
import { BUILTIN_THEMES, DEFAULT_THEME_ID, findTheme } from './theme/builtin'
import type { Theme, ThemeScheme } from './theme/tokens'

interface ThemeContextValue {
  theme: Theme
  themes: Theme[]
  scheme: ThemeScheme
  setTheme: (id: string) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)
const STORAGE_KEY = 'openqomu.theme.id'
const LEGACY_STORAGE_KEY = 'openqomu.theme'
const LEGACY_THEME_IDS: Record<string, string> = {
  'qomu-light': 'openqomu-light',
  'qomu-dark': 'openqomu-dark',
}
const defaultTheme = findTheme(DEFAULT_THEME_ID)!

function canonicalThemeId(id: string | null): string {
  if (!id) return DEFAULT_THEME_ID
  return LEGACY_THEME_IDS[id] ?? id
}

function persist(id: string) {
  try {
    localStorage.setItem(STORAGE_KEY, id)
  } catch {
    // Sin almacenamiento, la elección dura la sesión.
  }
}

function initialSelection(): string {
  try {
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY)
    if (legacy) {
      persist(legacy === 'light' ? 'openqomu-light' : DEFAULT_THEME_ID)
      localStorage.removeItem(LEGACY_STORAGE_KEY)
    }
    const stored = localStorage.getItem(STORAGE_KEY)
    const id = canonicalThemeId(stored)
    if (stored && id !== stored) persist(id)
    return id
  } catch {
    return DEFAULT_THEME_ID
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [selectedId, select] = useState(initialSelection)
  const theme = findTheme(selectedId) ?? defaultTheme

  useLayoutEffect(() => {
    applyTheme(theme)
    persist(theme.id)
  }, [theme])

  const setTheme = useCallback((id: string) => {
    select(findTheme(id) ? id : DEFAULT_THEME_ID)
  }, [])

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, themes: BUILTIN_THEMES, scheme: theme.scheme, setTheme }),
    [theme, setTheme],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('useTheme debe usarse dentro de <ThemeProvider>.')
  return context
}
