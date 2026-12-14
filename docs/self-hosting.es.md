# Autoalojamiento

Español · [English](self-hosting.md)

openQomu nunca llama a un servidor de los mantenedores del proyecto. Cada despliegue usa credenciales e infraestructura del operador.

## 1. Modo local

Sin backend ni configuración.

```bash
npm ci
npm run dev
```

La app detecta que faltan las variables `VITE_FIREBASE_*` y usa el adaptador de demostración: `localStorage` para metadatos e `IndexedDB` para archivos. Este modo es de un solo dispositivo y no tiene autenticación.

Para compilar y servir como estático:

```bash
npm ci
npm run build
# sirve dist/ con cualquier servidor HTTP
npx serve dist
```

## 2. Proyecto de Firebase

### Crear el proyecto

1. Crea un proyecto en la consola de Firebase.
2. Añade una app **Web** y copia su configuración.
3. Activa **Authentication → Google**.
4. Añade tu dominio futuro y `localhost` en **Authentication → Settings → Authorized domains**.
5. Crea una base de datos de Firestore en modo producción.

### Configurar el build

```bash
cp .env.example .env.local
```

Rellena los seis valores:

```
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
```

### Desplegar reglas e índices

```bash
npx firebase login
npx firebase use --add          # elige tu proyecto; escribe .firebaserc
npx firebase deploy --only firestore:rules,firestore:indexes
```

`firestore.rules` es la capa de autorización. Léela antes de abrir la instancia a otras personas.

### Emuladores

```bash
npm run emulators        # terminal 1
VITE_USE_FIREBASE_EMULATORS=true npm run dev   # terminal 2
```

Las pruebas de reglas usan los emuladores y nunca tocan un proyecto real:

```bash
npm run test:rules
```

## Instancia cerrada (opcional)

Por defecto, cualquiera con sesión puede crear su espacio y unirse con un código. Una instancia cerrada solo admite cuentas invitadas por su correo.

1. Compila con `VITE_ACCESS_MODE=invite_only`: la app oculta el onboarding y muestra un panel de acceso.
2. Crea en Firestore el documento `config/access` con `{ mode: 'invite_only' }`. Las reglas lo leen para bloquear la creación de espacios y exigir invitaciones ligadas al correo. **Sin ese documento la instancia sigue abierta**, aunque el compilado diga lo contrario: es la frontera real.
3. Crea el espacio inicial desde la consola de Firebase (`workspaces/{id}` y su `members/{uid}` con rol `owner`): la app cerrada no permite crear espacios.
4. Invita desde la página de Miembros: en modo cerrado, cada invitación se liga al correo del invitado (`accessInvites/{email}`). Con la sesión de ese correo se entra solo; quien no tenga invitación no puede entrar, y un miembro expulsado pierde su invitación.

## 3. Hosting estático

El resultado del build es un paquete estático con rutas en el cliente. Sirve cualquier host que devuelva `index.html` en rutas desconocidas.

- **Firebase Hosting:** `npx firebase deploy --only hosting`.
- **nginx/Caddy:** consulta `deploy/nginx.conf` y `deploy/Caddyfile`.
- **Docker:** ver más abajo.
- **GitHub Pages, Cloudflare Pages, Netlify, Vercel:** ejecuta `npm run build`, publica `dist/` y configura el fallback de SPA.
- **GitHub Actions:** `.github/workflows/pages.yml` compila y publica con las variables de tu repositorio.

Las variables de entorno se incorporan al paquete en tiempo de compilación. Vuelve a compilar cuando cambien; nunca publiques secretos, solo la configuración web de Firebase.

## 4. Docker

```bash
docker build \
  --build-arg VITE_FIREBASE_API_KEY=... \
  --build-arg VITE_FIREBASE_AUTH_DOMAIN=... \
  --build-arg VITE_FIREBASE_PROJECT_ID=... \
  --build-arg VITE_FIREBASE_STORAGE_BUCKET=... \
  --build-arg VITE_FIREBASE_MESSAGING_SENDER_ID=... \
  --build-arg VITE_FIREBASE_APP_ID=... \
  -t openqomu .
docker run --rm -p 8080:80 openqomu
```

