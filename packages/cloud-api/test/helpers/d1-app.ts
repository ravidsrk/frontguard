/**
 * The Worker on a real, migrated SQLite database with an image store in memory. The sandbox
 * is the only thing a test has to fake: mock `../src/daytona-runner.js` and answer with `sandboxAnswer`.
 */
import { createCsrfToken, createSessionCookie, CSRF_FIELD, CSRF_HEADER } from '../../src/auth/session.js';
import { D1Store } from '../../src/db/d1-store.js';
import type { Bindings } from '../../src/db/factory.js';
import { migrate } from '../../src/db/migrate.js';
import type { Monitor } from '../../src/db/monitors.js';
import { app } from '../../src/index.js';
import type { R2Bucket } from '../../src/storage/screenshots.js';
import type { Run, RunResult } from '../../src/types.js';
import { createNodeSqliteD1 } from './node-sqlite-d1.js';

export const SESSION_SECRET = 'a-session-secret-for-tests-of-32-chars';

export class MemoryBucket implements R2Bucket {
  readonly images = new Map<string, Uint8Array>();
  async put(key: string, value: ArrayBuffer | ArrayBufferView | string): Promise<void> {
    this.images.set(key, new Uint8Array((value as ArrayBuffer).slice(0)));
  }
  async get(key: string) {
    const bytes = this.images.get(key);
    return bytes ? { arrayBuffer: async () => Uint8Array.from(bytes).buffer } : null;
  }
  async head(key: string) {
    return this.images.has(key) ? { key } : null;
  }
  async delete(keys: string | string[]): Promise<void> {
    for (const key of [keys].flat()) this.images.delete(key);
  }
  async list({ prefix = '' }: { prefix?: string } = {}) {
    return { objects: [...this.images.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) };
  }
}

/** A request of a signed-in browser. A body is sent as a form. */
export const browserFor = (env: Bindings) => async function visit(user: string, path: string, form?: Record<string, string> | URLSearchParams): Promise<Response> {
  const cookie = await createSessionCookie(user, SESSION_SECRET);
  const token = await createCsrfToken(cookie, SESSION_SECRET);
  const headers = { Cookie: `fg_session=${cookie}`, Accept: 'text/html', [CSRF_HEADER]: token };
  return app.request(
    path,
    form ? { method: 'POST', headers, body: new URLSearchParams([...new URLSearchParams(form), [CSRF_FIELD, token]]) } : { headers },
    env,
  );
};

/** Ann owns the Business team `t` with the project `p`, and Bob is a member of it. */
export async function setupApp() {
  const { db, raw } = createNodeSqliteD1();
  await migrate(db);
  const store = new D1Store(db);
  const bucket = new MemoryBucket();
  const env = { DB: db, SCREENSHOTS: bucket, DAYTONA_API_KEY: 'k', DASHBOARD_SESSION_SECRET: SESSION_SECRET };
  for (const id of ['ann', 'bob', 'eve']) {
    await store.createUser({ id, plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
  }
  await store.createTeam({ id: 't', name: 'Acme', plan: 'business', createdAt: '2026-01-01T00:00:00Z' }, 'ann');
  await store.addMember({ teamId: 't', userId: 'bob', role: 'member', createdAt: '2026-01-01T00:00:00Z' });
  await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt: '2026-01-01T00:00:00Z' });

  const visit = browserFor(env as Bindings);
  return { db, raw, store, bucket, env: env as Bindings & { DAYTONA_API_KEY: string }, visit };
}

export const makeRun = (id: string, over: Partial<Run> = {}): Run => ({
  id, status: 'queued', url: 'https://example.com', routes: [{ path: '/' }], viewports: [1440], browsers: ['chromium'],
  threshold: 0.01, ai: null, createdAt: '2026-05-01T00:00:00.000Z', results: null, reportUrl: null, ...over,
});

export const makeMonitor = (over: Partial<Monitor> = {}): Monitor => ({
  id: 'm', userId: 'ann', name: 'Home', url: 'https://example.com', routes: ['/'], viewports: [1440],
  intervalMinutes: 60, alertThreshold: 0.05, enabled: true, createdAt: '2026-01-01T00:00:00Z', ...over,
});

export const result = (route: string, status: string, viewport = 1440): RunResult => ({
  route, viewport, browser: 'chromium', status, diffPercentage: status === 'regression' ? 5 : 0, timestamp: '2026-05-01T00:00:00Z',
});

/** An image whose only byte says which one it is. */
export const image = (route: string, type: 'baseline' | 'current' | 'diff', byte: number, viewport = 1440) => ({
  name: `0_${route === '/' ? '_root' : route.slice(1)}_${viewport}_chromium_0_${type}`,
  type, route, bytes: new Uint8Array([byte]),
});

export const sandboxAnswer = (results: RunResult[], screenshots: ReturnType<typeof image>[]) => ({
  results, screenshots, reportHtml: '<p>report</p>', duration: 1000,
});
