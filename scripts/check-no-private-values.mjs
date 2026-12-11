#!/usr/bin/env node
// Falla si el árbol contiene valores del despliegue privado del autor.
// Se ejecuta en CI y antes de publicar una release.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

// Patrones que nunca deben aparecer en el repositorio público.
const forbidden = [
  { pattern: /carlos09102007\.workers\.dev/g, label: 'Worker del despliegue privado' },
  { pattern: /qomu-app\.(web\.app|firebaseapp\.com)/g, label: 'dominio del despliegue privado' },
  { pattern: /qomu-files-[0-9a-f]{12}/g, label: 'bucket privado' },
  { pattern: /(?<![Oo]pen)Qomu/g, label: 'marca Qomu' },
  { pattern: /(?<!OPEN)QOMU/g, label: 'marca QOMU' },
  { pattern: /open-qomu/g, label: 'nombre de paquete antiguo' },
  { pattern: /qalyBuild\/Qomu/g, label: 'repositorio privado' },
  { pattern: /Yjl5JsJdKxSJau[a-z0-9]+/gi, label: 'uid de usuario real' },
  { pattern: /service_account["']?\s*:\s*["']?-----BEGIN/g, label: 'clave de service account' },
  { pattern: /AKIA[0-9A-Z]{16}/g, label: 'clave de acceso AWS' },
  { pattern: /(?:[0-9A-F]{2}:){31}[0-9A-F]{2}/g, label: 'huella de certificado de firma' },
]

// Claves ya guardadas. Se leen para migrarlas y no pueden aparecer en ningún otro archivo.
const legacyMentions = new Map([
  ['src/app/theme-provider.tsx', ['qomu-light', 'qomu-dark']],
  ['src/app/theme/theme-provider.test.tsx', ['qomu-light', 'qomu-dark']],
  ['files-worker/src/drive/properties.ts', ['qomuFileId', 'qomuDeleted']],
  ['files-worker/src/drive/properties.test.ts', ['qomuFileId', 'qomuDeleted']],
])

const skip = new Set([
  '.git',
  '.opencode',
  'node_modules',
  'graphify-out',
  'dist',
  'dist-mobile',
  'coverage',
  'scripts/check-no-private-values.mjs',
])
const binary = /\.(png|jpg|jpeg|gif|webp|avif|ico|apk|jar|zip|keystore|jks|woff2?|ttf)$/i

const hits = []
for (const entry of readdirSync(root)) {
  if (skip.has(entry)) continue
  walk(join(root, entry))
}

function walk(path) {
  const rel = relative(root, path)
  if (skip.has(rel)) return
  // Cualquier segmento excluido se salta a cualquier profundidad
  // (p. ej. el node_modules de un Worker dentro de su carpeta).
  if (rel.split('/').some((part) => skip.has(part))) return
  const info = statSync(path)
  if (info.isDirectory()) {
    for (const child of readdirSync(path)) walk(join(path, child))
    return
  }
  if (binary.test(path)) return
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return
  }
  const allowed = legacyMentions.get(rel) ?? []
  const visible = allowed.reduce((current, token) => current.replaceAll(token, ''), text)
  if (/(?<!open)qomu/i.test(visible)) {
    hits.push(`${rel}: identificador qomu`)
  }
  for (const { pattern, label } of forbidden) {
    pattern.lastIndex = 0
    if (pattern.test(text)) {
      hits.push(`${rel}: ${label}`)
      break
    }
  }
}

if (hits.length > 0) {
  console.error('Hay valores privados en el árbol. Elimínalos antes de publicar:')
  for (const hit of hits) console.error(`  - ${hit}`)
  process.exit(1)
}

console.log('Sin valores privados en el árbol.')
