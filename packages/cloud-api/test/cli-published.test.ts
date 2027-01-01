import { describe, expect, it, vi } from 'vitest';
import { assertCliPublished } from '../src/ops/cli-published.js';

const registry = (status: number) => vi.fn<typeof fetch>(async () => new Response('{}', { status }));

describe('pre-deploy check of the CLI version (C-27)', () => {
  it('passes when npm has the version', async () => {
    const fetchImpl = registry(200);
    await assertCliPublished('1.2.3', fetchImpl);
    expect(fetchImpl.mock.calls[0]![0]).toBe('https://registry.npmjs.org/@frontguard%2fcli/1.2.3');
  });
  it('fails when the version is missing or cannot be checked', async () => {
    await expect(assertCliPublished('9.9.9', registry(404))).rejects.toThrow('not on npm');
    await expect(assertCliPublished('1.2.3', registry(503))).rejects.toThrow('HTTP 503');
  });
});
