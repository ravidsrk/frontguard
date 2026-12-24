import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { discoverStorybookStories } from '../../src/discovery/storybook.js';
import { resolveStoryFrontguardParameters, type StorybookEntryRef } from '../../src/discovery/storybook-parameters.js';

/** `parameters.frontguard` as Storybook 8 and later hand it out: from the story file, or from the running preview. */
describe('parameters.frontguard', () => {
  let server: Server;
  let url: string;
  let root: string;
  let opened: string[];
  /** What the running Storybook knows. A story that throws is one that cannot be loaded. */
  let live: Record<string, unknown>;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const { pathname, searchParams } = new URL(request.url!, 'http://x');
      if (pathname === '/iframe.html') opened.push(searchParams.get('id')!);
      if (pathname === '/index.json') {
        response.end(JSON.stringify({ v: 5, entries: Object.fromEntries(index.map((entry) => [entry.id, { type: 'story', name: 'S', ...entry }])) }));
        return;
      }
      response.setHeader('content-type', 'text/html');
      response.end(`<script>
        const live = ${JSON.stringify(live)};
        window.__STORYBOOK_PREVIEW__ = { loadStory: async ({ storyId }) => {
          if (!(storyId in live)) throw new Error('No story ' + storyId);
          return { parameters: { frontguard: live[storyId] ?? undefined } };
        } };
      </script>`);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((done) => server.close(done)));

  let index: StorybookEntryRef[];
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fg-sb-'));
    mkdirSync(join(root, '.storybook'));
    opened = [];
    live = {};
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const resolveFor = async (source: string, ids: string[], title = 'Auto') => {
    writeFileSync(join(root, 'Auto.stories.ts'), source);
    index = ids.map((id) => ({ id, title, importPath: './Auto.stories.ts' }));
    return resolveStoryFrontguardParameters(url, index, { storybookMajor: 8, projectRoot: root });
  };

  it('are read from a file without a title, and no story is opened for it', async () => {
    const params = await resolveFor(
      `export default { component: 1, parameters: { frontguard: { threshold: 0.2 } } };
       export const Plain = {};
       export const Narrow = { ...Plain, parameters: { frontguard: { viewports: [375] } } };`,
      ['deep-folder-auto--plain', 'deep-folder-auto--narrow'],
      'Deep/Folder/Auto',
    );
    expect(params.get('deep-folder-auto--plain')).toEqual({ threshold: 0.2 });
    // A story that spreads another one has its settings too, so only the preview can say.
    expect(opened.length).toBeLessThanOrEqual(1);
  });

  it('open no page at all when the files say everything', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `export const S${i} = ${i ? '{ ...S0 }' : '{}'};`).join('\n');
    await resolveFor(`export default { component: 1 };\n${many}`, Array.from({ length: 30 }, (_, i) => `auto--s-${i}`));
    expect(opened).toEqual([]);
  });

  it('come from one open page for all the stories whose file does not say', async () => {
    const ids = ['auto--a', 'auto--b', 'auto--broken', 'auto--c'];
    live = { 'auto--a': { viewports: [444, 1280] }, 'auto--b': { ignore: [{ selector: '.x' }] }, 'auto--c': null };
    const params = await resolveFor(
      `import { shared, MOBILE } from './shared';
       export default { component: 1 };
       export const A = { parameters: { frontguard: { ...shared, viewports: [MOBILE, 1280] } } };
       export const B = { parameters: { frontguard: { ...shared, threshold: 0.2 } } };
       export const Broken = { parameters: { frontguard: { ...shared, threshold: 0.3 } } };
       export const C = { ...shared };`,
      ids,
    );
    expect(params.get('auto--a')).toEqual({ viewports: [444, 1280] });
    expect(params.get('auto--b')).toEqual({ ignore: [{ selector: '.x' }] });
    // What the file says is better than nothing.
    expect(params.get('auto--broken')).toEqual({ threshold: 0.3 });
    expect(params.has('auto--c')).toBe(false);
    expect(opened).toHaveLength(1);
  });

  it('are inherited by a story that spreads another one', async () => {
    live = { 'auto--base': { skip: true }, 'auto--copy': { skip: true } };
    const params = await resolveFor(
      `export default { component: 1 };
       export const Base = { parameters: { frontguard: { skip: true } } };
       export const Copy = { ...Base, args: { a: 1 } };`,
      ['auto--base', 'auto--copy'],
    );
    expect(params.get('auto--copy')).toEqual({ skip: true });
  });

  it('are merged with those of .storybook/preview, which only the preview can do', async () => {
    writeFileSync(join(root, '.storybook', 'preview.ts'), 'export default { parameters: { frontguard: { threshold: 0.4 } } };');
    live = { 'auto--a': { threshold: 0.4, viewports: [375] } };
    const params = await resolveFor(
      `export default { component: 1 };
       export const A = { parameters: { frontguard: { viewports: [375] } } };`,
      ['auto--a'],
    );
    expect(params.get('auto--a')).toEqual({ threshold: 0.4, viewports: [375] });
  });

  it('test a story that says skip: false when its component says skip: true', async () => {
    await resolveFor(
      `export default { component: 1, parameters: { frontguard: { skip: true } } };
       export const Hidden = {};
       export const Shown = { parameters: { frontguard: { skip: false } } };`,
      ['auto--hidden', 'auto--shown'],
    );
    const found = await discoverStorybookStories({ url, projectRoot: root });
    expect(found!.routes.map((route) => route.path)).toEqual(['/iframe.html?id=auto--shown&viewMode=story']);
    expect(found!.paramSkipped).toBe(1);
  });
});
