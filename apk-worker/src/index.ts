// Sirve la APK de la app Android desde un KV de Cloudflare, sin subir
// binarios al hosting de Firebase.
interface Env {
  APK_BUCKET: KVNamespace
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'range, if-none-match',
  'access-control-expose-headers': 'content-length, etag',
}

function response(body: BodyInit | null, status: number, headers: Record<string, string>): Response {
  return new Response(body, { status, headers: { ...CORS, ...headers } })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'OPTIONS') return response(null, 204, {})
    if (url.pathname === '/health') {
      return response(JSON.stringify({ ok: true }), 200, {
        'content-type': 'application/json; charset=utf-8',
      })
    }

    // `latest.json` lo escribe el operador junto a la APK para que la app
    // pueda comprobar si hay una versión nueva.
    const key =
      url.pathname === '/app.apk'
        ? 'app.apk'
        : url.pathname === '/latest.json'
          ? 'latest.json'
          : null
    if (!key) return response('Not found', 404, { 'content-type': 'text/plain; charset=utf-8' })

    const data = await env.APK_BUCKET.get(key, { type: 'arrayBuffer' })
    if (!data) {
      return response('Todavía no hay una APK publicada.', 404, {
        'content-type': 'text/plain; charset=utf-8',
      })
    }

    const headers: Record<string, string> = {
      'cache-control': 'no-store',
      'content-length': String(data.byteLength),
    }
    if (key.endsWith('.apk')) {
      headers['content-type'] = 'application/vnd.android.package-archive'
      headers['content-disposition'] = 'attachment; filename="app.apk"'
    } else {
      headers['content-type'] = 'application/json; charset=utf-8'
    }

    if (request.method === 'HEAD') return response(null, 200, headers)
    return response(data, 200, headers)
  },
}
