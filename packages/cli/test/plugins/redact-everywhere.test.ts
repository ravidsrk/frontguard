/** `redactSensitive` keeps secrets out of everything that a run writes, also with a config in TypeScript. */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildConfig } from '../../src/cli/index.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import { app, git, quiet, setUp, start } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

const plugins = resolve(import.meta.dirname, '../../src/plugins');
const SECRETS = ['4111111111111111', 'hunter2-secret', 'Jane Private', 'own-secret', 'hint-secret'];
const PAGE = `</h1><input name="cardnumber" value="4111111111111111"><input type="password" value="hunter2-secret">
<input name="cvc" placeholder="hint-secret" value="1"><p data-sensitive>Jane Private</p><p class="own">own-secret</p><p id="shown">Shown</p><h1>`;

/** A config in TypeScript, as `init` writes it. Its plugins are compiled together with it. */
function configure(redactSensitive: unknown): void {
  writeFiles(app.dir, {
    'frontguard.config.ts': `import { createTextSnapshotPlugin } from ${JSON.stringify(`${plugins}/text-snapshot.ts`)};
import { createAccessibilityPlugin } from ${JSON.stringify(`${plugins}/accessibility.ts`)};
export default { baseUrl: ${JSON.stringify(app.baseUrl)}, routes: ['/'], viewports: [400], browsers: ['chromium'],
  redactSensitive: ${JSON.stringify(redactSensitive)},
  plugins: [createTextSnapshotPlugin({ aria: true, markdown: 'body' }), createAccessibilityPlugin()] };`,
  });
  git('rm', '-q', '--cached', '--ignore-unmatch', 'frontguard.config.json');
}
const config = () => buildConfig({ config: join(app.dir, 'frontguard.config.ts') });
const saved = (): string =>
  git('ls-tree', '-r', '--name-only', 'frontguard-baselines').split('\n').filter((file) => /\.(txt|md)$/.test(file))
    .map((file) => git('show', `frontguard-baselines:${file}`)).join('\n');

beforeEach(() => {
  start();
  app.site = { '/': { text: PAGE } };
  setUp('routes');
});

describe('with a config in TypeScript', () => {
  it('keeps secrets out of the saved texts and the accessibility results', { timeout: 60_000 }, async () => {
    configure(['.own']);
    await updateBaselines(await config(), quiet);
    const texts = saved();
    expect(texts).toContain('Shown');
    expect(texts).toContain('[REDACTED]');
    const result = await runPipeline(await config(), quiet);
    expect(result.accessibilityIncomplete ?? []).toEqual([]);
    const audit = JSON.stringify(result.accessibility);
    expect(audit).toContain('cardnumber');
    for (const secret of SECRETS) {
      expect(texts).not.toContain(secret);
      expect(audit).not.toContain(secret);
      expect(JSON.stringify(result.diffs.map(({ domElements, currentDomSnapshot }: Record<string, unknown>) => [domElements, currentDomSnapshot]))).not.toContain(secret);
    }
    // A placeholder is a name for axe, so the field that has one is no violation.
    const unnamed = result.accessibility!.flatMap(({ violations }) => violations.filter(({ id }) => id === 'label').flatMap(({ nodes }) => nodes.map(({ html }) => html)));
    expect(unnamed.join()).not.toContain('cvc');
  });

  it('saves nothing when the browser cannot read a selector, and names it', { timeout: 60_000 }, async () => {
    configure(['.own[[']);
    await expect(updateBaselines(await config(), quiet)).rejects.toThrow(/Cannot update baselines: 1 capture fa/);
    expect(app.printed.join('\n')).toContain('redactSensitive has a selector that the browser cannot read: .own[[');
    expect(git('branch', '--list', 'frontguard-baselines')).toBe('');
    expect(readdirSync(app.dir).filter((file) => file.includes('report')).map((file) => readFileSync(join(app.dir, file), 'utf8'))).toEqual([]);
  });
});
