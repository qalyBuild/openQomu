export interface Env {
  FIREBASE_PROJECT_ID: string
  /** JSON del service account con permisos de Firestore. */
  FIREBASE_SERVICE_ACCOUNT: string
  /** Endpoint del almacenamiento compatible con S3. */
  S3_ENDPOINT: string
  S3_REGION: string
  S3_BUCKET: string
  S3_ACCESS_KEY_ID: string
  S3_SECRET_ACCESS_KEY: string
  /** Secreto para firmar las URLs temporales de descarga. */
  FILE_URL_SECRET: string
  FILES_ALLOWED_ORIGINS?: string
  /** Backend Supabase (opcional). Si está configurado, tiene prioridad sobre S3. */
  SUPABASE_URL?: string
  /** Service role: el Worker es el único que toca tablas y bucket. */
  SUPABASE_SERVICE_ROLE_KEY?: string
  /** Secreto para resincronizar miembros desde Firestore a Supabase. */
  ADMIN_SYNC_SECRET?: string
  /** Cliente OAuth de Google (Drive). Sin las tres, el sync queda desactivado. */
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  GOOGLE_REDIRECT_URI?: string
  /** Clave de 32 bytes en base64 para cifrar el refresh token. */
  DRIVE_TOKEN_KEY?: string
  /** Origen al que se vuelve tras autorizar Drive. */
  DRIVE_APP_URL?: string
  /** Nombre visible de esta instancia. Vacío significa openQomu. */
  PRODUCT_NAME?: string
}

export function productName(env: { PRODUCT_NAME?: string }): string {
  const name = env.PRODUCT_NAME?.trim()
  return name || 'openQomu'
}

/** ¿Está configurado el acceso a Google Drive? */
export function driveConfigured(env: Env): boolean {
  return Boolean(
    env.GOOGLE_CLIENT_ID &&
      env.GOOGLE_CLIENT_SECRET &&
      env.GOOGLE_REDIRECT_URI &&
      env.DRIVE_TOKEN_KEY &&
      env.ADMIN_SYNC_SECRET,
  )
}

/** Vida de las URLs firmadas de descarga. */
export const SIGNED_URL_TTL_SECONDS = 60 * 60
/** Tope por archivo aceptado por el Worker (igual que la app). */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