Sin argumentos de compilación la imagen sirve el modo local. `docker-compose.yml` reenvía los argumentos de compilación `VITE_*` desde un archivo `.env` en la raíz del repositorio. Compose no lee `.env.local`. Esos argumentos incluyen el modo de acceso, el almacenamiento de archivos, Drive, push, MCP, la URL pública, la landing, los hosts de App Links, el client ID web de Google y `VITE_BASE_PATH`.

## 5. Worker de archivos (opcional)

Solo hace falta con `VITE_FILE_STORAGE=s3` o `VITE_FILE_STORAGE=supabase`. En el modo S3 guarda binarios en cualquier servicio compatible con S3; en el modo Supabase, metadatos y binarios viven en tu proyecto de Supabase. Ambos devuelven URLs firmadas.

### Backend S3

```bash
cd files-worker
npm ci
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT   # JSON del service account con acceso a Firestore
npx wrangler secret put S3_ACCESS_KEY_ID
npx wrangler secret put S3_SECRET_ACCESS_KEY
npx wrangler secret put FILE_URL_SECRET            # cadena aleatoria larga
```

Configura en `files-worker/wrangler.jsonc`: `FIREBASE_PROJECT_ID`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` y `FILES_ALLOWED_ORIGINS` (tu dominio y localhost para desarrollo).

```bash
npm run deploy
```

Después, en el build de la app: `VITE_FILE_STORAGE=s3` y `VITE_FILES_URL=https://<host-del-worker>`.

### Backend Supabase

1. Aplica las migraciones de `supabase/migrations` en tu proyecto (SQL editor o `supabase db push`). Crean `workspace_members`, `files`, `file_folders` y el bucket privado `files`.
2. Configura los secretos:

```bash
npx wrangler secret put SUPABASE_URL              # https://<ref>.supabase.co
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put ADMIN_SYNC_SECRET         # cadena aleatoria larga
npm run deploy
```

3. Compila la app con `VITE_FILE_STORAGE=supabase` y `VITE_FILES_URL=https://<host-del-worker>`.
4. Sincroniza la membresía del espacio a `workspace_members` con `POST /admin/members` (`x-admin-secret`) cuando cambien los miembros; el Worker valida contra esa tabla.

### Google Drive (opcional)

Con `VITE_DRIVE_ENABLED=true` y el backend Supabase, un espacio puede sincronizarse con una carpeta de Drive:

1. Crea un cliente OAuth **web** en Google Cloud con el redirect `https://<host-del-worker>/drive/callback` y el scope `https://www.googleapis.com/auth/drive`.
2. Configura los secretos del Worker: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `DRIVE_TOKEN_KEY` (32 bytes en base64) y `DRIVE_APP_URL` (origen de la app para volver tras autorizar).
3. Habilita el cron del Worker (cada minuto) para el ciclo de sincronización en `files-worker/wrangler.jsonc` (`triggers.crons`), o invoca `POST /admin/drive/tick` con `x-admin-secret`.
4. En Ajustes → Almacenamiento, conecta Drive y fija la carpeta raíz.

Solo se sincroniza lo que está dentro de la carpeta raíz elegida; los archivos de la raíz de «Mi unidad» se ignoran aunque cambien. El sync nunca sobrescribe a ciegas: si los dos lados cambiaron, guarda una copia con sufijo de conflicto. Docs y docx se editan desde openQomu; Sheets, Slides y binarios son de solo lectura. Si un archivo sale de la carpeta sincronizada o se elimina en Drive, su copia pasa a la papelera de openQomu y deja de estar enlazada (se puede restaurar como archivo local). Las carpetas también se replican en ambos sentidos: crearlas, renombrarlas o moverlas en openQomu se refleja en Drive y viceversa; si una carpeta desaparece en un lado, se elimina del árbol en el otro (su contenido pasa a la papelera). Además, cada ciclo recorre el árbol completo para corregir diferencias que no generan eventos (papelera antigua, archivos movidos fuera o elementos que faltan): restaura lo que sigue en Drive y retira lo que ya no está. También puedes forzar una pasada desde **Archivos → Sincronizar Drive**.

