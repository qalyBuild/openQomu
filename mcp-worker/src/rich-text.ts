import { ValidationError } from './domain'

export const EMPTY_PAGE_CONTENT = JSON.stringify({
  type: 'doc',
  content: [{ type: 'paragraph' }],
})

type Mark = { type: string; attrs?: Record<string, unknown> }

interface RichNode {
  type: string
  attrs?: Record<string, unknown>
  content?: RichNode[]
  text?: string
  marks?: Mark[]
}

/** Convierte el contenido de una página (TipTap JSON o Markdown/texto) a TipTap JSON. */
export function normalizePageContent(value: string | null | undefined): string {
  if (value === null || value === undefined) return EMPTY_PAGE_CONTENT
  if (typeof value !== 'string') throw new ValidationError('El contenido de la página no es válido.')
  if (value.length > 400_000) {
    throw new ValidationError('El contenido de la página es demasiado largo.')
  }
  const trimmed = value.trim()
  if (!trimmed) return EMPTY_PAGE_CONTENT

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as { type?: unknown }).type === 'doc'
      ) {
        const content = (parsed as { content?: unknown }).content
        if (content === undefined || Array.isArray(content)) {
          return JSON.stringify(parsed)
        }
      }
    } catch {
      // No es JSON: se trata como Markdown/texto plano.
    }
  }

  return JSON.stringify(markdownToDoc(value))
}

function markNodes(nodes: RichNode[], mark: Mark): RichNode[] {
  return nodes.map((node) => ({
    ...node,
    marks: [...(node.marks ?? []), mark],
  }))
}

function parseInline(input: string): RichNode[] {
  const nodes: RichNode[] = []
  let buffer = ''
  let index = 0

  const flush = () => {
    if (!buffer) return
    nodes.push({ type: 'text', text: buffer })
    buffer = ''
  }

  while (index < input.length) {
    const rest = input.slice(index)

    const code = /^`([^`]+)`/.exec(rest)
    if (code) {
      flush()
      nodes.push({ type: 'text', text: code[1], marks: [{ type: 'code' }] })
      index += code[0].length
      continue
    }

    const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest)
    if (link) {
      flush()
      nodes.push(...markNodes(parseInline(link[1]), { type: 'link', attrs: { href: link[2] } }))
      index += link[0].length
      continue
    }

    const bold = /^(\*\*|__)([^*_]+)\1/.exec(rest)
    if (bold) {
      flush()
      nodes.push(...markNodes(parseInline(bold[2]), { type: 'bold' }))
      index += bold[0].length
      continue
    }

    const strike = /^~~([^~]+)~~/.exec(rest)
    if (strike) {
      flush()
      nodes.push(...markNodes(parseInline(strike[1]), { type: 'strike' }))
      index += strike[0].length
      continue
    }

    const italicStar = /^\*([^*\n]+)\*/.exec(rest)
    if (italicStar) {
      flush()
      nodes.push(...markNodes(parseInline(italicStar[1]), { type: 'italic' }))
      index += italicStar[0].length
      continue
    }

    const italicUnderscore = /^_([^_\n]+)_/.exec(rest)
    if (italicUnderscore && (index === 0 || !/\w/.test(input[index - 1]))) {
      flush()
      nodes.push(...markNodes(parseInline(italicUnderscore[1]), { type: 'italic' }))
      index += italicUnderscore[0].length
      continue
    }

    buffer += input[index]
    index += 1
  }

  flush()
  return nodes
}

function parseLinesWithBreaks(lines: string[]): RichNode[] {
  const nodes: RichNode[] = []
  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) nodes.push({ type: 'hardBreak' })
    nodes.push(...parseInline(line))
  })
  return nodes
}

function paragraph(lines: string[]): RichNode {
  const content = parseLinesWithBreaks(lines)
  return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' }
}

function isFence(line: string): boolean {
  return /^```/.test(line.trim())
}

function isHorizontalRule(line: string): boolean {
  return /^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line.trim())
}

function isHeading(line: string): boolean {
  return /^#{1,6}\s+/.test(line)
}

function isQuote(line: string): boolean {
  return /^\s*>\s?/.test(line)
}

function isTaskItem(line: string): boolean {
  return /^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)
}

function isBulletItem(line: string): boolean {
  return /^\s*[-*+]\s+/.test(line)
}

function isOrderedItem(line: string): boolean {
  return /^\s*\d+[.)]\s+/.test(line)
}

function startsBlock(line: string): boolean {
  return (
    isFence(line) ||
    isHorizontalRule(line) ||
    isHeading(line) ||
    isQuote(line) ||
    isTaskItem(line) ||
    isBulletItem(line) ||
    isOrderedItem(line)
  )
}

