import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  buildInstallUrl,
  exchangeCodeForToken,
  safeNextRedirect,
  type VercelOAuthConfig,
} from '../src/install.js';
import { createVercelApp, type KVNamespace } from '../src/handler.js';

/** Minimal in-memory KV stub for tests. */
function memoryKV(): KVNamespace & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  };
}

const CONFIG: VercelOAuthConfig = {
  clientId: 'oac_test',
  clientSecret: 'sec_test',
  redirectUri: 'https://fg.example.com/api/install',
};

describe('buildInstallUrl', () => {
  it('starts at the page of the integration, as the Vercel docs ask of external installs', () => {
    expect(buildInstallUrl('my-frontguard', 'x&y')).toBe('https://vercel.com/integrations/my-frontguard/new?state=x%26y');
  });
});

describe('safeNextRedirect', () => {
  it('allows same-origin relative paths', () => {
    expect(safeNextRedirect('/dashboard')).toBe('/dashboard');
    expect(safeNextRedirect('/a/b?x=1')).toBe('/a/b?x=1');
  });
  it('allows allowlisted vercel.com hosts', () => {
    expect(safeNextRedirect('https://vercel.com/dashboard')).toBe('https://vercel.com/dashboard');
    expect(safeNextRedirect('https://app.vercel.com/x')).toBe('https://app.vercel.com/x');
  });
  it('rejects protocol-relative, backslash, and ASCII control-char redirect tricks', () => {
    expect(safeNextRedirect('//evil.com')).toBe('/');
    expect(safeNextRedirect('/\\evil.com')).toBe('/');
    expect(safeNextRedirect('/\t/evil.example')).toBe('/');
    expect(safeNextRedirect('/%09/evil.example')).toBe('/');
    expect(safeNextRedirect('/\n/evil.example')).toBe('/');
    expect(safeNextRedirect('/%0a/evil.example')).toBe('/');
    expect(safeNextRedirect('/%5cevil.example')).toBe('/');
    expect(safeNextRedirect('https://vercel.com@evil.example/')).toBe('/');
  });
  it('rejects off-allowlist absolute URLs and non-https', () => {
    expect(safeNextRedirect('https://evil.com')).toBe('/');
    expect(safeNextRedirect('https://vercel.com.evil.com')).toBe('/');
    expect(safeNextRedirect('http://vercel.com')).toBe('/');
    expect(safeNextRedirect('javascript:alert(1)')).toBe('/');
  });
  it('uses the fallback for empty input', () => {
    expect(safeNextRedirect(undefined)).toBe('/');
    expect(safeNextRedirect('', '/home')).toBe('/home');
  });
});

describe('exchangeCodeForToken', () => {
  it('exchanges a code for an access token (success)', async () => {
    let captured: { url: string; body: string; contentType: string } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      captured = {
        url,
        body: init.body as string,
        contentType: (init.headers as Record<string, string>)['Content-Type'],
      };
      return new Response(
        JSON.stringify({ access_token: 'tok_123', installation_id: 'icfg_1', user_id: 'user_1', team_id: 'team_1' }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await exchangeCodeForToken(CONFIG, 'code_abc', fakeFetch);
    expect(result.accessToken).toBe('tok_123');
    expect(result.installationType).toBe('team');
    expect(result.userId).toBe('user_1');
    expect(result.teamId).toBe('team_1');
    expect(result.installationId).toBe('icfg_1');
    expect(captured!.url).toBe('https://api.vercel.com/v2/oauth/access_token');
    expect(captured!.contentType).toBe('application/x-www-form-urlencoded');
    // Form-encoded body carries the credentials and code.
    const params = new URLSearchParams(captured!.body);
    expect(params.get('client_id')).toBe('oac_test');
    expect(params.get('client_secret')).toBe('sec_test');
    expect(params.get('code')).toBe('code_abc');
    expect(params.get('redirect_uri')).toBe('https://fg.example.com/api/install');
  });

  it('marks installationType "user" when no team_id', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ access_token: 'tok_u', user_id: 'user_2' }), { status: 200 })) as unknown as typeof fetch;
    const result = await exchangeCodeForToken(CONFIG, 'c', fakeFetch);
    expect(result.installationType).toBe('user');
    expect(result.teamId).toBeUndefined();
  });

  it('throws on a non-ok HTTP status', async () => {
    const fakeFetch = (async () => new Response('nope', { status: 400 })) as unknown as typeof fetch;
    await expect(exchangeCodeForToken(CONFIG, 'c', fakeFetch)).rejects.toThrow(/400/);
  });

  it('throws when the response carries an error', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 200 })) as unknown as typeof fetch;
    await expect(exchangeCodeForToken(CONFIG, 'c', fakeFetch)).rejects.toThrow(/invalid_grant/);
  });

  it('throws when no access_token is returned', async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({}), { status: 200 })) as unknown as typeof fetch;
    await expect(exchangeCodeForToken(CONFIG, 'c', fakeFetch)).rejects.toThrow(/no access_token/);
  });
});

