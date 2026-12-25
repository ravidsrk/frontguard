import type { TerminalPiece } from './sample-run'

const COMMENT_OR_STRING = /(^|\s)(\/\/.*|#\s.*)$|(^|[^\w])('[^']*'|"[^"]*"|`[^`]*`)/gm
/** The same, plus words with a hyphen, which must not be split over two lines. */
const SHELL = /(^|\s)(#\s.*)$|(^|[^\w])('[^']*'|"[^"]*")|[^\s'"]*-[^\s'"]*/gm

const span = (name: string, text: string) => `<span class="${name}">${text}</span>`

function highlightLine(line: string, tokens: RegExp): string {
  return line.replace(tokens, (match, beforeComment, comment, beforeString, string) => {
    if (comment) return beforeComment + span('fg-code-comment', comment)
    if (string) return beforeString + span('fg-code-string', string)
    return span('fg-nowrap', match)
  })
}

/**
 * Colours comments, strings and shell prompts, and lets commands wrap. The text stays the same, but no line ends after the `$`.
 * Expects code that is already HTML-escaped.
 */
export function highlightCode(escaped: string): string {
  return escaped
    .split(/(?<=\n)/)
    .map((line) => {
      if (!line.startsWith('$ ')) return highlightLine(line, COMMENT_OR_STRING)
      return span('fg-shell-line', span('fg-prompt', '$\u00a0') + highlightLine(line.slice(2), SHELL))
    })
    .join('')
}

export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * What the copy button puts on the clipboard. In a block with shell prompts that is only the
 * commands, without the prompts, so a paste runs as it is. Any other block is copied whole.
 */
export function copyableCode(text: string): string {
  const lines = text.split('\n')
  if (!lines.some((line) => line.startsWith('$ '))) return text
  const commands: string[] = []
  let continued = false
  for (const line of lines) {
    const isCommand = line.startsWith('$ ')
    if (!isCommand && !continued) continue
    commands.push(isCommand ? line.slice(2) : line)
    continued = line.endsWith('\\')
  }
  return commands.join('\n')
}

/**
 * Terminal output as the CLI printed it. Rows of the first table stay on one line, and other long
 * lines wrap under their own indent.
 */
export function terminalHtml(lines: ReadonlyArray<ReadonlyArray<TerminalPiece>>): string {
  const tableRows = lines.findIndex((line) => line.length === 0)
  return lines
    .map((line, i) => {
      const indent = line.map(([text]) => text).join('').search(/\S|$/)
      const pieces = line.map(([text, style]) => {
        const html = escapeHtml(text).replace(/\S*-\S*/g, (word) => span('fg-nowrap', word))
        return style ? span(style.replace(/\w+/g, 't-$&'), html) : html
      })
      const row = i < tableRows ? 'fg-term-row' : 'fg-term-line'
      return `<span class="${row}" style="--indent:${indent}ch">${pieces.join('')}\n</span>`
    })
    .join('')
}
