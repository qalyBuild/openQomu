import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Toaster } from 'sonner'
import { RotateCcw, LogOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AppContainer } from '@/domain/ports'
import { isInviteOnly } from '@/config/access'
import { ContainerProvider, AuthProvider, useAuth, useContainer } from './auth-provider'
import { ThemeProvider, useTheme } from './theme-provider'
import { ThemeProfileSync } from './theme-profile-sync'
import { GlassBackdrop } from './theme/glass-backdrop'
import { WorkspacesProvider, useWorkspaces } from './workspaces-provider'
import { MobileRuntime } from './mobile-runtime'
import { ErrorBoundary } from './error-boundary'
import { LoadingScreen } from '@/presentation/components/common/loading-screen'
import { EntryPage } from '@/presentation/pages/entry-page'
import { AccessPage } from '@/presentation/pages/access-page'
import { NotFoundPage } from '@/presentation/pages/not-found-page'

const WorkspaceRoute = lazy(() =>
  import('./workspace-route').then((module) => ({ default: module.WorkspaceRoute })),
)
const OnboardingPage = lazy(() =>
  import('@/presentation/pages/onboarding-page').then((module) => ({
    default: module.OnboardingPage,
  })),
)
const JoinPage = lazy(() =>
  import('@/presentation/pages/join-page').then((module) => ({ default: module.JoinPage })),
)
const DashboardPage = lazy(() =>
  import('@/presentation/pages/dashboard-page').then((module) => ({
    default: module.DashboardPage,
  })),
)
const ChatPage = lazy(() =>
  import('@/presentation/pages/chat-page').then((module) => ({ default: module.ChatPage })),
)
const BoardsPage = lazy(() =>
  import('@/presentation/pages/boards-page').then((module) => ({
    default: module.BoardsPage,
  })),
)
const BoardPage = lazy(() =>
  import('@/presentation/pages/board-page').then((module) => ({ default: module.BoardPage })),
)
const PagesPage = lazy(() =>
  import('@/presentation/pages/pages-page').then((module) => ({ default: module.PagesPage })),
)
const PageEditorPage = lazy(() =>
  import('@/presentation/pages/page-editor-page').then((module) => ({
    default: module.PageEditorPage,
  })),
)
const FilesPage = lazy(() =>
  import('@/presentation/pages/files-page').then((module) => ({ default: module.FilesPage })),
)
const MembersPage = lazy(() =>
  import('@/presentation/pages/members-page').then((module) => ({
    default: module.MembersPage,
  })),
)
const SettingsPage = lazy(() =>
  import('@/presentation/pages/settings-page').then((module) => ({
    default: module.SettingsPage,
  })),
)
const ThemesPage = lazy(() =>
  import('@/presentation/pages/themes-page').then((module) => ({
    default: module.ThemesPage,
  })),
)

function RequireAuth() {
  const { status } = useAuth()
  const location = useLocation()
  if (status === 'loading') return <LoadingScreen />
  if (status === 'anonymous') {
    const target = `${location.pathname}${location.search}`
    try {
      sessionStorage.setItem('openqomu:return-to', target)
    } catch {
      /* sin almacenamiento */
    }
    return <Navigate to="/" replace state={{ from: target }} />
  }
  return <Outlet />
}

