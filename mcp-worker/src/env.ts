export interface Env {
  FIREBASE_PROJECT_ID: string
  FIREBASE_SERVICE_ACCOUNT: string
  /** Solo en desarrollo: apunta al emulador de Firestore y omite OAuth. */
  FIREBASE_EMULATOR_HOST?: string
  MCP_SERVER_URL?: string
  MCP_ALLOWED_HOSTS?: string
  /** Nombre visible de esta instancia. Vacío significa openQomu. */
  PRODUCT_NAME?: string
  /** Backend de archivos; si falta se deduce de las credenciales configuradas. */
  FILE_STORAGE?: string
  /** Bucket de Firebase Storage para el backend storage. */
  FIREBASE_STORAGE_BUCKET?: string
  S3_ENDPOINT?: string
  S3_REGION?: string
  S3_BUCKET?: string
  S3_ACCESS_KEY_ID?: string
  S3_SECRET_ACCESS_KEY?: string
  SUPABASE_URL?: string
  SUPABASE_SERVICE_ROLE_KEY?: string
}

export function productName(env: { PRODUCT_NAME?: string }): string {
  const name = env.PRODUCT_NAME?.trim()
  return name || 'openQomu'
}
