// Utilidades HTTP compartidas por los backends del Worker de archivos.

export function allowedOrigin(env: { FILES_ALLOWED_ORIGINS?: string }, request: Request): string {
  const allowed = (env.FILES_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  if (allowed.length === 0) return '*'
  const origin = request.headers.get('origin') ?? ''
  return allowed.includes(origin) ? origin : allowed[0] ?? '*'
}

export function cors(
  env: { FILES_ALLOWED_ORIGINS?: string },
  request: Request,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    'access-control-allow-origin': allowedOrigin(env, request),
    'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers':
      'authorization, content-type, x-file-name, x-folder-id, x-admin-secret, range',
    'access-control-expose-headers':
      'content-length, content-disposition, content-type, etag, content-range, accept-ranges',
    'access-control-max-age': '86400',
    vary: 'origin',
    ...extra,
  }
}

export function text(
  env: { FILES_ALLOWED_ORIGINS?: string },
  request: Request,
  message: string,
  status: number,
): Response {
  return new Response(message, {
    status,
    headers: cors(env, request, { 'content-type': 'text/plain; charset=utf-8' }),
  })
}

export function json(
  env: { FILES_ALLOWED_ORIGINS?: string },
  request: Request,
  body: unknown,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: cors(env, request, { 'content-type': 'application/json; charset=utf-8' }),
  })
}

export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause instanceof Error ? error.cause.message : error.cause
  return cause ? `${error.message} (${String(cause)})` : error.message
}