Alternativas sin Worker: `VITE_FILE_STORAGE=firestore` (archivos pequeños, ≤700 KB) o `VITE_FILE_STORAGE=storage` con Firebase Storage (plan Blaze).

## 6. Worker de push (opcional)

Envía notificaciones FCM, purga los mensajes eliminados caducados y borra las tareas completadas a los 15 días. Sin él la app funciona, pero no hay notificaciones, las lápidas permanecen en Firestore y las tareas hechas nunca se purgan.

1. Crea una cuenta de servicio con `roles/datastore.user`, `roles/firebasecloudmessaging.admin` y `roles/storage.objectAdmin` (solo si usas Firebase Storage para adjuntos).
2. Configura el secreto de la cuenta de servicio. `FIREBASE_PROJECT_ID` y `FCM_PROJECT_ID` son variables públicas de `wrangler.jsonc`, no secretos:

```bash
cd push-worker
npm ci
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
npm run deploy
```

3. Define `FIREBASE_PROJECT_ID`, `FCM_PROJECT_ID` y `PUSH_ALLOWED_ORIGINS` en `wrangler.jsonc` y despliega. Si usas Firebase Storage, define `FIREBASE_STORAGE_BUCKET`; si no, se deduce de la URL de cada archivo.
4. En el build de la app: `VITE_PUSH_URL=https://<host-del-worker>/notify`.

El Worker expone `/health` y `/notify` y ejecuta un cron de un minuto que procesa la cola. Cada 15 minutos borra los mensajes cuyo `deletedAt` supera una hora y purga las tareas completadas hace más de 15 días. La purga quita comentarios, metadatos de adjuntos y referencias de dependencias, también en tableros pausados o deprecados. También borra los binarios guardados en Firestore o Firebase Storage. Los binarios de S3, Supabase y el backend local permanecen en su almacén, porque este Worker no tiene esas credenciales.

## 7. Worker MCP (opcional)

Cada despliegue aloja su propio servidor MCP. No hay un MCP público de openQomu: el token de una instancia no sirve en otra.

Guía completa: [mcp.es.md](mcp.es.md).

Resumen:

```bash
cd mcp-worker
npm ci
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
npm run deploy
```

Configura `FIREBASE_PROJECT_ID`, `MCP_SERVER_URL` con la URL desplegada y `/mcp`, y `MCP_ALLOWED_HOSTS` con tu host. En la app: `VITE_MCP_URL=https://<host-del-worker>/mcp`. La skill se sirve en `/skill/SKILL.md`.

## 8. App Android (opcional)

1. Crea una app Android en Firebase con tu propio identificador y descarga `google-services.json` en `android/app/`.
2. Compila con tus identificadores:

```bash
CAPACITOR_APP_ID=app.example.openqomu \
VITE_PUBLIC_APP_URL=https://app.example.com \
npm run build
npx cap sync android
cd android
./gradlew assembleRelease -PopenqomuApplicationId=app.example.openqomu -PopenqomuAppLinkHost=app.example.com
```

3. Firma: copia `android/keystore.properties.example` a `android/keystore.properties` y rellénalo, o pasa los valores como secretos de CI: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` y `ANDROID_KEY_PASSWORD`.
   La verificación de App Links necesita `public/.well-known/assetlinks.json` con tu nombre de paquete y las huellas de tu certificado de firma. Parte de `public/.well-known/assetlinks.json.example`; el archivo real está ignorado por git porque identifica tu certificado de publicación.
4. Publica la APK y define `VITE_APK_URL` para que la app ofrezca actualizaciones. Sin esa variable la sección Android se oculta. El Worker opcional de `apk-worker/` sirve la APK desde un KV de Cloudflare (ver su README).

Cambiar el identificador implica una instalación nueva; no puede actualizar una app publicada con otro identificador.

## 9. Lista de comprobación antes de publicar

- [ ] `npm run build` funciona con las variables de producción.
- [ ] Reglas de Firestore desplegadas y revisadas.
- [ ] Los dominios autorizados incluyen tu dominio real.
- [ ] `npm run check:private` pasa.
- [ ] Copias de seguridad de Firestore configuradas.
- [ ] Workers opcionales desplegados y sus URLs en el build.
