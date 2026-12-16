# Configuración

Español · [English](configuration.md)

Copia `.env.example` a `.env.local`. Guarda los secretos en `.env.local`, que git ignora. Vite también carga `.env`, `.env.[mode]` y `.env.[mode].local` si existen, así que no pongas secretos en un archivo que se versiona.

## Variables de compilación

Vite incorpora los valores `VITE_*` al paquete. Son públicos: nunca pongas secretos aquí.

| Variable | Por defecto | Efecto |
| --- | --- | --- |
| `VITE_PRODUCT_NAME` | `openQomu` | Nombre visible de esta instancia. El título del navegador se inyecta desde este valor al compilar. Usa el mismo texto en `CAPACITOR_APP_NAME` y en `PRODUCT_NAME` de los Workers de archivos y MCP. |
| `VITE_ACCESS_MODE` | `open` | Modo de acceso: `open` o `invite_only`. Ver [Autoalojamiento](self-hosting.es.md#instancia-cerrada-opcional). |
| `VITE_FIREBASE_API_KEY` | vacío | Clave web de Firebase. |
| `VITE_FIREBASE_AUTH_DOMAIN` | vacío | Dominio de Firebase Auth. |
| `VITE_FIREBASE_PROJECT_ID` | vacío | Proyecto de Firestore. |
| `VITE_FIREBASE_STORAGE_BUCKET` | vacío | Bucket de Firebase Storage. |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | vacío | Emisor de FCM. |
| `VITE_FIREBASE_APP_ID` | vacío | Identificador de la app de Firebase. |
| `VITE_DEMO_MODE` | `false` | Fuerza el modo local aunque haya Firebase. |
| `VITE_DEMO_AUTO` | `false` | En modo demo, entra directo al espacio al abrir `/`. |
| `VITE_USE_FIREBASE_EMULATORS` | `false` | Conecta Auth, Firestore y Storage a los emuladores locales. |
| `VITE_FILE_STORAGE` | `firestore` | Backend de archivos: `firestore`, `storage`, `s3` o `supabase`. |
| `VITE_FILES_URL` | vacío | URL del Worker de archivos. Obligatoria con `s3` y `supabase`. |
| `VITE_DRIVE_ENABLED` | `false` | Sincronización con Google Drive (solo backend `supabase`, requiere los secretos `GOOGLE_*` del Worker). |
| `VITE_PUSH_URL` | vacío | URL del Worker de push (`/notify`). Opcional. |
| `VITE_MCP_URL` | vacío | URL del servidor MCP. Opcional; oculta la configuración de IA cuando está vacía. |
| `VITE_PUBLIC_APP_URL` | origen actual | URL pública para enlaces compartidos. Obligatoria en la app Android. |
| `VITE_BASE_PATH` | `/` | Ruta base del paquete estático. Úsala con un subdirectorio como `/openqomu/` cuando el host no sirve la app en la raíz del dominio. `vite.config.ts` la lee del entorno y de `.env.local`. |
| `VITE_APP_LINK_HOSTS` | vacío | Hosts extra de App Links de Android, separados por comas. |
| `VITE_LANDING_URL` | `https://openqomu.qaly.dev` | Landing pública externa. |
| `VITE_APK_URL` | vacío | URL de descarga de la APK. Si está vacía, la sección Android se oculta. |
| `VITE_GOOGLE_WEB_CLIENT_ID` | vacío | Client ID web de Google para el login nativo. |

Las seis variables `VITE_FIREBASE_*` son obligatorias en conjunto. Con una configuración parcial la app usa el modo local y `npm run setup` indica cuáles faltan.

## Backends de archivos

| `VITE_FILE_STORAGE` | Binario en | Límite | Requisitos |
| --- | --- | --- | --- |
| `firestore` | Documento de Firestore | 700 KB por archivo | Ninguno (plan Spark) |
| `storage` | Firebase Storage | 25 MB por archivo | Plan Blaze, `storage.rules` |
| `s3` | Bucket compatible con S3 vía Worker | 25 MB por archivo | `files-worker` desplegado |
| `supabase` | Tablas de Supabase + bucket `files` vía Worker | 25 MB por archivo | `files-worker` desplegado, migraciones aplicadas |

## App nativa

Capacitor lee estas variables del entorno, no de `.env.local`:

| Variable | Por defecto | Efecto |
| --- | --- | --- |
| `CAPACITOR_APP_ID` | `app.openqomu` | Identificador de la app Android. |
| `CAPACITOR_APP_NAME` | `VITE_PRODUCT_NAME`, o `openQomu` | Nombre en el lanzador. Si esta variable no está definida, Capacitor usa `VITE_PRODUCT_NAME` del entorno. |

Propiedades de Gradle para `./gradlew`:

| Propiedad | Por defecto | Efecto |
| --- | --- | --- |
| `openqomuApplicationId` | `app.openqomu` | Identificador escrito en la APK. |
| `openqomuAppLinkHost` | `openqomu.example.com` | Host aceptado como App Link de Android. |

## Variables de los Workers

Cada Worker tiene su README y su `.dev.vars.example`. Los secretos se configuran con `wrangler secret put`; los valores públicos viven en `wrangler.jsonc`.

| Worker | Valores públicos | Secretos |
| --- | --- | --- |
| `files-worker` | `FIREBASE_PROJECT_ID`, `PRODUCT_NAME`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `FILES_ALLOWED_ORIGINS` | `FIREBASE_SERVICE_ACCOUNT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `FILE_URL_SECRET`. Supabase necesita además `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` y `ADMIN_SYNC_SECRET`. Drive necesita además `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `DRIVE_TOKEN_KEY` y `DRIVE_APP_URL`. |
| `push-worker` | `FIREBASE_PROJECT_ID`, `FCM_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `TASK_BACKFILL_ENABLED`, `PUSH_ALLOWED_ORIGINS` | `FIREBASE_SERVICE_ACCOUNT` |
| `mcp-worker` | `FIREBASE_PROJECT_ID`, `PRODUCT_NAME`, `MCP_SERVER_URL`, `MCP_ALLOWED_HOSTS`, `FILE_STORAGE`, `FIREBASE_STORAGE_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | `FIREBASE_SERVICE_ACCOUNT`. Las subidas de archivos necesitan además las credenciales del backend elegido: `S3_ACCESS_KEY_ID` y `S3_SECRET_ACCESS_KEY` para `s3`; `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` para `supabase`. |

## Validación

```bash
npm run setup        # crea .env.local si falta y lo valida
npm run check:private # falla si aparecen valores del despliegue privado
```
