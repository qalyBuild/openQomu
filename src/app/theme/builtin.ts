import lightWallpaper from '@/assets/glass-wallpaper-light.webp'
import darkWallpaper from '@/assets/glass-wallpaper.webp'
import { PRODUCT_NAME } from '@/config/product'
import { resolveTheme, type Theme, type ThemeInput } from './tokens'

export const DEFAULT_THEME_ID = 'qomu-dark'

/**
 * Los temas incluidos se resuelven sobre los tokens base de su esquema. El
 * nombre del producto se aplica al vuelo para que una instancia rebautizada
 * mantenga su identidad.
 */
function brand(input: ThemeInput): ThemeInput {
  return {
    ...input,
    name: input.name.replace('Qomu', PRODUCT_NAME),
    ...(input.description ? { description: input.description.replace('Qomu', PRODUCT_NAME) } : {}),
  }
}

const QOMU_LIGHT: ThemeInput = {
  id: 'qomu-light',
  name: 'Qomu Claro',
  scheme: 'light',
  version: 1,
  author: 'Qomu',
  license: 'AGPL-3.0',
  description: 'El estilo claro original de Qomu.',
  tokens: {
    background: 'oklch(0.988 0.003 286)',
    foreground: 'oklch(0.19 0.02 286)',
  },
}

const QOMU_DARK: ThemeInput = {
  id: 'qomu-dark',
  name: 'Qomu Oscuro',
  scheme: 'dark',
  version: 1,
  author: 'Qomu',
  license: 'AGPL-3.0',
  description: 'El estilo oscuro original de Qomu.',
  tokens: {
    background: 'oklch(0.135 0.012 288)',
    foreground: 'oklch(0.965 0.006 290)',
  },
}

const LIQUID_GLASS_LIGHT: ThemeInput = {
  id: 'liquid-glass-light',
  name: 'Liquid Glass Claro',
  scheme: 'light',
  version: 1,
  author: 'Qomu',
  license: 'AGPL-3.0',
  description: 'Vidrio claro con refracción del contenido en movimiento.',
  tokens: {
    background: 'oklch(0.965 0.012 245)',
    foreground: 'oklch(0.24 0.03 255)',
    card: 'oklch(0.99 0.006 245)',
    'card-foreground': 'oklch(0.24 0.03 255)',
    popover: 'oklch(0.995 0.005 245)',
    'popover-foreground': 'oklch(0.24 0.03 255)',
    primary: 'oklch(0.47 0.17 255)',
    'primary-foreground': 'oklch(0.99 0 0)',
    secondary: 'oklch(0.93 0.02 250)',
    'secondary-foreground': 'oklch(0.3 0.04 255)',
    muted: 'oklch(0.93 0.015 250)',
    'muted-foreground': 'oklch(0.43 0.04 255)',
    accent: 'oklch(0.9 0.04 245)',
    'accent-foreground': 'oklch(0.4 0.12 255)',
    border: 'oklch(0.73 0.035 250 / 75%)',
    input: 'oklch(0.63 0.04 250)',
    ring: 'oklch(0.47 0.17 255 / 80%)',
    'chart-1': 'oklch(0.6 0.18 255)',
    'chart-2': 'oklch(0.68 0.12 190)',
    'chart-3': 'oklch(0.76 0.13 80)',
    'chart-4': 'oklch(0.64 0.2 5)',
    'chart-5': 'oklch(0.65 0.16 300)',
    radius: '1rem',
    sidebar: 'oklch(1 0 0 / 0.52)',
    'sidebar-foreground': 'oklch(0.3 0.03 255)',
    'sidebar-primary': 'oklch(0.47 0.17 255)',
    'sidebar-primary-foreground': 'oklch(0.99 0 0)',
    'sidebar-accent': 'oklch(0.9 0.04 245 / 70%)',
    'sidebar-accent-foreground': 'oklch(0.4 0.12 255)',
    'sidebar-border': 'oklch(0.8 0.03 250 / 60%)',
    'sidebar-ring': 'oklch(0.47 0.17 255 / 80%)',
    brand: 'oklch(0.47 0.17 255)',
    'brand-2': 'oklch(0.66 0.18 300)',
    'surface-glow': 'oklch(0.58 0.19 255 / 0.18)',
    overlay: 'oklch(0.15 0.03 255 / 0.18)',
  },
  options: {
    effects: ['glass'],
    glass: {
      material: 'clear',
      tint: '#f8fbff',
      blur: 12,
      opacity: 0.44,
      rim: 1,
      lensing: 1.15,
      brightness: 1,
      svg: true,
    },
  },
}

