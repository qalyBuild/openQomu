import { useState } from 'react'
import { Check, Moon, Palette, Sun } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useAuth, useContainer } from '@/app/auth-provider'
import { useTheme } from '@/app/theme-provider'
import { useWorkspaceData } from '@/app/workspace-data-provider'
import type { Theme } from '@/app/theme/tokens'
import { cn } from '@/lib/utils'

type Filter = 'all' | 'light' | 'dark'

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'Todos' },
  { value: 'light', label: 'Claros' },
  { value: 'dark', label: 'Oscuros' },
]

function ThemePreview({ theme }: { theme: Theme }) {
  const t = theme.tokens
  return (
    <div
      aria-hidden="true"
      className="flex h-36 gap-2 border-b bg-cover bg-center p-3"
      style={{
        backgroundColor: t.background,
        color: t.foreground,
        borderColor: t.border,
        ...(theme.wallpaper ? { backgroundImage: `url(${JSON.stringify(theme.wallpaper)})` } : {}),
      }}
    >
      <div
        className="flex w-1/4 flex-col gap-1.5 rounded-lg border p-2"
        style={{ background: t.sidebar, borderColor: t['sidebar-border'] }}
      >
        <div className="h-2 w-8 rounded" style={{ background: t['sidebar-primary'] }} />
        <div className="h-1.5 w-full rounded" style={{ background: t['sidebar-accent'] }} />
        <div className="h-1.5 w-3/4 rounded" style={{ background: t['sidebar-accent'] }} />
      </div>
      <div
        className="flex flex-1 flex-col gap-2 rounded-lg border p-2"
        style={{ background: t.card, borderColor: t.border }}
      >
        <div className="h-2 w-1/2 rounded" style={{ background: t['card-foreground'], opacity: 0.85 }} />
        <div className="h-1.5 w-3/4 rounded" style={{ background: t['muted-foreground'], opacity: 0.6 }} />
        <div className="mt-auto flex items-center gap-1">
          {(['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const).map((token) => (
            <span
              key={token}
              className="size-3 rounded-full"
              style={{ background: t[token] }}
            />
          ))}
          <span
            className="ms-auto rounded-full px-2 py-1 text-[0.6rem] font-medium"
            style={{ background: t.primary, color: t['primary-foreground'] }}
          >
            Aplicar
          </span>
        </div>
      </div>
    </div>
  )
}

function ThemeCard({
  theme,
  active,
  onApply,
}: {
  theme: Theme
  active: boolean
  onApply: () => void
}) {
  return (
    <div
      data-theme-id={theme.id}
      data-glass-surface="panel"
      className={cn(
        'overflow-hidden rounded-xl border bg-card text-start transition-colors',
        active ? 'border-primary/60 ring-1 ring-primary/30' : 'hover:border-border',
      )}
    >
      <ThemePreview theme={theme} />
      <div className="flex items-center gap-2 p-3">
        {theme.scheme === 'dark' ? (
          <Moon className="size-3.5 text-muted-foreground" />
        ) : (
          <Sun className="size-3.5 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium">{theme.name}</p>
          <p className="truncate text-[0.62rem] text-muted-foreground">
            {theme.author}
            {theme.options.effects.length > 0 && ` · ${theme.options.effects.join(', ')}`}
          </p>
        </div>
        <Badge variant="outline" className="text-[0.58rem]">
          {theme.scheme === 'dark' ? 'Oscuro' : 'Claro'}
        </Badge>
        {active ? (
          <Badge className="gap-1 text-[0.58rem]">
            <Check className="size-3" /> Activo
          </Badge>
        ) : (
          <Button size="sm" variant="outline" className="h-7 text-[0.65rem]" onClick={onApply}>
            Aplicar
          </Button>
        )}
      </div>
    </div>
  )
}

export function ThemesPage() {
  const { uid } = useWorkspaceData()
  const { session } = useAuth()
  const container = useContainer()
  const { theme, themes, setTheme } = useTheme()
  const [filter, setFilter] = useState<Filter>('all')
  const visible = themes.filter((item) => filter === 'all' || item.scheme === filter)

  function apply(id: string) {
    setTheme(id)
    if (session) {
      void container.users.updateProfile(uid, { themeId: id }).catch(() => {
        toast.error('El tema se aplicó, pero no se pudo guardar en tu perfil.')
      })
    }
  }

  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-6 p-5 pb-12 sm:p-8">
        <header>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Palette className="size-5" /> Temas
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Tema activo · <strong>{theme.name}</strong></p>
        </header>

        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((option) => (
            <Button key={option.value} size="sm" aria-pressed={filter === option.value}
              variant={filter === option.value ? 'secondary' : 'ghost'} onClick={() => setFilter(option.value)}>
              {option.label}
            </Button>
          ))}
        </div>

        <section className="space-y-3" aria-labelledby="builtin-theme-heading">
          <h2 id="builtin-theme-heading" className="text-sm font-semibold">Temas incluidos</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {visible.map((item) => (
              <ThemeCard key={item.id} theme={item} active={item.id === theme.id} onApply={() => apply(item.id)} />
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
