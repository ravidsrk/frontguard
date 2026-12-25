import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const readme = readFileSync(resolve(here, '../README.md'), 'utf8');
const authSrc = readFileSync(resolve(here, '../src/auth.ts'), 'utf8');

describe('MCP publish surface — no false hosted API default', () => {
  it('README does not list api.frontguard.dev as the FRONTGUARD_API_URL default', () => {
    expect(readme).not.toContain('api.frontguard.dev');
    expect(readme).toMatch(/no hosted default|FRONTGUARD_API_URL.*required/i);
  });

  it('says that the write tools change the baselines of a Cloud API, not the git branch, and refuse a local report', () => {
    const row = (tool: string) => readme.split('\n').find((line) => line.startsWith(`| \`${tool}\``));
    expect(row('promote_baseline')).toMatch(
      /makes its screenshots that API's baselines, except of pages that were not compared, that another reviewer rejected or whose new screenshot was not stored, which `notSaved` names\. It never changes the `frontguard-baselines` git branch.*Refused with a local report/,
    );
    expect(row('accept_baseline')).toMatch(/the same approval.*Refused with a local report/);
  });

  it('auth.ts does not define a DEFAULT_API_URL fallback', () => {
    expect(authSrc).not.toMatch(/DEFAULT_API_URL/);
    expect(authSrc).not.toMatch(/api\.frontguard\.dev/);
  });

  it('documents annotations as untrusted hints that do not enforce writes', () => {
    expect(readme).toMatch(/untrusted hints/i);
    expect(readme).toMatch(/do not enforce anything/i);
    expect(readme).toMatch(/#287/);
  });
});
