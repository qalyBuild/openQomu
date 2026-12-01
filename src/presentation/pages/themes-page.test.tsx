import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ThemeProvider } from '@/app/theme-provider'
import { clearTheme } from '@/app/theme/apply'
import { ThemesPage } from './themes-page'

vi.mock('@/app/auth-provider', () => ({
  useAuth: () => ({ session: null }),
  useContainer: () => ({}),
}))
vi.mock('@/app/workspace-data-provider', () => ({
  useWorkspaceData: () => ({ uid: 'demo' }),
}))

function renderThemes() {
  return render(<ThemeProvider><ThemesPage /></ThemeProvider>)
}

beforeEach(() => {
  localStorage.clear()
  clearTheme()
})
afterEach(cleanup)

describe('galería de temas', () => {
  it('muestra los cuatro temas incluidos y aplica el elegido', () => {
    const { container } = renderThemes()
    expect(container.querySelectorAll('[data-theme-id]')).toHaveLength(4)

    const card = container.querySelector('[data-theme-id="liquid-glass-light"]')!
    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: 'Aplicar' }))

    expect(document.documentElement.dataset.theme).toBe('liquid-glass-light')
    expect(localStorage.getItem('openqomu.theme.id')).toBe('liquid-glass-light')
    expect(screen.getByText('Liquid Glass Claro', { selector: 'strong' })).toBeTruthy()
  })

  it('filtra por esquema y no ofrece importar ni comunidad', () => {
    renderThemes()
    fireEvent.click(screen.getByRole('button', { name: 'Claros' }))
    expect(document.querySelectorAll('[data-theme-id]')).toHaveLength(2)

    expect(screen.queryByRole('button', { name: /Importar/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Contribuir/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /catálogo/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Exportar/ })).toBeNull()
  })
})
