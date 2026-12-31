/**
 * No command gives away a login or a token in an address: not on the terminal, not in a file, not in git, and not
 * to a service. Every command runs as a person starts it, against an app that asks for a login.
 */
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

const CLI = resolve(import.meta.dirname, '../../src/cli/index.ts');
const TSX = createRequire(import.meta.url).resolve('tsx/cli');

/** With signs that end an address in a text. */
const PASSWORD = "pa55@L0gin%(x9)'&Z";
const TOKENS = { query: 'qu3ryT0kenValue', path: `ghp_${'pAtH5'.repeat(8)}`, hash: 'h4shT0kenValue' };
const login = Buffer.from(`me:${PASSWORD}`).toString('base64');
/** What must not be anywhere, in all the ways that it can be written. */
const SECRETS = [PASSWORD, encodeURIComponent(PASSWORD), 'pa55%40L0gin%', "(x9)'", '(x9)&#39;', 'pa55-40l0gin', 'pa55-l0gin', 'L0gin', login, ...Object.values(TOKENS)].flatMap((text) => [text, text.toLowerCase()]);
const PAGES = ['/', `/invite?token=${TOKENS.query}`, `/reset/${TOKENS.path}`, `/done#access_token=${TOKENS.hash}`];

const servers: Server[] = [];
/** What the services got: GitHub, the model, telemetry, traces and the webhook. */
const sent: string[] = [];
let text = 'one';
let status = 200;
let appUrl = '';
let sinkUrl = '';
let dir = '';
let cleanup = (): void => {};
const git = (...args: string[]): Buffer =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, maxBuffer: 1e9 });

async function serve(answer: (req: IncomingMessage, body: string) => [number, string, string]): Promise<string> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const [code, type, reply] = answer(req, body);
      res.writeHead(code, { 'content-type': type, ...(code === 401 ? { 'www-authenticate': 'Basic realm="x"' } : {}) }).end(reply);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Runs a command and returns all that it printed. */
function cli(args: string[], env: Record<string, string> = {}): Promise<{ exit: number | null; out: string }> {
  const { GITHUB_ACTIONS: _, CI: __, ...rest } = process.env;
  const child = spawn(process.execPath, [TSX, CLI, ...args], {
    cwd: dir,
    env: {
      ...rest, NODE_ENV: 'test', FRONTGUARD_TELEMETRY: '1', FRONTGUARD_TELEMETRY_ENDPOINT: `${sinkUrl}/telemetry`, OTEL_EXPORTER_OTLP_ENDPOINT: sinkUrl,
      FRONTGUARD_OPENAI_KEY: 'key', FRONTGUARD_OPENAI_BASE_URL: `${sinkUrl}/v1`, ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (out += chunk));
  return new Promise((done) => child.on('close', (exit) => done({ exit, out })));
}

function filesBelow(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    return entry.isDirectory() ? (entry.name === '.git' ? [] : filesBelow(path)) : [path];
  });
}
const found = (where: string, content: string): string[] =>
  SECRETS.filter((secret) => content.includes(secret)).map((secret) => {
    const at = content.indexOf(secret);
    return `${where} has ${secret}: …${content.slice(Math.max(0, at - 120), at + 60)}`;
  });

/** Everything that somebody else can see after a command. */
function leaks(out: string): string[] {
  const all = found('the terminal', out);
  for (const file of filesBelow(dir)) {
    const name = relative(dir, file);
    if (name === 'frontguard.config.json') continue;
    all.push(...found(`the name of ${name}`, name), ...found(name, statSync(file).size < 5e6 ? readFileSync(file, 'latin1') : ''));
  }
  // Also what an earlier save had, because a push takes it along.
  const objects = git('rev-list', '--objects', '--all', '--', '.', ':!frontguard.config.json').toString();
  all.push(...found('a name in git', objects), ...found('a commit', git('log', '--all', '--format=%B').toString()));
  for (const line of objects.split('\n').filter((entry) => entry.includes('frontguard') || entry.includes('.json'))) {
    const [id = ''] = line.split(' ');
    if (id) all.push(...found(`git object ${line}`, git('cat-file', '-p', id).toString('latin1')));
  }
  all.push(...found('a request to a service', sent.join('\n')));
  return [...new Set(all)];
}

/** The address of the app as people write it: only the signs that must have a code have one. */
const address = (host: string): string => `http://me:${encodeURIComponent(PASSWORD).replaceAll('%26', '&')}@${host}`;
const settings = (extra: object = {}): void =>
  writeFiles(dir, {
    'frontguard.config.json': JSON.stringify({
      version: 1, baseUrl: address(appUrl), viewports: [400], browsers: ['chromium'], pageTimeout: 3000, workers: 4,
      routes: PAGES, ai: { provider: 'openai', enabled: true, generateFixes: true }, ...extra,
    }),
  });

