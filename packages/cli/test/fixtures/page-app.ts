/** An app whose pages answer as a test wants, and a repository that checks them. */
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { buildConfig } from '../../src/cli/index.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import type { Reporter, RunResult } from '../../src/core/types.js';
import { resultExitCode } from '../../src/report/verdict.js';
import { setLogLevel } from '../../src/utils/logger.js';
import { createTempDir, writeFiles } from './helpers.js';

export type Answer = 200 | 404 | 500 | 'timeout' | 'crash';
const page = (body: string): string => `<!doctype html><body style="margin:0;height:300px;background:#246">${body}</body>`;

/** A page of `app.site`. Without anything, it answers 200 and shows its own path. */
export interface SitePage {
  status?: number;
  /** A Content-Security-Policy header. */
  policy?: string;
  /** Where it redirects to. */
  to?: string;
  links?: string[];
  /** `$random` is something else in every answer, and `$clock` in every third one. */
  text?: string;
  /** Only somebody with a login sees it. Others get a 404. */
  isPrivate?: boolean;
  /** The body of a file with data. */
  json?: object;
}

export const app = {
  baseUrl: '',
  dir: '',
  /** How `/b` answers. */
  answer: 200 as Answer,
  /** Where the start page links to. */
  links: [] as string[],
  /** The kinds of pages, such as `/500-old`, that do not answer with 200. */
  broken: [] as string[],
  /** A whole other app: its pages by path, with or without a query. The settings above do not count then. */
  site: undefined as Record<string, SitePage> | undefined,
  /** The Authorization headers that came in. */
  logins: [] as string[],
  /** The answers with a clock so far. */
  ticks: 0,
  /** What went to the terminal. */
  printed: [] as string[],
};
let server: Server;
let cleanup: () => void;
const home = process.cwd();
export const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: app.dir, encoding: 'utf8' });

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (status: number, body: string): void => void res.writeHead(status, { 'content-type': 'text/html' }).end(page(body));
    const path = req.url!.split('?')[0];
    if (req.headers.authorization) app.logins.push(req.headers.authorization);
    if (app.site) {
      const found = app.site[req.url!] ?? app.site[path!];
      const isLost = !found || (found.isPrivate && !req.headers.authorization && !req.headers.cookie);
      const { status = 200, to, links = [], text = path, json, policy }: SitePage = isLost ? { status: 404, text: 'Not found' } : found;
      if (policy) res.setHeader('content-security-policy', policy);
      if (to) return void res.writeHead(status === 200 ? 302 : status, { location: to }).end();
      if (json) return void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json));
      return send(status, `<h1>${text!.replace('$random', () => String(Math.random())).replace('$clock', () => `19:08:${10 + Math.floor(app.ticks++ / 3)}`)}</h1>${links.map((link) => `<a style="opacity:0" href="${link}">x</a>`).join('')}`);
    }
    if (path === '/') return send(200, `<h1>Home</h1>${app.links.map((link) => `<a style="opacity:0" href="${link}">x</a>`).join('')}`);
    const kind = /^\/(\w+)-(?:old|new)$/.exec(path!)?.[1];
    if (kind) {
      if (!app.broken.includes(kind)) return send(200, `<h1>${path}</h1>`);
      if (kind === 'timeout') return undefined;
      return kind === 'crash' ? void req.socket.destroy() : send(Number(kind), `<h1>${kind}</h1>`);
    }
    if (path !== '/b') return send(404, '');
    if (app.answer === 'timeout') return undefined;
    if (app.answer === 'crash') return void req.socket.destroy();
    return send(app.answer, app.answer === 200 ? '<h1>Page b</h1>' : `<h1>Error ${app.answer}</h1>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  app.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  const temp = createTempDir();
  app.dir = temp.dir;
  cleanup = temp.cleanup;
  process.chdir(app.dir);
  vi.stubEnv('CI', '');
  vi.stubEnv('GITHUB_ACTIONS', '');
  app.links = ['/b'];
  app.broken = [];
  app.site = undefined;
  app.logins = [];
  app.answer = 200;
  app.printed = [];
  setLogLevel('warn');
  vi.spyOn(console, 'error').mockImplementation((...args) => void app.printed.push(args.join(' ')));
});
afterEach(() => {
  process.chdir(home);
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

export const SOURCES = ['files', 'crawl', 'routes', '--routes'] as const;
export type Source = (typeof SOURCES)[number];

export function setUp(source: Source, extra: object = {}, pages: string[] = ['/', '/b']): void {
  const settings = {
    baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], pageTimeout: 1500, workers: 4,
    ...(source === 'crawl' || source === '--routes' ? { discover: { startUrl: '/' } } : {}),
    ...(source === 'routes' ? { routes: ['/', '/b'] } : {}),
    ...extra,
  };
  writeFiles(app.dir, {
    'frontguard.config.json': JSON.stringify(settings),
    ...(source === 'files' ? { 'next.config.js': '', ...Object.fromEntries(pages.map((path) => [`app${path === '/' ? '' : path}/page.tsx`, ''])) } : {}),
  });
  git('add', '-A');
  git('commit', '-qm', 'app');
}
export const start = (): void => void execFileSync('git', ['init', '-q', app.dir]);

export const quiet: Reporter = { needsResult: true, onStageStart() {}, onStageProgress() {}, onStageComplete() {}, onError() {}, onComplete() {} } as Reporter;
export const load = (source: Source, pages = '/,/b') => buildConfig(source === '--routes' ? { routes: pages } : {});

export async function run(source: Source, pages?: string): Promise<RunResult & { exit: number }> {
  const result = await runPipeline(await load(source, pages), quiet);
  return { ...result, exit: resultExitCode(result) };
}
export const save = async (source: Source, pages?: string): Promise<RunResult> => updateBaselines(await load(source, pages), quiet);
export const statusOf = (result: RunResult, path: string): string | undefined => result.diffs.find(({ route }) => route.path === path)?.status;
export const errorOf = (result: RunResult, path: string): string => result.diffs.find(({ route }) => route.path === path)?.error ?? '';
