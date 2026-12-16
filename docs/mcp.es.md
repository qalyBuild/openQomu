# Servidor MCP

Español · [English](mcp.md)

openQomu no aloja un servidor MCP público. Cada instancia despliega el suyo en Cloudflare Workers. El token de una instancia no sirve en otra.

Esta guía cubre el despliegue completo: cuenta de servicio, Worker, conexión de la app, tokens, instalación de la skill y verificación. El Worker es opcional: sin él la app funciona, pero la sección **Ajustes → IA** queda oculta.

## Requisitos

- Cuenta de Cloudflare con Workers.
- Proyecto de Firebase con Firestore y la app de openQomu ya desplegada.
- Cuenta de servicio de Google Cloud con `roles/datastore.user` (y `roles/storage.objectAdmin` solo si usas el backend de archivos Firebase Storage).
- Node.js y npm.
- Un host HTTPS para el Worker: dominio propio o `<worker>.<cuenta>.workers.dev`.

## 1. Cuenta de servicio

1. Abre Google Cloud Console en el proyecto de Firebase.
2. Ve a **IAM y administración → Cuentas de servicio**.
3. Crea una cuenta de servicio, por ejemplo `openqomu-mcp`.
4. Asígnale solo el rol **Datastore User** (`roles/datastore.user`). Añade **Storage Object Admin** (`roles/storage.objectAdmin`) solo si `upload_task_attachment` usa el backend `storage`. No uses propietario ni Firebase Admin.
5. Crea una clave JSON y guárdala fuera del repositorio.

El Worker usa Firestore REST con esa cuenta. La cuenta se salta las reglas de Firestore, así que el Worker comprueba por su cuenta la membresía al espacio y los scopes del token.

## 2. Configurar el Worker

Edita `mcp-worker/wrangler.jsonc`:

```jsonc
{
  "vars": {
    "FIREBASE_PROJECT_ID": "tu-proyecto",
    "MCP_SERVER_URL": "https://mcp.example.com/mcp",
    "MCP_ALLOWED_HOSTS": "mcp.example.com"
  }
}
```

- `FIREBASE_PROJECT_ID`: ID del proyecto de Firebase, no el nombre visible.
- `MCP_SERVER_URL`: URL pública exacta del endpoint, con `/mcp`.
- `MCP_ALLOWED_HOSTS`: hosts permitidos separados por comas, sin esquema. Si usas `workers.dev`, será algo como `openqomu-mcp.tu-cuenta.workers.dev`.

Si usas un dominio propio, configúralo primero en Cloudflare Workers y usa ese host en las dos variables. Mantén `MCP_ALLOWED_HOSTS` con todos los hosts válidos.

### Subida de archivos

`upload_task_attachment` guarda los binarios en el mismo backend que la app. Define `FILE_STORAGE` como `firestore`, `storage`, `s3` o `supabase`; si está vacío se deduce de las credenciales configuradas. Añade las credenciales de ese backend al Worker MCP:

- `firestore`: sin configuración extra; máximo 700 KB por archivo.
- `storage`: define `FIREBASE_STORAGE_BUCKET` y da a la cuenta de servicio `roles/storage.objectAdmin`.
- `s3`: define `S3_ENDPOINT`, `S3_REGION` y `S3_BUCKET` en `wrangler.jsonc`, y los secretos `S3_ACCESS_KEY_ID` y `S3_SECRET_ACCESS_KEY`.
- `supabase`: define los secretos `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`.

Sin `FILE_STORAGE`, el orden es `supabase`, luego `storage`, luego `s3` y por último `firestore`. La tool acepta contenido base64 de hasta 25 MB y añade el ID del archivo a `attachmentIds` de la tarea.

## 3. Desplegar el Worker

```bash
cd mcp-worker
npm ci
npx wrangler login
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
npm run deploy
```

Pega el JSON completo de la cuenta de servicio cuando `wrangler` lo pida. `FIREBASE_PROJECT_ID` va en `wrangler.jsonc`; no hace falta repetirlo como secreto.

El Worker expone:

- `POST /mcp`: servidor MCP con transporte Streamable HTTP.
- `GET /skill/SKILL.md`: skill pública, sin autenticación.
- El resto de rutas responde `404`.

Autenticación: `Authorization: Bearer openqomu_mcp_...`. No hay OAuth. Los clientes que lo exijan no funcionarán.

## 4. Conectar la app

Añade la URL al build:

```dotenv
VITE_MCP_URL=https://mcp.example.com/mcp
```