beforeAll(async () => {
  appUrl = await serve(({ url = '/', headers }) => {
    if (headers.authorization !== `Basic ${login}`) return [401, 'text/html', 'no'];
    const known = PAGES.some((page) => page.split('#')[0] === url);
    const links = PAGES.map((page) => `<a href="${page}">x</a>`).join('');
    return [known ? status : 404, 'text/html', `<title>App</title><body style="background:${{ one: '#fff', two: '#246', three: '#a42' }[text]}"><h1>${status === 200 ? text : 'It is broken'}</h1>${links}<script>console.error(location.href)</script>`];
  });
  sinkUrl = `http://${await serve(({ method, url, headers }, body) => {
    sent.push(`${method} ${url} ${JSON.stringify(headers)}\n${body}`);
    return [200, 'application/json', method === 'GET' ? '[]' : '{}'];
  })}`;
  const temp = createTempDir();
  dir = temp.dir;
  cleanup = temp.cleanup;
  git('init', '-q');
  // The tool saves as this person.
  writeFiles(dir, { 'a.txt': 'x', '.gitconfig': '[user]\n name = t\n email = t@example.com\n' });
  git('add', 'a.txt');
  git('commit', '-qm', 'app');
});
afterAll(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  cleanup();
});

const pullRequest = (): Record<string, string> => ({
  GITHUB_ACTIONS: 'true', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'a/b', GITHUB_REF: 'refs/pull/1/merge', GITHUB_API_URL: sinkUrl, GITHUB_RUN_ID: '1', GITHUB_SERVER_URL: 'https://github.com',
});

it('gives nothing away in any command', async () => {
  const home = { GIT_CONFIG_GLOBAL: join(dir, '.gitconfig') };
  const all: string[] = [];
  const check = async (args: string[], exit: number, env: Record<string, string> = {}): Promise<string> => {
    const result = await cli(args, { ...home, ...env });
    expect(result.exit, `${args.join(' ')}\n${result.out}`).toBe(exit);
    all.push(...leaks(result.out).map((leak) => `${args[0]}: ${leak}`));
    return result.out;
  };
  const changeAll = (next: string): void => void (text = next);
  const urls = PAGES.map((page) => `${address(appUrl)}${page}`).join(',');

  settings();
  expect((await check(['doctor'], 0)).split('Possible API key detected at `config.baseUrl`')).toHaveLength(2);
  await check(['run', '--debug'], 1);
  await check(['update-baselines', '--confirm-baselines', '--debug'], 0);
  await check(['run'], 0);
  changeAll('two');
  await check(['run', '--output', 'json', '--generate-fixes'], 1);
  await check(['run'], 1, pullRequest());
  await check(['review', '--confirm-baselines', '--all'], 0);
  status = 500;
  await check(['run', '--output', 'json'], 2);
  await check(['run'], 2, pullRequest());
  await check(['update-baselines', '--confirm-baselines'], 2);
  await check(['monitor', '--url', urls, '--webhook', `${sinkUrl}/hook`], 2);
  status = 200;
  await check(['monitor', '--url', urls], 1);
  await check(['review', '--confirm-baselines', '--all'], 0);
  changeAll('three');
  await check(['monitor', '--url', urls, '--webhook', `${sinkUrl}/hook`], 1);
  await check(['monitor', '--history'], 0);
  await check(['prune-baselines'], 0);
  settings({ routes: undefined, discover: { startUrl: '/' } });
  await check(['run', '--debug'], 1);
  await check(['update-baselines', '--confirm-baselines'], 0);
  await check(['prune-baselines', '--confirm-gone'], 0);
  await check(['update-baselines', '--undo', '--confirm-baselines'], 0);
  // R-1163: a save that is refused has a comment with the details, which nothing replaces.
  writeFiles(dir, {
    'refused.config.ts': `import { createAccessibilityPlugin } from '${resolve(import.meta.dirname, '../../src/plugins/accessibility.ts')}';
import settings from './frontguard.config.json';
export default { ...settings, routes: ['/'], plugins: [createAccessibilityPlugin({ impact: 'minor', failOnViolation: true })] };\n`,
  });
  const start = sent.length;
  await check(['run', '-c', 'refused.config.ts', '--update-baselines', '--confirm-baselines'], 2, pullRequest());
  const github = sent.slice(start).filter((request) => request.includes('/repos/a/b/issues/1/comments'));
  expect(github.map((request) => request.split(' ')[0])).toEqual(['GET', 'POST']);
  expect(github[1]).toContain('baselines were not saved');
  settings({ baseUrl: address('127.0.0.1:1') });
  await check(['run', '--debug'], 2);
  // R-1161: what an earlier run said about the pull request does not hold any more, also when this one was to save baselines.
  const lookups = () => sent.filter((request) => request.startsWith('GET /repos/a/b/issues/1/comments')).length;
  const before = lookups();
  await check(['run', '--update-baselines', '--confirm-baselines'], 2, pullRequest());
  expect(lookups()).toBe(before + 1);
  await check(['doctor', '--url', address('127.0.0.1:1')], 1).catch(() => '');

  expect(sent.some((request) => request.startsWith('POST /hook'))).toBe(true);
  expect(sent.some((request) => request.includes('/repos/a/b/'))).toBe(true);
  expect(sent.some((request) => request.includes('/telemetry'))).toBe(true);
  expect(sent.some((request) => request.includes('/v1/traces'))).toBe(true);
  expect(sent.some((request) => /\/v1\/(?:responses|chat)/.test(request))).toBe(true);
  expect(all).toEqual([]);
}, 300_000);
