import { Fragment } from 'react'
import { copyableCode, escapeHtml, highlightCode, terminalHtml } from '../lib/code'
import { CopyButton } from './CopyButton'

/** Text that may wrap at spaces, but never inside a flag such as --ci. */
export function Unsplit({ text }: { text: string }) {
  return text.split(/(\S*-\S*)/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="fg-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  )
}

/** One shell command with a copy button. */
export function Command({ children }: { children: string }) {
  return (
    <div className="fg-command">
      <code>
        <span className="fg-prompt" aria-hidden="true">
          ${' '}
        </span>
        <Unsplit text={children} />
      </code>
      <CopyButton text={children} label={`Copy command: ${children}`} />
    </div>
  )
}

/** A file or a few commands. Code that would not work if pasted gets a note, not a copy button. */
export function CodeBlock({ title, note, code }: { title: string; note?: string; code: string }) {
  return (
    <figure className="fg-code">
      <figcaption className="fg-code-head">
        <span>
          {title.split('/').map((part, at) => (
            <Fragment key={at}>
              {at > 0 && <>/<wbr /></>}
              {part}
            </Fragment>
          ))}
        </span>
        {note ? <span>{note}</span> : <CopyButton text={copyableCode(code)} label={`Copy ${title}`} />}
      </figcaption>
      <pre tabIndex={0} dangerouslySetInnerHTML={{ __html: highlightCode(escapeHtml(code)) }} />
    </figure>
  )
}

/** Terminal output as the CLI printed it. */
export function Terminal({
  title,
  note,
  lines,
}: {
  title: string
  note: string
  lines: Parameters<typeof terminalHtml>[0]
}) {
  return (
    <figure className="fg-code fg-term">
      <figcaption className="fg-code-head">
        <span>{title}</span>
        <span>{note}</span>
      </figcaption>
      <pre tabIndex={0} dangerouslySetInnerHTML={{ __html: terminalHtml(lines) }} />
    </figure>
  )
}
