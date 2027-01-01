import { afterEach, expect, it, vi } from 'vitest';
import { warnAboutUselessPatterns } from '../../src/discovery/story-match.js';
import { discoverHistoireStories } from '../../src/discovery/histoire.js';
import { discoverLadleStories } from '../../src/discovery/ladle.js';
import { discoverStorybookRoutesForConfig } from '../../src/discovery/storybook.js';
import type { FrontguardConfig } from '../../src/core/types.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('a pattern of stories or exclude that matches no story is named, for every runner', async () => {
  const printed: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => void printed.push(args.join(' ')));
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/index.json')) return Response.json({ v: 5, entries: { 'button--one': { id: 'button--one', title: 'Button', name: 'One', type: 'story' } } });
    if (url.endsWith('/meta.json')) return Response.json({ stories: { 'button--one': { name: 'One', levels: ['Button'] } } });
    if (url.endsWith('/histoire.json')) return Response.json({ stories: [{ id: 'button', title: 'Button', variants: [{ id: 'button--one', title: 'One' }] }] });
    return new Response('', { status: 404 });
  });
  const config = { url: 'http://stories.example', stories: ['Button/*'], exclude: ['^Card.*'] };
  await discoverStorybookRoutesForConfig({ baseUrl: config.url, storybook: config } as unknown as FrontguardConfig);
  await discoverLadleStories(config);
  await discoverHistoireStories(config);
  const warned = printed.filter((line) => line.includes('matches no story'));
  expect(warned.map((line) => /(\w+\.\w+) has "(.*?)"/.exec(line)?.slice(1))).toEqual(['storybook', 'ladle', 'histoire'].map((name) => [`${name}.exclude`, '^Card.*']));
  // Without any story, something else is wrong.
  warnAboutUselessPatterns('ladle', config, []);
  expect(printed.filter((line) => line.includes('matches no story'))).toHaveLength(3);
});
