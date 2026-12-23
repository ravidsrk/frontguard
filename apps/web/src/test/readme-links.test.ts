import fs from 'node:fs'
import path from 'node:path'
import { DOC_SLUGS } from '../lib/docs-content'
import { NPM_IS_BEHIND, PUBLISHED_VERSION } from '../lib/release'
import { SAMPLE_RUN } from '../lib/sample-run'

/** Vitest cwd is apps/web; README lives at monorepo root. */
const README = path.resolve(process.cwd(), '../../README.md')

const DOC_LINK_RE = /https:\/\/frontguard\.dev\/docs\/([a-z0-9/_-]+)/g

describe('README doc links (install-6 / claim-6)', () => {
  it('points every frontguard.dev/docs link at a real article slug', () => {
    const readme = fs.readFileSync(README, 'utf8')
    const slugs = new Set(DOC_SLUGS)
    const hits: string[] = []

    let m
    while ((m = DOC_LINK_RE.exec(readme)) !== null) {
      hits.push(m[1])
    }

    expect(hits.length).toBeGreaterThan(0)
    for (const slug of hits) {
      expect(slugs.has(slug)).toBe(true)
    }
  })

  it('uses comparisons/ paths for Percy and Chromatic (not guides/)', () => {
    const readme = fs.readFileSync(README, 'utf8')
    expect(readme).toContain(
      'https://frontguard.dev/docs/comparisons/frontguard-vs-percy',
    )
    expect(readme).toContain(
      'https://frontguard.dev/docs/comparisons/frontguard-vs-chromatic',
    )
    expect(readme).not.toMatch(/guides\/frontguard-vs-(percy|chromatic)/)
  })

  it('does not reference the deprecated docs.frontguard.dev host', () => {
    const readme = fs.readFileSync(README, 'utf8')
    expect(readme).not.toContain('docs.frontguard.dev')
  })
})

describe('README pictures and output', () => {
  const root = path.dirname(README)
  const readmes = ['README.md', 'packages/cli/README.md', 'packages/mcp/README.md',
    'packages/playwright/README.md', 'packages/create-frontguard-plugin/README.md']
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

  // After `npm run build:sample`, copy the new numbers over. The time a run took is left out.
  it.each(['README.md', 'packages/cli/README.md'])('%s shows what the CLI printed for the sample shop', (file) => {
    const block = /```text\n([\s\S]*?REGRESSIONS[\s\S]*?)\n```/.exec(read(file))?.[1]
    const printed = SAMPLE_RUN.map((line) => line.map(([text]) => text).join('').trimEnd())
    expect(block?.split('\n')).toEqual(printed.filter((line) => !line.includes('Done in')))
  })

  it.each(readmes)('%s loads only pictures that exist', (file) => {
    const pictures = [...read(file).matchAll(/<img src="([^"]+)" alt="([^"]*)"/g)]
    for (const [, source, alt] of pictures) {
      const inRepo = source.replace('https://raw.githubusercontent.com/ravidsrk/frontguard/main/', './')
      expect(fs.existsSync(path.join(root, inRepo)), source).toBe(true)
      expect(alt.length).toBeGreaterThan(20)
    }
  })

  it('says that npm is behind only while it is', () => {
    expect(read('README.md').includes(`npm still has version ${PUBLISHED_VERSION}`)).toBe(NPM_IS_BEHIND)
  })
})
