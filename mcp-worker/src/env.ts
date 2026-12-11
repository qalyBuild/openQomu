export interface Env {
  FIREBASE_PROJECT_ID: string
  FIREBASE_SERVICE_ACCOUNT: string
  /** Solo en desarrollo: apunta al emulador de Firestore y omite OAuth. */
  FIREBASE_EMULATOR_HOST?: string
  MCP_SERVER_URL?: string
  MCP_ALLOWED_HOSTS?: string
  /** Nombre visible de esta instancia. Vacío significa openQomu. */
  PRODUCT_NAME?: string
}

export function productName(env: { PRODUCT_NAME?: string }): string {
  const name = env.PRODUCT_NAME?.trim()
  return name || 'openQomu'
}