function markdownToDoc(source: string): RichNode {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: RichNode[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]
    if (!line.trim()) {
      index += 1
      continue
    }

    if (isFence(line)) {
      const language = line.trim().slice(3).trim()
      index += 1
      const codeLines: string[] = []
      while (index < lines.length && !isFence(lines[index])) {
        codeLines.push(lines[index])
        index += 1
      }
      if (index < lines.length) index += 1
      const code = codeLines.join('\n')
      blocks.push({
        type: 'codeBlock',
        ...(language ? { attrs: { language } } : {}),
        ...(code ? { content: [{ type: 'text', text: code }] } : {}),
      })
      continue
    }

    if (isHorizontalRule(line)) {
      blocks.push({ type: 'horizontalRule' })
      index += 1
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const text = heading[2].trim()
      blocks.push({
        type: 'heading',
        attrs: { level: Math.min(heading[1].length, 3) },
        ...(text ? { content: parseInline(text) } : {}),
      })
      index += 1
      continue
    }

    if (isQuote(line)) {
      const quoteLines: string[] = []
      while (index < lines.length && isQuote(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ''))
        index += 1
      }
      const groups = quoteLines
        .join('\n')
        .split(/\n\s*\n/)
        .map((group) => group.split('\n').filter((entry) => entry.trim()))
        .filter((group) => group.length > 0)
      const content: RichNode[] =
        groups.length > 0 ? groups.map((group) => paragraph(group)) : [{ type: 'paragraph' }]
      blocks.push({ type: 'blockquote', content })
      continue
    }

    if (isTaskItem(line)) {
      const items: RichNode[] = []
      while (index < lines.length) {
        const match = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(lines[index])
        if (!match) break
        items.push({
          type: 'taskItem',
          attrs: { checked: match[1].toLowerCase() === 'x' },
          content: [paragraph([match[2]])],
        })
        index += 1
      }
      blocks.push({ type: 'taskList', content: items })
      continue
    }

    if (isBulletItem(line)) {
      const items: RichNode[] = []
      while (index < lines.length) {
        const match = /^\s*[-*+]\s+(.*)$/.exec(lines[index])
        if (!match) break
        items.push({ type: 'listItem', content: [paragraph([match[1]])] })
        index += 1
      }
      blocks.push({ type: 'bulletList', content: items })
      continue
    }

    if (isOrderedItem(line)) {
      const items: RichNode[] = []
      while (index < lines.length) {
        const match = /^\s*\d+[.)]\s+(.*)$/.exec(lines[index])
        if (!match) break
        items.push({ type: 'listItem', content: [paragraph([match[1]])] })
        index += 1
      }
      blocks.push({ type: 'orderedList', content: items })
      continue
    }

    const paragraphLines: string[] = []
    while (
      index < lines.length &&
      lines[index].trim() &&
      (paragraphLines.length === 0 || !startsBlock(lines[index]))
    ) {
      paragraphLines.push(lines[index].trim())
      index += 1
    }
    if (paragraphLines.length === 0) {
      paragraphLines.push(lines[index].trim())
      index += 1
    }
    blocks.push(paragraph(paragraphLines))
  }

  return {
    type: 'doc',
    content: blocks.length > 0 ? blocks : [{ type: 'paragraph' }],
  }
}

function parseDoc(content: string): RichNode | null {
  try {
    const parsed = JSON.parse(content) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as RichNode
    }
  } catch {
    // contenido antiguo o HTML
  }
  return null
}

function inlineText(node: RichNode | null | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'hardBreak') return '\n'
  return (node.content ?? []).map((child) => inlineText(child)).join('')
}

function blockText(node: RichNode): string {
  switch (node.type) {
    case 'doc':
      return (node.content ?? [])
        .map((child) => blockText(child))
        .filter((value) => value.length > 0)
        .join('\n')
    case 'paragraph':
    case 'heading':
      return inlineText(node)
    case 'codeBlock':
      return (node.content ?? []).map((child) => child.text ?? '').join('')
    case 'blockquote':
      return (node.content ?? [])
        .map((child) => blockText(child))
        .join('\n')
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n')
    case 'bulletList':
      return (node.content ?? [])
        .map((item) => `- ${blockText(item).replace(/\n/g, '\n  ')}`)
        .join('\n')
    case 'orderedList':
      return (node.content ?? [])
        .map((item, itemIndex) => `${itemIndex + 1}. ${blockText(item).replace(/\n/g, '\n   ')}`)
        .join('\n')
    case 'taskList':
      return (node.content ?? [])
        .map((item) => `${item.attrs?.checked ? '- [x]' : '- [ ]'} ${blockText(item)}`)
        .join('\n')
    case 'listItem':
    case 'taskItem':
      return (node.content ?? []).map((child) => blockText(child)).join('\n')
    case 'horizontalRule':
      return '---'
    default:
      return (node.content ?? []).map((child) => blockText(child)).join('\n')
  }
}

/** Texto legible de una página, a partir de su contenido TipTap. */
export function pageText(content: string): string {
  const doc = parseDoc(content)
  if (!doc) {
    return content
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }
  return blockText(doc).trim()
}

export function pageExcerpt(content: string, maxLength = 180): string {
  const text = pageText(content).replace(/\s+/g, ' ').trim()
  if (text.length <= maxLength) return text
  return `${text.slice(0, maxLength - 1)}…`
}
