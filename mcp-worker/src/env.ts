export interface Env {
  FIREBASE_PROJECT_ID: string
  FIREBASE_SERVICE_ACCOUNT: string
  /** Solo en desarrollo: apunta al emulador de Firestore y omite OAuth. */
  FIREBASE_EMULATOR_HOST?: string
  MCP_SERVER_URL?: string
  MCP_ALLOWED_HOSTS?: string
}
