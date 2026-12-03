import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, KeyRound, Loader2, Lock, LogIn, LogOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Logo } from '@/presentation/components/brand/logo'
import { useAuth, useContainer } from '@/app/auth-provider'
import { useWorkspaces } from '@/app/workspaces-provider'
import { isValidEmail } from '@/domain/services/workspace-service'
import { publicLandingUrl } from '@/lib/app-url'

type Phase = 'checking' | 'invited' | 'closed' | 'joining'

/**
 * Pantalla de acceso de una instancia cerrada (`VITE_ACCESS_MODE=invite_only`).
 * Si el correo de la sesión tiene una invitación vigente en
 * `accessInvites/{email}`, entra solo; si no, puede canjear un código.
 */
export function AccessPage() {
  const container = useContainer()
  const {
    session,
    signOut,
    signInWithGoogle,
    pending: signingIn,
    error: authError,
  } = useAuth()
  const { registerWorkspace, rememberWorkspace } = useWorkspaces()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [phase, setPhase] = useState<Phase>('checking')
  const [message, setMessage] = useState<string | null>(searchParams.get('motivo'))
  const [code, setCode] = useState(searchParams.get('code')?.toUpperCase() ?? '')
  const [pending, setPending] = useState(false)

  const enter = (workspace: { id: string }) => {
    rememberWorkspace(workspace.id)
    navigate(`/w/${workspace.id}/dashboard`, { replace: true })
  }

  // Entrada automática: la invitación vive en `accessInvites/{email}`.
  useEffect(() => {
    if (!session?.email) {
      setPhase('closed')
      return
    }
    let cancelled = false
    setPhase('checking')
    container.workspaces
      .getAccessInvite(session.email)
      .then(async (invite) => {
        if (cancelled) return
        if (!invite) {
          setPhase('closed')
          return
        }
        if (invite.expiresAtMs <= Date.now()) {
          setMessage('Tu invitación ha caducado. Pide una nueva a quien te invitó.')
          setPhase('closed')
          return
        }
        setPhase('joining')
        const workspace = await container.workspaces.acceptInvite(invite.code, session)
        await container.workspaces.deleteAccessInvite(session.email!).catch(() => {})
        registerWorkspace(workspace)
        if (!cancelled) enter(workspace)
      })
      .catch(() => {
        if (!cancelled) setPhase('closed')
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [container, session?.email])

  const joinWithCode = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!session || !code.trim()) return
    setPending(true)
    setMessage(null)
    try {
      const workspace = await container.workspaces.acceptInvite(code.trim().toUpperCase(), session)
      registerWorkspace(workspace)
      enter(workspace)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo unir al espacio.')
    } finally {
      setPending(false)
    }
  }

  const busy = phase === 'checking' || phase === 'joining'
  const validEmail = session?.email ? isValidEmail(session.email) : false
  const feedback = message ?? authError

  return (
    <div className="relative grid min-h-svh place-items-center overflow-hidden bg-background px-5 py-10">
      <div className="pointer-events-none absolute inset-0 hero-grid opacity-40" />
      <div className="pointer-events-none absolute left-1/2 top-0 size-[560px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/15 blur-3xl" />

      <div className="relative w-full max-w-lg">
        <div className="mb-6 flex justify-center">
          <Logo />
        </div>

        <div className="surface-glow rounded-2xl border bg-card/80 p-6 backdrop-blur sm:p-8">
          <div className="text-center">
            <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
              <Lock className="size-6" />
            </div>
            <h1 className="mt-4 text-2xl font-semibold tracking-[-0.03em]">Acceso por invitación</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Esta instancia solo admite cuentas invitadas. Entra con la misma cuenta de Google a
              la que se envió la invitación.
            </p>
            {validEmail && (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full border bg-muted/50 px-3 py-1 text-[0.68rem] text-muted-foreground">
                Sesión: <strong className="font-medium text-foreground">{session?.email}</strong>
              </p>
            )}
          </div>

          {busy && (
            <div className="mt-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {phase === 'joining' ? 'Entrando en tu espacio…' : 'Comprobando invitación…'}
            </div>
          )}

          {feedback && (
            <p className="mt-5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {feedback}
            </p>
          )}

          {!session && (
            <Button
              className="mt-6 w-full"
              disabled={signingIn}
              onClick={() => void signInWithGoogle()}
            >
              {signingIn ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <LogIn className="size-4" />
              )}
              Entrar con Google
            </Button>
          )}

          {!busy && session && (
            <form onSubmit={joinWithCode} className="mt-6 space-y-2">
              <label
                htmlFor="access-code"
                className="text-[0.65rem] font-medium uppercase tracking-wider text-muted-foreground"
              >
                ¿Tienes un código de invitación?
              </label>
              <div className="flex gap-2">
                <Input
                  id="access-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value.toUpperCase())}
                  placeholder="ABCDEFGHJK"
                  className="font-mono text-sm"
                  maxLength={12}
                  autoComplete="one-time-code"
                />
                <Button type="submit" disabled={pending || !code.trim()}>
                  <KeyRound className="size-4" />
                  Unirme
                </Button>
              </div>
            </form>
          )}

          <div className="mt-7 space-y-2 border-t pt-6">
            <p className="text-center text-[0.65rem] uppercase tracking-[0.18em] text-muted-foreground">
              ¿Buscas el producto abierto?
            </p>
            <Button
              asChild
              variant="outline"
              className="h-10 w-full gap-1.5 rounded-full px-5 text-sm"
            >
              <a href={publicLandingUrl()} target="_blank" rel="noreferrer">
                Visitar la web pública
                <ArrowUpRight className="size-3.5 opacity-70" />
              </a>
            </Button>
          </div>

          {session && (
            <button
              type="button"
              onClick={() => void signOut()}
              className="mx-auto mt-6 flex items-center gap-1.5 text-[0.68rem] text-muted-foreground transition-colors hover:text-foreground"
            >
              <LogOut className="size-3" /> Cerrar sesión
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