En desarrollo va en `.env.local`; en producción, en las variables del proveedor de hosting o en los argumentos de Docker. Es una variable de compilación: después de cambiarla hay que volver a compilar.

Si `VITE_MCP_URL` está vacía, la app oculta **Ajustes → IA**.

## 5. Crear un token

1. Entra en openQomu como usuario.
2. Abre **Ajustes → IA**.
3. Crea un token con nombre y scopes:
   - `openqomu:read`: consultar espacios, tableros, tareas, miembros, comentarios, documentos, canales y mensajes.
   - `openqomu:write`: crear, actualizar, mover y borrar tareas, tableros, comentarios, documentos, canales y mensajes; subir adjuntos; asignar reviewer.
4. Copia el token y guárdalo fuera del repositorio.

Guárdalo en `OPENQOMU_MCP_TOKEN` o en un archivo con permisos `600`:

```bash
mkdir -p ~/.config/openqomu
printf '%s' '<TU_TOKEN>' > ~/.config/openqomu/token
chmod 600 ~/.config/openqomu/token
```

El Worker localiza el token por su hash SHA-256 en `mcpTokens/{hash}`. El documento solo lo puede leer su dueño. Al eliminar el token desde la app, deja de funcionar.

No reutilices el token de otro despliegue: cada uno tiene su propio proyecto y sus propios tokens.

## 6. Instalar la skill

La skill enseña al agente a usar las tools, resolver nombres a IDs y respetar la autorización. No da conectividad por sí sola.

La forma recomendada es **Ajustes → IA → Copiar prompt**: el prompt detecta el harness, instala la skill, configura el MCP y verifica con `list_workspaces`.

La skill también se sirve en:

```text
https://mcp.example.com/skill/SKILL.md
```

Ejemplo para OpenCode:

```bash
mkdir -p .opencode/skills/openqomu
curl -fsSL https://mcp.example.com/skill/SKILL.md \
  -o .opencode/skills/openqomu/SKILL.md
```

En otros clientes, consulta la sección de instalación de la propia skill o usa el prompt de la app. No escribas el token en la skill ni en archivos versionados.

## 7. Verificar

1. Comprueba que `OPENQOMU_MCP_TOKEN` existe sin imprimir su valor.
2. Reinicia el cliente MCP si hace falta.
3. Llama a `list_workspaces`: debe devolver espacios reales.
4. Llama a `list_boards` del primer espacio y a `list_tasks`.
5. Prueba una escritura solo si el token tiene `openqomu:write`.

Errores frecuentes:

| Error | Causa |
| --- | --- |
| `401` | Token ausente, inválido o revocado. |
| `403` | El usuario no pertenece al espacio o falta `openqomu:write`. |
| `404` | ID inexistente, ruta incorrecta o instancia equivocada. |
| `429` | Demasiadas peticiones. Espera y reintenta. |
| `Host not allowed` | El host no está en `MCP_ALLOWED_HOSTS`. |
| `500` al verificar el token | Cuenta de servicio mal configurada o sin acceso a Firestore. |

## 8. Desarrollo local

```bash
cd mcp-worker
npm ci
cp .dev.vars.example .dev.vars
```

Rellena `FIREBASE_SERVICE_ACCOUNT` con el JSON en una línea y `FIREBASE_PROJECT_ID` con tu proyecto. Después:

```bash
npm run dev
```

Endpoint local: `http://127.0.0.1:8788/mcp`. En la app:

```dotenv
VITE_MCP_URL=http://127.0.0.1:8788/mcp
```

El Worker local usa el Firestore real del proyecto. No usa los emuladores de la app: si pruebas escrituras, usa un proyecto de desarrollo.

## 9. Seguridad y operación

- La cuenta de servicio es el secreto más crítico. Necesita `roles/datastore.user`, y `roles/storage.objectAdmin` solo cuando el backend de archivos es `storage`.
- El Worker se salta las reglas de Firestore; la autorización se valida en código con membresía y scopes.
- Las escrituras quedan en `mcpAuditLogs`.
- El rate limit es de 60 peticiones por minuto y token, por isolate. No es global.
- Los tokens se gestionan en **Ajustes → IA**. Para rotar uno, crea otro y elimina el anterior.
- No hay OAuth en esta versión.
- La skill es pública; no contiene secretos.

## Referencia

- [ADR 0004: MCP remoto para integración con IA](adr/0004-remote-mcp.md)
- [README del Worker](../mcp-worker/README.md)
- [Autoalojamiento](self-hosting.es.md)