const LIQUID_GLASS_DARK: ThemeInput = {
  id: 'liquid-glass-dark',
  name: 'Liquid Glass Oscuro',
  scheme: 'dark',
  version: 1,
  author: 'Qomu',
  license: 'AGPL-3.0',
  description: 'Vidrio oscuro con refracción del contenido en movimiento.',
  tokens: {
    background: 'oklch(0.18 0.02 265)',
    foreground: 'oklch(0.96 0.01 260)',
    card: 'oklch(0.26 0.03 265)',
    'card-foreground': 'oklch(0.96 0.01 260)',
    popover: 'oklch(0.24 0.03 265 / 90%)',
    'popover-foreground': 'oklch(0.96 0.01 260)',
    primary: 'oklch(0.72 0.14 250)',
    'primary-foreground': 'oklch(0.15 0.02 260)',
    secondary: 'oklch(0.3 0.03 265 / 70%)',
    'secondary-foreground': 'oklch(0.94 0.01 260)',
    muted: 'oklch(0.28 0.025 265)',
    'muted-foreground': 'oklch(0.76 0.02 260)',
    accent: 'oklch(0.34 0.05 255)',
    'accent-foreground': 'oklch(0.93 0.03 250)',
    border: 'oklch(1 0 0 / 14%)',
    input: 'oklch(1 0 0 / 18%)',
    ring: 'oklch(0.72 0.14 250 / 60%)',
    'chart-1': 'oklch(0.72 0.14 250)',
    'chart-2': 'oklch(0.74 0.1 190)',
    'chart-3': 'oklch(0.8 0.12 80)',
    'chart-4': 'oklch(0.7 0.17 5)',
    'chart-5': 'oklch(0.7 0.15 300)',
    radius: '1rem',
    sidebar: 'oklch(0.22 0.025 265 / 60%)',
    'sidebar-foreground': 'oklch(0.92 0.01 260)',
    'sidebar-primary': 'oklch(0.72 0.14 250)',
    'sidebar-primary-foreground': 'oklch(0.15 0.02 260)',
    'sidebar-accent': 'oklch(0.3 0.04 260 / 70%)',
    'sidebar-accent-foreground': 'oklch(0.93 0.03 250)',
    'sidebar-border': 'oklch(1 0 0 / 10%)',
    'sidebar-ring': 'oklch(0.72 0.14 250 / 50%)',
    brand: 'oklch(0.72 0.14 250)',
    'brand-2': 'oklch(0.7 0.16 320)',
    'surface-glow': 'oklch(0.72 0.14 250 / 0.22)',
    overlay: 'oklch(0 0 0 / 0.3)',
  },
  options: {
    effects: ['glass'],
    glass: {
      material: 'clear',
      blur: 12,
      opacity: 0.44,
      rim: 1,
      lensing: 1.15,
      brightness: 1,
      svg: true,
    },
  },
}

export const BUILTIN_THEMES: Theme[] = [
  resolveTheme(brand(QOMU_LIGHT)),
  resolveTheme(brand(QOMU_DARK)),
  resolveTheme(LIQUID_GLASS_LIGHT, lightWallpaper),
  resolveTheme(LIQUID_GLASS_DARK, darkWallpaper),
]

export function findTheme(id: string): Theme | undefined {
  return BUILTIN_THEMES.find((theme) => theme.id === id)
}
