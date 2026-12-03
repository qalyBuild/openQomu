/**
 * Cifra el refresh token de Drive con AES-GCM. La clave (DRIVE_TOKEN_KEY) solo
 * vive en el Worker; en Supabase queda el sobre `iv.ciphertext` en base64.
 */

const encoder = new TextEncoder()

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

async function keyOf(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(secret))
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function sealToken(secret: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await keyOf(secret),
    encoder.encode(plain),
  )
  return `${toBase64(iv)}.${toBase64(new Uint8Array(cipher))}`
}

export async function openToken(secret: string, sealed: string): Promise<string> {
  const [rawIv, rawCipher] = sealed.split('.')
  if (!rawIv || !rawCipher) throw new Error('El token cifrado no tiene el formato esperado.')
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(rawIv) },
    await keyOf(secret),
    fromBase64(rawCipher),
  )
  return new TextDecoder().decode(plain)
}

/** Hash del contenido para detectar cambios sin guardar el archivo entero. */
export async function hashBytes(body: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Firma del `state` de OAuth para que nadie lo reutilice ni lo falsifique. */
export async function signState(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload))
  return `${payload}.${toBase64(new Uint8Array(signature))}`
}

/** Valida la firma y devuelve el payload; `null` si no cuadra o caducó. */
export async function readState(
  secret: string,
  state: string,
  now = Date.now(),
): Promise<{ workspaceId: string; uid: string } | null> {
  const dot = state.lastIndexOf('.')
  if (dot <= 0) return null
  const payload = state.slice(0, dot)
  const expected = await signState(secret, payload)
  if (expected !== state) return null
  const [workspaceId, uid, stamp] = payload.split(':')
  if (!workspaceId || !uid || !stamp) return null
  if (now - Number(stamp) > 10 * 60_000) return null
  return { workspaceId, uid }
}