describe('install HTTP handler', () => {
  const OAUTH_ENV = {
    VERCEL_CLIENT_ID: 'oac_test',
    VERCEL_CLIENT_SECRET: 'sec_test',
    VERCEL_REDIRECT_URI: 'https://fg.example.com/api/install',
    VERCEL_INTEGRATION_SLUG: 'my-frontguard',
  };

  async function startVercelOAuth(
    app: ReturnType<typeof createVercelApp>,
    extraEnv: Record<string, unknown> = {},
  ): Promise<{ state: string; cookie: string; setCookie: string; location: string }> {
    const res = await app.request('/api/install', {}, { ...OAUTH_ENV, ...extraEnv });
    expect(res.status).toBe(302);
    const location = res.headers.get('location')!;
    const state = new URL(location).searchParams.get('state')!;
    const setCookie = res.headers.get('set-cookie') ?? '';
    const match = setCookie.match(/fg_vercel_oauth_state=([^;]+)/);
    return {
      state,
      cookie: `fg_vercel_oauth_state=${match ? match[1] : state}`,
      setCookie,
      location,
    };
  }

  it('redirects to the integration on Vercel with CSRF state cookie when no code present', async () => {
    const app = createVercelApp();
    const { location, setCookie, state } = await startVercelOAuth(app);
    expect(location).toContain('https://vercel.com/integrations/my-frontguard/new?state=');
    expect(state).toBeTruthy();
    expect(setCookie).toMatch(/fg_vercel_oauth_state=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
  });

  it('returns 500 when OAuth env or VERCEL_REDIRECT_URI is not configured', async () => {
    const app = createVercelApp();
    const res = await app.request('/api/install', {}, {});
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/not configured/);

    const missingRedirect = await app.request(
      '/api/install',
      {},
      { VERCEL_CLIENT_ID: 'oac_test', VERCEL_CLIENT_SECRET: 'sec_test' },
    );
    expect(missingRedirect.status).toBe(500);
  });

  it('returns 400 cleanly when Vercel sends an OAuth ?error= param (no redirect loop)', async () => {
    const app = createVercelApp();
    const res = await app.request('/api/install?error=access_denied', {}, OAUTH_ENV);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.installed).toBe(false);
    expect(json.error).toContain('access_denied');
  });

  it('rejects callback with missing or mismatched OAuth state (403)', async () => {
    const app = createVercelApp();
    const noState = await app.request('/api/install?code=code_abc', {}, OAUTH_ENV);
    expect(noState.status).toBe(403);

    const wrongState = await app.request(
      '/api/install?code=code_abc&state=forged',
      { headers: { Cookie: 'fg_vercel_oauth_state=expected' } },
      OAUTH_ENV,
    );
    expect(wrongState.status).toBe(403);
  });

  it('exchanges the code and reports installed (no next URL)', async () => {
    const app = createVercelApp();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ access_token: 'tok_123', installation_id: 'icfg_9', team_id: 'team_9' }),
        { status: 200 },
      )) as typeof fetch;
    try {
      const { state, cookie } = await startVercelOAuth(app);
      const res = await app.request(
        `/api/install?code=code_abc&state=${state}&configurationId=icfg_9`,
        { headers: { Cookie: cookie } },
        OAUTH_ENV,
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.installed).toBe(true);
      expect(json.installationType).toBe('team');
      expect(json.configurationId).toBe('icfg_9');
      // The access token must never be leaked in the response.
      expect(JSON.stringify(json)).not.toContain('tok_123');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('redirects to the next URL after a successful exchange', async () => {
    const app = createVercelApp();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ access_token: 'tok_123', user_id: 'u1' }), { status: 200 })) as typeof fetch;
    try {
      const { state, cookie } = await startVercelOAuth(app);
      const res = await app.request(
        `/api/install?code=code_abc&state=${state}&next=${encodeURIComponent('https://vercel.com/dashboard')}`,
        { headers: { Cookie: cookie } },
        OAUTH_ENV,
      );
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://vercel.com/dashboard');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('returns 502 when the token exchange fails', async () => {
    const app = createVercelApp();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('bad', { status: 400 })) as typeof fetch;
    try {
      const { state, cookie } = await startVercelOAuth(app);
      const res = await app.request(
        `/api/install?code=bad_code&state=${state}`,
        { headers: { Cookie: cookie } },
        OAUTH_ENV,
      );
      expect(res.status).toBe(502);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // FIX V2: open-redirect rejection — an off-allowlist or control-char `next` falls back to '/'.
  it('falls back to "/" for open-redirect and ASCII-tab next URLs', async () => {
    const app = createVercelApp();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ access_token: 'tok_123', user_id: 'u1' }), { status: 200 })) as typeof fetch;
    try {
      for (const badNext of ['https://evil.com/phish', '/\t/evil.example', '/%09/evil.example']) {
        const { state, cookie } = await startVercelOAuth(app);
        const res = await app.request(
          `/api/install?code=code_abc&state=${state}&next=${encodeURIComponent(badNext)}`,
          { headers: { Cookie: cookie } },
          OAUTH_ENV,
        );
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('/');
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // FIX V3 + #414: persists to KV strictly under Vercel token response installation_id,
  // ignoring untrusted query-string configurationId so one tenant cannot overwrite another.
  it('derives configurationId strictly from token exchange response (ignores spoofed query param)', async () => {
    const app = createVercelApp();
    const kv = memoryKV();
    kv.store.set(
      'integration:icfg_victim',
      JSON.stringify({ teamId: 'team_victim', configurationId: 'icfg_victim', installedAt: 'orig' }),
    );
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ access_token: 'tok_secret', installation_id: 'icfg_9', team_id: 'team_9' }),
        { status: 200 },
      )) as typeof fetch;
    try {
      const { state, cookie } = await startVercelOAuth(app, { KV: kv });
      const res = await app.request(
        `/api/install?code=code_abc&state=${state}&configurationId=icfg_victim`,
        { headers: { Cookie: cookie } },
        { ...OAUTH_ENV, KV: kv },
      );
      expect(res.status).toBe(200);
      // Victim record untouched!
      expect(JSON.parse(kv.store.get('integration:icfg_victim')!).teamId).toBe('team_victim');
      // Authoritative installation_id written instead!
      const stored = kv.store.get('integration:icfg_9');
      expect(stored).toBeTruthy();
      const parsed = JSON.parse(stored!);
      // Nothing uses the token after the exchange, so it is not kept.
      expect(stored).not.toContain('tok_secret');
      expect(parsed.teamId).toBe('team_9');
      expect(parsed.configurationId).toBe('icfg_9');
      expect(typeof parsed.installedAt).toBe('string');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('installs fine without a KV binding (persistence no-ops)', async () => {
    const app = createVercelApp();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ access_token: 'tok_123', installation_id: 'icfg_1' }), { status: 200 })) as typeof fetch;
    try {
      const { state, cookie } = await startVercelOAuth(app);
      const res = await app.request(
        `/api/install?code=code_abc&state=${state}`,
        { headers: { Cookie: cookie } },
        OAUTH_ENV,
      );
      expect(res.status).toBe(200);
      expect((await res.json()).installed).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('says which setting is missing when an install cannot be started without the slug', async () => {
    const res = await createVercelApp().request('/api/install', {}, { ...OAUTH_ENV, VERCEL_INTEGRATION_SLUG: undefined });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain('VERCEL_INTEGRATION_SLUG');
  });

  describe('for a person in a browser', () => {
    const BROWSER = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
    const READY = { ...OAUTH_ENV, FRONTGUARD_API_URL: 'https://api.example.com', FRONTGUARD_INSTALLATION_KEYS: '{"team_9":"fg_x"}' };
    const FROM_MARKETPLACE =
      '/api/install?code=code_abc&configurationId=icfg_victim&teamId=team_victim&source=marketplace&next=' +
      encodeURIComponent('https://vercel.com/acme/done?a=1&b="><script>');
    const realFetch = globalThis.fetch;
    let exchanged: string[];

    beforeEach(() => {
      exchanged = [];
      globalThis.fetch = (async (_url: string, init: RequestInit) => {
        exchanged.push(new URLSearchParams(init.body as string).get('code')!);
        return Response.json({ access_token: 'tok_secret', installation_id: 'icfg_9', team_id: 'team_9' });
      }) as typeof fetch;
    });
    afterEach(() => {
      globalThis.fetch = realFetch;
    });

    const field = (html: string, name: string) =>
      new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

    async function openPage(env: Record<string, unknown>) {
      const res = await createVercelApp().request(FROM_MARKETPLACE, { headers: BROWSER }, env);
      const html = await res.text();
      return {
        res,
        html,
        cookie: (res.headers.get('set-cookie') ?? '').split(';')[0],
        form: { token: field(html, 'token')!, code: field(html, 'code')!, next: field(html, 'next')! },
      };
    }

    const submit = (form: Record<string, string>, cookie: string, env: Record<string, unknown>) =>
      createVercelApp().request(
        '/api/install',
        {
          method: 'POST',
          headers: { ...BROWSER, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(form).toString(),
        },
        env,
      );

    it.each(['marketplace', 'deploy-button'])('asks before it finishes an install from the %s, which has no state', async (source) => {
      const res = await createVercelApp().request(`/api/install?code=code_abc&source=${source}`, { headers: BROWSER }, OAUTH_ENV);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      const html = await res.text();
      expect(html).toContain('Connect Vercel to Frontguard?');
      expect(html).not.toContain('archivo.woff2'); // only the Cloud API has it
      expect(exchanged).toEqual([]);
    });

    it('finishes the install once the person agrees, for the account Vercel names', async () => {
      const kv = memoryKV();
      const env = { ...READY, KV: kv };
      const { html, cookie, form, res } = await openPage(env);
      expect(html).not.toContain('<script>');
      expect(res.headers.get('set-cookie')).toMatch(/^__Host-.*HttpOnly; Secure; SameSite=Lax/i);

      const done = await submit(form, cookie, env);
      expect(done.status).toBe(302);
      expect(done.headers.get('location')).toMatch(/^https:\/\/vercel\.com\/acme\/done/);
      expect(exchanged[0]).toBe('code_abc');
      expect([...kv.store.keys()].sort()).toEqual(['integration:icfg_9', 'team:team_9']);
    });

    it.each([
      ['no API key', { ...OAUTH_ENV, FRONTGUARD_API_URL: 'https://api.example.com' }, 'previews are not tested yet', 'add a Frontguard API key for team_9'],
      ['no Cloud API', { ...READY, FRONTGUARD_API_URL: undefined }, 'previews are not tested yet', 'set FRONTGUARD_API_URL'],
    ])('says that previews are not tested with %s, before it leads back to Vercel', async (_what, env, title, who) => {
      const { form, cookie } = await openPage(env);
      const answer = await submit(form, cookie, env);
      expect(answer.status).toBe(200);
      const html = await answer.text();
      expect(html).toContain(title);
      expect(html).toContain(who);
      expect(html).not.toContain('is connected to Vercel');
      expect(html).toMatch(/<a class="btn primary" href="https:\/\/vercel\.com\/acme\/done[^"]*">Continue to Vercel<\/a>/);
      expect(html).not.toContain('<script>');

      const elsewhere = await (await submit({ ...form, next: 'https://evil.example/' }, cookie, env)).text();
      expect(elsewhere).not.toContain('evil.example');
      expect(await (await submit({ ...form, next: '' }, cookie, env)).text()).not.toContain('Continue to Vercel');
    });

    it('says when the Cloud API did not register it, which does not stop the tests', async () => {
      const exchange = globalThis.fetch;
      globalThis.fetch = (async (url: string, init: RequestInit) =>
        url.includes('/v1/integrations/') ? Response.json({ error: 'not set up' }, { status: 503 }) : exchange(url, init)) as typeof fetch;
      const { form, cookie } = await openPage(READY);
      const html = await (await submit(form, cookie, READY)).text();
      expect(html).toContain('Connected, but not shown in Frontguard');
      expect(html).toContain('HTTP 503 not set up');
      expect(html).toContain('Continue to Vercel');
    });

    it('refuses a form that did not come from its own page', async () => {
      const { form, cookie } = await openPage(OAUTH_ENV);
      const attempts = [submit(form, '', OAUTH_ENV), submit({ ...form, token: 'guess' }, cookie, OAUTH_ENV), submit({ code: 'x' }, cookie, OAUTH_ENV)];
      for (const res of await Promise.all(attempts)) {
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('<h1>');
      }
      expect(exchanged).toEqual([]);
    });

    it('does not offer the confirmation when a state is there and wrong', async () => {
      const res = await createVercelApp().request('/api/install?code=code_abc&state=forged&source=marketplace', { headers: BROWSER }, OAUTH_ENV);
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain('<form');
    });

    it('shows a page and not JSON, whatever happened', async () => {
      const cases: [string, Record<string, unknown>, number, string][] = [
        ['/api/install', {}, 500, 'not set up'],
        ['/api/install?error=access_denied', OAUTH_ENV, 400, 'cancelled'],
        ['/api/install?code=x&state=old', OAUTH_ENV, 403, 'Start again'],
      ];
      for (const [path, env, status, text] of cases) {
        const res = await createVercelApp().request(path, { headers: BROWSER }, env);
        expect(res.status, path).toBe(status);
        const html = await res.text();
        expect(html, path).toContain('<h1>');
        expect(html, path).toContain(text);
      }

      const { form, cookie } = await openPage(READY);
      const done = await submit({ ...form, next: '' }, cookie, READY);
      expect(done.status).toBe(200);
      expect(await done.text()).toContain('Frontguard is connected to Vercel');

      globalThis.fetch = (async () => new Response('no', { status: 400 })) as typeof fetch;
      const failed = await submit(form, cookie, OAUTH_ENV);
      expect(failed.status).toBe(502);
      expect(await failed.text()).toContain('<h1>');
    });
  });
});
