/**
 * .env.example lists every environment variable the shipped code reads, and
 * nothing else.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Cloudflare gives a Worker these next to its variables. wrangler.toml sets them up. */
const WORKER_BINDINGS = new Set(['DB', 'KV', 'RUN_POLL_QUEUE', 'SCREENSHOTS', 'SCREENSHOT_BUCKET']);

/** Set by Playwright's own installer and documented there. */
const NOT_OURS = new Set(['PLAYWRIGHT_BROWSERS_PATH']);

const sources = execFileSync('git', ['ls-files', '-z', 'packages', 'integrations'], {
  cwd: repoRoot,
  encoding: 'utf8',
})
  .split('\0')
  .filter((file) => /^(?:packages|integrations)\/[^/]+\/(?:(?:src|lib)\/.*|index)\.(?:ts|js|mjs)$/.test(file))
  .map((file) => readFileSync(path.join(repoRoot, file), 'utf8'));

const example = readFileSync(path.join(repoRoot, '.env.example'), 'utf8');

describe('.env.example', () => {
  it('lists every variable the code reads', () => {
    const read = new Set(
      sources.flatMap((source) => [
        // const { GITHUB_REF = '' } = process.env
        ...[...source.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b/g)].flatMap((match) => match[1].match(/\b[A-Z][A-Z0-9_]+\b/g) ?? []),
        // envVars: ['VERCEL_URL'], the table in preview-url.ts
        ...[...source.matchAll(/\benvVars: \[([^\]]*)\]/g)].flatMap((match) => match[1].match(/\b[A-Z][A-Z0-9_]+\b/g) ?? []),
        ...[...source.matchAll(/\benv\??(?:\.|\[['"]|\?\.\[['"])([A-Z][A-Z0-9_]+)\b/g)].map((match) => match[1]),
      ]),
    );
    expect(read.size).toBeGreaterThan(50);
    const missing = [...read].filter(
      (name) =>
        !WORKER_BINDINGS.has(name) &&
        !NOT_OURS.has(name) &&
        !new RegExp(`\\b${name}\\b`).test(example),
    );
    expect(missing).toEqual([]);
  });

  it('lists nothing the code does not know', () => {
    const listed = [...example.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1]);
    expect(new Set(listed).size).toBe(listed.length);
    const unknown = listed.filter((name) => !sources.some((source) => new RegExp(`\\b${name}\\b`).test(source)));
    expect(unknown).toEqual([]);
  });
});
