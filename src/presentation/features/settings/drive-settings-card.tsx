import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Check, FolderTree, Link2, RefreshCw, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useContainer } from '@/app/auth-provider'
import { useWorkspaceData } from '@/app/workspace-data-provider'
import { formatRelative } from '@/lib/date'
import { PRODUCT_NAME } from '@/config/product'
import type { DriveStatus } from '@/domain/ports'

export function DriveSettingsCard() {
  const { workspace } = useWorkspaceData()
  const container = useContainer()
  const drive = container.drive
  const [params, setParams] = useSearchParams()
  const [status, setStatus] = useState<DriveStatus | null>(null)
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)

  useEffect(() => {
    if (!drive) return
    let active = true
    let attempt = 0
    const load = () => {
      drive
        .status(workspace.id)
        .then((next) => {
          if (!active) return
          setStatus(next)
          setLoadError(null)
        })
        .catch((error: unknown) => {
          if (!active) return
          attempt += 1
          if (attempt < 3) {
            window.setTimeout(load, 800)
            return
          }
          setLoadError(error instanceof Error ? error.message : 'No se pudo leer el estado de Drive.')
        })
    }
    load()
    return () => {
      active = false
    }
  }, [drive, workspace.id])

  useEffect(() => {
    if (params.get('drive') !== 'connected') return
    toast.success('Google Drive conectado. Elige la carpeta raíz.')
    const next = new URLSearchParams(params)
    next.delete('drive')
    setParams(next, { replace: true })
  }, [params, setParams])

  if (!drive) return null

  const connect = async () => {
    setBusy('connect')
    try {
      window.location.href = await drive.connectUrl(workspace.id)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo conectar Drive.')
      setBusy(null)
    }
  }

  const saveFolder = async () => {
    if (!folder.trim()) return
    setBusy('folder')
    try {
      await drive.setRoot(workspace.id, folder.trim())
      setStatus(await drive.status(workspace.id))
      setFolder('')
      toast.success('Carpeta raíz guardada.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo guardar la carpeta.')
    } finally {
      setBusy(null)
    }
  }

  const sync = async () => {
    setBusy('sync')
    setSyncError(null)
    try {
      const summary = await drive.sync(workspace.id)
      setStatus(await drive.status(workspace.id))
      const detail = summary.errors[0] ? ` Aviso: ${summary.errors[0]}` : ''
      toast.success(
        `Sincronizado: ${summary.pulled} bajados, ${summary.pushed} subidos, ${summary.conflicts} conflictos.${detail}`,
      )
      setSyncError(summary.errors[0] ?? null)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No se pudo sincronizar.'
      setSyncError(message)
      toast.error(message)
    } finally {
      setBusy(null)
    }
  }

  const disconnect = async () => {
    setBusy('disconnect')
    try {
      await drive.disconnect(workspace.id)
      setStatus(await drive.status(workspace.id))
      toast.success(`Drive desconectado. Los archivos siguen en ${PRODUCT_NAME}.`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo desconectar Drive.')
    } finally {
      setBusy(null)
    }
  }

  const connected = Boolean(status?.connected)
  const configured = status?.configured !== false

  return (
    <div className="mt-4 rounded-2xl border bg-card/60 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <FolderTree className="size-4 text-muted-foreground" /> Google Drive
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Sincronización bidireccional con una carpeta de Drive. Los conflictos se guardan como
            copia; nunca se sobrescribe nada.
          </p>
        </div>
        <Badge variant="outline" className="text-[0.62rem]">
          {connected ? (status?.status === 'revoked' ? 'Acceso revocado' : 'Conectado') : 'Sin conectar'}
        </Badge>
      </div>

      {syncError && (
        <p className="mt-3 rounded-lg bg-destructive/10 p-2.5 text-[0.7rem] text-destructive">
          {syncError}
        </p>
      )}

      {loadError && (
        <p className="mt-3 rounded-lg bg-destructive/10 p-2.5 text-[0.7rem] text-destructive">
          {loadError}
        </p>
      )}

      {!configured && (
        <p className="mt-3 rounded-lg bg-amber-500/10 p-2.5 text-[0.7rem] text-amber-700 dark:text-amber-400">
          Faltan las variables GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI o
          DRIVE_TOKEN_KEY en el Worker.
        </p>
      )}

      {connected && (
        <div className="mt-3 grid gap-1 text-xs text-muted-foreground">
          <p>
            Cuenta: <span className="text-foreground">{status?.accountEmail || 'desconocida'}</span>
          </p>
          <p>
            Carpeta raíz:{' '}
            <span className="font-mono text-[0.7rem] text-foreground">
              {status?.rootFolderId || 'sin elegir'}
            </span>
          </p>
          <p>
            Último sync:{' '}
            {status?.lastSyncAt ? formatRelative(status.lastSyncAt) : 'todavía no se ha ejecutado'}
          </p>
          {status?.lastError && (
            <p className="text-amber-600 dark:text-amber-400">Último aviso: {status.lastError}</p>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {!connected ? (
          <Button size="sm" onClick={connect} disabled={!configured || busy !== null}>
            <Link2 className="me-1.5 size-3.5" />
            Conectar Drive
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={sync} disabled={busy !== null}>
              <RefreshCw className={busy === 'sync' ? 'me-1.5 size-3.5 animate-spin' : 'me-1.5 size-3.5'} />
              Sincronizar ahora
            </Button>
            <Button size="sm" variant="ghost" onClick={disconnect} disabled={busy !== null}>
              <Unplug className="me-1.5 size-3.5" />
              Desconectar
            </Button>
          </>
        )}
      </div>

      {connected && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <label
              htmlFor="drive-root"
              className="text-[0.7rem] font-medium text-muted-foreground"
            >
              Enlace de la carpeta raíz en Drive
            </label>
            <Input
              id="drive-root"
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
              placeholder="https://drive.google.com/drive/folders/…"
              className="mt-1 h-8 text-xs"
            />
          </div>
          <Button size="sm" variant="outline" onClick={saveFolder} disabled={busy !== null}>
            <Check className="me-1.5 size-3.5" />
            Guardar
          </Button>
        </div>
      )}
    </div>
  )
}