function AppGate() {
  const container = useContainer()
  const {
    workspaces,
    loading,
    error,
    activeWorkspaceId,
    refresh,
    registerWorkspace,
    rememberWorkspace,
  } = useWorkspaces()
  const { signOut, session } = useAuth()
  const navigate = useNavigate()
  const inviteChecked = useRef(false)
  const [joining, setJoining] = useState(false)

  // Instancia cerrada: si hay una invitación ligada a este correo, se canjea
  // sola en cuanto el usuario tiene sesión y ningún espacio.
  useEffect(() => {
    if (!isInviteOnly()) return
    if (loading || workspaces.length > 0 || !session?.email) return
    if (inviteChecked.current) return
    inviteChecked.current = true
    let cancelled = false
    container.workspaces
      .getAccessInvite(session.email)
      .then(async (invite) => {
        if (cancelled || !invite || invite.expiresAtMs <= Date.now()) return
        setJoining(true)
        const workspace = await container.workspaces.acceptInvite(invite.code, session)
        await container.workspaces.deleteAccessInvite(session.email!).catch(() => {})
        registerWorkspace(workspace)
        rememberWorkspace(workspace.id)
        if (!cancelled) navigate(`/w/${workspace.id}/dashboard`, { replace: true })
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setJoining(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    container,
    loading,
    navigate,
    registerWorkspace,
    rememberWorkspace,
    session,
    workspaces.length,
  ])
  if (error) {
    return (
      <div className="grid min-h-svh place-items-center bg-background p-6 text-center">
        <div className="max-w-md">
          <div className="mx-auto grid size-12 place-items-center rounded-2xl border border-destructive/25 bg-destructive/10 text-xl">
            ⚠️
          </div>
          <h1 className="mt-4 text-lg font-semibold tracking-tight">
            No se pudieron cargar tus espacios
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{error}</p>
          <div className="mt-5 flex justify-center gap-2">
            <Button onClick={refresh}>
              <RotateCcw className="size-4" /> Reintentar
            </Button>
            <Button variant="outline" onClick={() => void signOut()}>
              <LogOut className="size-4" /> Cerrar sesión
            </Button>
          </div>
        </div>
      </div>
    )
  }
  if (loading) return <LoadingScreen label="Cargando tus espacios…" />
  if (joining) return <LoadingScreen label="Entrando en tu espacio…" />
  if (workspaces.length === 0) {
    return <Navigate to={isInviteOnly() ? '/access' : '/onboarding'} replace />
  }
  const target =
    workspaces.find((workspace) => workspace.id === activeWorkspaceId) ?? workspaces[0]
  return <Navigate to={`/w/${target.id}/dashboard`} replace />
}

function WorkspaceFallback() {
  const { workspaceId = '' } = useParams()
  // Absoluto: una ruta desconocida bajo /w/… no debe resolverse en relativo
  // (producía /dashboard/dashboard/… en bucle).
  return <Navigate to={`/w/${workspaceId}/dashboard`} replace />
}

function JoinRedirect() {
  const { code = '' } = useParams()
  // En instancia cerrada el código solo se canjea desde el panel de acceso,
  // donde se comprueba además la invitación ligada al correo.
  if (isInviteOnly()) {
    return <Navigate to={`/access?code=${encodeURIComponent(code)}`} replace />
  }
  return <JoinPage />
}

function ThemedToaster() {
  const { scheme } = useTheme()
  return (
    <Toaster
      theme={scheme}
      position="bottom-right"
      closeButton
      richColors
      toastOptions={{ className: 'font-sans' }}
    />
  )
}

export function App({ container }: { container: AppContainer }) {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <GlassBackdrop />
        <ContainerProvider container={container}>
          <AuthProvider>
            <ThemeProfileSync />
            <WorkspacesProvider>
              <TooltipProvider delayDuration={200}>
                <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
                  <MobileRuntime />
                  <Suspense fallback={<LoadingScreen />}>
                    <Routes>
                      <Route path="/" element={<EntryPage />} />
                      <Route path="/join/:code" element={<JoinRedirect />} />
                      <Route element={<RequireAuth />}>
                        <Route path="/app" element={<AppGate />} />
                        {!isInviteOnly() && (
                          <Route path="/onboarding" element={<OnboardingPage />} />
                        )}
                        {isInviteOnly() && <Route path="/access" element={<AccessPage />} />}
                        <Route path="/w/:workspaceId" element={<WorkspaceRoute />}>
                          <Route index element={<Navigate to="dashboard" replace />} />
                          <Route path="dashboard" element={<DashboardPage />} />
                          <Route path="c/:channelId" element={<ChatPage />} />
                          <Route path="boards" element={<BoardsPage />} />
                          <Route path="boards/:boardId" element={<BoardPage />} />
                          <Route path="pages" element={<PagesPage />} />
                          <Route path="pages/:pageId" element={<PageEditorPage />} />
                          <Route path="files" element={<FilesPage />} />
                          <Route path="members" element={<MembersPage />} />
                          <Route path="themes" element={<ThemesPage />} />
                          <Route path="settings" element={<SettingsPage />} />
                          <Route path="*" element={<WorkspaceFallback />} />
                        </Route>
                      </Route>
                      <Route path="*" element={<NotFoundPage />} />
                    </Routes>
                  </Suspense>
                </BrowserRouter>
                <ThemedToaster />
              </TooltipProvider>
            </WorkspacesProvider>
          </AuthProvider>
        </ContainerProvider>
      </ThemeProvider>
    </ErrorBoundary>
  )
}
